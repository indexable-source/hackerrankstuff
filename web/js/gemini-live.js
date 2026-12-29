// ResQLink Gemini Live Multimodal Client + Rehearsal / Speech-Recognition Fallback (Android 13 & Web).
// Connects directly to Gemini Live WebSocket using ephemeral tokens from POST /api/gemini/token
// (ZERO API key in browser), streams 16kHz PCM mic audio + 1fps 320x240 JPEG frames, plays back
// 24kHz PCM audio replies, handles toolCall.functionCalls, and enforces One Voice at a Time.
(function (root) {
  'use strict';

  var INPUT_SAMPLE_RATE = 16000;
  var DEFAULT_OUTPUT_SAMPLE_RATE = 24000;
  var FRAME_INTERVAL_MS = 1000;

  function arrayBufferToBase64(buffer) {
    var bytes = new Uint8Array(buffer);
    var chunkSize = 0x8000;
    var parts = [];
    for (var i = 0; i < bytes.length; i += chunkSize) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }
    return btoa(parts.join(''));
  }

  function base64ToUint8Array(b64) {
    var bin = atob(b64);
    var len = bin.length;
    var out = new Uint8Array(len);
    for (var i = 0; i < len; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function downsampleFloat32ToInt16(float32, inputRate, targetRate) {
    if (!float32 || !float32.length) return new Int16Array(0);
    if (inputRate === targetRate) {
      var direct = new Int16Array(float32.length);
      for (var d = 0; d < float32.length; d++) {
        var sd = Math.max(-1, Math.min(1, float32[d]));
        direct[d] = sd < 0 ? sd * 0x8000 : sd * 0x7fff;
      }
      return direct;
    }
    var ratio = inputRate / targetRate;
    var outLen = Math.max(1, Math.floor(float32.length / ratio));
    var out = new Int16Array(outLen);
    var offsetResult = 0;
    var offsetBuffer = 0;
    while (offsetResult < outLen) {
      var nextOffsetBuffer = Math.min(float32.length, Math.round((offsetResult + 1) * ratio));
      var acc = 0;
      var count = 0;
      for (var i = offsetBuffer; i < nextOffsetBuffer; i++) {
        acc += float32[i];
        count++;
      }
      var sample = count > 0 ? (acc / count) : 0;
      sample = Math.max(-1, Math.min(1, sample));
      out[offsetResult] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
    return out;
  }

  function parseSampleRate(mimeType) {
    if (!mimeType) return DEFAULT_OUTPUT_SAMPLE_RATE;
    var m = /rate=(\d+)/i.exec(String(mimeType));
    if (m && m[1]) {
      var n = parseInt(m[1], 10);
      if (n >= 8000 && n <= 48000) return n;
    }
    return DEFAULT_OUTPUT_SAMPLE_RATE;
  }

  function create(options) {
    var opts = options || {};
    var siteName = opts.siteName || 'KLH Hyderabad';
    var getFrameDataUrl = typeof opts.getFrameDataUrl === 'function' ? opts.getFrameDataUrl : function () { return null; };
    var getActiveIncidentSummary = typeof opts.getActiveIncidentSummary === 'function' ? opts.getActiveIncidentSummary : function () { return null; };
    var onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : function () {};
    var onToolCall = typeof opts.onToolCall === 'function' ? opts.onToolCall : function () { return Promise.resolve({ ok: true }); };
    var onVoiceFallbackPhrase = typeof opts.onVoiceFallbackPhrase === 'function' ? opts.onVoiceFallbackPhrase : function () {};
    var onEdgeReply = typeof opts.onEdgeReply === 'function' ? opts.onEdgeReply : function () {};

    var mode = 'idle'; // 'idle' | 'connecting' | 'live' | 'rehearsal'
    var statusText = 'VOICE + CAM STANDBY';
    var detail = '';
    var transcript = '';
    var micMuted = false;
    var micPaused = false; // One Voice at a Time pause during card TTS
    var aiSpeaking = false;
    var setupReady = false;
    var stopRequested = false;
    var edgeRecording = false;
    var edgeBusy = false;
    var edgeRecorder = null;
    var edgeRecStream = null;
    var edgeRecTimer = null;
    var lastEdgeTranscriptAt = 0;

    var ws = null;
    var micStream = null;
    var captureCtx = null;
    var captureSource = null;
    var captureNode = null;
    var captureGain = null;
    var workletUrl = null;
    var frameTimer = null;
    var setupFallbackTimer = null;

    // 24kHz PCM playback queue
    var playCtx = null;
    var nextPlayTime = 0;
    var activeSources = [];
    var speakingResetTimer = null;

    // Local Web Speech Recognition (zero-quota voice fallback in Rehearsal mode)
    var speechRec = null;
    var speechActive = false;
    var lastPhraseTrigger = { action: '', at: 0 };

    function emitState() {
      try {
        onStateChange({
          mode: mode,
          statusText: statusText,
          detail: detail,
          transcript: transcript,
          micMuted: micMuted,
          micPaused: micPaused,
          aiSpeaking: aiSpeaking,
          edgeRecording: edgeRecording,
          edgeBusy: edgeBusy
        });
      } catch (_) {}
    }

    function setState(nextMode, nextStatus, nextDetail) {
      mode = nextMode;
      statusText = nextStatus || statusText;
      if (typeof nextDetail === 'string') detail = nextDetail;
      emitState();
    }

    function stopPlayback() {
      for (var i = 0; i < activeSources.length; i++) {
        try { activeSources[i].stop(); } catch (_) {}
      }
      activeSources = [];
      if (playCtx) {
        nextPlayTime = playCtx.currentTime;
      }
      if (speakingResetTimer) {
        clearTimeout(speakingResetTimer);
        speakingResetTimer = null;
      }
      if (aiSpeaking) {
        aiSpeaking = false;
        emitState();
      }
    }

    function ensurePlayContext() {
      var AudioCtx = root.AudioContext || root.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!playCtx || playCtx.state === 'closed') {
        try {
          playCtx = new AudioCtx({ sampleRate: DEFAULT_OUTPUT_SAMPLE_RATE });
        } catch (_) {
          playCtx = new AudioCtx();
        }
        nextPlayTime = playCtx.currentTime;
      }
      if (playCtx.state === 'suspended') {
        try { playCtx.resume(); } catch (_) {}
      }
      return playCtx;
    }

    function enqueuePcmAudio(base64Data, mimeType) {
      if (micPaused) return; // One Voice at a Time: don't talk over vetted first-aid card speech
      var ctx = ensurePlayContext();
      if (!ctx) return;

      var bytes;
      try {
        bytes = base64ToUint8Array(base64Data);
      } catch (_) {
        return;
      }
      var sampleCount = Math.floor(bytes.byteLength / 2);
      if (sampleCount <= 0) return;

      var sampleRate = parseSampleRate(mimeType);
      var view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
      var audioBuffer = ctx.createBuffer(1, sampleCount, sampleRate);
      var channel = audioBuffer.getChannelData(0);
      for (var i = 0; i < sampleCount; i++) {
        channel[i] = view.getInt16(i * 2, true) / 32768;
      }

      var src = ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(ctx.destination);

      var now = ctx.currentTime;
      if (nextPlayTime < now + 0.03) {
        nextPlayTime = now + 0.04;
      }
      src.start(nextPlayTime);
      nextPlayTime += audioBuffer.duration;
      activeSources.push(src);

      src.onended = function () {
        var idx = activeSources.indexOf(src);
        if (idx !== -1) activeSources.splice(idx, 1);
      };

      if (!aiSpeaking) {
        aiSpeaking = true;
        emitState();
      }
      if (speakingResetTimer) clearTimeout(speakingResetTimer);
      var remainingMs = Math.max(120, Math.round((nextPlayTime - ctx.currentTime) * 1000) + 180);
      speakingResetTimer = setTimeout(function () {
        aiSpeaking = false;
        emitState();
      }, remainingMs);
    }

    function sendJson(obj) {
      if (!ws || ws.readyState !== 1) return false;
      try {
        ws.send(JSON.stringify(obj));
        return true;
      } catch (_) {
        return false;
      }
    }

    function sendAudioChunk(int16Arr) {
      if (!setupReady || micMuted || micPaused) return;
      if (!ws || ws.readyState !== 1) return;
      if (ws.bufferedAmount > 256 * 1024) return;
      if (!int16Arr || !int16Arr.length) return;
      var b64 = arrayBufferToBase64(int16Arr.buffer.slice(int16Arr.byteOffset, int16Arr.byteOffset + int16Arr.byteLength));
      sendJson({
        realtimeInput: {
          mediaChunks: [
            { mimeType: 'audio/pcm;rate=' + INPUT_SAMPLE_RATE, data: b64 }
          ]
        }
      });
    }

    function sendCameraFrame() {
      if (!setupReady || !ws || ws.readyState !== 1) return;
      if (ws.bufferedAmount > 256 * 1024) return;
      var dataUrl = null;
      try {
        dataUrl = getFrameDataUrl(320, 240, 0.52);
      } catch (_) {
        dataUrl = null;
      }
      if (!dataUrl || typeof dataUrl !== 'string') return;
      var comma = dataUrl.indexOf(',');
      var rawB64 = comma !== -1 ? dataUrl.slice(comma + 1) : dataUrl;
      if (!rawB64) return;
      sendJson({
        realtimeInput: {
          mediaChunks: [
            { mimeType: 'image/jpeg', data: rawB64 }
          ]
        }
      });
    }

    function stopMicCapture() {
      if (frameTimer) { clearInterval(frameTimer); frameTimer = null; }
      if (setupFallbackTimer) { clearTimeout(setupFallbackTimer); setupFallbackTimer = null; }
      if (captureNode) {
        try { captureNode.disconnect(); } catch (_) {}
        if (captureNode.port) {
          try { captureNode.port.onmessage = null; } catch (_) {}
        }
        captureNode.onaudioprocess = null;
        captureNode = null;
      }
      if (captureGain) {
        try { captureGain.disconnect(); } catch (_) {}
        captureGain = null;
      }
      if (captureSource) {
        try { captureSource.disconnect(); } catch (_) {}
        captureSource = null;
      }
      if (captureCtx) {
        try { captureCtx.close(); } catch (_) {}
        captureCtx = null;
      }
      if (workletUrl) {
        try { URL.revokeObjectURL(workletUrl); } catch (_) {}
        workletUrl = null;
      }
      if (micStream) {
        var tracks = micStream.getTracks();
        for (var i = 0; i < tracks.length; i++) {
          try { tracks[i].stop(); } catch (_) {}
        }
        micStream = null;
      }
    }

    function startMicCapture(stream) {
      micStream = stream;
      var AudioCtx = root.AudioContext || root.webkitAudioContext;
      if (!AudioCtx) return Promise.resolve();

      try {
        captureCtx = new AudioCtx({ sampleRate: INPUT_SAMPLE_RATE });
      } catch (_) {
        captureCtx = new AudioCtx();
      }
      if (captureCtx.state === 'suspended') {
        try { captureCtx.resume(); } catch (_) {}
      }

      captureSource = captureCtx.createMediaStreamSource(stream);
      // Silent zero-gain sink keeps processing active without routing raw mic back to speaker
      captureGain = captureCtx.createGain();
      captureGain.gain.value = 0;
      captureGain.connect(captureCtx.destination);

      var actualRate = captureCtx.sampleRate || 48000;

      function attachScriptProcessor() {
        var proc = captureCtx.createScriptProcessor(4096, 1, 1);
        proc.onaudioprocess = function (ev) {
          if (!setupReady || micMuted || micPaused) return;
          var input = ev.inputBuffer.getChannelData(0);
          var pcm16 = downsampleFloat32ToInt16(input, actualRate, INPUT_SAMPLE_RATE);
          sendAudioChunk(pcm16);
        };
        captureSource.connect(proc);
        proc.connect(captureGain);
        captureNode = proc;
      }

      if (captureCtx.audioWorklet && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
        var workletCode = [
          'class ResQMicProcessor extends AudioWorkletProcessor {',
          '  constructor() { super(); this._buf = []; }',
          '  process(inputs) {',
          '    var ch = inputs && inputs[0] && inputs[0][0];',
          '    if (!ch) return true;',
          '    for (var i = 0; i < ch.length; i++) this._buf.push(ch[i]);',
          '    if (this._buf.length >= 2048) {',
          '      var out = new Float32Array(this._buf);',
          '      this._buf = [];',
          '      this.port.postMessage(out, [out.buffer]);',
          '    }',
          '    return true;',
          '  }',
          '}',
          'registerProcessor("resq-mic-processor", ResQMicProcessor);'
        ].join('\n');
        try {
          var blob = new Blob([workletCode], { type: 'application/javascript' });
          workletUrl = URL.createObjectURL(blob);
          return captureCtx.audioWorklet.addModule(workletUrl).then(function () {
            if (!captureCtx || stopRequested) return;
            var node = new AudioWorkletNode(captureCtx, 'resq-mic-processor');
            node.port.onmessage = function (ev) {
              if (!setupReady || micMuted || micPaused) return;
              var floatData = ev.data;
              if (floatData && floatData.length) {
                var pcm16 = downsampleFloat32ToInt16(floatData, actualRate, INPUT_SAMPLE_RATE);
                sendAudioChunk(pcm16);
              }
            };
            captureSource.connect(node);
            node.connect(captureGain);
            captureNode = node;
          }).catch(function () {
            if (captureCtx && !stopRequested) attachScriptProcessor();
          });
        } catch (_) {
          attachScriptProcessor();
          return Promise.resolve();
        }
      }

      attachScriptProcessor();
      return Promise.resolve();
    }

    function handleToolCalls(functionCalls) {
      if (!Array.isArray(functionCalls) || !functionCalls.length) return;
      // Execute tool calls sequentially so set_incident creates activeIncidentId
      // before subsequent set_bleeding / escalate / show_card / add_observation calls run.
      var functionResponses = [];
      var chain = Promise.resolve();
      for (var i = 0; i < functionCalls.length; i++) {
        (function (call) {
          var name = call && call.name ? String(call.name) : '';
          var args = (call && call.args && typeof call.args === 'object') ? call.args : {};
          chain = chain.then(function () {
            return Promise.resolve()
              .then(function () { return onToolCall(name, args); })
              .then(function (res) {
                functionResponses.push({
                  id: call.id,
                  name: name,
                  response: { result: res || { ok: true } }
                });
              })
              .catch(function (err) {
                functionResponses.push({
                  id: call.id,
                  name: name,
                  response: { result: { ok: false, error: err && err.message ? err.message : 'tool error' } }
                });
              });
          });
        })(functionCalls[i]);
      }

      chain.then(function () {
        sendJson({
          toolResponse: {
            functionResponses: functionResponses
          }
        });
      });
    }

    function handleParsedMessage(msg) {
      if (!msg || typeof msg !== 'object') return;

      if (msg.setupComplete) {
        if (!setupReady) {
          setupReady = true;
          if (setupFallbackTimer) { clearTimeout(setupFallbackTimer); setupFallbackTimer = null; }
          setState('live', 'GEMINI LIVE — VOICE + CAM', 'Streaming mic + 1fps viewfinder');
          sendCameraFrame();
          if (frameTimer) clearInterval(frameTimer);
          frameTimer = setInterval(sendCameraFrame, FRAME_INTERVAL_MS);
        }
      }

      if (msg.serverContent) {
        var sc = msg.serverContent;
        if (sc.interrupted) {
          stopPlayback();
        }
        if (sc.outputTranscription && sc.outputTranscription.text) {
          transcript = String(sc.outputTranscription.text).trim();
          emitState();
        } else if (sc.inputTranscription && sc.inputTranscription.text) {
          transcript = 'You: ' + String(sc.inputTranscription.text).trim();
          emitState();
        }
        if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) {
          var parts = sc.modelTurn.parts;
          for (var i = 0; i < parts.length; i++) {
            var part = parts[i];
            if (part && part.inlineData && part.inlineData.data) {
              var mt = part.inlineData.mimeType || 'audio/pcm;rate=24000';
              if (mt.indexOf('audio/') === 0) {
                enqueuePcmAudio(part.inlineData.data, mt);
              }
            }
            if (part && typeof part.text === 'string' && part.text.trim()) {
              transcript = part.text.trim();
              emitState();
            }
          }
        }
      }

      if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
        handleToolCalls(msg.toolCall.functionCalls);
      }

      if (msg.goAway) {
        var timeLeft = msg.goAway.timeLeft || '';
        detail = 'Gemini Live session ending' + (timeLeft ? ' (' + timeLeft + ')' : '') + ' — switching cleanly to 1-tap controls.';
        teardownWsOnly();
        enterRehearsalMode(detail);
      }
    }

    function handleWsData(raw) {
      if (typeof raw === 'string') {
        try { handleParsedMessage(JSON.parse(raw)); } catch (_) {}
        return;
      }
      if (typeof Blob !== 'undefined' && raw instanceof Blob) {
        if (typeof raw.text === 'function') {
          raw.text().then(function (txt) {
            try { handleParsedMessage(JSON.parse(txt)); } catch (_) {}
          }).catch(function () {});
        } else {
          var reader = new FileReader();
          reader.onload = function () {
            try { handleParsedMessage(JSON.parse(String(reader.result || ''))); } catch (_) {}
          };
          reader.readAsText(raw);
        }
        return;
      }
      if (raw instanceof ArrayBuffer && typeof TextDecoder !== 'undefined') {
        try {
          var decoded = new TextDecoder('utf-8').decode(new Uint8Array(raw));
          handleParsedMessage(JSON.parse(decoded));
        } catch (_) {}
      }
    }

    function teardownWsOnly() {
      setupReady = false;
      stopMicCapture();
      stopPlayback();
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch (_) {}
        ws = null;
      }
    }

    // Local Web Speech Recognition for Rehearsal Mode (zero-quota voice fallback)
    function matchFallbackPhrase(text) {
      var clean = String(text || '').toLowerCase();
      if (/(still\s+bleeding|soaking\s+through|soaked\s+through|bleeding\s+through|won'?t\s+stop|getting\s+worse|escalat)/i.test(clean)) {
        return 'soaking';
      }
      if (/(embedded|glass\s+in|metal\s+in|stuck\s+in|something\s+in\s+the\s+cut)/i.test(clean)) {
        return 'embedded';
      }
      if (/(slowing|bleeding\s+slow|less\s+blood|stopping|calming\s+down)/i.test(clean)) {
        return 'slowing';
      }
      if (/(dizzy|faint|pale|shock|cold\s+sweat)/i.test(clean)) {
        return 'shock';
      }
      if (/(cut\s+(his|her|my|the)?\s*(hand|palm)|palm\s+cut|hand\s+cut|cut\s+myself|bleeding\s+badly|severe\s+cut)/i.test(clean)) {
        return 'report_cut';
      }
      return null;
    }

    function stopSpeechFallback() {
      speechActive = false;
      if (speechRec) {
        try {
          speechRec.onresult = null;
          speechRec.onerror = null;
          speechRec.onend = null;
          speechRec.stop();
        } catch (_) {}
        speechRec = null;
      }
    }

    function startSpeechFallback() {
      var SpeechRecognition = root.SpeechRecognition || root.webkitSpeechRecognition;
      if (!SpeechRecognition || micMuted || micPaused || speechActive) return;
      try {
        var rec = new SpeechRecognition();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = 'en-IN';
        rec.onresult = function (ev) {
          if (micMuted || micPaused) return;
          var latest = '';
          for (var i = ev.resultIndex; i < ev.results.length; i++) {
            latest += ev.results[i][0].transcript + ' ';
          }
          latest = latest.trim();
          if (!latest) return;
          transcript = 'Voice: "' + latest + '"';
          emitState();

          var action = matchFallbackPhrase(latest);
          var now = Date.now();
          if (action && (lastPhraseTrigger.action !== action || now - lastPhraseTrigger.at > 4500)) {
            lastPhraseTrigger = { action: action, at: now };
            try { onVoiceFallbackPhrase(latest, action); } catch (_) {}
          } else {
            // Also route final complete sentences through Cloudflare Edge AI when available
            var isFinal = ev.results && ev.results[ev.results.length - 1] && ev.results[ev.results.length - 1].isFinal;
            if (isFinal && latest.length >= 8 && !edgeBusy && now - lastEdgeTranscriptAt > 3500) {
              lastEdgeTranscriptAt = now;
              runEdgeTriage({ transcript: latest, analyzeImage: true });
            }
          }
        };
        rec.onerror = function (ev) {
          if (ev && (ev.error === 'not-allowed' || ev.error === 'service-not-allowed')) {
            stopSpeechFallback();
          }
        };
        rec.onend = function () {
          speechActive = false;
          // Auto-restart while in rehearsal mode and not paused/muted
          if (mode === 'rehearsal' && !stopRequested && !micMuted && !micPaused) {
            setTimeout(function () {
              if (mode === 'rehearsal' && !stopRequested && !micMuted && !micPaused) {
                startSpeechFallback();
              }
            }, 600);
          }
        };
        speechRec = rec;
        speechActive = true;
        rec.start();
      } catch (_) {
        speechActive = false;
      }
    }

    function enterRehearsalMode(reason) {
      teardownWsOnly();
      stopSpeechFallback();
      transcript = '';
      var hasLocalVoice = Boolean(root.SpeechRecognition || root.webkitSpeechRecognition);
      var msg = reason || (hasLocalVoice
        ? 'Cloudflare Edge AI + local voice + 1-tap controls ready.'
        : 'Tap "Speak (Edge AI)" for Whisper + Vision triage, or use 1-tap buttons.');
      setState('rehearsal', 'EDGE AI LIVE (CLOUDFLARE AI)', msg);
      if (hasLocalVoice && !micMuted && !micPaused) {
        startSpeechFallback();
      }
    }

    function executeEdgeResult(resp) {
      if (!resp || !resp.ok) return resp;
      if (resp.transcript) {
        transcript = 'Heard: "' + resp.transcript + '"';
      }
      if (resp.visionNote) {
        detail = 'Vision: ' + resp.visionNote;
      }
      emitState();

      var calls = Array.isArray(resp.toolCalls) ? resp.toolCalls : [];
      var chain = Promise.resolve();
      for (var i = 0; i < calls.length; i++) {
        (function (c) {
          chain = chain.then(function () {
            if (!c || !c.name) return null;
            return Promise.resolve(onToolCall(c.name, c.args || {})).catch(function () { return null; });
          });
        })(calls[i]);
      }

      return chain.then(function () {
        if (resp.reply) {
          transcript = 'Edge AI: ' + resp.reply;
          emitState();
          // Only read generic reply if a show_card tool didn't already trigger the vetted card TTS
          var showedCard = calls.some(function (c) { return c && c.name === 'show_card'; });
          if (!showedCard) {
            try { onEdgeReply(resp.reply); } catch (_) {}
          }
        }
        return resp;
      });
    }

    function runEdgeTriage(payload) {
      if (!root.ResQSync || typeof root.ResQSync.aiTriage !== 'function') {
        return Promise.resolve({ ok: false });
      }
      edgeBusy = true;
      setState(mode === 'idle' ? 'rehearsal' : mode, 'EDGE AI ANALYZING...', 'Running Cloudflare Whisper + Vision triage');
      var frame = null;
      if (payload.analyzeImage !== false) {
        try { frame = getFrameDataUrl(320, 240, 0.50); } catch (_) { frame = null; }
      }
      var reqBody = {
        transcript: payload.transcript || '',
        audioBase64: payload.audioBase64 || '',
        imageDataUrl: frame || '',
        analyzeImage: Boolean(frame),
        activeIncident: getActiveIncidentSummary()
      };
      return root.ResQSync.aiTriage(reqBody)
        .then(function (resp) {
          edgeBusy = false;
          setState('rehearsal', 'EDGE AI LIVE (CLOUDFLARE AI)', resp && resp.visionNote ? ('Vision: ' + resp.visionNote) : 'Cloudflare Edge AI ready');
          return executeEdgeResult(resp);
        })
        .catch(function (err) {
          edgeBusy = false;
          setState('rehearsal', 'EDGE AI LIVE (CLOUDFLARE AI)', 'Edge AI fallback (' + (err && err.message ? err.message : 'offline') + ')');
          return { ok: false };
        });
    }

    function stopEdgeRecording() {
      if (edgeRecTimer) { clearTimeout(edgeRecTimer); edgeRecTimer = null; }
      if (edgeRecorder && edgeRecorder.state === 'recording') {
        try { edgeRecorder.stop(); } catch (_) {}
      }
      edgeRecording = false;
      emitState();
    }

    function toggleEdgeVoiceClip() {
      if (edgeBusy) return Promise.resolve({ busy: true });
      if (edgeRecording) {
        stopEdgeRecording();
        return Promise.resolve({ stopped: true });
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
        // Fallback: run instant front-cam vision triage without audio clip
        return runEdgeTriage({ transcript: '', analyzeImage: true });
      }
      stopSpeechFallback();
      return navigator.mediaDevices.getUserMedia({ audio: true, video: false })
        .then(function (stream) {
          edgeRecStream = stream;
          var chunks = [];
          var mimeType = '';
          if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
            mimeType = 'audio/webm;codecs=opus';
          } else if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm')) {
            mimeType = 'audio/webm';
          }
          edgeRecorder = mimeType ? new MediaRecorder(stream, { mimeType: mimeType }) : new MediaRecorder(stream);
          edgeRecording = true;
          setState('rehearsal', 'LISTENING (EDGE AI)...', 'Speak now — tap again when done (max 5s)');

          edgeRecorder.ondataavailable = function (ev) {
            if (ev.data && ev.data.size > 0) chunks.push(ev.data);
          };
          edgeRecorder.onstop = function () {
            if (edgeRecTimer) { clearTimeout(edgeRecTimer); edgeRecTimer = null; }
            edgeRecording = false;
            if (edgeRecStream) {
              var tr = edgeRecStream.getTracks();
              for (var i = 0; i < tr.length; i++) tr[i].stop();
              edgeRecStream = null;
            }
            if (!chunks.length) {
              setState('rehearsal', 'EDGE AI LIVE (CLOUDFLARE AI)', 'No audio captured — try again');
              return;
            }
            var blob = new Blob(chunks, { type: mimeType || 'audio/webm' });
            var reader = new FileReader();
            reader.onloadend = function () {
              var dataUrl = String(reader.result || '');
              runEdgeTriage({ audioBase64: dataUrl, analyzeImage: true });
            };
            reader.readAsDataURL(blob);
          };
          edgeRecorder.start();
          edgeRecTimer = setTimeout(stopEdgeRecording, 5200);
          return { recording: true };
        })
        .catch(function () {
          setState('rehearsal', 'EDGE AI LIVE (CLOUDFLARE AI)', 'Mic blocked — analyzing camera frame only');
          return runEdgeTriage({ transcript: '', analyzeImage: true });
        });
    }

    function start(startOpts) {
      var o = startOpts || {};
      stopRequested = false;
      teardownWsOnly();
      stopSpeechFallback();

      if (o.forceRehearsal) {
        enterRehearsalMode('Rehearsal mode enabled — canned AI voice + 1-tap controls.');
        return Promise.resolve({ mode: 'rehearsal' });
      }

      if (!root.ResQSync || typeof root.ResQSync.getGeminiToken !== 'function') {
        enterRehearsalMode('Sync client unavailable — using Rehearsal mode.');
        return Promise.resolve({ mode: 'rehearsal' });
      }

      setState('connecting', 'CONNECTING GEMINI LIVE...', 'Requesting ephemeral session token');
      // Unlock playback AudioContext during user gesture
      ensurePlayContext();

      return root.ResQSync.getGeminiToken({ siteName: siteName })
        .then(function (tokenResp) {
          if (stopRequested) return { mode: 'idle' };
          if (!tokenResp || tokenResp.available !== true || !tokenResp.wsUrl) {
            var reason = (tokenResp && tokenResp.reason) || 'Gemini Live unavailable — using Rehearsal mode.';
            enterRehearsalMode(reason);
            return { mode: 'rehearsal', reason: reason };
          }

          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            enterRehearsalMode('Microphone API unavailable — using Rehearsal mode.');
            return { mode: 'rehearsal' };
          }

          return navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true
            },
            video: false
          }).then(function (audioStream) {
            if (stopRequested) {
              var tracks = audioStream.getTracks();
              for (var t = 0; t < tracks.length; t++) tracks[t].stop();
              return { mode: 'idle' };
            }
            return connectLiveSocket(tokenResp, audioStream);
          }).catch(function () {
            var msg = 'Microphone access denied — camera stays live in Rehearsal/1-tap mode.';
            enterRehearsalMode(msg);
            return { mode: 'rehearsal', reason: msg };
          });
        })
        .catch(function (err) {
          var msg = 'Token request failed (' + (err && err.message ? err.message : 'offline') + ') — using Rehearsal mode.';
          enterRehearsalMode(msg);
          return { mode: 'rehearsal', reason: msg };
        });
    }

    function connectLiveSocket(tokenResp, audioStream) {
      return new Promise(function (resolve) {
        var settled = false;
        function finish(result) {
          if (!settled) {
            settled = true;
            resolve(result);
          }
        }

        try {
          ws = new WebSocket(tokenResp.wsUrl);
        } catch (err) {
          var tracks = audioStream.getTracks();
          for (var i = 0; i < tracks.length; i++) tracks[i].stop();
          enterRehearsalMode('WebSocket blocked — using Rehearsal mode.');
          finish({ mode: 'rehearsal' });
          return;
        }

        ws.onopen = function () {
          if (stopRequested) {
            teardownWsOnly();
            finish({ mode: 'idle' });
            return;
          }
          var cleanModel = String(tokenResp.model || 'gemini-2.5-flash-native-audio-preview-12-2025').replace(/^models\//, '');
          var setupMsg = {
            setup: {
              model: 'models/' + cleanModel,
              generationConfig: {
                responseModalities: ['AUDIO']
              },
              contextWindowCompression: {
                slidingWindow: {}
              },
              systemInstruction: {
                parts: [{ text: tokenResp.systemInstruction || '' }]
              },
              tools: tokenResp.tools || []
            }
          };
          sendJson(setupMsg);

          startMicCapture(audioStream);

          // Safety fallback in case server begins streaming without sending setupComplete first
          setupFallbackTimer = setTimeout(function () {
            if (!setupReady && ws && ws.readyState === 1 && !stopRequested) {
              setupReady = true;
              setState('live', 'GEMINI LIVE — VOICE + CAM', 'Streaming mic + 1fps viewfinder');
              sendCameraFrame();
              if (frameTimer) clearInterval(frameTimer);
              frameTimer = setInterval(sendCameraFrame, FRAME_INTERVAL_MS);
            }
          }, 2200);

          finish({ mode: 'live' });
        };

        ws.onmessage = function (ev) {
          handleWsData(ev.data);
        };

        ws.onerror = function () {
          // onclose will handle fallback cleanly
        };

        ws.onclose = function (ev) {
          var wasLive = mode === 'live' || mode === 'connecting';
          teardownWsOnly();
          if (stopRequested) {
            setState('idle', 'VOICE + CAM STANDBY', '');
            finish({ mode: 'idle' });
            return;
          }
          if (wasLive) {
            var codeNote = ev && ev.code ? (' (code ' + ev.code + (ev.reason ? ': ' + String(ev.reason).slice(0, 90) : '') + ')') : '';
            enterRehearsalMode('Gemini Live disconnected' + codeNote + ' — switched cleanly to 1-tap controls.');
            finish({ mode: 'rehearsal' });
          }
        };
      });
    }

    function stop() {
      stopRequested = true;
      teardownWsOnly();
      stopSpeechFallback();
      transcript = '';
      setState('idle', 'VOICE + CAM STANDBY', '');
    }

    // One Voice at a Time: pauses mic uplink & Gemini playback while vetted first-aid card is read aloud.
    function pauseMic(paused) {
      var next = Boolean(paused);
      if (micPaused === next) return;
      micPaused = next;
      if (micPaused) {
        stopPlayback();
        stopSpeechFallback();
      } else if (mode === 'rehearsal' && !stopRequested && !micMuted) {
        startSpeechFallback();
      }
      emitState();
    }

    function setMicMuted(muted) {
      micMuted = Boolean(muted);
      if (micMuted) {
        stopSpeechFallback();
      } else if (mode === 'rehearsal' && !stopRequested && !micPaused) {
        startSpeechFallback();
      }
      emitState();
    }

    return {
      start: start,
      stop: stop,
      pauseMic: pauseMic,
      setMicMuted: setMicMuted,
      toggleEdgeVoiceClip: toggleEdgeVoiceClip,
      runEdgeTriage: runEdgeTriage,
      getMode: function () { return mode; },
      isActive: function () { return mode === 'live' || mode === 'connecting' || mode === 'rehearsal'; },
      isMicMuted: function () { return micMuted; },
      isMicPaused: function () { return micPaused; }
    };
  }

  var api = {
    create: create
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ResQGeminiLive = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
