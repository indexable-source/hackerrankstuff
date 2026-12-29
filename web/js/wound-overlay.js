// ResQLink On-Device Wound Tracking Ring & 10:00 Pressure Timer (ES2015-safe for Android 13 & mobile Chrome).
// Runs lightweight ~12fps red-chroma cluster tracking on a 96x72 offscreen canvas with Occlusion Hold:
// when a pressing hand or cloth covers the cut, the ring freezes at its last locked position instead of jumping.
(function (root) {
  'use strict';

  var SAMPLE_W = 96;
  var SAMPLE_H = 72;
  var TRACK_INTERVAL_MS = 84; // ~12fps on-device tracking
  var DEFAULT_DURATION_SEC = 600; // 10:00 pressure countdown

  function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
  }

  function formatTimer(totalSec) {
    var s = Math.max(0, Math.ceil(totalSec));
    var mins = Math.floor(s / 60);
    var secs = s % 60;
    return (mins < 10 ? '0' : '') + mins + ':' + (secs < 10 ? '0' : '') + secs;
  }

  // Red-chroma score tuned for red lipstick / red marker on skin tones under indoor/stage light.
  // Warm skin has elevated R, G, and B; crimson lipstick/marker has high R with strongly suppressed G & B.
  function redChromaScore(r, g, b) {
    if (r < 78) return 0;
    var maxGB = g > b ? g : b;
    var diff = r - maxGB;
    if (diff < 26) return 0;
    if (r < g * 1.28 || r < b * 1.24) return 0;
    var sum = r + g + b + 1;
    var rFrac = r / sum; // pure red ~1.0, warm skin ~0.40-0.44, crimson marker ~0.50-0.78
    if (rFrac < 0.44) return 0;
    return diff * (rFrac - 0.36) * 2.2;
  }

  function create(options) {
    var opts = options || {};
    var videoEl = opts.videoEl;
    var fallbackCanvasEl = opts.fallbackCanvasEl || null;
    var overlayCanvas = opts.overlayCanvasEl;
    var isMirroredFn = typeof opts.isMirrored === 'function' ? opts.isMirrored : function () { return true; };
    var useFallbackFn = typeof opts.useFallback === 'function' ? opts.useFallback : function () { return false; };
    var onLockChange = typeof opts.onLockChange === 'function' ? opts.onLockChange : function () {};
    var onTimerTick = typeof opts.onTimerTick === 'function' ? opts.onTimerTick : function () {};
    var onOcclusionChange = typeof opts.onOcclusionChange === 'function' ? opts.onOcclusionChange : function () {};

    var overlayCtx = overlayCanvas ? overlayCanvas.getContext('2d') : null;

    var sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = SAMPLE_W;
    sampleCanvas.height = SAMPLE_H;
    var sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

    var state = {
      locked: false,
      occluded: false,
      nx: 0.5,
      ny: 0.52,
      baselineRedScore: 0,
      baselinePatchR: 0,
      baselinePatchG: 0,
      baselinePatchB: 0,
      lastRedScore: 0,
      lastRedPixels: 0,
      occludedStreak: 0,
      visibleStreak: 0,
      hasRedLock: false,
      timerTotalSec: DEFAULT_DURATION_SEC,
      timerRemainingSec: DEFAULT_DURATION_SEC,
      timerRunning: false,
      lastTickMs: 0,
      lastTrackMs: 0,
      pulsePhase: 0,
      destroyed: false
    };

    var rafId = null;
    var lastCanvasW = 0;
    var lastCanvasH = 0;
    var lastDpr = 1;

    function emitLockChange() {
      try { onLockChange(getPublicState()); } catch (_) {}
    }

    function emitTimerTick() {
      try { onTimerTick(getPublicState()); } catch (_) {}
    }

    function emitOcclusionChange() {
      try { onOcclusionChange(getPublicState()); } catch (_) {}
    }

    function getPublicState() {
      return {
        locked: state.locked,
        occluded: state.occluded,
        nx: state.nx,
        ny: state.ny,
        hasRedLock: state.hasRedLock,
        timerTotalSec: state.timerTotalSec,
        timerRemainingSec: state.timerRemainingSec,
        timerFormatted: formatTimer(state.timerRemainingSec),
        timerRunning: state.timerRunning
      };
    }

    function syncCanvasSize() {
      if (!overlayCanvas) return;
      var rect = overlayCanvas.getBoundingClientRect();
      var w = Math.max(1, Math.round(rect.width));
      var h = Math.max(1, Math.round(rect.height));
      var dpr = Math.min(2, root.devicePixelRatio || 1);
      if (w !== lastCanvasW || h !== lastCanvasH || dpr !== lastDpr) {
        lastCanvasW = w;
        lastCanvasH = h;
        lastDpr = dpr;
        overlayCanvas.width = Math.round(w * dpr);
        overlayCanvas.height = Math.round(h * dpr);
      }
    }

    // Draws the active video or demo fallback onto the 96x72 sample canvas using exact object-fit: cover
    // geometry and front-camera horizontal mirroring so (nx, ny) matches display coordinates 1-to-1.
    function captureSampleFrame() {
      if (!sampleCtx) return null;
      var src = null;
      var srcW = 0;
      var srcH = 0;
      var mirror = false;

      if (!useFallbackFn() && videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        src = videoEl;
        srcW = videoEl.videoWidth;
        srcH = videoEl.videoHeight;
        mirror = Boolean(isMirroredFn());
      } else if (fallbackCanvasEl && fallbackCanvasEl.width > 0 && fallbackCanvasEl.height > 0) {
        src = fallbackCanvasEl;
        srcW = fallbackCanvasEl.width;
        srcH = fallbackCanvasEl.height;
        mirror = false;
      } else {
        return null;
      }

      var viewW = lastCanvasW || 320;
      var viewH = lastCanvasH || 240;
      var viewAspect = viewW / viewH;
      var srcAspect = srcW / srcH;

      var sx = 0;
      var sy = 0;
      var sw = srcW;
      var sh = srcH;
      if (srcAspect > viewAspect) {
        sw = srcH * viewAspect;
        sx = (srcW - sw) * 0.5;
      } else {
        sh = srcW / viewAspect;
        sy = (srcH - sh) * 0.5;
      }

      sampleCtx.save();
      if (mirror) {
        sampleCtx.translate(SAMPLE_W, 0);
        sampleCtx.scale(-1, 1);
      }
      sampleCtx.drawImage(src, sx, sy, sw, sh, 0, 0, SAMPLE_W, SAMPLE_H);
      sampleCtx.restore();

      try {
        return sampleCtx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
      } catch (_) {
        return null;
      }
    }

    // Analyzes a search window around (cx, cy) in sample coordinates for the strongest red-chroma cluster.
    function analyzeWindow(pixels, cx, cy, halfW, halfH) {
      var x0 = clamp(Math.floor(cx - halfW), 0, SAMPLE_W - 1);
      var x1 = clamp(Math.ceil(cx + halfW), 0, SAMPLE_W - 1);
      var y0 = clamp(Math.floor(cy - halfH), 0, SAMPLE_H - 1);
      var y1 = clamp(Math.ceil(cy + halfH), 0, SAMPLE_H - 1);

      var sumWeight = 0;
      var sumX = 0;
      var sumY = 0;
      var redPixels = 0;
      var peakScore = 0;

      // Also track small core patch RGB around the anchor for occlusion detection even when no red was initially found
      var coreR = 0;
      var coreG = 0;
      var coreB = 0;
      var coreCount = 0;
      var coreRadius = 4;

      for (var y = y0; y <= y1; y++) {
        var rowOff = y * SAMPLE_W;
        for (var x = x0; x <= x1; x++) {
          var idx = (rowOff + x) * 4;
          var r = pixels[idx];
          var g = pixels[idx + 1];
          var b = pixels[idx + 2];

          if (Math.abs(x - cx) <= coreRadius && Math.abs(y - cy) <= coreRadius) {
            coreR += r;
            coreG += g;
            coreB += b;
            coreCount++;
          }

          var sc = redChromaScore(r, g, b);
          if (sc > 0) {
            // Slight spatial bias toward current anchor so nearby red stays preferred over distant edges
            var dx = (x - cx) / (halfW + 1);
            var dy = (y - cy) / (halfH + 1);
            var spatial = Math.max(0.35, 1 - 0.55 * (dx * dx + dy * dy));
            var w = sc * spatial;
            sumWeight += w;
            sumX += x * w;
            sumY += y * w;
            redPixels++;
            if (sc > peakScore) peakScore = sc;
          }
        }
      }

      return {
        found: redPixels >= 3 && sumWeight >= 42,
        totalScore: sumWeight,
        peakScore: peakScore,
        redPixels: redPixels,
        centroidX: sumWeight > 0 ? (sumX / sumWeight) : cx,
        centroidY: sumWeight > 0 ? (sumY / sumWeight) : cy,
        coreR: coreCount > 0 ? coreR / coreCount : 0,
        coreG: coreCount > 0 ? coreG / coreCount : 0,
        coreB: coreCount > 0 ? coreB / coreCount : 0
      };
    }

    // Finds the strongest red-chroma cluster in the central region of the frame (used by 1-tap auto-lock).
    function findBestRedCluster(pixels) {
      var bestScore = 0;
      var bestX = SAMPLE_W * 0.5;
      var bestY = SAMPLE_H * 0.52;

      var xMin = Math.floor(SAMPLE_W * 0.16);
      var xMax = Math.floor(SAMPLE_W * 0.84);
      var yMin = Math.floor(SAMPLE_H * 0.16);
      var yMax = Math.floor(SAMPLE_H * 0.86);

      // Coarse 4px grid scan followed by local window centroid
      for (var y = yMin; y <= yMax; y += 4) {
        for (var x = xMin; x <= xMax; x += 4) {
          var idx = (y * SAMPLE_W + x) * 4;
          var sc = redChromaScore(pixels[idx], pixels[idx + 1], pixels[idx + 2]);
          if (sc > bestScore) {
            bestScore = sc;
            bestX = x;
            bestY = y;
          }
        }
      }

      if (bestScore < 12) return null;
      var refined = analyzeWindow(pixels, bestX, bestY, 12, 10);
      if (!refined.found) return null;
      return {
        nx: clamp(refined.centroidX / SAMPLE_W, 0.12, 0.88),
        ny: clamp(refined.centroidY / SAMPLE_H, 0.14, 0.88),
        analysis: refined
      };
    }

    function lockAt(nx, ny, customDurationSec) {
      state.nx = clamp(Number(nx) || 0.5, 0.08, 0.92);
      state.ny = clamp(Number(ny) || 0.52, 0.10, 0.90);
      state.locked = true;
      state.occluded = false;
      state.occludedStreak = 0;
      state.visibleStreak = 0;
      state.hasRedLock = false;
      state.baselineRedScore = 0;

      if (typeof customDurationSec === 'number' && customDurationSec > 0) {
        state.timerTotalSec = customDurationSec;
        state.timerRemainingSec = customDurationSec;
      } else if (!state.timerRunning && state.timerRemainingSec <= 0) {
        state.timerRemainingSec = state.timerTotalSec;
      } else if (!state.timerRunning && state.timerRemainingSec === state.timerTotalSec) {
        state.timerRemainingSec = state.timerTotalSec;
      }
      state.timerRunning = true;
      state.lastTickMs = performance.now();

      var pixels = captureSampleFrame();
      if (pixels) {
        var sx = state.nx * SAMPLE_W;
        var sy = state.ny * SAMPLE_H;
        var initial = analyzeWindow(pixels, sx, sy, 10, 8);
        state.baselinePatchR = initial.coreR;
        state.baselinePatchG = initial.coreG;
        state.baselinePatchB = initial.coreB;
        if (initial.found) {
          // Gentle snap onto the red mark near the tapped finger
          state.nx = clamp((sx * 0.35 + initial.centroidX * 0.65) / SAMPLE_W, 0.08, 0.92);
          state.ny = clamp((sy * 0.35 + initial.centroidY * 0.65) / SAMPLE_H, 0.10, 0.90);
          state.hasRedLock = true;
          state.baselineRedScore = initial.totalScore;
          state.lastRedScore = initial.totalScore;
          state.lastRedPixels = initial.redPixels;
        }
      }

      emitLockChange();
      emitTimerTick();
    }

    function lockAuto(customDurationSec) {
      var pixels = captureSampleFrame();
      if (pixels) {
        var cluster = findBestRedCluster(pixels);
        if (cluster) {
          lockAt(cluster.nx, cluster.ny, customDurationSec);
          return true;
        }
      }
      lockAt(0.5, 0.54, customDurationSec);
      return false;
    }

    function unlock() {
      state.locked = false;
      state.occluded = false;
      state.timerRunning = false;
      state.hasRedLock = false;
      state.occludedStreak = 0;
      state.visibleStreak = 0;
      emitLockChange();
    }

    function togglePause() {
      if (!state.locked) return false;
      state.timerRunning = !state.timerRunning;
      state.lastTickMs = performance.now();
      emitTimerTick();
      emitLockChange();
      return state.timerRunning;
    }

    function resetTimer(seconds) {
      var dur = (typeof seconds === 'number' && seconds > 0) ? seconds : DEFAULT_DURATION_SEC;
      state.timerTotalSec = dur;
      state.timerRemainingSec = dur;
      state.lastTickMs = performance.now();
      if (state.locked) state.timerRunning = true;
      emitTimerTick();
      emitLockChange();
    }

    function setTimerDuration(seconds) {
      if (typeof seconds !== 'number' || seconds <= 0) return;
      state.timerTotalSec = seconds;
      if (!state.locked || state.timerRemainingSec > seconds) {
        state.timerRemainingSec = seconds;
      }
      emitTimerTick();
    }

    function runTrackingStep() {
      if (!state.locked) return;
      var pixels = captureSampleFrame();
      if (!pixels) return;

      var sx = state.nx * SAMPLE_W;
      var sy = state.ny * SAMPLE_H;
      var win = analyzeWindow(pixels, sx, sy, 14, 11);
      state.lastRedScore = win.totalScore;
      state.lastRedPixels = win.redPixels;

      var nowOccluded = false;

      if (state.hasRedLock) {
        // Occlusion occurs when pressing hand/cloth covers the red mark and red score drops sharply
        var dropThreshold = Math.max(32, state.baselineRedScore * 0.34);
        if (!win.found || win.totalScore < dropThreshold || win.redPixels < 3) {
          nowOccluded = true;
        }
      } else {
        // If user tapped a spot without initial strong red, check if a red mark appeared there or if patch changed sharply
        if (win.found && win.totalScore >= 65) {
          state.hasRedLock = true;
          state.baselineRedScore = win.totalScore;
          nowOccluded = false;
        } else {
          var colorDist = Math.abs(win.coreR - state.baselinePatchR) +
            Math.abs(win.coreG - state.baselinePatchG) +
            Math.abs(win.coreB - state.baselinePatchB);
          if (colorDist > 92) {
            nowOccluded = true;
          }
        }
      }

      if (nowOccluded) {
        state.occludedStreak++;
        state.visibleStreak = 0;
        if (!state.occluded && state.occludedStreak >= 3) {
          state.occluded = true;
          emitOcclusionChange();
          emitLockChange();
        }
        // OCCLUSION HOLD: do NOT move (nx, ny) while covered!
        return;
      }

      state.visibleStreak++;
      state.occludedStreak = 0;

      if (state.occluded && state.visibleStreak >= 3) {
        state.occluded = false;
        emitOcclusionChange();
        emitLockChange();
      }

      if (win.found && !state.occluded) {
        var targetNx = clamp(win.centroidX / SAMPLE_W, 0.08, 0.92);
        var targetNy = clamp(win.centroidY / SAMPLE_H, 0.10, 0.90);
        var dx = targetNx - state.nx;
        var dy = targetNy - state.ny;
        var dist = Math.sqrt(dx * dx + dy * dy);
        // Small deadband prevents jitter; bounded step gently follows hand movement
        if (dist > 0.004 && dist < 0.24) {
          var alpha = 0.28;
          state.nx = clamp(state.nx + dx * alpha, 0.08, 0.92);
          state.ny = clamp(state.ny + dy * alpha, 0.10, 0.90);
        }
        // Gently adapt baseline upward/downward when clearly visible
        if (state.baselineRedScore > 0) {
          state.baselineRedScore = state.baselineRedScore * 0.94 + win.totalScore * 0.06;
        } else {
          state.baselineRedScore = win.totalScore;
        }
      }
    }

    function drawRoundedRect(ctx, x, y, w, h, r) {
      var rad = Math.min(r, w * 0.5, h * 0.5);
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.lineTo(x + w - rad, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
      ctx.lineTo(x + w, y + h - rad);
      ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
      ctx.lineTo(x + rad, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
      ctx.lineTo(x, y + rad);
      ctx.quadraticCurveTo(x, y, x + rad, y);
      ctx.closePath();
    }

    function renderOverlay(nowMs) {
      if (!overlayCtx || !overlayCanvas) return;
      syncCanvasSize();
      var w = lastCanvasW;
      var h = lastCanvasH;
      var dpr = lastDpr;

      overlayCtx.save();
      overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      overlayCtx.clearRect(0, 0, w, h);

      // Subtle tactical corner viewfinder brackets
      var pad = 14;
      var br = 16;
      overlayCtx.strokeStyle = 'rgba(247, 246, 242, 0.34)';
      overlayCtx.lineWidth = 1.5;
      overlayCtx.beginPath();
      // Top-left
      overlayCtx.moveTo(pad, pad + br); overlayCtx.lineTo(pad, pad); overlayCtx.lineTo(pad + br, pad);
      // Top-right
      overlayCtx.moveTo(w - pad - br, pad); overlayCtx.lineTo(w - pad, pad); overlayCtx.lineTo(w - pad, pad + br);
      // Bottom-left
      overlayCtx.moveTo(pad, h - pad - br); overlayCtx.lineTo(pad, h - pad); overlayCtx.lineTo(pad + br, h - pad);
      // Bottom-right
      overlayCtx.moveTo(w - pad - br, h - pad); overlayCtx.lineTo(w - pad, h - pad); overlayCtx.lineTo(w - pad, h - pad - br);
      overlayCtx.stroke();

      if (!state.locked) {
        // Non-intrusive center-bottom guidance pill when unlocked
        var hint = 'TAP WOUND ON CAMERA TO LOCK PRESSURE RING';
        overlayCtx.font = '700 11px "IBM Plex Mono", ui-monospace, monospace';
        var tw = overlayCtx.measureText(hint).width;
        var pw = Math.min(w - 28, tw + 22);
        var ph = 26;
        var px = (w - pw) * 0.5;
        var py = h - 46;
        drawRoundedRect(overlayCtx, px, py, pw, ph, 13);
        overlayCtx.fillStyle = 'rgba(17, 19, 22, 0.72)';
        overlayCtx.fill();
        overlayCtx.strokeStyle = 'rgba(247, 246, 242, 0.22)';
        overlayCtx.lineWidth = 1;
        overlayCtx.stroke();
        overlayCtx.fillStyle = '#f7f6f2';
        overlayCtx.textAlign = 'center';
        overlayCtx.textBaseline = 'middle';
        overlayCtx.fillText(hint, w * 0.5, py + ph * 0.5 + 0.5);
        overlayCtx.restore();
        return;
      }

      var cx = state.nx * w;
      var cy = state.ny * h;
      var baseR = Math.max(26, Math.min(44, Math.min(w, h) * 0.12));
      var phase = (nowMs % 1500) / 1500;
      var timerText = formatTimer(state.timerRemainingSec) + (state.timerRunning ? '' : ' PAUSED');

      if (state.occluded) {
        // OCCLUSION HOLD: Dashed amber/red ring frozen on last locked position
        overlayCtx.save();
        overlayCtx.translate(cx, cy);
        overlayCtx.rotate((nowMs * 0.0005) % (Math.PI * 2));
        overlayCtx.beginPath();
        overlayCtx.arc(0, 0, baseR + 5, 0, Math.PI * 2);
        overlayCtx.setLineDash([8, 6]);
        overlayCtx.strokeStyle = '#f59e0b';
        overlayCtx.lineWidth = 3;
        overlayCtx.stroke();
        overlayCtx.restore();

        overlayCtx.beginPath();
        overlayCtx.arc(cx, cy, baseR - 4, 0, Math.PI * 2);
        overlayCtx.fillStyle = 'rgba(245, 158, 11, 0.16)';
        overlayCtx.fill();
        overlayCtx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
        overlayCtx.lineWidth = 2;
        overlayCtx.stroke();

        // Center hold icon (square anchor)
        overlayCtx.fillStyle = '#fbbf24';
        overlayCtx.fillRect(cx - 4, cy - 4, 8, 8);
      } else {
        // ACTIVE TRACKING: Expanding crimson pulse + solid target ring + tactical crosshairs
        var pulseR = baseR + phase * 22;
        var pulseAlpha = (1 - phase) * 0.72;
        overlayCtx.beginPath();
        overlayCtx.arc(cx, cy, pulseR, 0, Math.PI * 2);
        overlayCtx.strokeStyle = 'rgba(239, 68, 68, ' + pulseAlpha.toFixed(3) + ')';
        overlayCtx.lineWidth = 2.5;
        overlayCtx.stroke();

        // Subtle inner target fill
        overlayCtx.beginPath();
        overlayCtx.arc(cx, cy, baseR, 0, Math.PI * 2);
        overlayCtx.fillStyle = 'rgba(200, 30, 30, 0.14)';
        overlayCtx.fill();
        overlayCtx.strokeStyle = '#ef4444';
        overlayCtx.lineWidth = 3;
        overlayCtx.stroke();

        // White inner contrast hairline
        overlayCtx.beginPath();
        overlayCtx.arc(cx, cy, baseR - 4, 0, Math.PI * 2);
        overlayCtx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
        overlayCtx.lineWidth = 1;
        overlayCtx.stroke();

        // 4 tactical crosshair ticks
        var tickIn = baseR - 7;
        var tickOut = baseR + 8;
        overlayCtx.strokeStyle = '#ffffff';
        overlayCtx.lineWidth = 2;
        overlayCtx.beginPath();
        overlayCtx.moveTo(cx, cy - tickOut); overlayCtx.lineTo(cx, cy - tickIn);
        overlayCtx.moveTo(cx, cy + tickIn); overlayCtx.lineTo(cx, cy + tickOut);
        overlayCtx.moveTo(cx - tickOut, cy); overlayCtx.lineTo(cx - tickIn, cy);
        overlayCtx.moveTo(cx + tickIn, cy); overlayCtx.lineTo(cx + tickOut, cy);
        overlayCtx.stroke();

        // Center precision dot
        overlayCtx.beginPath();
        overlayCtx.arc(cx, cy, 3.5, 0, Math.PI * 2);
        overlayCtx.fillStyle = '#ef4444';
        overlayCtx.fill();
      }

      // Label pill directly above (or below if near top edge) the ring
      var mainLabel = state.occluded ? 'PRESSURE HELD — DO NOT LIFT' : 'PRESS HERE';
      overlayCtx.font = '700 11px "IBM Plex Mono", ui-monospace, monospace';
      var labelW = overlayCtx.measureText(mainLabel).width;
      overlayCtx.font = '700 13px "IBM Plex Mono", ui-monospace, monospace';
      var timerW = overlayCtx.measureText(timerText).width;

      var pillW = Math.min(w - 16, Math.max(labelW, timerW) + 26);
      var pillH = 40;
      var pillX = clamp(cx - pillW * 0.5, 8, w - pillW - 8);
      var aboveY = cy - baseR - pillH - 12;
      var pillY = aboveY >= 46 ? aboveY : Math.min(h - pillH - 42, cy + baseR + 12);

      drawRoundedRect(overlayCtx, pillX, pillY, pillW, pillH, 8);
      overlayCtx.fillStyle = state.occluded ? 'rgba(120, 53, 15, 0.92)' : 'rgba(17, 19, 22, 0.88)';
      overlayCtx.fill();
      overlayCtx.strokeStyle = state.occluded ? '#f59e0b' : '#ef4444';
      overlayCtx.lineWidth = 1.5;
      overlayCtx.stroke();

      overlayCtx.textAlign = 'center';
      overlayCtx.textBaseline = 'middle';
      overlayCtx.font = '700 10.5px "IBM Plex Mono", ui-monospace, monospace';
      overlayCtx.fillStyle = state.occluded ? '#fde68a' : '#fca5a5';
      overlayCtx.fillText(mainLabel, pillX + pillW * 0.5, pillY + 13);

      overlayCtx.font = '700 14px "IBM Plex Mono", ui-monospace, monospace';
      overlayCtx.fillStyle = '#ffffff';
      overlayCtx.fillText(timerText, pillX + pillW * 0.5, pillY + 29);

      overlayCtx.restore();
    }

    function frameLoop(nowMs) {
      if (state.destroyed) return;

      // Update countdown timer at ~1Hz ticks for callbacks while remaining smooth internally
      if (state.locked && state.timerRunning && state.timerRemainingSec > 0) {
        var dtSec = Math.max(0, (nowMs - state.lastTickMs) / 1000);
        if (dtSec > 0 && dtSec < 5) {
          var prevWhole = Math.ceil(state.timerRemainingSec);
          state.timerRemainingSec = Math.max(0, state.timerRemainingSec - dtSec);
          var nextWhole = Math.ceil(state.timerRemainingSec);
          if (nextWhole !== prevWhole) {
            emitTimerTick();
          }
          if (state.timerRemainingSec <= 0) {
            state.timerRunning = false;
            emitTimerTick();
            emitLockChange();
          }
        }
        state.lastTickMs = nowMs;
      } else {
        state.lastTickMs = nowMs;
      }

      // Run lightweight color/patch tracking at ~12fps
      if (state.locked && nowMs - state.lastTrackMs >= TRACK_INTERVAL_MS) {
        state.lastTrackMs = nowMs;
        runTrackingStep();
      }

      renderOverlay(nowMs);
      rafId = root.requestAnimationFrame(frameLoop);
    }

    function handlePointerDown(ev) {
      if (!overlayCanvas) return;
      var rect = overlayCanvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      var nx = (ev.clientX - rect.left) / rect.width;
      var ny = (ev.clientY - rect.top) / rect.height;
      if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
      // Preserve remaining timer if already running and user is simply re-tapping to refine anchor
      var preserveDur = state.locked ? undefined : state.timerTotalSec;
      lockAt(nx, ny, preserveDur);
    }

    if (overlayCanvas) {
      overlayCanvas.addEventListener('pointerdown', handlePointerDown);
    }

    if (typeof root.requestAnimationFrame === 'function') {
      rafId = root.requestAnimationFrame(frameLoop);
    }

    return {
      lockAt: lockAt,
      lockAuto: lockAuto,
      unlock: unlock,
      togglePause: togglePause,
      resetTimer: resetTimer,
      setTimerDuration: setTimerDuration,
      getState: getPublicState,
      destroy: function () {
        state.destroyed = true;
        if (rafId && typeof root.cancelAnimationFrame === 'function') {
          root.cancelAnimationFrame(rafId);
        }
        if (overlayCanvas) {
          overlayCanvas.removeEventListener('pointerdown', handlePointerDown);
        }
      }
    };
  }

  var api = {
    create: create,
    formatTimer: formatTimer
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ResQWoundOverlay = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
