// ResQLink reporter screen: camera, voice or typed report, one first-aid step at a time.
(function (root) {
  'use strict';

  var STORE_KEY = 'resqlink_report';
  var sync = null;

  function $(id) { return document.getElementById(id); }

  // Optional server override (?server= or the APK setting). Must run before any request.
  (function configureApiBase() {
    var url = '';
    try { url = new URLSearchParams(root.location.search).get('server') || ''; } catch (_) {}
    if (!url && root.ResQNative && root.ResQNative.getServerUrl) {
      try { url = String(root.ResQNative.getServerUrl() || '').trim(); } catch (_) {}
    }
    if (/^https?:\/\//i.test(url)) root.RESQLINK_API_BASE = url.replace(/\/+$/, '');
  })();

  var app = {
    mine: loadReport(),   // { id, createdAt, hasGps }
    creating: null,
    state: null,
    session: 0,           // bumps on reset so late async work is dropped
    done: {},
    gps: null,
    voice: null,
    voiceInfo: { mode: 'idle' },
    facing: 'user',
    stream: null,
    canvas: document.createElement('canvas'),
    uploading: false,
    typing: false,
    spokenKey: '',
    speaking: false,
    speakTimer: null,
    lastMessage: null,
    lastUnit: '',
    socketUp: false,
    stateAt: 0
  };

  function loadReport() {
    try {
      var r = JSON.parse(root.localStorage.getItem(STORE_KEY));
      return r && r.id ? r : null;
    } catch (_) { return null; }
  }

  function saveReport() {
    try {
      if (app.mine) root.localStorage.setItem(STORE_KEY, JSON.stringify(app.mine));
      else root.localStorage.removeItem(STORE_KEY);
    } catch (_) {}
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function showLine(id, text) {
    setText($(id), text || '');
    $(id).hidden = !text;
  }

  function vibrate(ms) {
    try {
      if (root.ResQNative && root.ResQNative.vibrate) root.ResQNative.vibrate(ms);
      else if (navigator.vibrate) navigator.vibrate(ms);
    } catch (_) {}
  }

  function call112() {
    if (root.ResQNative && root.ResQNative.call112) {
      try { root.ResQNative.call112(); return; } catch (_) {}
    }
    root.location.href = 'tel:112';
  }

  // ── Speech ────────────────────────────────────────────────────────────────
  function stopSpeaking() {
    clearTimeout(app.speakTimer);
    app.speaking = false;
    if (root.speechSynthesis) root.speechSynthesis.cancel();
    if (app.voice) app.voice.pauseMic(false);
  }

  function speak(text) {
    stopSpeaking();
    app.speaking = true;
    if (app.voice) app.voice.pauseMic(true);
    function finish() {
      clearTimeout(app.speakTimer);
      app.speaking = false;
      if (app.voice) app.voice.pauseMic(false);
    }
    // Timer guarantees the mic resumes even if no end event arrives (native speech has none).
    app.speakTimer = setTimeout(finish, Math.min(16000, Math.max(2500, text.length * 68 + 1300)));
    try {
      if (root.ResQNative && root.ResQNative.speak) {
        root.ResQNative.speak(text);
      } else if (root.speechSynthesis && root.SpeechSynthesisUtterance) {
        var u = new root.SpeechSynthesisUtterance(text);
        u.lang = 'en-IN';
        u.onend = finish;
        root.speechSynthesis.speak(u);
      } else {
        finish();
      }
    } catch (_) { finish(); }
  }

  // ── Camera ────────────────────────────────────────────────────────────────
  function stopCamera() {
    if (app.stream) app.stream.getTracks().forEach(function (t) { t.stop(); });
    app.stream = null;
  }

  var cameraRequest = 0;
  function startCamera() {
    var request = ++cameraRequest;
    var video = $('video');
    stopCamera();
    $('camError').hidden = true;
    var media = navigator.mediaDevices;
    var open = !media || !media.getUserMedia ? Promise.reject(new Error('no camera')) :
      media.getUserMedia({ video: { facingMode: { ideal: app.facing }, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false })
        .catch(function () { return media.getUserMedia({ video: true, audio: false }); });
    open.then(function (stream) {
      if (request !== cameraRequest) {
        stream.getTracks().forEach(function (t) { t.stop(); });
        return;
      }
      app.stream = stream;
      video.srcObject = stream;
      video.classList.toggle('mirrored', app.facing === 'user');
      var p = video.play();
      if (p) p.catch(function () {});
    }).catch(function () {
      if (request !== cameraRequest) return;
      video.srcObject = null;
      $('camError').hidden = false;
      // On first launch Android may still be showing its permission prompt: keep trying.
      setTimeout(function () { if (request === cameraRequest && !app.stream) startCamera(); }, 2500);
    });
  }

  // 4:3 centre-cropped JPEG from the camera, or null.
  function captureFrame(width, height, quality) {
    var video = $('video');
    if (!app.stream || video.readyState < 2 || !video.videoWidth) return null;
    var w = width || 320, h = height || 240;
    var sw = video.videoWidth, sh = video.videoHeight, sx = 0, sy = 0;
    if (sh > sw) { var swap = w; w = h; h = swap; }
    if (sw / sh > w / h) { sw = sh * w / h; sx = (video.videoWidth - sw) / 2; }
    else { sh = sw * h / w; sy = (video.videoHeight - sh) / 2; }
    app.canvas.width = w;
    app.canvas.height = h;
    var ctx = app.canvas.getContext('2d');
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
    return app.canvas.toDataURL('image/jpeg', quality || 0.5);
  }

  function uploadFrame() {
    var inc = incident();
    if (!inc || inc.status === 'resolved' || app.uploading) return;
    var frame = captureFrame(480, 360, 0.6);
    if (!frame) return;
    app.uploading = true;
    sync.uploadFrame(inc.id, frame).catch(function () {}).then(function () { app.uploading = false; });
  }

  // ── Report data ───────────────────────────────────────────────────────────
  function incident() {
    if (!app.mine || !app.state) return null;
    var list = app.state.incidents;
    for (var i = 0; i < list.length; i++) {
      // createdAt check: ids can be reused after the board is cleared.
      if (list[i].id === app.mine.id && (!app.mine.createdAt || list[i].createdAt === app.mine.createdAt)) return list[i];
    }
    return null;
  }

  function reset() {
    app.session++;
    app.mine = null;
    app.creating = null;
    app.done = {};
    app.spokenKey = '';
    app.lastMessage = null;
    app.lastUnit = '';
    saveReport();
    stopSpeaking();
    app.voice.stop();
    showLine('dispatch', '');
    showLine('notice', '');
    render();
  }

  function applyState(next) {
    if (!next || !Array.isArray(next.incidents)) return;
    app.state = next;
    app.stateAt = Date.now();
    // Grace period: an older in-flight poll may not contain a report we just made.
    if (app.mine && !incident() && !(app.mine.madeAt && Date.now() - app.mine.madeAt < 5000)) reset();
    else render();
    sendLateGps();
  }

  function applyResponse(resp) {
    if (resp && resp.state) applyState(resp.state);
    else if (app.client) app.client.refresh();
    return resp;
  }

  function withGps(payload) {
    if (app.gps) { payload.lat = app.gps.lat; payload.lng = app.gps.lng; }
    return payload;
  }

  function sendLateGps() {
    var inc = incident();
    if (!app.gps || !inc || app.mine.hasGps || inc.status === 'resolved') return;
    var mine = app.mine;
    mine.hasGps = true;
    var event = withGps({ action: 'set_incident', source: 'reporter', actor: 'Reporter' });
    if (!inc.locationName || inc.locationName === 'Location not given') event.locationName = 'GPS location';
    sync.sendEvent(mine.id, event).then(applyResponse).then(saveReport)
      .catch(function () { mine.hasGps = false; });
  }

  // Creates the report at most once, even when several calls race.
  function ensureReport(fields) {
    if (app.mine) return Promise.resolve(app.mine.id);
    if (app.creating) return app.creating;
    var session = app.session;
    var payload = withGps({
      title: 'Emergency report', type: 'medical', severity: 'high', bleedingState: 'none',
      peopleAffected: 1, reporterSource: 'reporter'
    });
    Object.keys(fields || {}).forEach(function (k) {
      if (fields[k] !== undefined && fields[k] !== null && fields[k] !== '') payload[k] = fields[k];
    });
    if (!payload.locationName && app.gps) payload.locationName = 'GPS location';
    app.creating = sync.createIncident(payload).then(function (resp) {
      var inc = resp && (resp.incident || resp);
      if (!inc || !inc.id) throw new Error('No report id');
      if (session !== app.session) return inc.id;
      app.creating = null;
      app.mine = { id: inc.id, createdAt: inc.createdAt, hasGps: payload.lat !== undefined, madeAt: Date.now() };
      saveReport();
      applyResponse(resp);
      uploadFrame();   // first real camera frame straight away, then every second
      return inc.id;
    }, function (err) {
      if (session === app.session) app.creating = null;
      throw err;
    });
    return app.creating;
  }

  function sendEvent(event) {
    if (!app.mine) return Promise.resolve(null);
    return sync.sendEvent(app.mine.id, event).then(applyResponse);
  }

  function cardFor(bleeding) {
    return bleeding === 'soaking' ? 'bleeding_soaking' :
      bleeding === 'flowing' ? 'bleeding_pressure' :
        bleeding === 'slowing' ? 'bleeding_slowing' : undefined;
  }

  // Tool calls from live voice, the voice backup and typed reports.
  function handleTool(name, args) {
    var a = args || {};
    var actor = 'Gemini Intake';
    function ok(extra) {
      var out = { ok: true, incidentId: app.mine && app.mine.id };
      for (var k in extra) out[k] = extra[k];
      return out;
    }

    if (/^(unknown|n\/?a|none|(the )?caller.*|current location|not (given|specified|provided|stated).*|unspecified)$/i.test(String(a.locationName || '').trim())) delete a.locationName;
    if (name === 'set_incident' && !app.mine && !app.creating && /^(unknown.*|untitled|n\/?a|)$/i.test(String(a.title || '').trim())) {
      return Promise.resolve({ ok: false, error: 'Ask the caller what happened, then call set_incident with a real title.' });
    }
    if (name === 'set_incident') {
      if (!app.mine && !app.creating) {
        var bleeding = a.bleedingState || (a.type === 'bleeding' ? 'flowing' : 'none');
        return ensureReport({
          title: a.title, type: a.type, severity: a.severity, bleedingState: bleeding,
          peopleAffected: a.peopleAffected, locationName: a.locationName,
          activeCardId: cardFor(bleeding), observation: a.summary,
          reporterSource: 'gemini', actor: actor
        }).then(function () { return ok(); });
      }
      return ensureReport().then(function () {
        return sendEvent(withGps({
          action: 'set_incident', title: a.title, type: a.type, severity: a.severity,
          bleedingState: a.bleedingState, peopleAffected: a.peopleAffected,
          locationName: a.locationName, summary: a.summary, source: 'gemini_audio', actor: actor
        }));
      }).then(function () { return ok(); });
    }

    if (name === 'add_observation') {
      return ensureReport().then(function () {
        return sendEvent({
          action: 'add_observation', text: a.text || 'Observation logged',
          source: a.source || 'gemini_vision', confidence: a.confidence || 'observed', actor: actor
        });
      }).then(function () { return ok(); });
    }

    if (name === 'set_bleeding') {
      var st = a.state || 'flowing';
      return ensureReport({ type: 'bleeding', bleedingState: st, activeCardId: cardFor(st) }).then(function () {
        return sendEvent({ action: 'set_bleeding', state: st, note: a.note || '', source: 'gemini_audio', actor: actor });
      }).then(function () { return ok({ bleedingState: st }); });
    }

    if (name === 'escalate') {
      vibrate(280);
      return ensureReport().then(function () {
        return sendEvent({
          action: 'escalate', reason: a.reason || 'Situation got worse',
          severity: a.severity || 'critical', source: 'gemini_audio', actor: actor
        });
      }).then(function () { return ok({ escalated: true }); });
    }

    if (name === 'show_card') {
      var cardId = a.cardId || 'bleeding_pressure';
      return ensureReport({ activeCardId: cardId }).then(function () {
        return sendEvent({ action: 'show_card', cardId: cardId, reason: a.reason || '', actor: actor });
      }).then(function () { return ok({ cardId: cardId }); });
    }

    return Promise.resolve({ ok: false, error: 'Unknown tool: ' + name });
  }

  // Still bleeding / Slowing buttons.
  function reportBleeding(state) {
    var soaking = state === 'soaking';
    var cardId = cardFor(state);
    vibrate(soaking ? 280 : 100);
    showLine('notice', '');
    var chain = sendEvent({
      action: 'set_bleeding', state: state,
      note: soaking ? 'Blood soaking through first cloth — add second pad immediately.' : 'Bleeding slowing under steady direct pressure.',
      actor: 'Reporter'
    });
    if (soaking) {
      chain = chain.then(function () {
        return sendEvent({ action: 'escalate', reason: 'Blood soaking through first cloth after direct pressure', severity: 'critical', actor: 'Reporter' });
      });
    }
    chain.then(function () {
      return sendEvent({
        action: 'show_card', cardId: cardId,
        reason: soaking ? 'Blood soaking through — Add Second Pad' : 'Bleeding slowing — maintain pressure & monitor',
        actor: 'Reporter'
      });
    }).catch(function () { showLine('notice', 'Not sent. Try again, or call 112.'); });
  }

  // Typed report: must be created even when every AI service fails.
  function sendTyped(text) {
    var session = app.session;
    var frame = captureFrame(480, 360, 0.6);
    app.typing = true;
    showLine('notice', '');
    render();
    var triage = new Promise(function (resolve, reject) {
      setTimeout(function () { reject(new Error('timeout')); }, 10000);
      sync.aiTriage({
        transcript: text, audioBase64: '', imageDataUrl: frame || '',
        analyzeImage: Boolean(frame), activeIncident: null
      }).then(resolve, reject);
    });
    triage.catch(function () { return null; }).then(function (resp) {
      if (session !== app.session) return;
      var calls = resp && resp.ok && Array.isArray(resp.toolCalls) ? resp.toolCalls : [];
      var main = null;
      var rest = [];
      calls.forEach(function (c) {
        if (!main && c && c.name === 'set_incident') main = c.args || {};
        else if (c && c.name) rest.push(c);
      });
      var first = main ?
        handleTool('set_incident', Object.assign({ title: text.slice(0, 80), summary: text }, main)) :
        ensureReport({ title: text, type: 'medical', severity: 'high', observation: text });
      return first.then(function () {
        $('typeInput').value = '';
        $('typeForm').hidden = true;
        return rest.reduce(function (chain, c) {
          return chain.then(function () { return handleTool(c.name, c.args); }).catch(function () {});
        }, Promise.resolve());
      });
    }).catch(function () {
      showLine('notice', 'Could not send your report. Try again, or call 112.');
    }).then(function () {
      app.typing = false;
      render();
    });
  }

  // ── Screen ────────────────────────────────────────────────────────────────
  function voiceLabel(idle) {
    var v = app.voiceInfo;
    if (v.mode === 'connecting') return 'Connecting...';
    if (v.mode === 'live') return 'Stop talking';
    if (v.mode === 'backup') return v.recording ? 'Listening, tap to send' : (v.busy ? 'Working...' : 'Tap to talk');
    return idle;
  }

  function toggleVoice() {
    vibrate(60);
    showLine('notice', '');
    stopSpeaking();
    var mode = app.voice.getMode();
    if (mode === 'backup') app.voice.toggleClip();
    else if (mode === 'idle') app.voice.start();
    else app.voice.stop();
  }

  function renderVoice(info) {
    app.voiceInfo = info;
    showLine('caption', info.transcript || info.detail);
    render();
  }

  function renderTop(inc) {
    var title = 'ResQLink';
    var unit = null;
    if (inc && inc.status !== 'resolved' && inc.assignedUnitId) {
      (app.state.units || []).forEach(function (u) { if (u.id === inc.assignedUnitId) unit = u; });
    }
    if (unit) {
      var name = unit.callsign || unit.id;
      var arrived = unit.status === 'on_site' || unit.status === 'onsite';
      if (arrived) {
        title = name + ' has arrived';
      } else {
        var eta = typeof unit.etaMin === 'number' ? unit.etaMin :
          (app.mine.hasGps ? root.ResQCore.estimateEtaMin(unit.lat, unit.lng, inc.lat, inc.lng) : null);
        title = name + (eta === null ? ' is coming' : ' · ' + Math.max(1, Math.round(eta)) + ' min away');
      }
      var key = unit.id + (arrived ? ':arrived' : '');
      if (key !== app.lastUnit) { app.lastUnit = key; vibrate(220); }
    }
    setText($('title'), title);
  }

  function renderMessage(inc) {
    var msgs = (inc && inc.messages) || [];
    for (var i = msgs.length - 1; i >= 0; i--) {
      var m = msgs[i];
      var from = String(m.role || m.from || m.sender || '');
      if (/reporter/i.test(from)) continue;
      var text = (/respond|crew|amb/i.test(from) ? 'Crew: ' : 'Dispatcher: ') + (m.text || '');
      if (text !== app.lastMessage) { app.lastMessage = text; vibrate(200); }
      showLine('dispatch', text);
      return;
    }
    showLine('dispatch', '');
  }

  function renderStep(inc) {
    var card = root.ResQCore.FIRST_AID_CARDS[inc.activeCardId];
    var steps = card ? card.steps : [];
    var taken = inc.stepsTaken || [];
    var index = 0;
    while (index < steps.length && (app.done[steps[index]] || taken.indexOf(steps[index]) !== -1)) index++;
    var step = steps[index];
    var text = step || (card ? 'All steps done. Stay on this screen.' : 'Help is being arranged. Stay on this screen.');

    setText($('stepCount'), step ? 'Step ' + (index + 1) + ' of ' + steps.length : '');
    setText($('stepText'), text);
    setText($('warning'), (card && card.warning) || '');
    $('doneBtn').hidden = !step;
    $('doneBtn').onclick = function () {
      app.done[step] = true;
      sendEvent({ action: 'step_taken', step: step, actor: 'Reporter' }).catch(function () {});
      render();
    };

    var key = (card ? card.id : '') + ':' + index;
    if (key !== app.spokenKey) {
      app.spokenKey = key;
      speak(text);
    }
  }

  function render() {
    var inc = incident();
    var closed = Boolean(inc && inc.status === 'resolved');
    $('ready').hidden = Boolean(app.mine);
    $('active').hidden = !app.mine || closed;
    $('closed').hidden = !closed;

    renderTop(inc);
    renderMessage(inc);

    var v = app.voiceInfo;
    $('talkBtn').textContent = app.typing ? 'Sending...' : voiceLabel('Talk to get help');
    $('talk2Btn').textContent = voiceLabel('Talk');
    $('talkBtn').disabled = app.typing || Boolean(v.busy);
    $('talk2Btn').disabled = Boolean(v.busy);
    $('sendBtn').disabled = app.typing;

    if (closed) {
      if (v.mode !== 'idle') app.voice.stop();
      stopSpeaking();
      showLine('caption', '');
      return;
    }
    $('bleedRow').hidden = !inc || !inc.bleedingState || inc.bleedingState === 'none';
    if (inc) renderStep(inc);
  }

  function startLocation() {
    if (!navigator.geolocation) { $('gpsNote').hidden = false; return; }
    var watch = navigator.geolocation.watchPosition(function (pos) {
      app.gps = { lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) };
      $('gpsNote').hidden = true;
      sendLateGps();
    }, function (err) {
      if (!app.gps) $('gpsNote').hidden = false;
      if (err && err.code === 1) {
        navigator.geolocation.clearWatch(watch);
        setTimeout(startLocation, 3000);
      }
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  }

  function init() {
    sync = root.ResQSync;
    app.voice = root.ResQGeminiLive.create({
      getFrameDataUrl: captureFrame,
      getActiveIncidentSummary: function () {
        var inc = incident();
        return inc ? { id: inc.id, title: inc.title, severity: inc.severity, bleedingState: inc.bleedingState } : null;
      },
      onStateChange: renderVoice,
      onToolCall: handleTool,
      onReply: function (text) {
        // A first-aid step being read takes priority over the reply.
        if (!app.speaking) speak(text);
      }
    });

    $('callBtn').addEventListener('click', call112);
    $('talkBtn').addEventListener('click', toggleVoice);
    $('talk2Btn').addEventListener('click', toggleVoice);
    $('camRetry').addEventListener('click', startCamera);
    $('flipBtn').addEventListener('click', function () {
      app.facing = app.facing === 'user' ? 'environment' : 'user';
      startCamera();
    });
    $('typeBtn').addEventListener('click', function () {
      $('typeForm').hidden = false;
      $('typeInput').focus();
    });
    $('typeForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var text = $('typeInput').value.trim();
      if (!text || app.typing || app.mine) return;
      app.voice.stop();
      sendTyped(text);
    });
    $('stillBtn').addEventListener('click', function () { reportBleeding('soaking'); });
    $('slowBtn').addEventListener('click', function () { reportBleeding('slowing'); });
    $('newBtn').addEventListener('click', reset);

    app.client = sync.createClient({
      role: 'reporter',
      onState: applyState,
      onStatus: function (mode) { app.socketUp = mode === 'live'; }
    });
    render();
    startCamera();
    startLocation();
    setInterval(uploadFrame, 1000);
    // Connected means the live socket is up, or HTTP polling answered recently.
    var startedAt = Date.now();
    setInterval(function () {
      var now = Date.now();
      $('conn').hidden = app.socketUp || now - (app.stateAt || startedAt) < 6000;
    }, 1000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
