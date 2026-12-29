// ResQLink responder phone. ES2015 only (Android 8.1 WebView).
(function (root) {
  'use strict';

  var UNIT_KEY = 'resqlink_responder_unit';
  var SEEN_KEY = 'resqlink_responder_seen_';
  var UNITS = ['AMB-01', 'AMB-02', 'RES-03'];
  var SEVERITY = { critical: 'Critical', high: 'Serious', medium: 'Moderate', low: 'Minor' };
  var BLEEDING = { soaking: 'bleeding through the cloth', flowing: 'still bleeding', slowing: 'bleeding slowing', controlled: 'bleeding stopped' };
  var BLEED_RANK = { flowing: 1, soaking: 2 };
  var NEXT = {
    assigned: ['accepted', 'Accept job'],
    accepted: ['en_route', 'Start driving'],
    en_route: ['on_site', 'I have arrived'],
    on_site: ['resolved', 'Job done']
  };

  var els = {};
  ['unitBtn', 'conn', 'banner', 'bannerTitle', 'bannerText', 'bannerOk', 'map', 'mapNote', 'idle', 'gpsNote', 'job', 'info',
    'sev', 'title', 'place', 'eta', 'notesBox', 'notes', 'stepsBox', 'steps', 'msg', 'msgFrom', 'msgText', 'replyForm',
    'replyInput', 'replyBtn', 'thumb', 'thumbImg', 'photo', 'photoImg', 'error', 'action', 'mapsLink', 'picker', 'pickList', 'setupLink'].forEach(function (id) {
    els[id] = document.getElementById(id);
  });

  var state = null;
  var client = null;
  var unitId = initialUnit();
  var jobId = null;
  var busy = false;
  var sending = false;
  var confirming = false;
  var confirmTimer = null;
  var audioCtx = null;
  var memory = {};

  var watchId = null;
  var gpsDenied = false;
  var gpsStatus = '';
  var myPos = null;
  var lastSent = 0;
  var sendTimer = null;

  var frameFor = '';
  var frameAt = 0;
  var frameLoading = false;
  var live = false;

  var map = null;
  var layer = null;
  var basemapAdded = false;
  var fitKey = '';
  var mapHeight = 0;

  function store(key, value) {
    try {
      if (value === undefined) return root.localStorage.getItem(key);
      root.localStorage.setItem(key, value);
    } catch (_) {}
    return null;
  }

  function initialUnit() {
    var m = /[?&]unit=([^&]+)/i.exec(root.location.search);
    var fromUrl = m ? m[1].toUpperCase() : '';
    if (UNITS.indexOf(fromUrl) !== -1) {
      store(UNIT_KEY, fromUrl);
      return fromUrl;
    }
    var saved = store(UNIT_KEY);
    return UNITS.indexOf(saved) !== -1 ? saved : '';
  }

  function byId(list, id) {
    for (var i = 0; list && i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  function currentUnit() {
    return state ? byId(state.units, unitId) : null;
  }

  function currentJob(unit) {
    return unit && unit.assignedIncidentId && unit.status !== 'available' ? byId(state.incidents, unit.assignedIncidentId) : null;
  }

  function show(el, on) {
    el.classList.toggle('hidden', !on);
  }

  // ---------- Alerts ----------

  function unlockAudio() {
    try {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      if (Ctx && !audioCtx) audioCtx = new Ctx();
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    } catch (_) {}
  }

  function beep() {
    try {
      unlockAudio();
      var now = audioCtx.currentTime;
      [880, 1175, 880, 1319].forEach(function (freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var at = now + i * 0.18;
        osc.frequency.value = freq;
        gain.gain.value = 0.25;
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(at);
        osc.stop(at + 0.14);
      });
    } catch (_) {}
  }

  function alertUser(title, text) {
    els.bannerTitle.textContent = title;
    els.bannerText.textContent = text;
    show(els.banner, true);
    var bridge = root.ResQNative;
    if (bridge && bridge.buzzEscalation) {
      try { bridge.buzzEscalation(); } catch (_) {}
    } else {
      beep();
      try { root.navigator.vibrate([300, 120, 300, 120, 500]); } catch (_) {}
    }
    var spoken = title + '. ' + text;
    try {
      if (bridge && bridge.speak) {
        bridge.speak(spoken);
      } else {
        root.speechSynthesis.cancel();
        root.speechSynthesis.speak(new root.SpeechSynthesisUtterance(spoken));
      }
    } catch (_) {}
  }

  // Compares the state with what this phone already announced. The record is saved, so
  // a reconnect or reload never repeats an alert.
  function checkAlerts(unit, job) {
    var key = SEEN_KEY + unit.id;
    var seen = memory[key] || null;
    if (!seen) {
      try { seen = JSON.parse(store(key)); } catch (_) {}
    }
    var first = !seen;
    if (!seen) seen = { job: '', esc: 0, bleed: 0, msgs: [] };

    var fresh = null;
    state.incidents.forEach(function (inc) {
      (inc.messages || []).forEach(function (m) {
        var mine = m.unitId === unit.id || (!m.unitId && job && inc.id === job.id);
        if (!mine || m.from !== 'operator' || seen.msgs.indexOf(m.id) !== -1) return;
        seen.msgs.push(m.id);
        if (!first) fresh = m;
      });
    });
    seen.msgs = seen.msgs.slice(-100);

    var jobKey = job ? job.id + '@' + job.createdAt : '';
    var esc = job ? job.escalationCount || 0 : 0;
    var bleed = job ? BLEED_RANK[job.bleedingState] || 0 : 0;
    var isNew = jobKey && jobKey !== seen.job;
    var worse = jobKey && !isNew && (esc > seen.esc || bleed > seen.bleed);
    seen.esc = isNew || !jobKey ? esc : Math.max(seen.esc, esc);
    seen.bleed = isNew || !jobKey ? bleed : Math.max(seen.bleed, bleed);
    seen.job = jobKey;
    memory[key] = seen;
    store(key, JSON.stringify(seen));

    if (isNew) {
      alertUser('New job', job.title + ', ' + job.locationName);
    } else if (worse) {
      alertUser('It is more urgent now', severityText(job) + '. ' + job.title);
    } else if (fresh) {
      alertUser('Message from dispatcher', fresh.text);
    }
  }

  // ---------- Screen ----------

  function severityText(job) {
    var parts = [SEVERITY[job.severity] || 'Moderate'];
    if (BLEEDING[job.bleedingState]) parts.push(BLEEDING[job.bleedingState]);
    if (job.peopleAffected > 1) parts.push(job.peopleAffected + ' people');
    return parts.join(' \u00b7 ');
  }

  function travelText(unit, job) {
    if (unit.status === 'on_site') return 'You are at the scene';
    var route = unit.route || {};
    var parts = [];
    if (route.distanceM) parts.push((route.distanceM / 1000).toFixed(1) + ' km');
    var min = unit.etaMin || route.durationMin;
    if (min) parts.push('about ' + Math.max(1, Math.round(min)) + ' min');
    return parts.join(' \u00b7 ');
  }

  function fillList(box, list, items) {
    list.textContent = '';
    items.forEach(function (text) {
      var li = document.createElement('li');
      li.textContent = text;
      list.appendChild(li);
    });
    show(box, items.length > 0);
  }

  function resetJobUi() {
    cancelConfirm();
    show(els.error, false);
    els.replyInput.value = '';
    els.info.scrollTop = 0;
    gpsDenied = false;
    myPos = null;
  }

  function cancelConfirm() {
    confirming = false;
    clearTimeout(confirmTimer);
  }

  function renderButton(unit) {
    var next = NEXT[unit.status];
    show(els.action, Boolean(next));
    els.action.disabled = busy;
    els.action.classList.toggle('confirm', confirming);
    els.action.textContent = busy ? 'Please wait...' : confirming ? 'Tap again to finish' : next ? next[1] : '';
  }

  function render() {
    var unit = currentUnit();
    els.unitBtn.textContent = unitId || 'Choose unit';
    if (!unit) return;
    var job = currentJob(unit);
    var id = job ? unit.id + job.id + '@' + job.createdAt : unit.id;
    if (id !== jobId) {
      if (jobId !== null) show(els.banner, false);
      jobId = id;
      resetJobUi();
    }
    checkAlerts(unit, job);

    show(els.idle, !job);
    els.idle.textContent = 'No job right now. Keep this screen open.';
    show(els.job, Boolean(job));
    syncGps(unit, job);
    syncFrame(job);

    if (job) {
      els.sev.textContent = severityText(job);
      els.sev.classList.toggle('urgent', job.severity === 'critical' || job.severity === 'high');
      els.title.textContent = job.title;
      els.place.textContent = job.locationApprox ? 'Exact location unknown. Ask the dispatcher.' : job.locationName;
      els.place.classList.toggle('warn', Boolean(job.locationApprox));
      els.eta.textContent = travelText(unit, job);
      fillList(els.notesBox, els.notes, (job.observations || []).slice(-3).reverse().map(function (o) { return o.text; }));
      fillList(els.stepsBox, els.steps, job.stepsTaken || []);

      var messages = (job.messages || []).filter(function (m) { return m.from !== 'responder'; });
      var last = messages[messages.length - 1];
      show(els.msg, Boolean(last));
      if (last) {
        els.msgFrom.textContent = last.from === 'reporter' ? 'Caller:' : 'Dispatcher:';
        els.msgText.textContent = last.text;
      }
      renderButton(unit);
      els.mapsLink.href = 'https://www.google.com/maps/dir/?api=1&destination=' +
        encodeURIComponent(job.lat + ',' + job.lng) + '&travelmode=driving';
    }
    drawMap();
  }

  // ---------- Camera picture ----------

  function showFrame(frame) {
    if (!frame || frame.incidentId !== frameFor || String(frame.dataUrl).indexOf('data:image/') !== 0) return;
    if ((frame.at || 0) < frameAt) return;
    frameAt = frame.at || 0;
    els.thumbImg.src = frame.dataUrl;
    els.photoImg.src = frame.dataUrl;
    show(els.thumb, true);
  }

  function loadFrame() {
    if (frameLoading || !frameFor) return;
    frameLoading = true;
    function done(frame) {
      frameLoading = false;
      showFrame(frame);
    }
    root.ResQSync.getFrame(frameFor).then(done).catch(function () { done(null); });
  }

  function syncFrame(job) {
    var id = job ? job.id : '';
    if (id === frameFor) return;
    frameFor = id;
    frameAt = 0;
    show(els.thumb, false);
    show(els.photo, false);
    els.thumbImg.removeAttribute('src');
    els.photoImg.removeAttribute('src');
    loadFrame();
  }

  // ---------- Map ----------

  function dot(at, color) {
    root.L.circleMarker(at, { radius: 9, color: '#fff', weight: 3, fillColor: color, fillOpacity: 1 }).addTo(layer);
  }

  function mapFailed() {
    show(els.mapNote, true);
  }

  function drawMap() {
    var L = root.L;
    var unit = currentUnit();
    if (!L || !unit) return;
    try {
      var job = currentJob(unit);
      var center = state.siteMeta && state.siteMeta.center;
      var me = myPos || (typeof unit.lat === 'number' ? [unit.lat, unit.lng] : center);
      if (!map) {
        map = L.map(els.map, { zoomControl: false }).setView(me, 14);
        layer = L.layerGroup().addTo(map);
      }
      if (!basemapAdded && root.ResQMap && L.maplibreGL) {
        basemapAdded = true;
        root.ResQMap.addBasemap(map, mapFailed);
      }
      if (els.map.clientHeight !== mapHeight) {
        mapHeight = els.map.clientHeight;
        map.invalidateSize();
        fitKey = '';
      }
      layer.clearLayers();
      var coords = job && unit.route && unit.route.coords;
      if (coords && coords.length > 1) L.polyline(coords, { color: '#1d4ed8', weight: 5 }).addTo(layer);
      if (job) dot([job.lat, job.lng], '#c81e1e');
      dot(me, '#1d4ed8');

      var key = jobId + (coords ? '+route' : '') + (job ? '' : me.join());
      if (key !== fitKey) {
        fitKey = key;
        if (job) {
          map.fitBounds(L.latLngBounds((coords || []).concat([[job.lat, job.lng], me])), { paddingTopLeft: [24, 48], paddingBottomRight: [24, 24], maxZoom: 16, animate: false });
        } else {
          map.setView(me, 14, { animate: false });
        }
      }
    } catch (_) {
      mapFailed();
    }
  }

  // ---------- GPS ----------

  function stopGps() {
    if (watchId !== null) root.navigator.geolocation.clearWatch(watchId);
    watchId = null;
    clearTimeout(sendTimer);
    sendTimer = null;
  }

  function syncGps(unit, job) {
    var wanted = job && (unit.status === 'en_route' || unit.status === 'on_site');
    var status = wanted ? unit.status : '';
    if (status !== gpsStatus) {
      gpsStatus = status;
      gpsDenied = false;
    }
    if (!wanted) {
      stopGps();
      show(els.gpsNote, false);
      return;
    }
    if (!root.navigator.geolocation) gpsDenied = true;
    show(els.gpsNote, gpsDenied);
    if (watchId !== null || gpsDenied) return;
    watchId = root.navigator.geolocation.watchPosition(onPosition, onGpsError, {
      enableHighAccuracy: true, maximumAge: 5000, timeout: 20000
    });
  }

  function onPosition(pos) {
    if (watchId === null) return;
    myPos = [pos.coords.latitude, pos.coords.longitude];
    show(els.gpsNote, false);
    drawMap();
    if (!sendTimer) sendTimer = setTimeout(sendPosition, Math.max(0, lastSent + 5000 - Date.now()));
  }

  function sendPosition() {
    sendTimer = null;
    if (watchId === null || !myPos) return;
    lastSent = Date.now();
    root.ResQSync.updateUnitLocation(unitId, myPos[0], myPos[1]).then(apply).catch(function () {});
  }

  function onGpsError(err) {
    if (!err || err.code === 3) return; // a timeout: the watch keeps trying
    show(els.gpsNote, true);
    if (err.code === 1) {
      gpsDenied = true;
      stopGps();
    }
  }

  // ---------- Actions ----------

  function apply(res) {
    if (res && res.state) {
      state = res.state;
      render();
    }
  }

  function fail(text) {
    els.error.textContent = text;
    show(els.error, true);
  }

  function onAction() {
    var unit = currentUnit();
    var next = unit && NEXT[unit.status];
    if (busy || !next) return;
    if (next[0] === 'resolved' && !confirming) {
      confirming = true;
      confirmTimer = setTimeout(function () {
        confirming = false;
        render();
      }, 4000);
      renderButton(unit);
      return;
    }
    cancelConfirm();
    busy = true;
    show(els.error, false);
    renderButton(unit);
    function done(res) {
      busy = false;
      apply(res);
      render();
    }
    root.ResQSync.updateUnitStatus(unit.id, { status: next[0] }).then(done).catch(function () {
      done(null);
      fail('That did not go through. Check the connection and tap again.');
    });
  }

  function onReply(ev) {
    ev.preventDefault();
    var unit = currentUnit();
    var text = els.replyInput.value.trim();
    if (sending || !text || !unit || !unit.assignedIncidentId) return;
    sending = true;
    els.replyBtn.disabled = true;
    show(els.error, false);
    function done() {
      sending = false;
      els.replyBtn.disabled = false;
    }
    root.ResQSync.sendMessage({ incidentId: unit.assignedIncidentId, unitId: unit.id, from: 'responder', text: text }).then(function (res) {
      done();
      if (els.replyInput.value.trim() === text) els.replyInput.value = '';
      els.replyBtn.textContent = 'Sent';
      setTimeout(function () { els.replyBtn.textContent = 'Send'; }, 2000);
      apply(res);
    }).catch(function () {
      done();
      fail('Your reply was not sent. Tap Send to try again.');
    });
  }

  // ---------- Unit picker ----------

  function openPicker() {
    els.pickList.textContent = '';
    UNITS.forEach(function (id) {
      var unit = state ? byId(state.units, id) : null;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pick' + (id === unitId ? ' current' : '');
      var name = document.createElement('b');
      name.textContent = id;
      var base = document.createElement('span');
      base.textContent = unit ? unit.baseName : '';
      btn.appendChild(name);
      btn.appendChild(base);
      btn.addEventListener('click', function () { chooseUnit(id); });
      els.pickList.appendChild(btn);
    });
    show(els.picker, true);
  }

  function chooseUnit(id) {
    show(els.picker, false);
    if (id === unitId) return;
    stopGps();
    show(els.banner, false);
    unitId = id;
    jobId = null;
    resetJobUi();
    store(UNIT_KEY, id);
    if (client) client.setUnitId(id);
    render();
  }

  // ---------- Start ----------

  els.unitBtn.addEventListener('click', openPicker);
  els.bannerOk.addEventListener('click', function () { show(els.banner, false); });
  els.action.addEventListener('click', onAction);
  els.replyForm.addEventListener('submit', onReply);
  document.addEventListener('click', unlockAudio);
  if (root.ResQNative && root.ResQNative.openSetup) {
    show(els.setupLink, true);
    els.setupLink.addEventListener('click', function () {
      try { root.ResQNative.openSetup(); } catch (_) {}
    });
  }
  // The map scripts load after this one. Draw when they arrive.
  root.addEventListener('load', function () {
    if (!root.L || !root.L.maplibreGL || !root.ResQMap) mapFailed();
    drawMap();
  });
  root.addEventListener('resize', drawMap);
  els.thumb.addEventListener('click', function () { show(els.photo, true); });
  els.photo.addEventListener('click', function () { show(els.photo, false); });
  // Frames arrive over the live connection. Without it, ask for them.
  setInterval(function () {
    if (!live) loadFrame();
  }, 3000);

  render();
  if (!unitId) openPicker();
  client = root.ResQSync.createClient({
    role: 'responder',
    unitId: unitId,
    onState: function (next) {
      var first = !state;
      state = next;
      render();
      if (first && !els.picker.classList.contains('hidden')) openPicker();
    },
    onFrame: showFrame,
    onStatus: function (mode) {
      live = mode === 'live';
      els.conn.textContent = mode === 'live' ? 'Connected' : 'Reconnecting';
      els.conn.classList.toggle('bad', mode !== 'live');
    }
  });
})(window);
