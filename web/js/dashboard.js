// ResQLink web dispatcher.
(function () {
  'use strict';
  var Core = window.ResQCore;
  var Sync = window.ResQSync;
  var $ = function (id) { return document.getElementById(id); };

  var state = null;
  var selectedId = null;
  var known = null;          // report ids already seen (null before the first state)
  var fresh = {};            // new urgent reports not yet opened
  var frames = {};           // incidentId -> {dataUrl, at}
  var coverage = null;       // {id, key, options, error}
  var coverageLoading = '';
  var drafts = {};
  var busyDispatch = false;
  var previewUnit = null;
  var lastHtml = {};

  var map = null;
  var layers = null;
  var fitKey = '';

  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Replaces content only when it changed, and keeps keyboard focus on the same control.
  function setHtml(id, html) {
    if (lastHtml[id] === html) return;
    lastHtml[id] = html;
    var box = $(id);
    var active = document.activeElement;
    var key = active && box.contains(active) ? active.getAttribute('data-key') : null;
    box.innerHTML = html;
    if (key) {
      var next = box.querySelector('[data-key="' + CSS.escape(key) + '"]');
      if (next) next.focus({ preventScroll: true });
    }
  }

  function findIncident(id) {
    return state ? state.incidents.filter(function (i) { return i.id === id; })[0] : null;
  }
  function findUnit(id) {
    return state ? state.units.filter(function (u) { return u.id === id; })[0] : null;
  }

  function ago(at) {
    var min = Math.max(0, Math.floor((Date.now() - at) / 60000));
    if (min < 1) return 'just now';
    if (min < 60) return min + ' min ago';
    return Math.floor(min / 60) + ' h ago';
  }
  function clock(at) {
    return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function about(min) { return 'about ' + Math.max(1, Math.round(min)) + ' min'; }

  var SEVERITY = { critical: 'Critical', high: 'Urgent', medium: 'Moderate', low: 'Minor' };
  var BLEEDING = {
    flowing: 'Still bleeding', soaking: 'Bleeding through the cloth',
    slowing: 'Bleeding is slowing', controlled: 'Bleeding stopped'
  };
  var UNIT_STATUS = {
    assigned: 'Sent, waiting for the crew', accepted: 'Crew accepted', en_route: 'On the way',
    on_site: 'On site', resolved: 'Finished'
  };
  function severity(inc) {
    var urgent = inc.severity === 'critical' || inc.severity === 'high';
    return '<span class="' + (urgent ? 'red' : 'mut') + '">' + (SEVERITY[inc.severity] || 'Moderate') + '</span>';
  }
  function unitName(u) { return u.callsign || u.id; }

  function unitLine(u) {
    var text = unitName(u) + ': ' + (UNIT_STATUS[u.status] || u.status);
    if (u.status !== 'on_site' && u.etaMin) text += ', ' + about(u.etaMin);
    return text;
  }

  /* ---------- report list ---------- */

  function row(inc) {
    var unit = inc.assignedUnitId && findUnit(inc.assignedUnitId);
    var second = [];
    if (inc.status === 'resolved') second.push('Closed');
    else {
      if (BLEEDING[inc.bleedingState]) second.push(BLEEDING[inc.bleedingState]);
      second.push(ago(inc.createdAt));
    }
    var cls = 'row' + (inc.id === selectedId ? ' selected' : '') + (fresh[inc.id] ? ' fresh' : '');
    return '<li><button type="button" class="' + cls + '" data-key="' + esc(inc.id) + '" aria-current="' + (inc.id === selectedId) + '">' +
      severity(inc) + (fresh[inc.id] ? ' <span class="red">· New</span>' : '') +
      '<b>' + esc(inc.title) + '</b><span class="mut">' + esc(second.join(' · ')) + '</span>' +
      (unit && inc.status !== 'resolved' ? '<br><span>' + esc(unitLine(unit)) + '</span>' : '') +
      '</button></li>';
  }

  function renderList() {
    var all = state.incidents;
    var open = all.filter(function (i) { return i.status !== 'resolved'; });
    var closed = all.filter(function (i) { return i.status === 'resolved'; });
    $('empty').hidden = all.length > 0;
    $('openCount').textContent = open.length ? open.length + ' open' : '';
    setHtml('openList', open.map(row).join(''));
    $('closed').hidden = !closed.length;
    $('closedSummary').textContent = 'Closed (' + closed.length + ')';
    setHtml('closedList', closed.map(row).join(''));
  }

  /* ---------- detail ---------- */

  function reasons(inc) {
    return (inc.priorityReasons || []).filter(function (r) {
      return !/^(Base severity|Resolved)/.test(r);
    }).map(function (r) {
      return r.replace(/\s*\(\+\d+\)$/, '')
        .replace(/^Live scene escalation.*/, 'The situation got worse')
        .replace(/^Waiting (\d+)m unassigned/, 'Waiting $1 min for a unit')
        .replace(/\s*\(monitoring\)/, '')
        .replace('Active continuous bleeding', 'Bleeding has not stopped')
        .replace('Bleeding controlled', 'Bleeding stopped');
    });
  }

  function list(items) {
    return '<ul>' + items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>';
  }

  function renderDetail() {
    var inc = findIncident(selectedId);
    $('noSel').hidden = !!inc;
    $('sel').hidden = !inc;
    if (!inc) return;
    var people = inc.peopleAffected || 1;
    var why = reasons(inc);
    setHtml('info', severity(inc) + '<div class="title"><b>' + esc(inc.title) + '</b></div>' +
      '<div class="mut">' + esc(inc.locationName) + ' · ' + people + (people === 1 ? ' person' : ' people') + '</div>' +
      (inc.locationApprox ? '<div class="red">Exact location unknown</div>' : '') +
      (why.length ? list(why) : ''));

    var obs = (inc.observations || []).slice(-6).map(function (o) { return o.text || String(o); });
    var steps = inc.stepsTaken || [];
    setHtml('notes', (obs.length ? '<h3>Noted by the caller and AI</h3>' + list(obs) : '') +
      (steps.length ? '<h3>First aid done</h3>' + list(steps) : ''));

    renderCamera();
    renderSend(inc);

    setHtml('messages', (inc.messages || []).map(function (m) {
      var who = m.from === 'operator' ? 'You' : m.from === 'reporter' ? 'Reporter' : m.from;
      return '<li><b>' + esc(who) + '</b> <span class="mut">' + esc(clock(m.at)) + '</span><br>' + esc(m.text) + '</li>';
    }).join(''));

    var activity = (state.timeline || []).filter(function (t) { return t.incidentId === inc.id; }).reverse();
    setHtml('activityList', activity.length ? activity.map(function (t) {
      return '<li><span class="mut">' + esc(clock(t.at)) + '</span> ' + esc(t.summary) + '</li>';
    }).join('') : '<li class="mut">Nothing yet.</li>');
  }

  function renderCamera() {
    var frame = frames[selectedId];
    $('camImg').hidden = !frame;
    $('camNone').hidden = !!frame;
    if (frame && $('camImg').getAttribute('src') !== frame.dataUrl) $('camImg').src = frame.dataUrl;
    if (!frame) $('camImg').removeAttribute('src');
  }

  function coverageSentence(o) {
    if (o.newlyUncoveredNames.length) return '<small class="red">Leaves ' + esc(o.newlyUncoveredNames.join(' and ')) + ' uncovered</small>';
    if (o.newlyDegradedNames.length) return '<small class="mut">Slower cover in ' + esc(o.newlyDegradedNames.join(' and ')) + '</small>';
    return '<small class="mut">All areas stay covered</small>';
  }

  function renderSend(inc) {
    if (inc.status === 'resolved') { setHtml('send', '<p class="assigned">This report is closed.</p>'); return; }
    var unit = inc.assignedUnitId && findUnit(inc.assignedUnitId);
    if (unit) { setHtml('send', '<p class="assigned"><b>' + esc(unitLine(unit)) + '</b></p>'); return; }
    var html = '<h3>Send a unit</h3>';
    var c = coverage && coverage.id === inc.id ? coverage : null;
    if (!c) html += '<p class="mut">Checking units…</p>';
    else if (c.error) html += '<p class="err">Could not load the units. ' + esc(c.error) + '</p><button type="button" data-retry data-key="retry">Try again</button>';
    else if (!c.options.length) html += '<p class="mut">No unit is free right now.</p>';
    else html += c.options.map(function (o) {
      return '<div class="unit" data-preview="' + esc(o.unitId) + '"><span><b>' + esc(o.callsign || o.unitId) + '</b> · ' + about(o.etaMin) +
        (o.suggested ? ' · Suggested' : '') + coverageSentence(o) +
        (o.kits <= 0 ? '<small class="red">No kits left</small>' : '') +
        '</span><button type="button" class="' + (o.suggested ? '' : 'sec') + '" data-unit="' + esc(o.unitId) + '" data-key="' + esc(o.unitId) + '"' +
        (busyDispatch ? ' disabled' : '') + ' aria-label="Send ' + esc(o.callsign || o.unitId) + '">Send</button></div>';
    }).join('');
    setHtml('send', html);
  }

  function loadCoverage(force) {
    var inc = findIncident(selectedId);
    if (!inc || inc.assignedUnitId || inc.status === 'resolved') return;
    // Refetch only when something that changes the answer changes.
    var key = [inc.id, inc.severity, inc.bleedingState].concat(state.units.map(function (u) {
      return [u.id, u.status, u.kits, Number(u.lat).toFixed(3), Number(u.lng).toFixed(3)].join(',');
    })).join('|');
    if (coverageLoading === key || (!force && coverage && coverage.key === key)) return;
    coverageLoading = key;
    var done = function (result) {
      if (coverageLoading !== key) return;
      coverageLoading = '';
      coverage = result;
      renderDetail();
    };
    Sync.getCoverage(inc.id).then(function (data) {
      done({ id: inc.id, key: key, options: data.options || [] });
    }, function () {
      done({ id: inc.id, key: key, options: [], error: 'Check the connection.' });
    });
  }

  function loadFrame(id) {
    var inc = findIncident(id);
    if (!inc) return;
    Sync.getFrame(id).then(function (data) {
      if (!data || !data.dataUrl || (frames[id] && frames[id].at > data.at)) return;
      frames[id] = { dataUrl: data.dataUrl, at: data.at };
      if (id === selectedId) renderCamera();
    }).catch(function () {}); // 404 means no image yet
  }

  function select(id) {
    if (id === selectedId) return;
    if (selectedId) drafts[selectedId] = $('msgInput').value;
    selectedId = id;
    delete fresh[id];
    previewUnit = null;
    $('msgInput').value = drafts[id] || '';
    $('sendError').textContent = '';
    $('msgError').textContent = '';
    $('activity').open = false;
    document.querySelector('.detail').scrollTop = 0;
    render();
    if (id) loadFrame(id);
  }

  /* ---------- map ---------- */

  function initMap() {
    if (!window.L) { $('mapNote').hidden = false; return; }
    map = window.L.map('map').setView(Core.SITE_META.center, Core.SITE_META.zoom);
    var fail = function () { $('mapNote').hidden = false; };
    if (window.ResQMap) window.ResQMap.addBasemap(map, fail); else fail();
    layers = { areas: L.layerGroup().addTo(map), routes: L.layerGroup().addTo(map), pins: L.layerGroup().addTo(map) };
    if (window.ResizeObserver) new ResizeObserver(function () { map.invalidateSize(); }).observe($('map'));
  }

  function icon(cls, text, w) {
    return L.divIcon({ className: cls, html: esc(text), iconSize: [w, 22], iconAnchor: [w / 2, 11] });
  }

  function renderAreas() {
    if (!map) return;
    layers.areas.clearLayers();
    if (!previewUnit || !coverage || coverage.id !== selectedId) return;
    var option = coverage.options.filter(function (o) { return o.unitId === previewUnit; })[0];
    if (!option) return;
    option.zonesAfter.forEach(function (z) {
      if (z.status !== 'uncovered') return;
      L.circle([z.lat, z.lng], { radius: z.radiusM, color: '#c81e1e', fillOpacity: 0.25, weight: 2, interactive: false }).addTo(layers.areas);
    });
  }

  function renderMap() {
    if (!map || !state) return;
    layers.pins.clearLayers();
    layers.routes.clearLayers();
    state.incidents.forEach(function (inc) {
      if (inc.status === 'resolved' && inc.id !== selectedId) return;
      var minor = inc.severity !== 'critical' && inc.severity !== 'high';
      L.marker([inc.lat, inc.lng], {
        icon: icon('pin' + (minor ? ' minor' : '') + (inc.id === selectedId ? ' on' : '') + (inc.locationApprox ? ' hollow' : ''), '!', 22),
        title: inc.title, alt: inc.title, zIndexOffset: inc.id === selectedId ? 1000 : 500
      }).on('click', function () { select(inc.id); }).addTo(layers.pins);
    });
    state.units.forEach(function (u) {
      L.marker([u.lat, u.lng], { icon: icon('unit-pin', unitName(u), 58), title: unitName(u), alt: unitName(u) }).addTo(layers.pins);
      var coords = u.route && u.route.coords;
      if (coords && coords.length > 1) {
        var active = u.assignedIncidentId === selectedId;
        L.polyline(coords, { color: '#1d4ed8', weight: active ? 6 : 3, opacity: active ? 0.9 : 0.45, interactive: false }).addTo(layers.routes);
      }
    });
    renderAreas();
    fitMap();
  }

  // Moves the view only when the selection or the assignment changes.
  function fitMap() {
    var inc = findIncident(selectedId);
    var unit = inc && inc.assignedUnitId && findUnit(inc.assignedUnitId);
    var route = unit && unit.route && unit.route.coords;
    var key = inc ? [inc.id, inc.assignedUnitId || '', route ? 'r' : ''].join('|') : 'all';
    if (key === fitKey) return;
    fitKey = key;
    var points = [];
    if (inc) {
      points.push([inc.lat, inc.lng]);
      if (unit) points.push([unit.lat, unit.lng]);
      else state.units.forEach(function (u) { if (u.status === 'available') points.push([u.lat, u.lng]); });
      if (route) points = points.concat(route);
    } else {
      state.units.concat(state.incidents).forEach(function (p) { points.push([p.lat, p.lng]); });
    }
    if (!inc && !state.incidents.length) map.setView((state.siteMeta || Core.SITE_META).center, (state.siteMeta || Core.SITE_META).zoom, { animate: false });
    else if (points.length) map.fitBounds(points, { padding: [40, 40], maxZoom: 15, animate: false });
  }

  function setPreview(e) {
    var el = e.target.closest ? e.target.closest('[data-preview]') : null;
    var id = el ? el.getAttribute('data-preview') : null;
    if (id === previewUnit) return;
    previewUnit = id;
    renderAreas();
  }
  function clearPreview(e) {
    if (e.relatedTarget && $('send').contains(e.relatedTarget)) return;
    previewUnit = null;
    renderAreas();
  }

  /* ---------- sound ---------- */

  var audio = null;
  var lastBeep = 0;
  function unlockAudio() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audio) audio = new Ctx();
    if (audio.state === 'suspended') audio.resume();
  }
  function beep() {
    if (!audio || audio.state !== 'running' || Date.now() - lastBeep < 3000) return;
    lastBeep = Date.now();
    [0, 0.25].forEach(function (delay) {
      var osc = audio.createOscillator();
      var gain = audio.createGain();
      var t = audio.currentTime + delay;
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.2, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + 0.2);
    });
  }

  /* ---------- state ---------- */

  function render() {
    if (!state) return;
    renderList();
    renderDetail();
    renderMap();
    loadCoverage(false);
  }

  function applyState(next) {
    if (!next || !next.incidents || !next.units) return;
    state = next; // incidents arrive already sorted by server priority
    var first = known === null;
    var autoSelect = null;
    var ids = {};
    next.incidents.forEach(function (inc) {
      ids[inc.id] = true;
      var urgent = (inc.severity === 'critical' || inc.severity === 'high') && inc.status !== 'resolved';
      if (first || known[inc.id] || !urgent) return;
      if (!selectedId && !autoSelect) autoSelect = inc.id;
      else fresh[inc.id] = true;
      if (inc.severity === 'critical') beep();
    });
    known = ids;
    if (selectedId && !ids[selectedId]) {
      selectedId = null;
      $('msgInput').value = '';
    }
    if (autoSelect) select(autoSelect);
    else render();
    refreshFrame();
  }

  // Without the live socket, frames arrive only by asking. The state says when there is a newer one.
  function refreshFrame() {
    var inc = findIncident(selectedId);
    if (!inc) return;
    var frame = frames[inc.id];
    if (frame && frame.at < inc.createdAt) { delete frames[inc.id]; frame = null; renderCamera(); } // left from a cleared board
    if (inc.frameAt && (!frame || inc.frameAt > frame.at)) loadFrame(inc.id);
  }

  function refreshState() {
    return Sync.getState().then(applyState, function () {});
  }

  /* ---------- actions ---------- */

  function onListClick(e) {
    var btn = e.target.closest('.row');
    if (btn) select(btn.getAttribute('data-key'));
  }

  function onSendClick(e) {
    if (e.target.closest('[data-retry]')) { coverage = null; renderDetail(); loadCoverage(true); return; }
    var btn = e.target.closest('[data-unit]');
    if (!btn || busyDispatch) return;
    var incidentId = selectedId;
    busyDispatch = true;
    previewUnit = null;
    $('sendError').textContent = '';
    renderDetail();
    renderAreas();
    Sync.dispatch({ incidentId: incidentId, unitId: btn.getAttribute('data-unit') }).then(function (res) {
      busyDispatch = false;
      if (res && res.state) applyState(res.state); else refreshState();
    }, function (err) {
      busyDispatch = false;
      if (selectedId === incidentId) {
        $('sendError').textContent = 'The unit was not sent. ' + (err && err.status ? err.message : 'Check the connection and try again.');
      }
      coverage = null;
      render();
    });
  }

  function onMessage(e) {
    e.preventDefault();
    var text = $('msgInput').value.trim();
    var incidentId = selectedId;
    if (!text || !incidentId || $('msgBtn').disabled) return;
    $('msgBtn').disabled = true;
    $('msgError').textContent = '';
    Sync.sendMessage({ incidentId: incidentId, from: 'operator', text: text }).then(function (res) {
      $('msgBtn').disabled = false;
      if (selectedId === incidentId) {
        if ($('msgInput').value.trim() === text) $('msgInput').value = '';
      } else delete drafts[incidentId];
      if (res && res.state) applyState(res.state); else refreshState();
    }, function () {
      $('msgBtn').disabled = false;
      if (selectedId === incidentId) $('msgError').textContent = 'Message not sent. Try again.';
    });
  }

  function confirmClear(show) {
    $('clearConfirm').hidden = !show;
    $('clearBtn').hidden = show;
    $(show ? 'clearNo' : 'clearBtn').focus();
  }

  function clearBoard() {
    $('clearYes').disabled = true;
    $('clearError').textContent = '';
    Sync.resetDemo({ preset: 'live' }).then(function (res) {
      $('clearYes').disabled = false;
      confirmClear(false);
      frames = {}; drafts = {}; fresh = {}; coverage = null; known = null; fitKey = '';
      select(null);
      if (res && res.state) applyState(res.state); else refreshState();
    }, function () {
      $('clearYes').disabled = false;
      confirmClear(false);
      $('clearError').textContent = 'Board not cleared. Try again.';
    });
  }

  function toggleLink(open) {
    $('linkBox').hidden = !open;
    $('linkBtn').setAttribute('aria-expanded', String(open));
    if (!open) return;
    var url = location.origin + '/reporter';
    $('reporterUrl').href = url;
    $('reporterUrl').textContent = url;
    try { $('qr').innerHTML = window.ResQQR.toSvg(url, { ecLevel: 'M' }); }
    catch (_) { $('qr').textContent = ''; }
  }

  function boot() {
    try { initMap(); } catch (_) { map = null; $('mapNote').hidden = false; }
    $('openList').addEventListener('click', onListClick);
    $('closedList').addEventListener('click', onListClick);
    $('send').addEventListener('click', onSendClick);
    $('send').addEventListener('mouseover', setPreview);
    $('send').addEventListener('focusin', setPreview);
    $('send').addEventListener('mouseleave', clearPreview);
    $('send').addEventListener('focusout', clearPreview);
    $('msgForm').addEventListener('submit', onMessage);
    $('clearBtn').addEventListener('click', function () { confirmClear(true); });
    $('clearNo').addEventListener('click', function () { confirmClear(false); });
    $('clearYes').addEventListener('click', clearBoard);
    $('linkBtn').addEventListener('click', function () { toggleLink($('linkBox').hidden); });
    document.addEventListener('keydown', function (e) {
      unlockAudio();
      if (e.key === 'Escape' && !$('linkBox').hidden) { toggleLink(false); $('linkBtn').focus(); }
    });
    document.addEventListener('pointerdown', unlockAudio);

    Sync.createClient({
      role: 'dashboard',
      onState: applyState,
      onFrame: function (msg) {
        if (!msg || !msg.incidentId || !msg.dataUrl) return;
        frames[msg.incidentId] = { dataUrl: msg.dataUrl, at: msg.at || Date.now() };
        if (msg.incidentId === selectedId) renderCamera();
      },
      onAlert: function (msg) { if (msg && msg.level === 'critical') beep(); },
      onStatus: function (mode) {
        $('conn').textContent = mode === 'live' ? '' :
          mode === 'polling' ? 'Updates every few seconds' : 'Connection lost. Reconnecting…';
      }
    });

    // Keep "2 min ago" current.
    setInterval(function () { if (state) renderList(); }, 30000);
  }

  boot();
})();
