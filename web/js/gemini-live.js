// ResQLink voice client. Primary: Gemini Live WebSocket with a short-lived token from
// POST /api/gemini/token (no API key in the browser), 16kHz PCM mic + 1fps JPEG frames up,
// 24kHz PCM audio down, sequential tool calls. Backup: record a short clip and send it to
// POST /api/ai/triage.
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
    var noop = function () {};
    var getFrameDataUrl = opts.getFrameDataUrl || function () { return null; };
    var getActiveIncidentSummary = opts.getActiveIncidentSummary || function () { return null; };
    var onStateChange = opts.onStateChange || noop;
    var callerText = '', turnText = '', aiText = '', filing = false;
    var onToolCall = opts.onToolCall || function () { return Promise.resolve({ ok: true }); };
    var onReply = opts.onReply || noop;

    var mode = 'idle'; // 'idle' | 'connecting' | 'live' | 'backup'
    var transcript = '';
    var detail = '';
    var micPaused = false;
    var aiSpeaking = false;
    var setupReady = false;
    var stopRequested = false;
    var generation = 0;

    var recording = false;
    var busy = false;
    var recorder = null;
    var recStream = null;
    var recTimer = null;

    var ws = null;
    var micStream = null;
    var captureCtx = null;
    var captureSource = null;
    var captureNode = null;
    var captureGain = null;
    var workletUrl = null;
    var frameTimer = null;
    var setupFallbackTimer = null;
    var connectTimer = null;

    // 24kHz PCM playback queue
    var playCtx = null;
    var nextPlayTime = 0;
    var activeSources = [];
    var speakingResetTimer = null;

    function emitState() {
      try {
        onStateChange({ mode: mode, transcript: transcript, detail: detail, recording: recording, busy: busy });
      } catch (_) {}
    }

    function setState(nextMode, nextDetail) {
      mode = nextMode;
      detail = nextDetail || '';
      emitState();
    }

    function goLive() {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      setState('live', 'Listening. Speak now.');
      sendCameraFrame();
      if (frameTimer) clearInterval(frameTimer);
      frameTimer = setInterval(sendCameraFrame, FRAME_INTERVAL_MS);
    }

    // A live call that drops reconnects by itself up to 3 times before the tap-to-talk backup.
    var reconnects = 0;
    function enterBackup() {
      if (mode === 'live' && !stopRequested && reconnects < 3) {
        reconnects++;
        connect();
        return;
      }
      teardownWsOnly();
      transcript = '';
      setState('backup', 'Tap to talk, then tap again to send.');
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
      if (micPaused) return; // One Voice at a Time: don't talk over first-aid speech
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
      if (!setupReady || micPaused) return;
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
          if (!setupReady || micPaused) return;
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
              if (!setupReady || micPaused) return;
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

    // Safety net: the AI answered but filed no report, so file it from what the caller said.
    function fileFromTranscript() {
      var said = callerText.trim();
      if (filing || said.length < 12 || getActiveIncidentSummary()) return;
      filing = true;
      root.ResQSync.aiTriage({ transcript: said, analyzeImage: false }).then(function (resp) {
        var calls = (resp && resp.toolCalls) || [];
        if (getActiveIncidentSummary() || !calls.some(function (c) { return c.name === 'set_incident'; })) return;
        return calls.reduce(function (chain, c) {
          return chain.then(function () { return onToolCall(c.name, c.args || {}); });
        }, Promise.resolve());
      }).catch(function () {}).then(function () { filing = false; });
    }

    function handleParsedMessage(msg) {
      if (!msg || typeof msg !== 'object') return;

      if (msg.setupComplete) {
        if (!setupReady) {
          setupReady = true;
          if (setupFallbackTimer) { clearTimeout(setupFallbackTimer); setupFallbackTimer = null; }
          goLive();
        }
      }

      if (msg.serverContent) {
        var sc = msg.serverContent;
        if (sc.interrupted) {
          stopPlayback();
        }
        if (sc.outputTranscription && sc.outputTranscription.text) {
          aiText += sc.outputTranscription.text;
          transcript = aiText.trim();
          emitState();
        } else if (sc.inputTranscription && sc.inputTranscription.text) {
          if (aiText) { aiText = ''; turnText = ''; }
          turnText += sc.inputTranscription.text;
          callerText = (callerText + sc.inputTranscription.text).slice(-1200);
          transcript = 'You: ' + turnText.trim();
          emitState();
        }
        if (sc.turnComplete || sc.generationComplete) aiText = '';
        if (sc.turnComplete) { turnText = ''; fileFromTranscript(); }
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
          }
        }
      }

      if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
        handleToolCalls(msg.toolCall.functionCalls);
      }

      if (msg.goAway) {
        enterBackup();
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
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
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

    function stopTracks(stream) {
      if (!stream) return;
      var tracks = stream.getTracks();
      for (var i = 0; i < tracks.length; i++) {
        try { tracks[i].stop(); } catch (_) {}
      }
    }

    function sendClip(audioDataUrl, gen) {
      busy = true;
      setState('backup', 'Working...');
      var frame = null;
      try { frame = getFrameDataUrl(320, 240, 0.50); } catch (_) {}
      return root.ResQSync.aiTriage({
        transcript: '',
        audioBase64: audioDataUrl,
        imageDataUrl: frame || '',
        analyzeImage: Boolean(frame),
        activeIncident: getActiveIncidentSummary()
      }).then(function (resp) {
        if (gen !== generation) return;
        if (!resp || !resp.ok) throw new Error('triage failed');
        if (resp.transcript) transcript = 'You: ' + resp.transcript;
        emitState();
        var calls = Array.isArray(resp.toolCalls) ? resp.toolCalls : [];
        var chain = Promise.resolve();
        calls.forEach(function (c) {
          chain = chain.then(function () {
            if (!c || !c.name) return null;
            return onToolCall(c.name, c.args || {});
          });
        });
        return chain.then(function () {
          busy = false;
          if (resp.reply) {
            transcript = resp.reply;
            onReply(resp.reply);
          }
          setState('backup', '');
        });
      }).catch(function () {
        if (gen !== generation) return;
        busy = false;
        transcript = '';
        setState('backup', 'That did not go through. Try again, or call 112.');
      });
    }

    function stopRecording() {
      if (recTimer) { clearTimeout(recTimer); recTimer = null; }
      if (recorder && recorder.state === 'recording') {
        try { recorder.stop(); } catch (_) {}
      }
    }

    function toggleClip() {
      if (busy) return;
      if (recording) { stopRecording(); return; }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
        setState('backup', 'Voice does not work on this phone. Call 112.');
        return;
      }
      var gen = generation;
      busy = true;
      emitState();
      navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then(function (stream) {
        if (gen !== generation) { stopTracks(stream); return; }
        recStream = stream;
        var chunks = [];
        var mimeType = '';
        if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
          mimeType = 'audio/webm;codecs=opus';
        } else if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm')) {
          mimeType = 'audio/webm';
        }
        recorder = mimeType ? new MediaRecorder(stream, { mimeType: mimeType }) : new MediaRecorder(stream);
        recorder.ondataavailable = function (ev) {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = function () {
          recording = false;
          stopTracks(recStream);
          recStream = null;
          if (gen !== generation) return;
          if (!chunks.length) { setState('backup', 'Nothing heard. Try again.'); return; }
          var reader = new FileReader();
          reader.onloadend = function () {
            if (gen === generation) sendClip(String(reader.result || ''), gen);
          };
          reader.readAsDataURL(new Blob(chunks, { type: mimeType || 'audio/webm' }));
        };
        recorder.start();
        busy = false;
        recording = true;
        transcript = '';
        setState('backup', 'Listening...');
        recTimer = setTimeout(stopRecording, 5200);
      }).catch(function () {
        if (gen !== generation) return;
        busy = false;
        recording = false;
        stopTracks(recStream);
        recStream = null;
        setState('backup', 'Microphone is off. Allow it, or call 112.');
      });
    }

    function start() {
      reconnects = 0;
      connect();
    }

    function connect() {
      var gen = ++generation;
      stopRequested = false;
      teardownWsOnly();
      transcript = '';
      if (!root.ResQSync || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        enterBackup();
        return;
      }
      setState('connecting', 'Connecting...');
      // Unlock playback AudioContext during user gesture
      ensurePlayContext();
      connectTimer = setTimeout(function () {
        if (gen === generation && mode === 'connecting') { generation++; enterBackup(); }
      }, 12000);

      root.ResQSync.getGeminiToken({ siteName: siteName }).then(function (tokenResp) {
        if (gen !== generation) return;
        if (!tokenResp || tokenResp.available !== true || !tokenResp.wsUrl) { enterBackup(); return; }
        return navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false
        }).then(function (audioStream) {
          if (gen !== generation) { stopTracks(audioStream); return; }
          return connectLiveSocket(tokenResp, audioStream);
        });
      }).catch(function () {
        if (gen === generation) enterBackup();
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
          enterBackup();
          finish({ mode: 'backup' });
          return;
        }

        ws.onopen = function () {
          if (stopRequested) {
            teardownWsOnly();
            finish({ mode: 'idle' });
            return;
          }
          var cleanModel = String(tokenResp.model || 'gemini-2.5-flash-native-audio-preview-12-2025').replace(/^models\//, '');
          callerText = ''; turnText = ''; aiText = '';
          var setupMsg = {
            setup: {
              model: 'models/' + cleanModel,
              generationConfig: {
                responseModalities: ['AUDIO'],
                thinkingConfig: { thinkingBudget: 0 }
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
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
              goLive();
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

        ws.onclose = function () {
          var wasLive = mode === 'live' || mode === 'connecting';
          teardownWsOnly();
          if (!stopRequested && wasLive) enterBackup();
          finish({ mode: mode });
        };
      });
    }

    function stop() {
      generation++;
      stopRequested = true;
      teardownWsOnly();
      stopRecording();
      stopTracks(recStream);
      recStream = null;
      recording = false;
      busy = false;
      transcript = '';
      setState('idle', '');
    }

    // One voice at a time: pause mic uplink and AI playback while a step is read aloud.
    function pauseMic(paused) {
      micPaused = Boolean(paused);
      if (micPaused) stopPlayback();
    }

    return {
      start: start,
      stop: stop,
      pauseMic: pauseMic,
      toggleClip: toggleClip,
      getMode: function () { return mode; }
    };
  }

  root.ResQGeminiLive = { create: create };
})(typeof globalThis !== 'undefined' ? globalThis : window);
