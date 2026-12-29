// ResQLink Responder Field Unit UI — STRICT ES2015 (Android 8.1 Chrome ~61 WebView safe).
// Zero camera, zero microphone, zero WebRTC. Uses lightweight SVG map with optional Leaflet tiles.
(function (root) {
  'use strict';

  var STORAGE_UNIT_KEY = 'resqlink_responder_unit';
  var VALID_UNITS = ['AMB-01', 'AMB-02', 'RES-03'];

  var els = {
    unitSelect: document.getElementById('unitSelect'),
    kitBadge: document.getElementById('kitBadge'),
    connPill: document.getElementById('connPill'),
    connLabel: document.getElementById('connLabel'),
    btnCall112: document.getElementById('btnCall112'),
    btnSetup: document.getElementById('btnSetup'),

    escalationBanner: document.getElementById('escalationBanner'),
    escalationTag: document.getElementById('escalationTag'),
    escalationTime: document.getElementById('escalationTime'),
    escalationTitle: document.getElementById('escalationTitle'),
    escalationDetail: document.getElementById('escalationDetail'),
    btnAckAlert: document.getElementById('btnAckAlert'),
    btnSpeakAlert: document.getElementById('btnSpeakAlert'),

    standbyView: document.getElementById('standbyView'),
    standbyUnitName: document.getElementById('standbyUnitName'),
    standbyBaseName: document.getElementById('standbyBaseName'),
    standbyCoords: document.getElementById('standbyCoords'),
    standbyCrew: document.getElementById('standbyCrew'),
    standbyKitsText: document.getElementById('standbyKitsText'),
    standbyCaps: document.getElementById('standbyCaps'),
    queueCountBadge: document.getElementById('queueCountBadge'),
    standbyQueueList: document.getElementById('standbyQueueList'),

    missionView: document.getElementById('missionView'),
    missionId: document.getElementById('missionId'),
    missionSev: document.getElementById('missionSev'),
    missionPriority: document.getElementById('missionPriority'),
    missionUnitStatus: document.getElementById('missionUnitStatus'),
    missionTitle: document.getElementById('missionTitle'),
    missionLocation: document.getElementById('missionLocation'),
    missionBleedPill: document.getElementById('missionBleedPill'),
    missionPeoplePill: document.getElementById('missionPeoplePill'),

    routeCorridor: document.getElementById('routeCorridor'),
    btnToggleMap: document.getElementById('btnToggleMap'),
    routeDistance: document.getElementById('routeDistance'),
    routeEta: document.getElementById('routeEta'),
    routeProgressVal: document.getElementById('routeProgressVal'),
    svgMapWrap: document.getElementById('svgMapWrap'),
    leafletMapWrap: document.getElementById('leafletMapWrap'),
    mapNotice: document.getElementById('mapNotice'),
    routeProgressFill: document.getElementById('routeProgressFill'),
    btnSimStep: document.getElementById('btnSimStep'),

    actionHint: document.getElementById('actionHint'),
    btnAccept: document.getElementById('btnAccept'),
    btnEnRoute: document.getElementById('btnEnRoute'),
    btnOnSite: document.getElementById('btnOnSite'),
    btnResolved: document.getElementById('btnResolved'),

    priorityReasonsList: document.getElementById('priorityReasonsList'),
    firstAidBlock: document.getElementById('firstAidBlock'),
    faBadge: document.getElementById('faBadge'),
    faTitle: document.getElementById('faTitle'),
    faWarning: document.getElementById('faWarning'),
    faSteps: document.getElementById('faSteps'),
    stepsTakenList: document.getElementById('stepsTakenList'),
    observationsBlock: document.getElementById('observationsBlock'),
    observationsList: document.getElementById('observationsList'),
    agencyChips: document.getElementById('agencyChips'),

    msgCountBadge: document.getElementById('msgCountBadge'),
    messagesList: document.getElementById('messagesList'),
    customReplyForm: document.getElementById('customReplyForm'),
    customReplyInput: document.getElementById('customReplyInput'),

    toast: document.getElementById('toast')
  };

  var state = null;
  var client = null;
  var selectedUnitId = resolveInitialUnit();
  var busyAction = false;
  var toastTimer = null;
  var audioCtx = null;

  // Track last-seen mission state to detect new dispatches, bleeding escalations & operator messages.
  var initializedUnit = null;
  var prevAssignedId = null;
  var prevBleedState = null;
  var prevEscalationCount = 0;
  var prevOpMsgCount = 0;
  var lastAlertSpeech = '';

  // Optional Leaflet state (loaded lazily ONLY if user toggles OSM Tiles).
  var mapMode = 'svg';
  var leafletLoading = false;
  var leafletMap = null;
  var leafletRouteLine = null;
  var leafletBaseMarker = null;
  var leafletDestMarker = null;
  var leafletUnitMarker = null;

  function resolveInitialUnit() {
    var fromQuery = '';
    try {
      var m = /[?&]unit=([^&]+)/i.exec(root.location ? root.location.search : '');
      if (m && m[1]) fromQuery = decodeURIComponent(m[1]).toUpperCase();
    } catch (_) {}
    if (VALID_UNITS.indexOf(fromQuery) !== -1) {
      saveUnitId(fromQuery);
      return fromQuery;
    }
    try {
      var saved = root.localStorage ? root.localStorage.getItem(STORAGE_UNIT_KEY) : '';
      if (saved && VALID_UNITS.indexOf(saved) !== -1) return saved;
    } catch (_) {}
    return 'AMB-02';
  }

  function saveUnitId(unitId) {
    try {
      if (root.localStorage) root.localStorage.setItem(STORAGE_UNIT_KEY, unitId);
    } catch (_) {}
  }

  function escapeHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatClock(ts) {
    var d = new Date(ts || Date.now());
    var hh = d.getHours();
    var mm = d.getMinutes();
    var ss = d.getSeconds();
    return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss;
  }

  function formatStatusLabel(status) {
    if (!status) return 'STANDBY';
    return String(status).replace(/_/g, ' ').toUpperCase();
  }

  function formatAgencyStatus(val) {
    if (val === 'en_route') return 'En Route (Sim)';
    if (val === 'informed') return 'Informed (Sim)';
    if (val === 'on_scene' || val === 'arrived') return 'On Scene (Sim)';
    if (val === 'cleared') return 'Cleared (Sim)';
    return 'Not Notified';
  }

  function showToast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.remove('is-hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.classList.add('is-hidden');
    }, 2800);
  }

  function playWebAudioChime() {
    try {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended' && audioCtx.resume) {
        audioCtx.resume();
      }
      var now = audioCtx.currentTime;
      var notes = [880, 1174.66, 880, 1318.51];
      for (var i = 0; i < notes.length; i++) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(notes[i], now + i * 0.14);
        gain.gain.setValueAtTime(0.001, now + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.22, now + i * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.14 + 0.13);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + i * 0.14);
        osc.stop(now + i * 0.14 + 0.135);
      }
    } catch (_) {}
  }

  function speakText(text) {
    if (!text) return;
    if (root.ResQNative && typeof root.ResQNative.speak === 'function') {
      try {
        root.ResQNative.speak(String(text));
        return;
      } catch (_) {}
    }
    try {
      if (root.speechSynthesis && typeof root.SpeechSynthesisUtterance !== 'undefined') {
        root.speechSynthesis.cancel();
        var utter = new root.SpeechSynthesisUtterance(String(text));
        utter.rate = 1.02;
        utter.pitch = 1.0;
        root.speechSynthesis.speak(utter);
      }
    } catch (_) {}
  }

  function buzzEscalation(spoken) {
    if (root.ResQNative && typeof root.ResQNative.buzzEscalation === 'function') {
      try {
        root.ResQNative.buzzEscalation();
      } catch (_) {}
    } else {
      playWebAudioChime();
      try {
        if (navigator && typeof navigator.vibrate === 'function') {
          navigator.vibrate([300, 120, 300, 120, 500]);
        }
      } catch (_) {}
    }
    if (spoken) {
      speakText(spoken);
    }
  }

  function triggerEscalationBanner(tag, title, detail, speech) {
    lastAlertSpeech = speech || (title + '. ' + detail);
    els.escalationTag.textContent = tag || 'PRIORITY ALERT';
    els.escalationTime.textContent = formatClock(Date.now());
    els.escalationTitle.textContent = title || 'Escalation Alert';
    els.escalationDetail.textContent = detail || '';
    els.escalationBanner.classList.remove('is-hidden');
    buzzEscalation(lastAlertSpeech);
  }

  function dismissEscalationBanner() {
    els.escalationBanner.classList.add('is-hidden');
  }

  function findUnit(s, unitId) {
    if (!s || !s.units) return null;
    for (var i = 0; i < s.units.length; i++) {
      if (s.units[i].id === unitId) return s.units[i];
    }
    return s.units[0] || null;
  }

  function findIncident(s, incId) {
    if (!s || !s.incidents || !incId) return null;
    for (var i = 0; i < s.incidents.length; i++) {
      if (s.incidents[i].id === incId) return s.incidents[i];
    }
    return null;
  }

  function countOperatorMessages(inc) {
    if (!inc || !inc.messages) return 0;
    var n = 0;
    for (var i = 0; i < inc.messages.length; i++) {
      var m = inc.messages[i];
      if (m && m.from !== 'responder') n++;
    }
    return n;
  }

  function getLatestOperatorMessage(inc) {
    if (!inc || !inc.messages) return null;
    for (var i = inc.messages.length - 1; i >= 0; i--) {
      if (inc.messages[i] && inc.messages[i].from !== 'responder') {
        return inc.messages[i];
      }
    }
    return null;
  }

  function resolveRoute(unit, inc) {
    if (unit && unit.route && unit.route.coords && unit.route.coords.length >= 2) {
      return unit.route;
    }
    if (root.ResQRoutesCache && unit && inc) {
      return root.ResQRoutesCache.buildRoadFallback(
        unit.baseLat || unit.lat,
        unit.baseLng || unit.lng,
        inc.lat,
        inc.lng,
        unit.id
      );
    }
    return {
      coords: [
        [unit.baseLat || unit.lat, unit.baseLng || unit.lng],
        [inc.lat, inc.lng]
      ],
      distanceM: 4000,
      durationMin: 8,
      label: 'KLH Sector Corridor',
      source: 'cached',
      simulatedTraffic: true
    };
  }

  function renderSvgRouteMap(unit, inc, route) {
    var coords = route.coords || [];
    var zones = (state && state.zones) ? state.zones : (root.ResQCore ? root.ResQCore.ZONES : []);
    var allPts = [];
    var i;
    for (i = 0; i < coords.length; i++) allPts.push(coords[i]);
    for (i = 0; i < zones.length; i++) allPts.push([zones[i].lat, zones[i].lng]);
    allPts.push([unit.baseLat || unit.lat, unit.baseLng || unit.lng]);
    allPts.push([inc.lat, inc.lng]);
    allPts.push([unit.lat, unit.lng]);

    var minLat = allPts[0][0], maxLat = allPts[0][0];
    var minLng = allPts[0][1], maxLng = allPts[0][1];
    for (i = 1; i < allPts.length; i++) {
      if (allPts[i][0] < minLat) minLat = allPts[i][0];
      if (allPts[i][0] > maxLat) maxLat = allPts[i][0];
      if (allPts[i][1] < minLng) minLng = allPts[i][1];
      if (allPts[i][1] > maxLng) maxLng = allPts[i][1];
    }

    var padLat = Math.max(0.008, (maxLat - minLat) * 0.22);
    var padLng = Math.max(0.010, (maxLng - minLng) * 0.22);
    minLat -= padLat;
    maxLat += padLat;
    minLng -= padLng;
    maxLng += padLng;

    var W = 520;
    var H = 260;

    function projX(lng) {
      return Math.round(((lng - minLng) / (maxLng - minLng || 0.001)) * (W - 44) + 22);
    }
    function projY(lat) {
      return Math.round((1 - (lat - minLat) / (maxLat - minLat || 0.001)) * (H - 44) + 22);
    }

    var parts = [];
    parts.push('<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="KLH Hyderabad route map">');
    parts.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#ebe7dd" />');

    // Subtle tactical grid
    for (var gx = 60; gx < W; gx += 80) {
      parts.push('<line x1="' + gx + '" y1="0" x2="' + gx + '" y2="' + H + '" stroke="#dcd6c8" stroke-width="1" />');
    }
    for (var gy = 50; gy < H; gy += 65) {
      parts.push('<line x1="0" y1="' + gy + '" x2="' + W + '" y2="' + gy + '" stroke="#dcd6c8" stroke-width="1" />');
    }

    // Coverage landmarks from KLH zones
    for (i = 0; i < zones.length; i++) {
      var z = zones[i];
      var zx = projX(z.lng);
      var zy = projY(z.lat);
      var zColor = z.status === 'uncovered' ? '#dc2626' : (z.status === 'degraded' ? '#d97706' : '#0f766e');
      parts.push('<circle cx="' + zx + '" cy="' + zy + '" r="16" fill="' + zColor + '" fill-opacity="0.11" stroke="' + zColor + '" stroke-opacity="0.35" stroke-width="1" />');
      parts.push('<circle cx="' + zx + '" cy="' + zy + '" r="3" fill="' + zColor + '" />');
      parts.push('<text x="' + (zx + 6) + '" y="' + (zy + 3) + '" fill="#474f59" font-size="10" font-family="sans-serif" font-weight="600">' + escapeHtml(z.shortName || z.name) + '</text>');
    }

    // Full route polyline
    if (coords.length >= 2) {
      var polyPts = [];
      for (i = 0; i < coords.length; i++) {
        polyPts.push(projX(coords[i][1]) + ',' + projY(coords[i][0]));
      }
      parts.push('<polyline points="' + polyPts.join(' ') + '" fill="none" stroke="#ffffff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.85" />');
      parts.push('<polyline points="' + polyPts.join(' ') + '" fill="none" stroke="#1d4ed8" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" />');
    }

    // Fixed base pin
    var baseX = projX(unit.baseLng || coords[0][1]);
    var baseY = projY(unit.baseLat || coords[0][0]);
    parts.push('<rect x="' + (baseX - 7) + '" y="' + (baseY - 7) + '" width="14" height="14" rx="3" fill="#111316" stroke="#ffffff" stroke-width="2" />');
    parts.push('<text x="' + (baseX + 10) + '" y="' + (baseY - 4) + '" fill="#111316" font-size="11" font-family="monospace" font-weight="700">BASE</text>');

    // Destination incident pin
    var dstX = projX(inc.lng);
    var dstY = projY(inc.lat);
    parts.push('<circle cx="' + dstX + '" cy="' + dstY + '" r="15" fill="#c81e1e" fill-opacity="0.22" />');
    parts.push('<circle cx="' + dstX + '" cy="' + dstY + '" r="7" fill="#c81e1e" stroke="#ffffff" stroke-width="2.5" />');
    parts.push('<text x="' + (dstX + 11) + '" y="' + (dstY + 4) + '" fill="#991b1b" font-size="11" font-family="monospace" font-weight="700">' + escapeHtml(inc.id) + '</text>');

    // Live moving unit dot
    var unitPos = [unit.lat, unit.lng];
    if (root.ResQCore && coords.length >= 2 && typeof unit.routeProgress === 'number') {
      var interp = root.ResQCore.interpolateAlongRoute(coords, unit.routeProgress);
      if (interp) unitPos = interp;
    }
    var ux = projX(unitPos[1]);
    var uy = projY(unitPos[0]);
    parts.push('<circle cx="' + ux + '" cy="' + uy + '" r="12" fill="#1d4ed8" fill-opacity="0.25" />');
    parts.push('<circle cx="' + ux + '" cy="' + uy + '" r="7" fill="#1d4ed8" stroke="#ffffff" stroke-width="2.5" />');
    parts.push('<rect x="' + (ux - 26) + '" y="' + (uy - 24) + '" width="52" height="16" rx="3" fill="#111316" />');
    parts.push('<text x="' + ux + '" y="' + (uy - 13) + '" text-anchor="middle" fill="#ffffff" font-size="10" font-family="monospace" font-weight="700">' + escapeHtml(unit.callsign || unit.id) + '</text>');

    // Scale / legend bar
    parts.push('<rect x="8" y="' + (H - 24) + '" width="228" height="18" rx="3" fill="rgba(17,19,22,0.78)" />');
    parts.push('<text x="14" y="' + (H - 12) + '" fill="#f3f4f6" font-size="9.5" font-family="monospace">KLH HYDERABAD SECTOR • SVG FAST MAP</text>');

    parts.push('</svg>');
    els.svgMapWrap.innerHTML = parts.join('');
  }

  function ensureLeafletAndRender(unit, inc, route) {
    if (root.L) {
      renderLeafletMap(unit, inc, route);
      return;
    }
    if (leafletLoading) return;
    leafletLoading = true;
    els.mapNotice.textContent = 'Loading OpenStreetMap tiles...';
    els.mapNotice.classList.remove('is-hidden');

    var css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(css);

    var sc = document.createElement('script');
    sc.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    sc.onload = function () {
      leafletLoading = false;
      els.mapNotice.classList.add('is-hidden');
      if (mapMode === 'leaflet' && state) {
        var u = findUnit(state, selectedUnitId);
        var incNow = u ? findIncident(state, u.assignedIncidentId) : null;
        if (u && incNow) renderLeafletMap(u, incNow, resolveRoute(u, incNow));
      }
    };
    sc.onerror = function () {
      leafletLoading = false;
      mapMode = 'svg';
      els.btnToggleMap.textContent = 'OSM Tiles';
      els.leafletMapWrap.classList.add('is-hidden');
      els.svgMapWrap.classList.remove('is-hidden');
      els.mapNotice.textContent = 'OSM tiles unavailable offline — using instant SVG map.';
      els.mapNotice.classList.remove('is-hidden');
    };
    document.head.appendChild(sc);
  }

  function renderLeafletMap(unit, inc, route) {
    if (!root.L) return;
    var L = root.L;
    if (!leafletMap) {
      leafletMap = L.map(els.leafletMapWrap, { zoomControl: true, attributionControl: false });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18 }).addTo(leafletMap);
    }
    var coords = route.coords || [[unit.lat, unit.lng], [inc.lat, inc.lng]];
    if (leafletRouteLine) leafletMap.removeLayer(leafletRouteLine);
    if (leafletBaseMarker) leafletMap.removeLayer(leafletBaseMarker);
    if (leafletDestMarker) leafletMap.removeLayer(leafletDestMarker);
    if (leafletUnitMarker) leafletMap.removeLayer(leafletUnitMarker);

    leafletRouteLine = L.polyline(coords, { color: '#1d4ed8', weight: 5 }).addTo(leafletMap);
    leafletBaseMarker = L.circleMarker([unit.baseLat || coords[0][0], unit.baseLng || coords[0][1]], {
      radius: 6, color: '#ffffff', weight: 2, fillColor: '#111316', fillOpacity: 1
    }).bindTooltip('Base: ' + (unit.baseName || unit.id)).addTo(leafletMap);

    leafletDestMarker = L.circleMarker([inc.lat, inc.lng], {
      radius: 8, color: '#ffffff', weight: 2, fillColor: '#c81e1e', fillOpacity: 1
    }).bindTooltip(inc.id + ': ' + inc.title).addTo(leafletMap);

    var unitPos = [unit.lat, unit.lng];
    if (root.ResQCore && coords.length >= 2 && typeof unit.routeProgress === 'number') {
      var interp = root.ResQCore.interpolateAlongRoute(coords, unit.routeProgress);
      if (interp) unitPos = interp;
    }
    leafletUnitMarker = L.circleMarker(unitPos, {
      radius: 8, color: '#ffffff', weight: 2, fillColor: '#1d4ed8', fillOpacity: 1
    }).bindTooltip(unit.callsign || unit.id).addTo(leafletMap);

    leafletMap.fitBounds(leafletRouteLine.getBounds(), { padding: [24, 24] });
    setTimeout(function () {
      if (leafletMap) leafletMap.invalidateSize();
    }, 80);
  }

  function renderStandby(unit, s) {
    els.standbyView.classList.remove('is-hidden');
    els.missionView.classList.add('is-hidden');

    els.standbyUnitName.textContent = unit.name || unit.id;
    els.standbyBaseName.textContent = unit.baseName || 'KLH Sector Base';
    els.standbyCoords.textContent = Number(unit.baseLat || unit.lat).toFixed(4) + ', ' + Number(unit.baseLng || unit.lng).toFixed(4);
    els.standbyCrew.textContent = unit.crew || 'Assigned EMT Crew';
    els.standbyKitsText.textContent = unit.kits + ' / ' + unit.maxKits + ' trauma kits ready';

    var caps = unit.capabilities || [];
    var capHtml = '';
    for (var c = 0; c < caps.length; c++) {
      capHtml += '<span class="cap-chip mono">' + escapeHtml(caps[c]) + '</span>';
    }
    els.standbyCaps.innerHTML = capHtml;

    var active = [];
    var incidents = (s && s.incidents) ? s.incidents : [];
    for (var i = 0; i < incidents.length; i++) {
      if (incidents[i].status !== 'resolved') active.push(incidents[i]);
    }
    els.queueCountBadge.textContent = active.length + ' ACTIVE';

    if (!active.length) {
      els.standbyQueueList.innerHTML = '<div class="empty-note">All KLH Hyderabad incidents are resolved. Sector clear.</div>';
      return;
    }

    var html = '';
    for (var j = 0; j < active.length; j++) {
      var inc = active[j];
      var sev = inc.severity || 'medium';
      var bleedBadge = (inc.bleedingState === 'flowing' || inc.bleedingState === 'soaking')
        ? ' • <strong style="color:#c81e1e;">BLEEDING: ' + escapeHtml(inc.bleedingState.toUpperCase()) + '</strong>'
        : '';
      var assignText = inc.assignedUnitId ? ('Assigned: ' + escapeHtml(inc.assignedUnitId)) : 'Queued — awaiting dispatch';
      html += '<div class="queue-item queue-item-' + escapeHtml(sev) + '">' +
        '<div class="queue-item-top">' +
          '<span class="mono" style="font-size:11px;font-weight:700;">' + escapeHtml(inc.id) + ' • PRI ' + escapeHtml(inc.priorityScore) + '</span>' +
          '<span class="badge-sev badge-sev-' + escapeHtml(sev) + '">' + escapeHtml(sev) + '</span>' +
        '</div>' +
        '<div class="queue-item-title">' + escapeHtml(inc.title) + '</div>' +
        '<div class="queue-item-meta">' + escapeHtml(inc.locationName) + ' • ' + assignText + bleedBadge + '</div>' +
      '</div>';
    }
    els.standbyQueueList.innerHTML = html;
  }

  function renderMission(unit, inc) {
    els.standbyView.classList.add('is-hidden');
    els.missionView.classList.remove('is-hidden');

    var sev = inc.severity || 'medium';
    els.missionId.textContent = inc.id;
    els.missionSev.textContent = sev.toUpperCase();
    els.missionSev.className = 'badge-sev badge-sev-' + sev;
    els.missionPriority.textContent = 'PRI ' + (inc.priorityScore || 0) + '/100';

    var uStatus = unit.status || 'assigned';
    els.missionUnitStatus.textContent = formatStatusLabel(uStatus);
    els.missionUnitStatus.className = 'status-pill status-' + uStatus + ' mono';

    els.missionTitle.textContent = inc.title || 'Active Emergency';
    els.missionLocation.textContent = inc.locationName || 'KLH Aziznagar Campus';

    var bleed = inc.bleedingState || 'none';
    var bleedText = bleed === 'soaking' ? 'SOAKING THROUGH (CRITICAL)' :
      bleed === 'flowing' ? 'ACTIVE FLOWING' :
        bleed === 'slowing' ? 'SLOWING' :
          bleed === 'controlled' ? 'CONTROLLED' : 'NONE';
    els.missionBleedPill.textContent = bleedText;
    els.missionBleedPill.className = 'bleed-pill bleed-' + bleed + ' mono';
    els.missionPeoplePill.textContent = (inc.peopleAffected || 1) + ' AFFECTED';

    // Route & map
    var route = resolveRoute(unit, inc);
    var distKm = route.distanceM ? (Math.round((route.distanceM / 1000) * 10) / 10) : 4.2;
    var prog = Math.max(0, Math.min(1, Number(unit.routeProgress) || 0));
    var baseEta = (typeof unit.etaMin === 'number' && unit.etaMin > 0) ? unit.etaMin : (route.durationMin || 8);
    var remEta = prog >= 1 ? 0 : Math.max(1, Math.round(baseEta * (1 - prog)));
    var pct = Math.round(prog * 100);

    els.routeCorridor.textContent = route.label || 'KLH Sector Corridor';
    els.routeDistance.textContent = distKm + ' km';
    els.routeEta.textContent = remEta === 0 ? 'ARRIVED' : (remEta + ' min');
    els.routeProgressVal.textContent = pct + '%';
    els.routeProgressFill.style.width = pct + '%';
    els.btnSimStep.disabled = busyAction || prog >= 1;
    els.btnSimStep.textContent = prog >= 1 ? 'Arrived at Scene (100%)' : 'Sim Drive Step (+25%)';

    renderSvgRouteMap(unit, inc, route);
    if (mapMode === 'leaflet') {
      ensureLeafletAndRender(unit, inc, route);
    }

    // Status action buttons
    var order = ['accepted', 'en_route', 'on_site', 'resolved'];
    var nextTarget = uStatus === 'assigned' ? 'accepted' :
      uStatus === 'accepted' ? 'en_route' :
        uStatus === 'en_route' ? 'on_site' :
          uStatus === 'on_site' ? 'resolved' : '';
    var btns = [els.btnAccept, els.btnEnRoute, els.btnOnSite, els.btnResolved];
    for (var b = 0; b < btns.length; b++) {
      var btn = btns[b];
      var st = order[b];
      btn.classList.remove('is-current');
      btn.classList.remove('is-next');
      if (uStatus === st) btn.classList.add('is-current');
      if (nextTarget === st) btn.classList.add('is-next');
      btn.disabled = busyAction;
    }
    els.actionHint.textContent = nextTarget ? ('Next: ' + formatStatusLabel(nextTarget)) : 'Mission active';

    // Priority reasons
    var reasons = inc.priorityReasons || [];
    var rHtml = '';
    for (var r = 0; r < reasons.length; r++) {
      rHtml += '<li>' + escapeHtml(reasons[r]) + '</li>';
    }
    els.priorityReasonsList.innerHTML = rHtml || '<li>Standard priority dispatch</li>';

    // Active NHS / St John First-Aid card
    var card = (inc.activeCardId && root.ResQCore && root.ResQCore.FIRST_AID_CARDS)
      ? root.ResQCore.FIRST_AID_CARDS[inc.activeCardId]
      : null;
    if (card) {
      els.firstAidBlock.classList.remove('is-hidden');
      els.faBadge.textContent = card.badge || 'FIRST AID';
      els.faTitle.textContent = card.title;
      els.faWarning.textContent = card.warning || '';
      var stepHtml = '';
      for (var fs = 0; fs < (card.steps || []).length; fs++) {
        stepHtml += '<li>' + escapeHtml(card.steps[fs]) + '</li>';
      }
      els.faSteps.innerHTML = stepHtml;
    } else {
      els.firstAidBlock.classList.add('is-hidden');
    }

    // Steps already taken by reporter
    var taken = inc.stepsTaken || [];
    if (taken.length) {
      var tHtml = '';
      for (var t = 0; t < taken.length; t++) {
        tHtml += '<li><strong>' + escapeHtml(taken[t]) + '</strong></li>';
      }
      els.stepsTakenList.innerHTML = tHtml;
    } else {
      els.stepsTakenList.innerHTML = '<li style="color:#6c7480;">No bystander steps logged yet.</li>';
    }

    // Observations
    var obs = inc.observations || [];
    if (obs.length) {
      els.observationsBlock.classList.remove('is-hidden');
      var oHtml = '';
      var startIdx = Math.max(0, obs.length - 4);
      for (var o = obs.length - 1; o >= startIdx; o--) {
        var ob = obs[o];
        oHtml += '<li><span class="mono" style="font-size:11px;color:#6c7480;">[' + formatClock(ob.at) + ']</span> ' +
          escapeHtml(ob.text) + '</li>';
      }
      els.observationsList.innerHTML = oHtml;
    } else {
      els.observationsBlock.classList.add('is-hidden');
    }

    // Simulated Agency Status Chips
    var ag = inc.agencies || {};
    var agList = [
      { key: 'hospital', label: 'Hospital' },
      { key: 'police', label: 'Police' },
      { key: 'campusSecurity', label: 'Campus Security' }
    ];
    var aHtml = '';
    for (var a = 0; a < agList.length; a++) {
      var val = ag[agList[a].key] || 'not_notified';
      var activeCls = val !== 'not_notified' ? ' agency-chip-active' : '';
      aHtml += '<div class="agency-chip' + activeCls + '">' +
        '<strong>' + escapeHtml(agList[a].label) + '</strong>' +
        '<span class="mono">' + escapeHtml(formatAgencyStatus(val)) + '</span>' +
      '</div>';
    }
    els.agencyChips.innerHTML = aHtml;

    // Operator messages
    var msgs = inc.messages || [];
    els.msgCountBadge.textContent = msgs.length + ' MSG';
    if (!msgs.length) {
      els.messagesList.innerHTML = '<div class="empty-note">No messages yet. Use quick replies below to update Command Board.</div>';
    } else {
      var mHtml = '';
      for (var m = 0; m < msgs.length; m++) {
        var msg = msgs[m];
        var isResp = msg.from === 'responder';
        var who = isResp ? (msg.unitId || unit.id) : 'COMMAND BOARD';
        mHtml += '<div class="msg-bubble ' + (isResp ? 'msg-responder' : 'msg-operator') + '">' +
          '<div class="msg-meta mono"><span>' + escapeHtml(who) + '</span><span>' + formatClock(msg.at) + '</span></div>' +
          '<div class="msg-text">' + escapeHtml(msg.text) + '</div>' +
        '</div>';
      }
      els.messagesList.innerHTML = mHtml;
      els.messagesList.scrollTop = els.messagesList.scrollHeight;
    }
  }

  function detectEscalations(unit, inc) {
    var assignedId = unit ? (unit.assignedIncidentId || null) : null;
    var bleed = inc ? (inc.bleedingState || 'none') : null;
    var escCount = inc ? (inc.escalationCount || 0) : 0;
    var opMsgs = inc ? countOperatorMessages(inc) : 0;

    // First sync for this unit: establish baseline (unless already assigned to a critical/flowing incident on boot, no false chime for switching dropdowns).
    if (initializedUnit !== unit.id) {
      initializedUnit = unit.id;
      prevAssignedId = assignedId;
      prevBleedState = bleed;
      prevEscalationCount = escCount;
      prevOpMsgCount = opMsgs;
      dismissEscalationBanner();
      return;
    }

    // 1. New dispatch assignment!
    if (assignedId && assignedId !== prevAssignedId && inc) {
      var route = resolveRoute(unit, inc);
      triggerEscalationBanner(
        'NEW DISPATCH',
        'Assigned: ' + inc.title,
        inc.locationName + ' • Priority ' + inc.priorityScore + ' • Est ' + (unit.etaMin || route.durationMin || 8) + ' min',
        'New dispatch for ' + unit.id + '. ' + inc.title + ' at ' + inc.locationName + '. Tap Accept Dispatch.'
      );
    } else if (assignedId && inc) {
      // 2. Bleeding escalated to flowing or soaking (or escalationCount bumped)
      var bleedEscalated = (bleed === 'soaking' && prevBleedState !== 'soaking') ||
        (bleed === 'flowing' && prevBleedState !== 'flowing' && prevBleedState !== 'soaking') ||
        (escCount > prevEscalationCount);
      if (bleedEscalated) {
        triggerEscalationBanner(
          'SCENE ESCALATION',
          bleed === 'soaking' ? 'CRITICAL: Blood Soaking Through Cloth!' : 'CRITICAL: Active Bleeding Escalation',
          inc.title + ' escalated to Priority ' + inc.priorityScore + '. Prepare trauma pressure dressing.',
          'Urgent escalation on ' + inc.id + '. Bleeding has worsened to ' + bleed + '. Priority is now ' + inc.priorityScore + '.'
        );
      } else if (opMsgs > prevOpMsgCount) {
        // 3. New operator message arrived
        var latest = getLatestOperatorMessage(inc);
        var txt = latest ? latest.text : 'Check Command Board message.';
        triggerEscalationBanner(
          'COMMAND MESSAGE',
          'Message from Command Board',
          txt,
          'Message from Command Board: ' + txt
        );
      }
    }

    if (!assignedId) {
      dismissEscalationBanner();
    }

    prevAssignedId = assignedId;
    prevBleedState = bleed;
    prevEscalationCount = escCount;
    prevOpMsgCount = opMsgs;
  }

  function render() {
    if (!state) return;
    var unit = findUnit(state, selectedUnitId);
    if (!unit) return;

    // Update top bar kit badge
    els.kitBadge.textContent = 'KITS ' + unit.kits + '/' + unit.maxKits;
    if (unit.kits <= 1) {
      els.kitBadge.classList.add('kit-badge-low');
    } else {
      els.kitBadge.classList.remove('kit-badge-low');
    }

    var inc = unit.assignedIncidentId ? findIncident(state, unit.assignedIncidentId) : null;
    detectEscalations(unit, inc);

    if (inc && unit.status !== 'available') {
      renderMission(unit, inc);
    } else {
      renderStandby(unit, state);
    }
  }

  function updateConnectionStatus(mode) {
    els.connPill.className = 'conn-pill conn-' + mode;
    els.connLabel.textContent = mode === 'live' ? 'LIVE' :
      mode === 'polling' ? 'POLL' : 'SYNC';
  }

  function handleUnitStatusClick(nextStatus) {
    if (busyAction || !state) return;
    var unit = findUnit(state, selectedUnitId);
    if (!unit) return;
    busyAction = true;
    render();
    root.ResQSync.updateUnitStatus(unit.id, { status: nextStatus }).then(function (res) {
      busyAction = false;
      if (res && res.state) state = res.state;
      showToast('Status updated: ' + formatStatusLabel(nextStatus));
      render();
    }).catch(function (err) {
      busyAction = false;
      showToast('Update failed: ' + (err && err.message ? err.message : 'network error'));
      render();
    });
  }

  function handleSimDriveStep() {
    if (busyAction || !state) return;
    var unit = findUnit(state, selectedUnitId);
    if (!unit) return;
    busyAction = true;
    render();
    root.ResQSync.simulateStep(unit.id, { delta: 0.25 }).then(function (res) {
      busyAction = false;
      if (res && res.state) state = res.state;
      showToast('Simulated drive advanced +25%');
      render();
    }).catch(function (err) {
      busyAction = false;
      showToast('Step failed: ' + (err && err.message ? err.message : 'network error'));
      render();
    });
  }

  function sendResponderReply(text) {
    var clean = String(text || '').trim();
    if (!clean || !state) return;
    var unit = findUnit(state, selectedUnitId);
    if (!unit || !unit.assignedIncidentId) return;
    root.ResQSync.sendMessage({
      incidentId: unit.assignedIncidentId,
      unitId: unit.id,
      from: 'responder',
      text: clean
    }).then(function (res) {
      if (res && res.state) state = res.state;
      showToast('Sent: ' + clean);
      render();
    }).catch(function (err) {
      showToast('Message failed: ' + (err && err.message ? err.message : 'network error'));
    });
  }

  function wireEvents() {
    els.unitSelect.value = selectedUnitId;
    els.unitSelect.addEventListener('change', function () {
      selectedUnitId = els.unitSelect.value;
      saveUnitId(selectedUnitId);
      initializedUnit = null;
      if (client) client.setUnitId(selectedUnitId);
      render();
      showToast('Switched to unit ' + selectedUnitId);
    });

    els.btnCall112.addEventListener('click', function () {
      if (root.ResQNative && typeof root.ResQNative.call112 === 'function') {
        try { root.ResQNative.call112(); return; } catch (_) {}
      }
      root.location.href = 'tel:112';
    });

    if (root.ResQNative && typeof root.ResQNative.openSetup === 'function') {
      els.btnSetup.classList.remove('is-hidden');
      els.btnSetup.addEventListener('click', function () {
        try { root.ResQNative.openSetup(); } catch (_) {}
      });
    }

    els.btnAckAlert.addEventListener('click', function () {
      dismissEscalationBanner();
    });

    els.btnSpeakAlert.addEventListener('click', function () {
      if (lastAlertSpeech) speakText(lastAlertSpeech);
    });

    els.btnToggleMap.addEventListener('click', function () {
      if (mapMode === 'svg') {
        mapMode = 'leaflet';
        els.btnToggleMap.textContent = 'SVG Fast';
        els.svgMapWrap.classList.add('is-hidden');
        els.leafletMapWrap.classList.remove('is-hidden');
        if (state) {
          var u = findUnit(state, selectedUnitId);
          var inc = u ? findIncident(state, u.assignedIncidentId) : null;
          if (u && inc) ensureLeafletAndRender(u, inc, resolveRoute(u, inc));
        }
      } else {
        mapMode = 'svg';
        els.btnToggleMap.textContent = 'OSM Tiles';
        els.leafletMapWrap.classList.add('is-hidden');
        els.svgMapWrap.classList.remove('is-hidden');
        els.mapNotice.classList.add('is-hidden');
      }
    });

    els.btnSimStep.addEventListener('click', handleSimDriveStep);

    var statusButtons = [els.btnAccept, els.btnEnRoute, els.btnOnSite, els.btnResolved];
    for (var i = 0; i < statusButtons.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          handleUnitStatusClick(btn.getAttribute('data-status'));
        });
      })(statusButtons[i]);
    }

    var replyBtns = document.querySelectorAll('.btn-quick-reply');
    for (var j = 0; j < replyBtns.length; j++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          sendResponderReply(btn.getAttribute('data-reply'));
        });
      })(replyBtns[j]);
    }

    els.customReplyForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var val = els.customReplyInput.value;
      if (!val || !val.trim()) return;
      els.customReplyInput.value = '';
      sendResponderReply(val);
    });

    // Unlock WebAudio cleanly on first touch/click for browser fallback chimes
    document.addEventListener('click', function unlockAudio() {
      try {
        var Ctx = root.AudioContext || root.webkitAudioContext;
        if (Ctx && !audioCtx) audioCtx = new Ctx();
        if (audioCtx && audioCtx.state === 'suspended' && audioCtx.resume) audioCtx.resume();
      } catch (_) {}
      document.removeEventListener('click', unlockAudio);
    });
  }

  function start() {
    wireEvents();
    if (root.ResQCore && !state) {
      state = root.ResQCore.createInitialState('medical');
      render();
    }
    if (root.ResQSync) {
      client = root.ResQSync.createClient({
        role: 'responder',
        unitId: selectedUnitId,
        onState: function (nextState) {
          state = nextState;
          render();
        },
        onAlert: function (alertMsg) {
          if (!alertMsg) return;
          if (alertMsg.unitId && alertMsg.unitId !== selectedUnitId) return;
          var unit = state ? findUnit(state, selectedUnitId) : null;
          if (alertMsg.incidentId && unit && unit.assignedIncidentId && alertMsg.incidentId !== unit.assignedIncidentId) {
            return;
          }
          var txt = alertMsg.text || alertMsg.message || alertMsg.summary || 'Priority alert from Command Board';
          triggerEscalationBanner(
            alertMsg.kind ? String(alertMsg.kind).toUpperCase() : 'PRIORITY ALERT',
            alertMsg.title || 'Command Priority Alert',
            txt,
            txt
          );
        },
        onStatus: updateConnectionStatus
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})(window);
