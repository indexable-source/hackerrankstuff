// ResQLink Android 13 Front-Camera Reporter Controller (APK WebView + Mobile Chrome + Desktop Fallback).
// Coordinates front-camera preview, Demo Hand canvas fallback, on-device wound tracking ring,
// Gemini Live multimodal client (with Rehearsal fallback), independent 1fps scene frame upload,
// vetted NHS/St John first-aid cards with One Voice at a Time TTS, and Judge Quick Report.
(function (root) {
  'use strict';

  var STORAGE_SERVER_KEY = 'resqlink_server_url';
  var KLH_DEFAULT = {
    locationName: 'KLH Engineering Block, Aziznagar',
    lat: 17.3480,
    lng: 78.3400
  };

  function $(id) {
    return document.getElementById(id);
  }

  function hasNativeBridge() {
    return Boolean(root.ResQNative && typeof root.ResQNative === 'object');
  }

  function getQueryParam(name) {
    try {
      var params = new URLSearchParams(root.location.search || '');
      return params.get(name);
    } catch (_) {
      return null;
    }
  }

  // Resolve optional custom server URL (for ResQLink-Reporter.apk or ?server=...) BEFORE sync starts.
  function configureApiBase() {
    var fromQuery = getQueryParam('server');
    var fromNative = '';
    if (hasNativeBridge() && typeof root.ResQNative.getServerUrl === 'function') {
      try { fromNative = String(root.ResQNative.getServerUrl() || '').trim(); } catch (_) {}
    }
    var fromStorage = '';
    try { fromStorage = String(root.localStorage.getItem(STORAGE_SERVER_KEY) || '').trim(); } catch (_) {}

    var chosen = fromQuery || fromNative || fromStorage;
    if (chosen && /^https?:\/\//i.test(chosen)) {
      root.RESQLINK_API_BASE = chosen.replace(/\/+$/, '');
    }
  }

  configureApiBase();

  // App runtime state
  var app = {
    facingMode: 'user',
    cameraStream: null,
    cameraReady: false,
    useDemoHand: false,
    demoHandCover: false,
    demoHandRaf: null,

    syncClient: null,
    latestState: null,
    activeIncidentId: null,
    activeCardId: 'bleeding_pressure',
    completedSteps: {},
    lastKnownUnitStatus: '',
    lastKnownMessageCount: 0,

    woundOverlay: null,
    geminiLive: null,
    aiState: { mode: 'idle', statusText: 'VOICE + CAM READY', micMuted: false, micPaused: false },

    frameUploadTimer: null,
    frameUploadInFlight: false,
    captureCanvas: null,
    captureCtx: null,

    isSpeakingCard: false,
    speakResumeTimer: null,
    toastTimer: null,

    judgeType: 'medical',
    judgeLocation: {
      name: 'KLH Main Block',
      lat: 17.3484,
      lng: 78.3396
    }
  };

  // DOM references
  var els = {
    connStatus: $('connStatus'),
    connLabel: $('connLabel'),
    incidentIdText: $('incidentIdText'),
    incidentSevBadge: $('incidentSevBadge'),
    serverGearBtn: $('serverGearBtn'),
    call112Btn: $('call112Btn'),

    cameraVideo: $('cameraVideo'),
    demoHandCanvas: $('demoHandCanvas'),
    woundOverlayCanvas: $('woundOverlayCanvas'),
    aiModePill: $('aiModePill'),
    feedBadge: $('feedBadge'),
    demoCoverBtn: $('demoCoverBtn'),
    flipCamBtn: $('flipCamBtn'),
    ringControls: $('ringControls'),
    ringPauseBtn: $('ringPauseBtn'),
    ringResetBtn: $('ringResetBtn'),
    ringClearBtn: $('ringClearBtn'),
    liveCaption: $('liveCaption'),

    startLiveBtn: $('startLiveBtn'),
    startLiveLabel: $('startLiveLabel'),
    edgeSpeakBtn: $('edgeSpeakBtn'),
    muteMicBtn: $('muteMicBtn'),
    useDemoCamBtn: $('useDemoCamBtn'),

    responderStrip: $('responderStrip'),
    respUnitBadge: $('respUnitBadge'),
    respEtaText: $('respEtaText'),
    respBleedPill: $('respBleedPill'),
    operatorMsgBanner: $('operatorMsgBanner'),
    operatorMsgText: $('operatorMsgText'),
    quickReplyForm: $('quickReplyForm'),
    quickReplyInput: $('quickReplyInput'),

    tabStage: $('tabStage'),
    tabCard: $('tabCard'),
    tabJudge: $('tabJudge'),
    cardTabDot: $('cardTabDot'),
    panelStage: $('panelStage'),
    panelCard: $('panelCard'),
    panelJudge: $('panelJudge'),

    btnStageCut: $('btnStageCut'),
    btnStageSoaking: $('btnStageSoaking'),
    btnStageSlowing: $('btnStageSlowing'),
    btnStageEmbedded: $('btnStageEmbedded'),

    inlineCardBox: $('inlineCardBox'),
    inlineCardBadge: $('inlineCardBadge'),
    inlineCardTitle: $('inlineCardTitle'),
    inlineCardPrompt: $('inlineCardPrompt'),
    inlineReadBtn: $('inlineReadBtn'),
    inlineOpenCardBtn: $('inlineOpenCardBtn'),

    cardPicker: $('cardPicker'),
    cardBadge: $('cardBadge'),
    cardTitle: $('cardTitle'),
    cardReadBtn: $('cardReadBtn'),
    cardStepsList: $('cardStepsList'),
    cardWarning: $('cardWarning'),
    cardSource: $('cardSource'),

    judgeReportForm: $('judgeReportForm'),
    judgeTypeGroup: $('judgeTypeGroup'),
    judgeLocGroup: $('judgeLocGroup'),
    judgeGpsBtn: $('judgeGpsBtn'),
    judgeGpsStatus: $('judgeGpsStatus'),
    judgeNoteInput: $('judgeNoteInput'),
    judgeSubmitBtn: $('judgeSubmitBtn'),
    judgeFeedback: $('judgeFeedback'),

    serverModal: $('serverModal'),
    serverUrlInput: $('serverUrlInput'),
    serverCancelBtn: $('serverCancelBtn'),
    serverSaveBtn: $('serverSaveBtn'),
    toast: $('toast')
  };

  function showToast(msg, durationMs) {
    if (!els.toast) return;
    els.toast.textContent = String(msg || '');
    els.toast.classList.remove('hidden');
    if (app.toastTimer) clearTimeout(app.toastTimer);
    app.toastTimer = setTimeout(function () {
      els.toast.classList.add('hidden');
    }, durationMs || 2800);
  }

  function vibrateDevice(ms) {
    var dur = Number(ms) || 180;
    if (hasNativeBridge() && typeof root.ResQNative.vibrate === 'function') {
      try { root.ResQNative.vibrate(dur); return; } catch (_) {}
    }
    if (navigator.vibrate) {
      try { navigator.vibrate(dur); } catch (_) {}
    }
  }

  function triggerCall112() {
    vibrateDevice(120);
    if (hasNativeBridge() && typeof root.ResQNative.call112 === 'function') {
      try { root.ResQNative.call112(); return; } catch (_) {}
    }
    root.location.href = 'tel:112';
  }

  // ── One Voice at a Time TTS for Vetted First-Aid Cards ──────────────────────────────────────
  function stopCardSpeech() {
    if (app.speakResumeTimer) {
      clearTimeout(app.speakResumeTimer);
      app.speakResumeTimer = null;
    }
    if (root.speechSynthesis) {
      try { root.speechSynthesis.cancel(); } catch (_) {}
    }
    app.isSpeakingCard = false;
    updateReadAloudButtons();
    if (app.geminiLive) {
      app.geminiLive.pauseMic(false);
    }
  }

  function updateReadAloudButtons() {
    var label = app.isSpeakingCard ? 'Stop Reading' : 'Read Aloud';
    if (els.cardReadBtn) {
      els.cardReadBtn.textContent = label;
      els.cardReadBtn.classList.toggle('speaking', app.isSpeakingCard);
    }
    if (els.inlineReadBtn) {
      els.inlineReadBtn.textContent = label;
      els.inlineReadBtn.classList.toggle('speaking', app.isSpeakingCard);
    }
  }

  function speakCardAloud(cardId) {
    var cards = (root.ResQCore && root.ResQCore.FIRST_AID_CARDS) || {};
    var card = cards[cardId || app.activeCardId];
    if (!card || !card.spokenPrompt) return;

    if (app.isSpeakingCard) {
      stopCardSpeech();
      return;
    }

    var text = card.spokenPrompt;
    app.isSpeakingCard = true;
    updateReadAloudButtons();

    // Pause Gemini Live mic uplink & audio playback while reading vetted card aloud
    if (app.geminiLive) {
      app.geminiLive.pauseMic(true);
    }

    function finishSpeaking() {
      if (app.speakResumeTimer) {
        clearTimeout(app.speakResumeTimer);
        app.speakResumeTimer = null;
      }
      app.isSpeakingCard = false;
      updateReadAloudButtons();
      if (app.geminiLive) {
        app.geminiLive.pauseMic(false);
      }
    }

    // Estimate max duration fallback so mic ALWAYS resumes cleanly
    var estMs = Math.min(16000, Math.max(3800, text.length * 68 + 1300));
    app.speakResumeTimer = setTimeout(finishSpeaking, estMs);

    if (hasNativeBridge() && typeof root.ResQNative.speak === 'function') {
      try {
        root.ResQNative.speak(text);
        return;
      } catch (_) {}
    }

    if (root.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined') {
      try {
        root.speechSynthesis.cancel();
        var utter = new SpeechSynthesisUtterance(text);
        utter.lang = 'en-IN';
        utter.rate = 0.98;
        utter.pitch = 1.0;
        utter.onend = finishSpeaking;
        utter.onerror = finishSpeaking;
        root.speechSynthesis.speak(utter);
        return;
      } catch (_) {}
    }

    // No speech engine available — release quickly
    clearTimeout(app.speakResumeTimer);
    app.speakResumeTimer = setTimeout(finishSpeaking, 900);
  }

  // ── Demo Hand Canvas Fallback (Laptop / No-Camera Testing) ──────────────────────────────────
  function startDemoHandLoop() {
    if (app.demoHandRaf) return;
    var canvas = els.demoHandCanvas;
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;

    function drawFrame(nowMs) {
      if (!app.useDemoHand) {
        app.demoHandRaf = null;
        return;
      }
      var w = canvas.width;
      var h = canvas.height;
      // Subtle realistic breathing / handheld drift so live red-mark tracking is visible
      var swayX = Math.sin(nowMs * 0.0014) * 18;
      var swayY = Math.cos(nowMs * 0.0011) * 11;

      // Dark tactical table surface
      var bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.5, 40, w * 0.5, h * 0.5, w * 0.72);
      bgGrad.addColorStop(0, '#232830');
      bgGrad.addColorStop(1, '#0e1116');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Subtle studio grid lines
      ctx.strokeStyle = 'rgba(255,255,255,0.035)';
      ctx.lineWidth = 1;
      for (var gx = 40; gx < w; gx += 40) {
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
      }
      for (var gy = 40; gy < h; gy += 40) {
        ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
      }

      ctx.save();
      ctx.translate(w * 0.5 + swayX, h * 0.55 + swayY);

      // Forearm / wrist
      ctx.fillStyle = '#c99372';
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(-48, 72, 96, 150, 22) : ctx.rect(-48, 72, 96, 150);
      ctx.fill();

      // Fingers
      var fingers = [
        { x: -64, y: -112, w: 28, h: 108, rot: -0.14 },
        { x: -28, y: -140, w: 29, h: 128, rot: -0.04 },
        { x: 10,  y: -136, w: 29, h: 122, rot: 0.05 },
        { x: 46,  y: -112, w: 26, h: 100, rot: 0.14 }
      ];
      for (var i = 0; i < fingers.length; i++) {
        var f = fingers[i];
        ctx.save();
        ctx.translate(f.x + f.w * 0.5, f.y + f.h * 0.5);
        ctx.rotate(f.rot);
        ctx.fillStyle = '#d39f7e';
        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(-f.w * 0.5, -f.h * 0.5, f.w, f.h, 14);
        } else {
          ctx.rect(-f.w * 0.5, -f.h * 0.5, f.w, f.h);
        }
        ctx.fill();
        ctx.restore();
      }

      // Thumb
      ctx.save();
      ctx.translate(-92, 18);
      ctx.rotate(-0.62);
      ctx.fillStyle = '#cf9978';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(-16, -48, 32, 86, 16);
      else ctx.rect(-16, -48, 32, 86);
      ctx.fill();
      ctx.restore();

      // Palm body
      var palmGrad = ctx.createRadialGradient(-8, -8, 12, 0, 0, 115);
      palmGrad.addColorStop(0, '#ddb092');
      palmGrad.addColorStop(1, '#bd8565');
      ctx.fillStyle = palmGrad;
      ctx.beginPath();
      ctx.ellipse(0, 6, 86, 94, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle palm crease lines
      ctx.strokeStyle = 'rgba(120, 68, 44, 0.25)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-54, -18);
      ctx.quadraticCurveTo(0, -4, 58, -24);
      ctx.stroke();

      // Simulated red lipstick / marker palm cut
      ctx.save();
      ctx.rotate(-0.18);
      // Outer red smudge halo
      ctx.strokeStyle = 'rgba(185, 18, 28, 0.55)';
      ctx.lineWidth = 18;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-36, 4);
      ctx.quadraticCurveTo(2, -4, 38, 8);
      ctx.stroke();

      // Core vivid crimson mark
      ctx.strokeStyle = '#dc1424';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(-34, 4);
      ctx.quadraticCurveTo(2, -3, 36, 7);
      ctx.stroke();
      ctx.restore();

      // Optional simulated pressing cloth / hand covering the cut to demo Occlusion Hold
      if (app.demoHandCover) {
        ctx.fillStyle = '#e5e7eb';
        ctx.strokeStyle = '#9ca3af';
        ctx.lineWidth = 3;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(-64, -36, 128, 86, 18);
        else ctx.rect(-64, -36, 128, 86);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#475569';
        ctx.font = '700 13px "IBM Plex Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('CLEAN PAD HELD', 0, 12);
      }

      ctx.restore();

      // Watermark badge
      ctx.fillStyle = 'rgba(247, 246, 242, 0.6)';
      ctx.font = '600 11px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText('DEMO HAND FALLBACK (NO CAMERA)', 14, h - 14);

      app.demoHandRaf = root.requestAnimationFrame(drawFrame);
    }

    app.demoHandRaf = root.requestAnimationFrame(drawFrame);
  }

  function setDemoHandMode(enabled, reason) {
    app.useDemoHand = Boolean(enabled);
    if (els.demoHandCanvas) els.demoHandCanvas.classList.toggle('hidden', !app.useDemoHand);
    if (els.cameraVideo) els.cameraVideo.classList.toggle('hidden', app.useDemoHand);
    if (els.demoCoverBtn) els.demoCoverBtn.classList.toggle('hidden', !app.useDemoHand);
    if (els.useDemoCamBtn) {
      els.useDemoCamBtn.classList.remove('hidden');
      els.useDemoCamBtn.textContent = app.useDemoHand ? 'Use Camera' : 'Demo Hand';
    }
    if (app.useDemoHand) {
      startDemoHandLoop();
      if (reason) showToast(reason, 3200);
    }
  }

  // ── Front Camera Preview (Audio requested separately when Gemini Live starts) ───────────────
  function stopCameraStream() {
    if (app.cameraStream) {
      var tracks = app.cameraStream.getTracks();
      for (var i = 0; i < tracks.length; i++) {
        try { tracks[i].stop(); } catch (_) {}
      }
      app.cameraStream = null;
    }
    app.cameraReady = false;
  }

  function startCameraPreview(preferredFacing) {
    if (preferredFacing) app.facingMode = preferredFacing;
    stopCameraStream();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setDemoHandMode(true, 'No camera API — Demo Hand canvas active.');
      return Promise.resolve(false);
    }

    var constraints = {
      video: {
        facingMode: { ideal: app.facingMode },
        width: { ideal: 640 },
        height: { ideal: 480 }
      },
      audio: false
    };

    return navigator.mediaDevices.getUserMedia(constraints)
      .then(function (stream) {
        app.cameraStream = stream;
        app.cameraReady = true;
        if (els.cameraVideo) {
          els.cameraVideo.srcObject = stream;
          els.cameraVideo.classList.toggle('mirrored', app.facingMode === 'user');
          var p = els.cameraVideo.play();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        }
        setDemoHandMode(false);
        return true;
      })
      .catch(function () {
        // Fallback to any available video device before switching to Demo Hand canvas
        return navigator.mediaDevices.getUserMedia({ video: true, audio: false })
          .then(function (stream) {
            app.cameraStream = stream;
            app.cameraReady = true;
            if (els.cameraVideo) {
              els.cameraVideo.srcObject = stream;
              els.cameraVideo.classList.toggle('mirrored', app.facingMode === 'user');
              var p = els.cameraVideo.play();
              if (p && typeof p.catch === 'function') p.catch(function () {});
            }
            setDemoHandMode(false);
            return true;
          })
          .catch(function () {
            setDemoHandMode(true, 'Camera unavailable — using Demo Hand canvas fallback.');
            return false;
          });
      });
  }

  // Captures a compressed JPEG dataUrl (default 320x240) from the active camera or Demo Hand canvas.
  function captureSceneFrameDataUrl(width, height, quality) {
    var w = width || 320;
    var h = height || 240;
    var q = typeof quality === 'number' ? quality : 0.50;

    if (!app.captureCanvas) {
      app.captureCanvas = document.createElement('canvas');
      app.captureCtx = app.captureCanvas.getContext('2d');
    }
    if (app.captureCanvas.width !== w || app.captureCanvas.height !== h) {
      app.captureCanvas.width = w;
      app.captureCanvas.height = h;
    }

    var ctx = app.captureCtx;
    if (!ctx) return null;

    var src = null;
    var srcW = 0;
    var srcH = 0;
    var mirror = false;

    if (!app.useDemoHand && els.cameraVideo && els.cameraVideo.readyState >= 2 && els.cameraVideo.videoWidth > 0) {
      src = els.cameraVideo;
      srcW = els.cameraVideo.videoWidth;
      srcH = els.cameraVideo.videoHeight;
      mirror = app.facingMode === 'user';
    } else if (app.useDemoHand && els.demoHandCanvas) {
      src = els.demoHandCanvas;
      srcW = els.demoHandCanvas.width;
      srcH = els.demoHandCanvas.height;
      mirror = false;
    } else {
      return null;
    }

    // Center-crop to match 4:3 target frame cleanly
    var targetAspect = w / h;
    var srcAspect = srcW / srcH;
    var sx = 0, sy = 0, sw = srcW, sh = srcH;
    if (srcAspect > targetAspect) {
      sw = srcH * targetAspect;
      sx = (srcW - sw) * 0.5;
    } else {
      sh = srcW / targetAspect;
      sy = (srcH - sh) * 0.5;
    }

    ctx.save();
    if (mirror) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
    ctx.restore();

    try {
      return app.captureCanvas.toDataURL('image/jpeg', q);
    } catch (_) {
      return null;
    }
  }

  // ── Independent 1fps Frame Upload to Command Board ──────────────────────────────────────────
  function startFrameUploadLoop() {
    if (app.frameUploadTimer) return;
    app.frameUploadTimer = setInterval(function () {
      if (!app.activeIncidentId || app.frameUploadInFlight) return;
      var inc = getActiveIncident();
      if (inc && inc.status === 'resolved') return;

      var dataUrl = captureSceneFrameDataUrl(320, 240, 0.50);
      if (!dataUrl || !root.ResQSync) return;

      app.frameUploadInFlight = true;
      if (els.feedBadge) els.feedBadge.classList.remove('hidden');

      root.ResQSync.uploadFrame(app.activeIncidentId, dataUrl)
        .catch(function () {})
        .then(function () {
          app.frameUploadInFlight = false;
        });
    }, 1000);
  }

  // ── Active Incident & Backend Sync Helpers ──────────────────────────────────────────────────
  function getActiveIncident() {
    if (!app.latestState || !Array.isArray(app.latestState.incidents) || !app.activeIncidentId) {
      return null;
    }
    var list = app.latestState.incidents;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === app.activeIncidentId) return list[i];
    }
    return null;
  }

  function findUnitById(unitId) {
    if (!unitId || !app.latestState || !Array.isArray(app.latestState.units)) return null;
    var units = app.latestState.units;
    for (var i = 0; i < units.length; i++) {
      if (units[i].id === unitId) return units[i];
    }
    return null;
  }

  function applyState(nextState) {
    if (!nextState || !Array.isArray(nextState.incidents)) return;
    app.latestState = nextState;

    // If Command Board triggered Demo Reset, cleanly clear stale activeIncidentId
    if (app.activeIncidentId) {
      var found = getActiveIncident();
      if (!found) {
        app.activeIncidentId = null;
        app.completedSteps = {};
        app.lastKnownUnitStatus = '';
        app.lastKnownMessageCount = 0;
        if (els.feedBadge) els.feedBadge.classList.add('hidden');
      } else {
        // Sync active card and checked steps from shared board state
        if (found.activeCardId && root.ResQCore && root.ResQCore.FIRST_AID_CARDS[found.activeCardId]) {
          app.activeCardId = found.activeCardId;
        }
        if (Array.isArray(found.stepsTaken)) {
          for (var s = 0; s < found.stepsTaken.length; s++) {
            app.completedSteps[found.stepsTaken[s]] = true;
          }
        }
        // Alert helper via gentle vibration when responder status changes or operator messages arrive
        var unit = findUnitById(found.assignedUnitId);
        var uStatus = unit ? (unit.id + ':' + unit.status) : '';
        if (uStatus && uStatus !== app.lastKnownUnitStatus) {
          if (app.lastKnownUnitStatus !== '') {
            vibrateDevice(220);
            showToast(unit.callsign + ' status: ' + formatUnitStatus(unit.status));
          } else {
            vibrateDevice(240);
            showToast(unit.callsign + ' dispatched to your scene!');
          }
          app.lastKnownUnitStatus = uStatus;
        }
        var msgs = Array.isArray(found.messages) ? found.messages : [];
        if (msgs.length > app.lastKnownMessageCount) {
          var latestMsg = msgs[msgs.length - 1];
          if (latestMsg && String(latestMsg.from || latestMsg.role || '').toLowerCase().indexOf('reporter') === -1) {
            vibrateDevice(200);
          }
          app.lastKnownMessageCount = msgs.length;
        }
      }
    }

    // If operator switched server into Rehearsal Mode while live AI was running, degrade cleanly
    if (nextState.rehearsalMode && app.geminiLive && app.geminiLive.getMode() === 'live') {
      app.geminiLive.start({ forceRehearsal: true });
    }

    renderHudFromState();
    renderCardViews();
  }

  function formatUnitStatus(status) {
    if (status === 'accepted') return 'Accepted';
    if (status === 'en_route' || status === 'enroute') return 'En Route';
    if (status === 'on_site' || status === 'onsite') return 'On Site';
    if (status === 'assigned') return 'Assigned';
    if (status === 'resolved') return 'Resolved';
    return status || 'Active';
  }

  function renderHudFromState() {
    var inc = getActiveIncident();
    if (!inc) {
      if (els.incidentIdText) els.incidentIdText.textContent = 'STANDBY';
      if (els.incidentSevBadge) els.incidentSevBadge.classList.add('hidden');
      if (els.responderStrip) els.responderStrip.classList.remove('escalated');
      if (els.respUnitBadge) {
        els.respUnitBadge.className = 'resp-badge resp-badge-idle';
        els.respUnitBadge.textContent = 'READY — KLH HYDERABAD';
      }
      if (els.respEtaText) els.respEtaText.textContent = 'Tap wound on cam or press Stage 1 below';
      if (els.respBleedPill) els.respBleedPill.classList.add('hidden');
      if (els.operatorMsgBanner) els.operatorMsgBanner.classList.add('hidden');
      return;
    }

    // Top HUD Incident ID & deterministic priority badge
    if (els.incidentIdText) els.incidentIdText.textContent = inc.id;
    var p = root.ResQCore ? root.ResQCore.computePriority(inc) : { score: inc.priorityScore || 60, level: inc.severity || 'high' };
    if (els.incidentSevBadge) {
      els.incidentSevBadge.className = 'badge-sev badge-sev-' + p.level;
      els.incidentSevBadge.textContent = p.level.toUpperCase() + ' ' + p.score;
      els.incidentSevBadge.classList.remove('hidden');
    }

    var isCritical = p.level === 'critical' || inc.bleedingState === 'soaking';
    if (els.responderStrip) els.responderStrip.classList.toggle('escalated', isCritical);

    // Bleeding pill
    if (els.respBleedPill) {
      if (inc.bleedingState && inc.bleedingState !== 'none') {
        els.respBleedPill.textContent = inc.bleedingState.toUpperCase();
        els.respBleedPill.classList.toggle('slowing', inc.bleedingState === 'slowing' || inc.bleedingState === 'controlled');
        els.respBleedPill.classList.remove('hidden');
      } else {
        els.respBleedPill.classList.add('hidden');
      }
    }

    // Assigned Responder status & live ETA
    var unit = findUnitById(inc.assignedUnitId);
    if (inc.status === 'resolved') {
      els.respUnitBadge.className = 'resp-badge resp-badge-resolved';
      els.respUnitBadge.textContent = 'RESOLVED';
      els.respEtaText.textContent = 'Incident closed — unit freed back to sector cover';
    } else if (unit) {
      var statusClass = unit.status === 'on_site' ? 'resp-badge-onsite' : 'resp-badge-enroute';
      els.respUnitBadge.className = 'resp-badge ' + statusClass;
      els.respUnitBadge.textContent = unit.callsign + ' • ' + formatUnitStatus(unit.status);
      var eta = typeof unit.etaMin === 'number'
        ? unit.etaMin
        : (root.ResQCore ? root.ResQCore.estimateEtaMin(unit.lat, unit.lng, inc.lat, inc.lng) : null);
      if (unit.status === 'on_site') {
        els.respEtaText.textContent = (unit.crew || 'Responder') + ' arrived on scene';
      } else {
        els.respEtaText.textContent = (eta !== null ? ('~' + eta + ' min ETA (est.) • ') : '') + (unit.crew || unit.baseName || '');
      }
    } else {
      els.respUnitBadge.className = 'resp-badge resp-badge-queued';
      els.respUnitBadge.textContent = isCritical ? 'CRITICAL — QUEUED #1' : 'QUEUED FOR DISPATCH';
      els.respEtaText.textContent = inc.locationName || 'KLH Aziznagar Campus';
    }

    // Incoming operator messages
    var msgs = Array.isArray(inc.messages) ? inc.messages : [];
    if (msgs.length > 0 && els.operatorMsgBanner && els.operatorMsgText) {
      var last = msgs[msgs.length - 1];
      var fromLabel = last.from || last.sender || 'Command';
      els.operatorMsgText.textContent = fromLabel + ': ' + (last.text || '');
      els.operatorMsgBanner.classList.remove('hidden');
    } else if (els.operatorMsgBanner) {
      els.operatorMsgBanner.classList.add('hidden');
    }
  }

  function extractIncidentId(resp) {
    if (!resp) return null;
    if (resp.incident && resp.incident.id) return resp.incident.id;
    if (resp.id) return resp.id;
    return null;
  }

  function createLiveIncident(payload) {
    if (!root.ResQSync) return Promise.resolve(null);
    return root.ResQSync.createIncident(payload).then(function (resp) {
      var id = extractIncidentId(resp);
      if (id) app.activeIncidentId = id;
      if (resp && resp.state) applyState(resp.state);
      else if (app.syncClient) app.syncClient.refresh();
      return resp;
    });
  }

  function ensureActiveHandCutIncident() {
    if (app.activeIncidentId && getActiveIncident()) {
      return Promise.resolve(app.activeIncidentId);
    }
    return createLiveIncident({
      title: 'Severe Palm Laceration — KLH Engineering Block',
      type: 'bleeding',
      severity: 'high',
      bleedingState: 'flowing',
      peopleAffected: 1,
      locationName: KLH_DEFAULT.locationName,
      lat: KLH_DEFAULT.lat,
      lng: KLH_DEFAULT.lng,
      activeCardId: 'bleeding_pressure',
      observation: 'Active palm laceration reported live from Android 13 front camera at KLH Engineering Block.',
      reporterSource: 'reporter'
    }).then(function () {
      return app.activeIncidentId;
    });
  }

  function sendIncidentEvent(eventPayload) {
    if (!root.ResQSync || !app.activeIncidentId) return Promise.resolve(null);
    return root.ResQSync.sendEvent(app.activeIncidentId, eventPayload).then(function (resp) {
      if (resp && resp.state) applyState(resp.state);
      else if (app.syncClient) app.syncClient.refresh();
      return resp;
    });
  }

  // ── Vetted First-Aid Cards Rendering & Checklist ────────────────────────────────────────────
  function selectActiveCard(cardId, options) {
    var cards = (root.ResQCore && root.ResQCore.FIRST_AID_CARDS) || {};
    if (!cards[cardId]) return;
    app.activeCardId = cardId;
    var card = cards[cardId];

    if (app.woundOverlay && card.timerSeconds) {
      app.woundOverlay.setTimerDuration(card.timerSeconds);
    }
    if (els.cardTabDot) els.cardTabDot.classList.remove('hidden');

    renderCardViews();

    if (options && options.speak) {
      speakCardAloud(cardId);
    }
  }

  function renderCardViews() {
    var cards = (root.ResQCore && root.ResQCore.FIRST_AID_CARDS) || {};
    var card = cards[app.activeCardId] || cards.bleeding_pressure;
    if (!card) return;

    // Inline card box on Stage tab (visible once an incident is active or user tapped a stage button)
    if (els.inlineCardBox) {
      if (app.activeIncidentId || app.woundOverlay && app.woundOverlay.getState().locked) {
        els.inlineCardBox.classList.remove('hidden');
      }
      if (els.inlineCardBadge) els.inlineCardBadge.textContent = card.badge || 'VETTED CARD';
      if (els.inlineCardTitle) els.inlineCardTitle.textContent = card.title;
      if (els.inlineCardPrompt) els.inlineCardPrompt.textContent = card.spokenPrompt;
    }

    // Highlight active card pill in picker
    if (els.cardPicker) {
      var pills = els.cardPicker.querySelectorAll('.card-pill');
      for (var p = 0; p < pills.length; p++) {
        pills[p].classList.toggle('active', pills[p].getAttribute('data-card-id') === card.id);
      }
    }

    if (els.cardBadge) els.cardBadge.textContent = card.badge || 'VETTED FIRST-AID';
    if (els.cardTitle) els.cardTitle.textContent = card.title;
    if (els.cardWarning) els.cardWarning.textContent = card.warning || '';
    if (els.cardSource) els.cardSource.textContent = card.source || 'NHS / St John First-Aid Reference (Demo)';

    if (els.cardStepsList) {
      els.cardStepsList.innerHTML = '';
      var steps = Array.isArray(card.steps) ? card.steps : [];
      for (var i = 0; i < steps.length; i++) {
        (function (stepText) {
          var isDone = Boolean(app.completedSteps[stepText]);
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'step-item' + (isDone ? ' done' : '');
          btn.setAttribute('aria-pressed', isDone ? 'true' : 'false');

          var box = document.createElement('span');
          box.className = 'step-check';
          box.textContent = isDone ? '✓' : '';

          var label = document.createElement('span');
          label.textContent = stepText;

          btn.appendChild(box);
          btn.appendChild(label);
          btn.addEventListener('click', function () {
            app.completedSteps[stepText] = !app.completedSteps[stepText];
            renderCardViews();
            if (app.completedSteps[stepText] && app.activeIncidentId) {
              sendIncidentEvent({
                action: 'step_taken',
                step: stepText,
                actor: 'Reporter'
              }).catch(function () {});
              showToast('Step synced to Command & Responder');
            }
          });
          els.cardStepsList.appendChild(btn);
        })(steps[i]);
      }
    }
    updateReadAloudButtons();
  }

  // ── 4 Primary Stage Demo Actions (Mirror Every Gemini Live Tool Call) ───────────────────────
  function runStageReportCut() {
    vibrateDevice(140);
    if (app.woundOverlay) {
      app.woundOverlay.lockAuto(600);
    }
    selectActiveCard('bleeding_pressure', { speak: true });
    return createLiveIncident({
      title: 'Severe Palm Laceration — KLH Engineering Block',
      type: 'bleeding',
      severity: 'high',
      bleedingState: 'flowing',
      peopleAffected: 1,
      locationName: KLH_DEFAULT.locationName,
      lat: KLH_DEFAULT.lat,
      lng: KLH_DEFAULT.lng,
      activeCardId: 'bleeding_pressure',
      observation: 'Simulated red palm laceration reported live at KLH Engineering Block; direct pressure guidance started.',
      reporterSource: 'reporter'
    }).then(function () {
      showToast('Incident ' + (app.activeIncidentId || '') + ' live on Command Board');
    }).catch(function (err) {
      showToast('Could not reach server: ' + (err && err.message ? err.message : 'offline'));
    });
  }

  function runStageSoaking() {
    vibrateDevice(280);
    selectActiveCard('bleeding_soaking', { speak: true });
    return ensureActiveHandCutIncident().then(function () {
      return sendIncidentEvent({
        action: 'set_bleeding',
        state: 'soaking',
        note: 'Blood soaking through first cloth — add second pad immediately.',
        actor: 'Reporter'
      }).then(function () {
        return sendIncidentEvent({
          action: 'escalate',
          reason: 'Blood soaking through first cloth after direct pressure',
          severity: 'critical',
          actor: 'Reporter'
        });
      }).then(function () {
        return sendIncidentEvent({
          action: 'show_card',
          cardId: 'bleeding_soaking',
          reason: 'Blood soaking through — Add Second Pad',
          actor: 'Reporter'
        });
      });
    }).then(function () {
      showToast('ESCALATED TO CRITICAL — Command & Responder alerted!');
    }).catch(function (err) {
      showToast('Escalation sync failed: ' + (err && err.message ? err.message : 'offline'));
    });
  }

  function runStageSlowing() {
    vibrateDevice(100);
    selectActiveCard('bleeding_slowing', { speak: true });
    return ensureActiveHandCutIncident().then(function () {
      return sendIncidentEvent({
        action: 'set_bleeding',
        state: 'slowing',
        note: 'Bleeding slowing under steady direct pressure.',
        actor: 'Reporter'
      }).then(function () {
        return sendIncidentEvent({
          action: 'show_card',
          cardId: 'bleeding_slowing',
          reason: 'Bleeding slowing — maintain pressure & monitor',
          actor: 'Reporter'
        });
      });
    }).then(function () {
      showToast('Updated: Bleeding slowing (monitoring)');
    }).catch(function (err) {
      showToast('Sync failed: ' + (err && err.message ? err.message : 'offline'));
    });
  }

  function runStageEmbedded() {
    vibrateDevice(160);
    selectActiveCard('bleeding_embedded', { speak: true });
    return ensureActiveHandCutIncident().then(function () {
      return sendIncidentEvent({
        action: 'add_observation',
        text: 'Possible embedded object reported in cut — switched to Press Around Edges guidance.',
        source: 'reporter',
        confidence: 'reported',
        actor: 'Reporter'
      }).then(function () {
        return sendIncidentEvent({
          action: 'show_card',
          cardId: 'bleeding_embedded',
          reason: 'Possible embedded object in wound',
          actor: 'Reporter'
        });
      });
    }).then(function () {
      showToast('Vetted card: Embedded Object — Do Not Pull Out');
    }).catch(function (err) {
      showToast('Sync failed: ' + (err && err.message ? err.message : 'offline'));
    });
  }

  // ── Gemini Live Tool Call Dispatcher ────────────────────────────────────────────────────────
  function handleGeminiToolCall(name, args) {
    var a = args || {};
    if (name === 'set_incident') {
      var bleState = a.bleedingState || (a.type === 'bleeding' ? 'flowing' : 'none');
      var cardId = bleState === 'soaking' ? 'bleeding_soaking' :
        bleState === 'flowing' ? 'bleeding_pressure' :
          bleState === 'slowing' ? 'bleeding_slowing' : null;

      if (!app.activeIncidentId || !getActiveIncident()) {
        if (cardId) selectActiveCard(cardId, { speak: false });
        if (bleState === 'flowing' || bleState === 'soaking') {
          if (app.woundOverlay && !app.woundOverlay.getState().locked) {
            app.woundOverlay.lockAuto(600);
          }
        }
        return createLiveIncident({
          title: a.title || 'Live Voice Intake Incident — KLH Hyderabad',
          type: a.type || 'bleeding',
          severity: a.severity || 'high',
          bleedingState: bleState,
          peopleAffected: a.peopleAffected || 1,
          locationName: a.locationName || KLH_DEFAULT.locationName,
          lat: KLH_DEFAULT.lat,
          lng: KLH_DEFAULT.lng,
          activeCardId: cardId,
          observation: a.summary || '',
          reporterSource: 'gemini',
          actor: 'Gemini Intake'
        }).then(function () {
          showToast('Gemini Live created ' + (app.activeIncidentId || 'incident'));
          return { ok: true, incidentId: app.activeIncidentId };
        });
      }

      return sendIncidentEvent({
        action: 'set_incident',
        title: a.title,
        type: a.type,
        severity: a.severity,
        bleedingState: a.bleedingState,
        peopleAffected: a.peopleAffected,
        locationName: a.locationName,
        summary: a.summary,
        source: 'gemini_audio',
        actor: 'Gemini Intake'
      }).then(function () {
        return { ok: true, incidentId: app.activeIncidentId };
      });
    }

    if (name === 'add_observation') {
      return ensureActiveHandCutIncident().then(function () {
        return sendIncidentEvent({
          action: 'add_observation',
          text: a.text || 'Live observation logged',
          source: a.source || 'gemini_vision',
          confidence: a.confidence || 'observed',
          actor: 'Gemini Intake'
        });
      }).then(function () {
        return { ok: true, incidentId: app.activeIncidentId };
      });
    }

    if (name === 'set_bleeding') {
      var st = a.state || 'flowing';
      return ensureActiveHandCutIncident().then(function () {
        return sendIncidentEvent({
          action: 'set_bleeding',
          state: st,
          note: a.note || '',
          source: 'gemini_audio',
          actor: 'Gemini Intake'
        });
      }).then(function () {
        if (st === 'soaking') {
          vibrateDevice(250);
          selectActiveCard('bleeding_soaking', { speak: false });
        } else if (st === 'slowing') {
          selectActiveCard('bleeding_slowing', { speak: false });
        } else if (st === 'flowing') {
          selectActiveCard('bleeding_pressure', { speak: false });
        }
        return { ok: true, incidentId: app.activeIncidentId, bleedingState: st };
      });
    }

    if (name === 'escalate') {
      vibrateDevice(280);
      return ensureActiveHandCutIncident().then(function () {
        return sendIncidentEvent({
          action: 'escalate',
          reason: a.reason || 'Live scene escalation via Gemini Live',
          severity: a.severity || 'critical',
          source: 'gemini_audio',
          actor: 'Gemini Intake'
        });
      }).then(function () {
        showToast('Gemini Live ESCALATED to CRITICAL!');
        return { ok: true, incidentId: app.activeIncidentId, escalated: true };
      });
    }

    if (name === 'show_card') {
      var cid = a.cardId || 'bleeding_pressure';
      selectActiveCard(cid, { speak: true });
      return ensureActiveHandCutIncident().then(function () {
        return sendIncidentEvent({
          action: 'show_card',
          cardId: cid,
          reason: a.reason || '',
          actor: 'Gemini Intake'
        });
      }).then(function () {
        return { ok: true, incidentId: app.activeIncidentId, cardId: cid };
      });
    }

    return Promise.resolve({ ok: false, error: 'Unknown tool: ' + name });
  }

  function handleVoiceFallbackPhrase(phrase, action) {
    showToast('Voice trigger: "' + phrase + '"');
    if (action === 'report_cut') runStageReportCut();
    else if (action === 'soaking') runStageSoaking();
    else if (action === 'slowing') runStageSlowing();
    else if (action === 'embedded') runStageEmbedded();
    else if (action === 'shock') {
      selectActiveCard('shock_care', { speak: true });
      if (app.activeIncidentId) {
        sendIncidentEvent({ action: 'show_card', cardId: 'shock_care', reason: 'Signs of shock reported', actor: 'Reporter' }).catch(function () {});
      }
    }
  }

  function renderAiState(info) {
    app.aiState = info;
    if (els.aiModePill) {
      els.aiModePill.textContent = info.statusText || 'VOICE + CAM READY';
      els.aiModePill.className = 'vf-pill ' + (
        info.mode === 'live' ? 'vf-pill-live' :
          info.mode === 'connecting' ? 'vf-pill-connecting' :
            info.mode === 'rehearsal' ? 'vf-pill-rehearsal' : 'vf-pill-idle'
      );
    }

    if (els.startLiveBtn && els.startLiveLabel) {
      var active = info.mode === 'live' || info.mode === 'connecting' || info.mode === 'rehearsal';
      els.startLiveBtn.classList.toggle('active', info.mode === 'live' || info.mode === 'connecting');
      els.startLiveBtn.classList.toggle('rehearsal', info.mode === 'rehearsal');
      if (info.mode === 'live') {
        els.startLiveLabel.textContent = info.micPaused ? 'Live AI (Card Reading...)' : (info.aiSpeaking ? 'Gemini Speaking — Stop' : 'Live AI Active — Stop');
      } else if (info.mode === 'connecting') {
        els.startLiveLabel.textContent = 'Connecting Gemini Live...';
      } else if (info.mode === 'rehearsal') {
        els.startLiveLabel.textContent = 'Edge AI Active — Stop';
      } else {
        els.startLiveLabel.textContent = 'Start Live Voice + Cam';
      }
      if (els.edgeSpeakBtn) {
        // Gemini Live already listens; a clip would drop the live session.
        els.edgeSpeakBtn.disabled = info.mode === 'live' || info.mode === 'connecting';
        els.edgeSpeakBtn.classList.toggle('recording', Boolean(info.edgeRecording));
        els.edgeSpeakBtn.classList.toggle('busy', Boolean(info.edgeBusy));
        els.edgeSpeakBtn.textContent = info.edgeRecording ? 'Stop & Send' : (info.edgeBusy ? 'Analyzing...' : 'Speak (Edge AI)');
      }
      if (els.muteMicBtn) {
        els.muteMicBtn.classList.toggle('hidden', !active);
        els.muteMicBtn.classList.toggle('muted', Boolean(info.micMuted));
        els.muteMicBtn.setAttribute('aria-pressed', info.micMuted ? 'true' : 'false');
        els.muteMicBtn.textContent = info.micMuted ? 'Unmute Mic' : 'Mute Mic';
      }
    }

    if (els.liveCaption) {
      var caption = info.transcript || (info.mode === 'rehearsal' ? info.detail : '');
      if (caption) {
        els.liveCaption.textContent = caption;
        els.liveCaption.classList.remove('hidden');
      } else {
        els.liveCaption.classList.add('hidden');
      }
    }
  }

  // ── Tabs & UI Event Wiring ──────────────────────────────────────────────────────────────────
  function switchTab(tabName) {
    var tabs = [
      { name: 'stage', btn: els.tabStage, panel: els.panelStage },
      { name: 'card', btn: els.tabCard, panel: els.panelCard },
      { name: 'judge', btn: els.tabJudge, panel: els.panelJudge }
    ];
    for (var i = 0; i < tabs.length; i++) {
      var isSel = tabs[i].name === tabName;
      if (tabs[i].btn) {
        tabs[i].btn.classList.toggle('active', isSel);
        tabs[i].btn.setAttribute('aria-selected', isSel ? 'true' : 'false');
      }
      if (tabs[i].panel) {
        tabs[i].panel.classList.toggle('hidden', !isSel);
      }
    }
  }

  function wireEvents() {
    // Conditional Server URL gear icon (APK or ?apk=1)
    var showGear = hasNativeBridge() || getQueryParam('apk') === '1';
    if (els.serverGearBtn) {
      els.serverGearBtn.classList.toggle('hidden', !showGear);
      els.serverGearBtn.addEventListener('click', function () {
        if (els.serverUrlInput) {
          els.serverUrlInput.value = (root.ResQSync && root.ResQSync.getBaseUrl()) || root.location.origin || '';
        }
        if (els.serverModal) els.serverModal.classList.remove('hidden');
      });
    }

    if (els.serverCancelBtn) {
      els.serverCancelBtn.addEventListener('click', function () {
        if (els.serverModal) els.serverModal.classList.add('hidden');
      });
    }

    if (els.serverSaveBtn) {
      els.serverSaveBtn.addEventListener('click', function () {
        var raw = els.serverUrlInput ? String(els.serverUrlInput.value || '').trim() : '';
        if (!raw || !/^https?:\/\//i.test(raw)) {
          showToast('Enter a valid http:// or https:// URL');
          return;
        }
        var clean = raw.replace(/\/+$/, '');
        try { root.localStorage.setItem(STORAGE_SERVER_KEY, clean); } catch (_) {}
        if (hasNativeBridge() && typeof root.ResQNative.setServerUrl === 'function') {
          try { root.ResQNative.setServerUrl(clean); } catch (_) {}
        }
        root.RESQLINK_API_BASE = clean;
        if (els.serverModal) els.serverModal.classList.add('hidden');
        showToast('Server URL saved — reconnecting...');
        if (app.syncClient) app.syncClient.close();
        connectSync();
      });
    }

    if (els.call112Btn) {
      els.call112Btn.addEventListener('click', triggerCall112);
    }

    if (els.flipCamBtn) {
      els.flipCamBtn.addEventListener('click', function () {
        var nextFacing = app.facingMode === 'user' ? 'environment' : 'user';
        startCameraPreview(nextFacing).then(function (ok) {
          if (ok) showToast(nextFacing === 'user' ? 'Front camera active' : 'Rear camera active');
        });
      });
    }

    if (els.useDemoCamBtn) {
      els.useDemoCamBtn.addEventListener('click', function () {
        if (app.useDemoHand) {
          startCameraPreview(app.facingMode);
        } else {
          stopCameraStream();
          setDemoHandMode(true, 'Switched to Demo Hand canvas');
        }
      });
    }

    if (els.demoCoverBtn) {
      els.demoCoverBtn.addEventListener('click', function () {
        app.demoHandCover = !app.demoHandCover;
        els.demoCoverBtn.classList.toggle('active', app.demoHandCover);
        els.demoCoverBtn.textContent = app.demoHandCover ? 'Lift Pad' : 'Sim Cover Cut';
      });
    }

    // Ring timer controls
    if (els.ringPauseBtn) {
      els.ringPauseBtn.addEventListener('click', function () {
        if (!app.woundOverlay) return;
        var running = app.woundOverlay.togglePause();
        els.ringPauseBtn.textContent = running ? 'Pause' : 'Resume';
      });
    }
    if (els.ringResetBtn) {
      els.ringResetBtn.addEventListener('click', function () {
        if (!app.woundOverlay) return;
        app.woundOverlay.resetTimer(600);
        if (els.ringPauseBtn) els.ringPauseBtn.textContent = 'Pause';
      });
    }
    if (els.ringClearBtn) {
      els.ringClearBtn.addEventListener('click', function () {
        if (app.woundOverlay) app.woundOverlay.unlock();
      });
    }

    // Start / Stop Live Voice + Cam
    if (els.startLiveBtn) {
      els.startLiveBtn.addEventListener('click', function () {
        if (!app.geminiLive) return;
        if (app.geminiLive.isActive()) {
          app.geminiLive.stop();
          return;
        }
        var forceRehearsal = Boolean(app.latestState && app.latestState.rehearsalMode);
        app.geminiLive.start({ forceRehearsal: forceRehearsal });
      });
    }

    if (els.edgeSpeakBtn) {
      els.edgeSpeakBtn.addEventListener('click', function () {
        if (!app.geminiLive || typeof app.geminiLive.toggleEdgeVoiceClip !== 'function') return;
        vibrateDevice(60);
        app.geminiLive.toggleEdgeVoiceClip();
      });
    }

    if (els.muteMicBtn) {
      els.muteMicBtn.addEventListener('click', function () {
        if (!app.geminiLive) return;
        app.geminiLive.setMicMuted(!app.geminiLive.isMicMuted());
      });
    }

    // Tabs
    var tabButtons = [els.tabStage, els.tabCard, els.tabJudge];
    for (var t = 0; t < tabButtons.length; t++) {
      if (!tabButtons[t]) continue;
      tabButtons[t].addEventListener('click', function () {
        switchTab(this.getAttribute('data-tab'));
      });
    }

    // 4 Stage Demo Buttons
    if (els.btnStageCut) els.btnStageCut.addEventListener('click', runStageReportCut);
    if (els.btnStageSoaking) els.btnStageSoaking.addEventListener('click', runStageSoaking);
    if (els.btnStageSlowing) els.btnStageSlowing.addEventListener('click', runStageSlowing);
    if (els.btnStageEmbedded) els.btnStageEmbedded.addEventListener('click', runStageEmbedded);

    // Inline card actions & full card picker
    if (els.inlineReadBtn) els.inlineReadBtn.addEventListener('click', function () { speakCardAloud(app.activeCardId); });
    if (els.cardReadBtn) els.cardReadBtn.addEventListener('click', function () { speakCardAloud(app.activeCardId); });
    if (els.inlineOpenCardBtn) els.inlineOpenCardBtn.addEventListener('click', function () { switchTab('card'); });

    if (els.cardPicker) {
      els.cardPicker.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('.card-pill') : null;
        if (!btn) return;
        var cid = btn.getAttribute('data-card-id');
        if (cid) selectActiveCard(cid, { speak: false });
      });
    }

    // Quick reply to Command Board
    if (els.quickReplyForm) {
      els.quickReplyForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var text = els.quickReplyInput ? String(els.quickReplyInput.value || '').trim() : '';
        if (!text || !app.activeIncidentId || !root.ResQSync) return;
        els.quickReplyInput.value = '';
        root.ResQSync.sendMessage({
          incidentId: app.activeIncidentId,
          from: 'Reporter',
          sender: 'Reporter',
          role: 'reporter',
          text: text
        }).then(function () {
          showToast('Reply sent to Command');
        }).catch(function () {
          showToast('Message send failed');
        });
      });
    }

    // Judge Quick Report choices & submit
    if (els.judgeTypeGroup) {
      els.judgeTypeGroup.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('.choice-chip') : null;
        if (!btn) return;
        var chips = els.judgeTypeGroup.querySelectorAll('.choice-chip');
        for (var i = 0; i < chips.length; i++) chips[i].classList.remove('active');
        btn.classList.add('active');
        app.judgeType = btn.getAttribute('data-type') || 'medical';
      });
    }

    if (els.judgeLocGroup) {
      els.judgeLocGroup.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('.choice-chip') : null;
        if (!btn) return;
        var chips = els.judgeLocGroup.querySelectorAll('.choice-chip');
        for (var i = 0; i < chips.length; i++) chips[i].classList.remove('active');
        btn.classList.add('active');
        app.judgeLocation = {
          name: btn.getAttribute('data-loc') || 'KLH Main Block',
          lat: Number(btn.getAttribute('data-lat')) || KLH_DEFAULT.lat,
          lng: Number(btn.getAttribute('data-lng')) || KLH_DEFAULT.lng
        };
        if (els.judgeGpsStatus) els.judgeGpsStatus.classList.add('hidden');
      });
    }

    if (els.judgeGpsBtn) {
      els.judgeGpsBtn.addEventListener('click', function () {
        if (!navigator.geolocation) {
          showToast('GPS not supported in this browser — using KLH preset.');
          return;
        }
        if (els.judgeGpsStatus) {
          els.judgeGpsStatus.textContent = 'Locating GPS...';
          els.judgeGpsStatus.classList.remove('hidden');
        }
        navigator.geolocation.getCurrentPosition(
          function (pos) {
            var lat = Number(pos.coords.latitude.toFixed(5));
            var lng = Number(pos.coords.longitude.toFixed(5));
            app.judgeLocation = {
              name: 'Live GPS (' + lat + ', ' + lng + ')',
              lat: lat,
              lng: lng
            };
            if (els.judgeGpsStatus) {
              els.judgeGpsStatus.textContent = 'GPS locked: ' + lat + ', ' + lng;
            }
          },
          function () {
            if (els.judgeGpsStatus) {
              els.judgeGpsStatus.textContent = 'GPS denied — keeping KLH preset (' + app.judgeLocation.name + ')';
            }
          },
          { enableHighAccuracy: true, timeout: 6000, maximumAge: 15000 }
        );
      });
    }

    if (els.judgeReportForm) {
      els.judgeReportForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (!root.ResQSync) return;
        var note = els.judgeNoteInput ? String(els.judgeNoteInput.value || '').trim() : '';
        var typeMap = {
          medical: { title: 'Medical Assist', severity: 'high', bleedingState: 'none', cardId: null },
          bleeding: { title: 'Bleeding Injury', severity: 'high', bleedingState: 'flowing', cardId: 'bleeding_pressure' },
          flood: { title: 'Waterlogging / Flood Alert', severity: 'high', bleedingState: 'none', cardId: null },
          supplies: { title: 'Emergency Supplies Needed', severity: 'medium', bleedingState: 'none', cardId: null }
        };
        var cfg = typeMap[app.judgeType] || typeMap.medical;
        var headline = note ? (cfg.title + ' — ' + note.slice(0, 56)) : (cfg.title + ' — ' + app.judgeLocation.name);

        if (els.judgeSubmitBtn) els.judgeSubmitBtn.disabled = true;
        createLiveIncident({
          title: headline,
          type: app.judgeType,
          severity: cfg.severity,
          bleedingState: cfg.bleedingState,
          peopleAffected: 1,
          locationName: app.judgeLocation.name,
          lat: app.judgeLocation.lat,
          lng: app.judgeLocation.lng,
          activeCardId: cfg.cardId,
          observation: note || ('Live Judge report from ' + app.judgeLocation.name),
          reporterSource: 'judge_qr',
          actor: 'Judge QR'
        }).then(function () {
          vibrateDevice(140);
          if (els.judgeNoteInput) els.judgeNoteInput.value = '';
          if (els.judgeFeedback) {
            els.judgeFeedback.textContent = 'Live pin ' + (app.activeIncidentId || '') + ' sent to projector Command Board!';
            els.judgeFeedback.classList.remove('hidden');
          }
          if (cfg.cardId) selectActiveCard(cfg.cardId, { speak: false });
          showToast('Live pin sent to Command Board!');
        }).catch(function (err) {
          showToast('Send failed: ' + (err && err.message ? err.message : 'offline'));
        }).then(function () {
          if (els.judgeSubmitBtn) els.judgeSubmitBtn.disabled = false;
        });
      });
    }
  }

  function connectSync() {
    if (!root.ResQSync) return;
    app.syncClient = root.ResQSync.createClient({
      role: 'reporter',
      onState: applyState,
      onAlert: function (alertMsg) {
        var alertText = alertMsg && (alertMsg.text || alertMsg.message || alertMsg.title);
        if (alertText && (!app.activeIncidentId || !alertMsg.incidentId || alertMsg.incidentId === app.activeIncidentId)) {
          showToast(alertText, 3200);
        }
      },
      onStatus: function (mode) {
        if (!els.connStatus || !els.connLabel) return;
        els.connStatus.className = 'conn-pill ' + mode;
        els.connLabel.textContent = mode === 'live' ? 'LIVE' : (mode === 'polling' ? 'POLL' : 'SYNC');
      }
    });
  }

  // Every report uses the phone's real GPS once it locks. Far from Hyderabad, the KLH preset stays.
  function startLiveLocation() {
    if (!navigator.geolocation) return;
    var home = { lat: KLH_DEFAULT.lat, lng: KLH_DEFAULT.lng };
    var announced = false;
    navigator.geolocation.watchPosition(function (pos) {
      var lat = Number(pos.coords.latitude.toFixed(6));
      var lng = Number(pos.coords.longitude.toFixed(6));
      var near = Math.abs(lat - home.lat) < 0.7 && Math.abs(lng - home.lng) < 0.7;
      if (near) {
        KLH_DEFAULT.lat = lat;
        KLH_DEFAULT.lng = lng;
        KLH_DEFAULT.locationName = 'Live GPS ' + lat.toFixed(5) + ', ' + lng.toFixed(5);
      }
      if (!announced) {
        announced = true;
        showToast(near ? 'Live GPS locked' : 'Phone is outside Hyderabad: using KLH location');
      }
    }, function () {
      if (!announced) {
        announced = true;
        showToast('GPS unavailable: using KLH location');
      }
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  }

  function init() {
    wireEvents();
    startLiveLocation();
    renderCardViews();

    // If URL opens directly with ?tab=judge (e.g. Judge QR code), open Judge Quick Report immediately!
    var initialTab = getQueryParam('tab');
    if (initialTab === 'judge' || initialTab === 'card') {
      switchTab(initialTab);
    }

    // Initialize On-Device Wound Tracking Ring Overlay
    if (root.ResQWoundOverlay && els.woundOverlayCanvas) {
      app.woundOverlay = root.ResQWoundOverlay.create({
        videoEl: els.cameraVideo,
        fallbackCanvasEl: els.demoHandCanvas,
        overlayCanvasEl: els.woundOverlayCanvas,
        isMirrored: function () { return !app.useDemoHand && app.facingMode === 'user'; },
        useFallback: function () { return app.useDemoHand; },
        onLockChange: function (ringState) {
          if (els.ringControls) {
            els.ringControls.classList.toggle('hidden', !ringState.locked);
          }
          if (els.ringPauseBtn) {
            els.ringPauseBtn.textContent = ringState.timerRunning ? 'Pause' : 'Resume';
          }
          if (ringState.locked) {
            renderCardViews();
          }
        },
        onOcclusionChange: function (ringState) {
          if (ringState.occluded) {
            showToast('Pressure held — ring anchored on cut', 1800);
          }
        }
      });
    }

    // Initialize Gemini Live + Cloudflare Edge AI Multimodal Client
    if (root.ResQGeminiLive) {
      app.geminiLive = root.ResQGeminiLive.create({
        siteName: (root.ResQCore && root.ResQCore.SITE_META && root.ResQCore.SITE_META.shortName) || 'KLH Hyderabad',
        getFrameDataUrl: captureSceneFrameDataUrl,
        getActiveIncidentSummary: function () {
          var inc = getActiveIncident();
          return inc ? { id: inc.id, title: inc.title, severity: inc.severity, bleedingState: inc.bleedingState } : null;
        },
        onStateChange: renderAiState,
        onToolCall: handleGeminiToolCall,
        onVoiceFallbackPhrase: handleVoiceFallbackPhrase,
        onEdgeReply: function (replyText) {
          if (!replyText || app.isSpeakingCard) return;
          if (hasNativeBridge() && typeof root.ResQNative.speak === 'function') {
            try { root.ResQNative.speak(replyText); return; } catch (_) {}
          }
          if (root.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined') {
            try {
              var u = new SpeechSynthesisUtterance(replyText);
              u.lang = 'en-IN';
              root.speechSynthesis.speak(u);
            } catch (_) {}
          }
        }
      });
    }

    connectSync();
    startCameraPreview('user');
    startFrameUploadLoop();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : this);
