// ResQLink Desktop Command Dashboard Controller
// Projector-ready KLH Hyderabad Emergency Resource Coordination UI.
(function (root) {
  'use strict';

  var Core = root.ResQCore;
  var RoutesCache = root.ResQRoutesCache;
  var Sync = root.ResQSync;
  var QR = root.ResQQR;

  // =========================================================================
  // APPLICATION STATE
  // =========================================================================
  var app = {
    state: Core.createInitialState('medical'),
    selectedIncidentId: null,
    hoveredUnitId: null,
    showReassign: false,
    soundEnabled: false,
    audioCtx: null,
    connMode: 'reconnecting',
    useSvgMap: false,
    leafletMap: null,
    leafletTileErrors: 0,
    leafletLayers: {
      zones: {},
      zoneLabels: {},
      routes: [],
      previewRoute: null,
      units: {},
      incidents: {}
    },
    frameCache: {},       // incidentId -> { dataUrl, seq, at }
    frameFetchInFlight: {},
    lastEscalationMap: {},
    lastKnownIncidentIds: {},
    dispatchRenderSig: '',
    autoDriveTimer: null,
    autoDriveUnitId: null,
    rewindIndex: null,    // null = LIVE, integer 0..N-1 = REWINDING
    auditPlayTimer: null,
    qrTargetPath: '/reporter',
    pendingResetPreset: null,
    appJsonLoaded: false,
    syncClient: null
  };

  // Geographic bounds for the built-in KLH Hyderabad Tactical SVG map
  var SVG_BOUNDS = {
    minLat: 17.302,
    maxLat: 17.406,
    minLng: 78.274,
    maxLng: 78.406,
    width: 900,
    height: 620
  };

  // DOM Cache
  var el = {};

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTime(ts) {
    if (!ts) return '--:--:--';
    var d = new Date(ts);
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    var ss = String(d.getSeconds()).padStart(2, '0');
    return hh + ':' + mm + ':' + ss;
  }

  function formatAge(ts) {
    if (!ts) return '';
    var diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 15) return 'Just now';
    if (diffSec < 60) return diffSec + 's ago';
    var min = Math.floor(diffSec / 60);
    if (min < 60) return min + 'm ago';
    return Math.floor(min / 60) + 'h ago';
  }

  function statusColor(status) {
    if (status === 'uncovered') return '#c81e1e';
    if (status === 'degraded') return '#b45309';
    return '#0f766e';
  }

  function showToast(message, kind) {
    if (!el.toastStack) return;
    var node = document.createElement('div');
    node.className = 'toast' + (kind === 'error' ? ' is-error' : kind === 'ok' ? ' is-ok' : '');
    node.textContent = message;
    el.toastStack.appendChild(node);
    setTimeout(function () {
      if (node.parentNode) node.parentNode.removeChild(node);
    }, 3400);
  }

  // =========================================================================
  // SYNTHETIC ESCALATION CHIME (Web Audio API — zero audio file dependencies)
  // =========================================================================
  function playChime(urgent) {
    if (!app.soundEnabled) return;
    try {
      var AudioCtx = root.AudioContext || root.webkitAudioContext;
      if (!AudioCtx) return;
      if (!app.audioCtx) app.audioCtx = new AudioCtx();
      if (app.audioCtx.state === 'suspended') app.audioCtx.resume();

      var now = app.audioCtx.currentTime;
      var freqs = urgent ? [880, 1174.66, 880] : [660, 880];
      for (var i = 0; i < freqs.length; i++) {
        var osc = app.audioCtx.createOscillator();
        var gain = app.audioCtx.createGain();
        osc.type = urgent ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(freqs[i], now + i * 0.14);
        gain.gain.setValueAtTime(0.001, now + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.14, now + i * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.14 + 0.13);
        osc.connect(gain);
        gain.connect(app.audioCtx.destination);
        osc.start(now + i * 0.14);
        osc.stop(now + i * 0.14 + 0.14);
      }
    } catch (_) {}
  }

  // =========================================================================
  // HELPERS FOR CURRENT STATE & SELECTION
  // =========================================================================
  function getSortedIncidents() {
    var list = (app.state && app.state.incidents) ? app.state.incidents : [];
    return Core.sortIncidents(list, Date.now());
  }

  function getSelectedIncident() {
    var list = getSortedIncidents();
    if (!list.length) return null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === app.selectedIncidentId) return list[i];
    }
    app.selectedIncidentId = list[0].id;
    return list[0];
  }

  function getUnitById(unitId) {
    var units = (app.state && app.state.units) || [];
    for (var i = 0; i < units.length; i++) {
      if (units[i].id === unitId) return units[i];
    }
    return null;
  }

  function getCurrentComparison(incident) {
    if (!incident) return null;
    var units = (app.state && app.state.units) || [];
    return Core.compareDispatchOptions(incident, units, Core.ZONES);
  }

  function getActivePreviewOption() {
    if (!app.hoveredUnitId) return null;
    var inc = getSelectedIncident();
    if (!inc) return null;
    var cmp = getCurrentComparison(inc);
    if (!cmp || !cmp.options) return null;
    for (var i = 0; i < cmp.options.length; i++) {
      if (cmp.options[i].unitId === app.hoveredUnitId) return cmp.options[i];
    }
    return null;
  }

  function getZonesForDisplay() {
    var previewOpt = getActivePreviewOption();
    if (previewOpt && previewOpt.zonesAfter) {
      return { zones: previewOpt.zonesAfter, previewOption: previewOpt };
    }
    var liveZones = (app.state && app.state.zones && app.state.zones.length)
      ? app.state.zones
      : Core.computeZoneCoverage((app.state && app.state.units) || [], Core.ZONES, null);
    return { zones: liveZones, previewOption: null };
  }

  function getActiveTimelineEvent() {
    var tl = (app.state && app.state.timeline) || [];
    if (!tl.length) return null;
    if (app.rewindIndex !== null && app.rewindIndex < tl.length) {
      return tl[app.rewindIndex];
    }
    return tl[tl.length - 1];
  }

  // =========================================================================
  // MAP RENDERING (LEAFLET 1.9.4 + BUILT-IN KLH HYDERABAD SVG FALLBACK)
  // =========================================================================
  function initMap() {
    if (typeof root.L === 'undefined') {
      app.useSvgMap = true;
      updateMapModeUI();
      renderMap();
      return;
    }

    try {
      var map = root.L.map('leafletMap', {
        center: Core.SITE_META.center,
        zoom: Core.SITE_META.zoom,
        zoomControl: true,
        attributionControl: false
      });

      var tiles = root.L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
        maxZoom: 18,
        minZoom: 11,
        subdomains: 'abcd'
      });

      tiles.on('tileerror', function () {
        app.leafletTileErrors++;
        if (app.leafletTileErrors >= 6 && !app.useSvgMap) {
          app.useSvgMap = true;
          updateMapModeUI();
          renderMap();
          showToast('Offline map tiles unavailable — switched to Tactical Vector Map');
        }
      });

      tiles.addTo(map);
      app.leafletMap = map;
      fitLeafletToZones();
      updateMapModeUI();
    } catch (_) {
      app.useSvgMap = true;
      updateMapModeUI();
    }
  }

  function fitLeafletToZones() {
    if (app.useSvgMap || !app.leafletMap || typeof root.L === 'undefined') return;
    var pts = Core.ZONES.map(function (z) { return [z.lat, z.lng]; });
    var units = (app.state && app.state.units) || [];
    for (var i = 0; i < units.length; i++) {
      pts.push([units[i].lat, units[i].lng]);
    }
    try {
      app.leafletMap.fitBounds(root.L.latLngBounds(pts).pad(0.18), { animate: true, duration: 0.45 });
    } catch (_) {}
  }

  function panMapTo(lat, lng) {
    if (!app.useSvgMap && app.leafletMap) {
      app.leafletMap.panTo([lat, lng], { animate: true, duration: 0.35 });
    }
  }

  function updateMapModeUI() {
    if (!el.leafletMap || !el.svgFallbackMap) return;
    if (app.useSvgMap) {
      el.leafletMap.hidden = true;
      el.svgFallbackMap.hidden = false;
      el.mapModeBtn.textContent = typeof root.L !== 'undefined' ? 'Leaflet Tiles' : 'Vector (Offline)';
      el.mapModeBtn.disabled = typeof root.L === 'undefined';
    } else {
      el.leafletMap.hidden = false;
      el.svgFallbackMap.hidden = true;
      el.mapModeBtn.textContent = 'Vector Map';
      el.mapModeBtn.disabled = false;
      if (app.leafletMap) {
        setTimeout(function () { app.leafletMap.invalidateSize(); }, 40);
      }
    }
  }

  function renderMap() {
    var display = getZonesForDisplay();
    updateSectorHealthHUD(display.zones, display.previewOption);
    updatePreviewCallout(display.previewOption);
    updateMapSimBar();

    if (app.useSvgMap || !app.leafletMap) {
      renderSvgTacticalMap(display.zones, display.previewOption);
    } else {
      renderLeafletMap(display.zones, display.previewOption);
    }
  }

  function updateSectorHealthHUD(zones, previewOpt) {
    var covered = 0;
    var uncovered = 0;
    var degraded = 0;
    for (var i = 0; i < zones.length; i++) {
      if (zones[i].status === 'covered') covered++;
      else if (zones[i].status === 'degraded') degraded++;
      else uncovered++;
    }

    var pill = el.sectorHealthPill;
    if (!pill) return;
    pill.classList.remove('is-degraded', 'is-uncovered');

    if (previewOpt) {
      if (uncovered > 0) {
        pill.classList.add('is-uncovered');
        pill.textContent = 'PREVIEW ' + previewOpt.callsign + ': ' + uncovered + ' UNCOVERED';
      } else if (degraded > 0) {
        pill.classList.add('is-degraded');
        pill.textContent = 'PREVIEW ' + previewOpt.callsign + ': ' + covered + '/5 COVERED · 0 RED';
      } else {
        pill.textContent = 'PREVIEW ' + previewOpt.callsign + ': 5/5 ZONES GREEN';
      }
    } else {
      if (uncovered > 0) {
        pill.classList.add('is-uncovered');
        pill.textContent = uncovered + ' ZONE' + (uncovered > 1 ? 'S' : '') + ' UNCOVERED';
      } else if (degraded > 0) {
        pill.classList.add('is-degraded');
        pill.textContent = covered + '/5 COVERED · ' + degraded + ' DEGRADED';
      } else {
        pill.textContent = covered + '/' + zones.length + ' ZONES COVERED';
      }
    }

    // Show SIMULATED ROUTE badge if any unit has an active route or hover preview is active
    var units = (app.state && app.state.units) || [];
    var hasRoutes = Boolean(previewOpt);
    for (var u = 0; u < units.length; u++) {
      if (units[u].assignedIncidentId && units[u].status !== 'available') {
        hasRoutes = true;
        break;
      }
    }
    if (el.simRouteChip) el.simRouteChip.hidden = !hasRoutes;
  }

  function updatePreviewCallout(previewOpt) {
    if (!el.mapPreviewCallout) return;
    if (!previewOpt) {
      el.mapPreviewCallout.hidden = true;
      return;
    }

    el.mapPreviewCallout.hidden = false;
    el.mapPreviewCallout.className = 'map-preview-callout' +
      (previewOpt.newlyUncoveredCount > 0 ? ' is-danger' :
        previewOpt.newlyDegradedCount > 0 ? ' is-warn' : '');

    var kicker = 'COVERAGE PREVIEW · IF DISPATCHING ' + escapeHtml(previewOpt.callsign);
    var deltaChips = '';
    for (var i = 0; i < previewOpt.zonesAfter.length; i++) {
      var z = previewOpt.zonesAfter[i];
      if (z.deltaMin > 0.2 || z.status === 'uncovered') {
        var beforeTxt = z.beforeEtaMin !== null && z.beforeEtaMin !== undefined ? z.beforeEtaMin + 'm' : '—';
        var afterTxt = z.etaMin !== null ? z.etaMin + 'm' : '25m+';
        deltaChips += ' <span class="mini-zone-pill mz-' + z.status + '">' +
          escapeHtml(z.shortName) + ' ' + beforeTxt + ' → ' + afterTxt + '</span>';
      }
    }

    el.mapPreviewCallout.innerHTML =
      '<div class="callout-kicker">' + kicker + '</div>' +
      '<div class="callout-headline">' + escapeHtml(previewOpt.headline) + '</div>' +
      '<div class="callout-detail">' + escapeHtml(previewOpt.reason) +
      (deltaChips ? '<div style="margin-top:5px;display:flex;flex-wrap:wrap;gap:4px;">' + deltaChips + '</div>' : '') +
      '</div>';
  }

  function getUnitRouteCoords(unit) {
    if (unit.route && unit.route.coords && unit.route.coords.length >= 2) {
      return unit.route.coords;
    }
    if (unit.assignedIncidentId) {
      var incidents = (app.state && app.state.incidents) || [];
      for (var i = 0; i < incidents.length; i++) {
        if (incidents[i].id === unit.assignedIncidentId) {
          var fb = RoutesCache.buildRoadFallback(unit.baseLat || unit.lat, unit.baseLng || unit.lng, incidents[i].lat, incidents[i].lng, unit.id);
          return fb.coords;
        }
      }
    }
    return null;
  }

  function renderLeafletMap(zones, previewOpt) {
    var L = root.L;
    var map = app.leafletMap;
    if (!L || !map) return;

    // 1. Zones (circles + crisp ETA chip labels)
    for (var i = 0; i < zones.length; i++) {
      var z = zones[i];
      var color = statusColor(z.status);
      var isDanger = z.status === 'uncovered';
      var fillOpacity = isDanger ? 0.28 : z.status === 'degraded' ? 0.2 : 0.14;
      var style = {
        color: color,
        weight: isDanger ? 3 : 2,
        dashArray: previewOpt ? '6 5' : null,
        fillColor: color,
        fillOpacity: fillOpacity
      };

      if (!app.leafletLayers.zones[z.id]) {
        app.leafletLayers.zones[z.id] = L.circle([z.lat, z.lng], Object.assign({ radius: z.radiusM }, style)).addTo(map);
      } else {
        app.leafletLayers.zones[z.id].setStyle(style);
      }

      var etaTxt = z.etaMin !== null ? (z.etaMin + 'm') : '25m+';
      if (previewOpt && z.beforeEtaMin !== null && z.beforeEtaMin !== undefined && z.deltaMin > 0.3) {
        etaTxt = z.beforeEtaMin + 'm→' + etaTxt;
      }
      var labelHtml = '<div class="zone-chip status-' + z.status + '"><span>' +
        escapeHtml(z.shortName) + '</span><span class="zone-eta">' + escapeHtml(etaTxt) + '</span></div>';

      if (!app.leafletLayers.zoneLabels[z.id]) {
        app.leafletLayers.zoneLabels[z.id] = L.marker([z.lat, z.lng], {
          interactive: false,
          icon: L.divIcon({ className: 'zone-label-icon', html: labelHtml, iconSize: [0, 0] })
        }).addTo(map);
      } else {
        app.leafletLayers.zoneLabels[z.id].setIcon(L.divIcon({ className: 'zone-label-icon', html: labelHtml, iconSize: [0, 0] }));
      }
    }

    // 2. Route Polylines (active assigned units + hover preview route)
    for (var r = 0; r < app.leafletLayers.routes.length; r++) {
      map.removeLayer(app.leafletLayers.routes[r]);
    }
    app.leafletLayers.routes = [];

    if (app.leafletLayers.previewRoute) {
      map.removeLayer(app.leafletLayers.previewRoute);
      app.leafletLayers.previewRoute = null;
    }

    var units = (app.state && app.state.units) || [];
    for (var u = 0; u < units.length; u++) {
      var unit = units[u];
      if (unit.assignedIncidentId && unit.status !== 'available') {
        var coords = getUnitRouteCoords(unit);
        if (coords && coords.length >= 2) {
          var poly = L.polyline(coords, {
            color: '#1d4ed8',
            weight: 4,
            opacity: 0.85,
            dashArray: '8 7'
          }).addTo(map);
          app.leafletLayers.routes.push(poly);
        }
      }
    }

    if (previewOpt) {
      var pUnit = getUnitById(previewOpt.unitId);
      var selInc = getSelectedIncident();
      if (pUnit && selInc) {
        var pRoute = RoutesCache.buildRoadFallback(pUnit.lat, pUnit.lng, selInc.lat, selInc.lng, pUnit.id);
        app.leafletLayers.previewRoute = L.polyline(pRoute.coords, {
          color: previewOpt.newlyUncoveredCount > 0 ? '#c81e1e' : '#0f766e',
          weight: 4,
          opacity: 0.9,
          dashArray: '4 7'
        }).addTo(map);
      }
    }

    // 3. Unit Markers
    var seenUnits = {};
    for (var ui = 0; ui < units.length; ui++) {
      var un = units[ui];
      seenUnits[un.id] = true;
      var cls = 'unit-marker-wrap';
      if (previewOpt && previewOpt.unitId === un.id) cls += ' is-previewed';
      else if (un.status === 'on_site') cls += ' is-onsite';
      else if (un.status !== 'available') cls += ' is-enroute';

      var unitHtml = '<div class="' + cls + '"><span>' + escapeHtml(un.callsign) +
        '</span><span class="unit-kit-tag">' + un.kits + '/' + un.maxKits + '</span></div>';

      if (!app.leafletLayers.units[un.id]) {
        var um = L.marker([un.lat, un.lng], {
          zIndexOffset: 300,
          icon: L.divIcon({ className: 'zone-label-icon', html: unitHtml, iconSize: [0, 0] })
        }).addTo(map);
        (function (unitObj) {
          um.on('click', function () {
            if (unitObj.assignedIncidentId) {
              selectIncident(unitObj.assignedIncidentId, false);
            } else {
              showToast(unitObj.callsign + ' (' + unitObj.baseName + ') — ' + unitObj.status.toUpperCase());
            }
          });
        })(un);
        app.leafletLayers.units[un.id] = um;
      } else {
        app.leafletLayers.units[un.id].setLatLng([un.lat, un.lng]);
        app.leafletLayers.units[un.id].setIcon(L.divIcon({ className: 'zone-label-icon', html: unitHtml, iconSize: [0, 0] }));
      }
    }

    // 4. Incident Markers
    var incidents = getSortedIncidents();
    var seenInc = {};
    var selected = getSelectedIncident();
    for (var ii = 0; ii < incidents.length; ii++) {
      var inc = incidents[ii];
      if (inc.status === 'resolved') continue;
      seenInc[inc.id] = true;
      var isSel = selected && selected.id === inc.id;
      var isBleed = inc.bleedingState === 'flowing' || inc.bleedingState === 'soaking';
      var icls = 'inc-marker-wrap sev-' + (inc.severity || 'medium') +
        (isSel ? ' is-selected' : '') + (isBleed ? ' is-bleeding' : '');
      var incHtml = '<div class="' + icls + '" title="' + escapeHtml(inc.title) + '">' + inc.priorityScore + '</div>';

      if (!app.leafletLayers.incidents[inc.id]) {
        var im = L.marker([inc.lat, inc.lng], {
          zIndexOffset: isSel ? 500 : 250,
          icon: L.divIcon({ className: 'zone-label-icon', html: incHtml, iconSize: [0, 0] })
        }).addTo(map);
        (function (incId) {
          im.on('click', function () { selectIncident(incId, false); });
        })(inc.id);
        app.leafletLayers.incidents[inc.id] = im;
      } else {
        app.leafletLayers.incidents[inc.id].setLatLng([inc.lat, inc.lng]);
        app.leafletLayers.incidents[inc.id].setZIndexOffset(isSel ? 500 : 250);
        app.leafletLayers.incidents[inc.id].setIcon(L.divIcon({ className: 'zone-label-icon', html: incHtml, iconSize: [0, 0] }));
      }
    }
    var existingIncKeys = Object.keys(app.leafletLayers.incidents);
    for (var ek = 0; ek < existingIncKeys.length; ek++) {
      var idKey = existingIncKeys[ek];
      if (!seenInc[idKey]) {
        map.removeLayer(app.leafletLayers.incidents[idKey]);
        delete app.leafletLayers.incidents[idKey];
      }
    }
  }

  // Built-in Zero-Dependency Tactical KLH Hyderabad SVG Map
  function projectSvg(lat, lng) {
    var b = SVG_BOUNDS;
    var x = ((lng - b.minLng) / (b.maxLng - b.minLng)) * b.width;
    var y = ((b.maxLat - lat) / (b.maxLat - b.minLat)) * b.height;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  }

  function svgPolylinePoints(coords) {
    return coords.map(function (pt) {
      var p = projectSvg(pt[0], pt[1]);
      return p[0] + ',' + p[1];
    }).join(' ');
  }

  function renderSvgTacticalMap(zones, previewOpt) {
    if (!el.svgFallbackMap) return;
    var W = SVG_BOUNDS.width;
    var H = SVG_BOUNDS.height;

    // Stylized West Hyderabad water bodies & road corridors
    var himayatLake = svgPolylinePoints([
      [17.342, 78.360], [17.335, 78.370], [17.326, 78.364], [17.329, 78.352], [17.339, 78.354]
    ]);
    var osmanLake = svgPolylinePoints([
      [17.386, 78.308], [17.392, 78.328], [17.377, 78.334], [17.370, 78.316], [17.376, 78.302]
    ]);
    var moinabadRd = svgPolylinePoints([
      [17.320, 78.282], [17.334, 78.314], [17.348, 78.340], [17.352, 78.366], [17.361, 78.383], [17.370, 78.402]
    ]);
    var orrRd = svgPolylinePoints([
      [17.402, 78.362], [17.384, 78.373], [17.361, 78.383], [17.338, 78.391], [17.308, 78.396]
    ]);
    var gandipetRd = svgPolylinePoints([
      [17.396, 78.344], [17.385, 78.344], [17.370, 78.345], [17.355, 78.343], [17.348, 78.340]
    ]);

    var svg = [];
    svg.push('<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">');
    svg.push('<rect width="' + W + '" height="' + H + '" fill="#ece8de"/>');

    // Subtle tactical grid
    svg.push('<g stroke="#dcd6c8" stroke-width="1">');
    for (var gx = 60; gx < W; gx += 60) svg.push('<line x1="' + gx + '" y1="0" x2="' + gx + '" y2="' + H + '"/>');
    for (var gy = 60; gy < H; gy += 60) svg.push('<line x1="0" y1="' + gy + '" x2="' + W + '" y2="' + gy + '"/>');
    svg.push('</g>');

    // Lakes
    svg.push('<polygon points="' + himayatLake + '" fill="#d2e4ea" stroke="#9ec0cc" stroke-width="1.5"/>');
    svg.push('<polygon points="' + osmanLake + '" fill="#d2e4ea" stroke="#9ec0cc" stroke-width="1.5"/>');

    // Roads
    svg.push('<g fill="none" stroke-linecap="round" stroke-linejoin="round">');
    svg.push('<polyline points="' + orrRd + '" stroke="#cfc7b7" stroke-width="9"/>');
    svg.push('<polyline points="' + orrRd + '" stroke="#ffffff" stroke-width="5"/>');
    svg.push('<polyline points="' + moinabadRd + '" stroke="#d5cebe" stroke-width="7"/>');
    svg.push('<polyline points="' + moinabadRd + '" stroke="#fffdf7" stroke-width="4"/>');
    svg.push('<polyline points="' + gandipetRd + '" stroke="#d5cebe" stroke-width="5"/>');
    svg.push('<polyline points="' + gandipetRd + '" stroke="#fffdf7" stroke-width="2.6"/>');
    svg.push('</g>');

    // Geographic labels
    var klhPt = projectSvg(17.348, 78.340);
    var orrPt = projectSvg(17.372, 78.382);
    svg.push('<text x="' + (orrPt[0] + 8) + '" y="' + orrPt[1] + '" fill="#6c7480" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600">ORR EXIT 18</text>');
    svg.push('<text x="' + (klhPt[0] - 58) + '" y="' + (klhPt[1] + 54) + '" fill="#6c7480" font-family="IBM Plex Mono, monospace" font-size="10.5" font-weight="600">MOINABAD RD (SH-4)</text>');

    // 5 KLH Hyderabad Coverage Zones
    for (var zi = 0; zi < zones.length; zi++) {
      var z = zones[zi];
      var zp = projectSvg(z.lat, z.lng);
      var radPx = Math.round((z.radiusM / 111000) / (SVG_BOUNDS.maxLat - SVG_BOUNDS.minLat) * H);
      var col = statusColor(z.status);
      var fillOp = z.status === 'uncovered' ? '0.26' : z.status === 'degraded' ? '0.18' : '0.13';
      var dash = previewOpt ? ' stroke-dasharray="7 5"' : '';
      svg.push('<circle cx="' + zp[0] + '" cy="' + zp[1] + '" r="' + radPx + '" fill="' + col + '" fill-opacity="' + fillOp + '" stroke="' + col + '" stroke-width="' + (z.status === 'uncovered' ? '3' : '2') + '"' + dash + '/>');

      var etaTxt = z.etaMin !== null ? (z.etaMin + 'm') : '25m+';
      if (previewOpt && z.beforeEtaMin !== null && z.beforeEtaMin !== undefined && z.deltaMin > 0.3) {
        etaTxt = z.beforeEtaMin + 'm→' + etaTxt;
      }
      var pillText = z.shortName + ' · ' + etaTxt;
      var pw = Math.max(92, pillText.length * 7.2 + 16);
      var bgFill = z.status === 'uncovered' ? '#c81e1e' : z.status === 'degraded' ? '#fffbeb' : '#ffffff';
      var txtFill = z.status === 'uncovered' ? '#ffffff' : '#14171a';
      svg.push('<g transform="translate(' + zp[0] + ',' + (zp[1] - radPx + 14) + ')">');
      svg.push('<rect x="' + (-pw / 2) + '" y="-12" width="' + pw + '" height="24" rx="12" fill="' + bgFill + '" stroke="' + col + '" stroke-width="1.8"/>');
      svg.push('<text x="0" y="4" text-anchor="middle" fill="' + txtFill + '" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="700">' + escapeHtml(pillText) + '</text>');
      svg.push('</g>');
    }

    // Active Unit Routes
    var units = (app.state && app.state.units) || [];
    for (var ri = 0; ri < units.length; ri++) {
      var u = units[ri];
      if (u.assignedIncidentId && u.status !== 'available') {
        var rCoords = getUnitRouteCoords(u);
        if (rCoords && rCoords.length >= 2) {
          svg.push('<polyline points="' + svgPolylinePoints(rCoords) + '" fill="none" stroke="#1d4ed8" stroke-width="4" stroke-dasharray="8 6" stroke-linecap="round"/>');
        }
      }
    }

    // Hovered Preview Route
    if (previewOpt) {
      var pUnit = getUnitById(previewOpt.unitId);
      var selInc = getSelectedIncident();
      if (pUnit && selInc) {
        var pRoute = RoutesCache.buildRoadFallback(pUnit.lat, pUnit.lng, selInc.lat, selInc.lng, pUnit.id);
        var pCol = previewOpt.newlyUncoveredCount > 0 ? '#c81e1e' : '#0f766e';
        svg.push('<polyline points="' + svgPolylinePoints(pRoute.coords) + '" fill="none" stroke="' + pCol + '" stroke-width="4" stroke-dasharray="5 6" stroke-linecap="round"/>');
      }
    }

    // Unit Markers
    for (var ui = 0; ui < units.length; ui++) {
      var un = units[ui];
      var up = projectSvg(un.lat, un.lng);
      var uBg = (previewOpt && previewOpt.unitId === un.id) ? '#b45309' :
        un.status === 'on_site' ? '#0f766e' :
          un.status !== 'available' ? '#1d4ed8' : '#14171a';
      svg.push('<g transform="translate(' + up[0] + ',' + up[1] + ')">');
      svg.push('<rect x="-44" y="-14" width="88" height="28" rx="7" fill="' + uBg + '" stroke="#ffffff" stroke-width="2.2"/>');
      svg.push('<text x="0" y="4" text-anchor="middle" fill="#ffffff" font-family="IBM Plex Mono, monospace" font-size="11.5" font-weight="700">' +
        escapeHtml(un.callsign + ' ' + un.kits + '/' + un.maxKits) + '</text>');
      svg.push('</g>');
    }

    // Incident Pins
    var incidents = getSortedIncidents();
    var selected = getSelectedIncident();
    for (var ii = 0; ii < incidents.length; ii++) {
      var inc = incidents[ii];
      if (inc.status === 'resolved') continue;
      var ip = projectSvg(inc.lat, inc.lng);
      var isSel = selected && selected.id === inc.id;
      var incCol = inc.severity === 'critical' ? '#c81e1e' :
        inc.severity === 'high' ? '#b45309' :
          inc.severity === 'medium' ? '#1d4ed8' : '#525b66';
      svg.push('<g class="svg-inc-pin" data-inc-id="' + escapeHtml(inc.id) + '" style="cursor:pointer" transform="translate(' + ip[0] + ',' + ip[1] + ')">');
      if (isSel) {
        svg.push('<circle r="22" fill="' + incCol + '" fill-opacity="0.22"/>');
      }
      svg.push('<circle r="' + (isSel ? 16 : 13) + '" fill="' + incCol + '" stroke="#ffffff" stroke-width="2.5"/>');
      svg.push('<text x="0" y="4" text-anchor="middle" fill="#ffffff" font-family="IBM Plex Mono, monospace" font-size="12" font-weight="700">' + inc.priorityScore + '</text>');
      svg.push('</g>');
    }

    svg.push('</svg>');
    el.svgFallbackMap.innerHTML = svg.join('');
  }

  // =========================================================================
  // FLOATING SIMULATION DRIVE BAR
  // =========================================================================
  function getActiveSimUnit() {
    var sel = getSelectedIncident();
    if (sel && sel.assignedUnitId) {
      var u = getUnitById(sel.assignedUnitId);
      if (u && (u.status === 'assigned' || u.status === 'accepted' || u.status === 'en_route')) {
        return u;
      }
    }
    var units = (app.state && app.state.units) || [];
    for (var i = 0; i < units.length; i++) {
      if (units[i].status === 'assigned' || units[i].status === 'accepted' || units[i].status === 'en_route') {
        return units[i];
      }
    }
    return null;
  }

  function updateMapSimBar() {
    var unit = getActiveSimUnit();
    if (!el.mapSimBar) return;
    if (!unit) {
      el.mapSimBar.hidden = true;
      stopAutoDrive();
      return;
    }
    el.mapSimBar.hidden = false;
    el.simUnitLabel.textContent = unit.callsign + ' → ' + (unit.assignedIncidentId || '');
    el.simStatusChip.textContent = String(unit.status || 'en_route').replace(/_/g, ' ').toUpperCase();
    var eta = unit.etaMin != null ? ('ETA ' + unit.etaMin + 'm (Sim)') : 'SIM ROUTE';
    el.simEtaLabel.textContent = eta;
    var pct = Math.max(0, Math.min(100, Math.round((unit.routeProgress || 0) * 100)));
    el.simProgressFill.style.width = pct + '%';

    var driving = Boolean(app.autoDriveTimer && app.autoDriveUnitId === unit.id);
    el.mapAutoDriveBtn.setAttribute('aria-pressed', driving ? 'true' : 'false');
    el.mapAutoDriveBtn.textContent = driving ? 'Pause Drive' : 'Auto-Drive';
  }

  function stepUnitDrive(unitId, delta) {
    if (!unitId) return;
    Sync.simulateStep(unitId, { delta: delta || 0.25 }).then(function (res) {
      if (res && res.state) applyServerState(res.state);
    }).catch(function (err) {
      showToast('Drive step failed: ' + err.message, 'error');
      stopAutoDrive();
    });
  }

  function stopAutoDrive() {
    if (app.autoDriveTimer) {
      clearInterval(app.autoDriveTimer);
      app.autoDriveTimer = null;
      app.autoDriveUnitId = null;
    }
  }

  function toggleAutoDrive() {
    var unit = getActiveSimUnit();
    if (!unit) {
      stopAutoDrive();
      return;
    }
    if (app.autoDriveTimer && app.autoDriveUnitId === unit.id) {
      stopAutoDrive();
      updateMapSimBar();
      return;
    }
    stopAutoDrive();
    app.autoDriveUnitId = unit.id;
    stepUnitDrive(unit.id, 0.2);
    app.autoDriveTimer = setInterval(function () {
      var liveU = getUnitById(app.autoDriveUnitId);
      if (!liveU || liveU.status === 'on_site' || liveU.status === 'available') {
        stopAutoDrive();
        updateMapSimBar();
        return;
      }
      stepUnitDrive(liveU.id, 0.2);
    }, 900);
    updateMapSimBar();
  }

  // =========================================================================
  // RENDER TOP COMMAND BAR
  // =========================================================================
  function renderTopBar() {
    var st = app.state || {};
    var clients = st.connectedClients || {};
    if (el.countCmd) el.countCmd.textContent = String(Math.max(1, Number(clients.dashboard) || 0));
    if (el.countRep) el.countRep.textContent = String(Number(clients.reporter) || 0);
    if (el.countRsp) el.countRsp.textContent = String(Number(clients.responder) || 0);

    if (el.drillBadge) {
      el.drillBadge.textContent = st.rehearsalMode ? 'DRILL · REHEARSAL' : 'DRILL';
    }
    if (el.rehearsalBtn) {
      el.rehearsalBtn.setAttribute('aria-pressed', st.rehearsalMode ? 'true' : 'false');
    }

    var btns = el.presetSwitcher ? el.presetSwitcher.querySelectorAll('.preset-btn') : [];
    for (var i = 0; i < btns.length; i++) {
      var p = btns[i].getAttribute('data-preset');
      btns[i].classList.toggle('is-active', p === st.preset);
    }
  }

  function renderConnectionStatus(mode) {
    app.connMode = mode;
    if (!el.connPill || !el.connLabel) return;
    el.connPill.className = 'conn-pill conn-' + mode;
    el.connLabel.textContent = mode === 'live' ? 'LIVE' : mode === 'polling' ? 'POLLING' : 'RECONNECTING';
  }

  // =========================================================================
  // RENDER LEFT PANEL: LIVE PRIORITY QUEUE
  // =========================================================================
  function renderQueue() {
    if (!el.incidentList) return;
    var list = getSortedIncidents();
    var selected = getSelectedIncident();
    var activeEvent = app.rewindIndex !== null ? getActiveTimelineEvent() : null;
    var auditIncId = activeEvent ? activeEvent.incidentId : null;

    var openCount = 0;
    for (var c = 0; c < list.length; c++) {
      if (list[c].status !== 'resolved') openCount++;
    }
    if (el.queueCount) el.queueCount.textContent = String(openCount);

    var html = [];
    for (var i = 0; i < list.length; i++) {
      var inc = list[i];
      var isSel = selected && selected.id === inc.id;
      var isBleed = inc.bleedingState === 'flowing' || inc.bleedingState === 'soaking';
      var sev = inc.severity || 'medium';
      var scoreClass = inc.priorityScore >= 80 ? 'score-critical' :
        inc.priorityScore >= 60 ? 'score-high' :
          inc.priorityScore >= 38 ? 'score-medium' : '';

      var cardCls = 'inc-card is-' + sev +
        (isSel ? ' is-selected' : '') +
        (isBleed ? ' is-bleeding-active' : '') +
        (inc.status === 'resolved' ? ' is-resolved' : '') +
        (auditIncId && auditIncId === inc.id ? ' is-audit-highlight' : '');

      var bleedBadge = '';
      if (inc.bleedingState === 'soaking') {
        bleedBadge = '<span class="bleed-pulse-badge">SOAKING THROUGH</span>';
      } else if (inc.bleedingState === 'flowing') {
        bleedBadge = '<span class="bleed-pulse-badge">ACTIVE BLEEDING</span>';
      }

      var unitBadge = inc.assignedUnitId
        ? '<span class="unit-tag">' + escapeHtml(inc.assignedUnitId) + '</span>'
        : '';

      var camBadge = inc.hasLiveFrame
        ? '<span class="live-cam-pill">LIVE CAM</span>'
        : '';

      var reasons = inc.priorityReasons || [];
      var maxReasons = isSel ? reasons.length : Math.min(2, reasons.length);
      var reasonsHtml = '';
      if (maxReasons > 0) {
        var rItems = [];
        for (var r = 0; r < maxReasons; r++) {
          var txt = reasons[r];
          var urgent = /soaking|bleeding|escalation/i.test(txt);
          rItems.push('<div class="reason-row' + (urgent ? ' is-urgent' : '') + '">• ' + escapeHtml(txt) + '</div>');
        }
        reasonsHtml = '<div class="inc-reasons">' + rItems.join('') + '</div>';
      }

      html.push(
        '<button type="button" class="' + cardCls + '" data-inc-id="' + escapeHtml(inc.id) + '" role="option" aria-selected="' + (isSel ? 'true' : 'false') + '">' +
          '<div class="inc-score-box ' + scoreClass + '">' +
            '<span class="inc-score-val">' + inc.priorityScore + '</span>' +
            '<span class="inc-score-lbl">PRI</span>' +
          '</div>' +
          '<div class="inc-card-main">' +
            '<div class="inc-card-top">' +
              '<span class="inc-id mono">' + escapeHtml(inc.id) + '</span>' +
              '<span class="badge-sev badge-sev-' + escapeHtml(sev) + '">' + escapeHtml(sev) + '</span>' +
              bleedBadge + unitBadge + camBadge +
            '</div>' +
            '<div class="inc-title">' + escapeHtml(inc.title) + '</div>' +
            '<div class="inc-meta">' +
              '<span>' + escapeHtml(inc.locationName) + '</span>' +
              '<span>·</span>' +
              '<span class="mono">' + escapeHtml(formatAge(inc.createdAt)) + '</span>' +
            '</div>' +
            reasonsHtml +
          '</div>' +
        '</button>'
      );
    }

    el.incidentList.innerHTML = html.join('');
  }

  // =========================================================================
  // RENDER RIGHT PANEL: SELECTED INCIDENT INSPECTOR
  // =========================================================================
  function renderInspector() {
    var inc = getSelectedIncident();
    if (!inc) {
      el.inspectorEmpty.hidden = false;
      el.inspectorContent.hidden = true;
      return;
    }
    el.inspectorEmpty.hidden = true;
    el.inspectorContent.hidden = false;

    renderEscalationBanner(inc);
    renderInspectorHeader(inc);
    renderDispatchSection(inc);
    renderSceneFeed(inc);
    renderAgencies(inc);
    renderMessages(inc);
  }

  function renderEscalationBanner(inc) {
    var isUrgent = inc.bleedingState === 'soaking' || inc.bleedingState === 'flowing' || (inc.escalationCount > 0);
    el.escalationBanner.hidden = !isUrgent;
    if (!isUrgent) return;

    if (inc.bleedingState === 'soaking') {
      el.escalationTitle.textContent = 'CRITICAL ESCALATION — BLOOD SOAKING THROUGH CLOTH';
      el.escalationSub.textContent = 'Priority elevated to ' + inc.priorityScore + '/100' +
        (inc.escalationCount ? (' · Scene escalations: ' + inc.escalationCount) : '') +
        ' · Fast-arrival trauma dispatch recommended.';
    } else if (inc.bleedingState === 'flowing') {
      el.escalationTitle.textContent = 'ACTIVE BLEEDING ALERT — PRIORITY ' + inc.priorityScore + '/100';
      el.escalationSub.textContent = 'Direct pressure first-aid guidance active on Reporter device.';
    } else {
      el.escalationTitle.textContent = 'LIVE SCENE ESCALATION (×' + inc.escalationCount + ')';
      el.escalationSub.textContent = 'Incident priority recalculated to ' + inc.priorityScore + '/100.';
    }
  }

  function renderInspectorHeader(inc) {
    var sev = inc.severity || 'medium';
    var scoreClass = inc.priorityScore >= 80 ? 'score-critical' :
      inc.priorityScore >= 60 ? 'score-high' :
        inc.priorityScore >= 38 ? 'score-medium' : '';

    var bleedBadge = '';
    if (inc.bleedingState === 'soaking') bleedBadge = '<span class="bleed-pulse-badge">SOAKING THROUGH</span>';
    else if (inc.bleedingState === 'flowing') bleedBadge = '<span class="bleed-pulse-badge">ACTIVE BLEEDING</span>';
    else if (inc.bleedingState && inc.bleedingState !== 'none') {
      bleedBadge = '<span class="badge-sev badge-sev-low">BLEEDING: ' + escapeHtml(inc.bleedingState.toUpperCase()) + '</span>';
    }

    var reasonsLis = (inc.priorityReasons || []).map(function (r) {
      return '<li>' + escapeHtml(r) + '</li>';
    }).join('');

    el.inspectorHeader.innerHTML =
      '<div class="insp-header-top">' +
        '<div>' +
          '<div class="inc-card-top">' +
            '<span class="inc-id mono">' + escapeHtml(inc.id) + '</span>' +
            '<span class="badge-sev badge-sev-' + escapeHtml(sev) + '">' + escapeHtml(sev) + '</span>' +
            bleedBadge +
            '<span class="badge-sev badge-sev-low">' + escapeHtml(String(inc.status || 'queued').replace(/_/g, ' ')) + '</span>' +
          '</div>' +
          '<h2 class="insp-title">' + escapeHtml(inc.title) + '</h2>' +
          '<div class="insp-location">' + escapeHtml(inc.locationName) +
            ' · ' + inc.peopleAffected + (inc.peopleAffected === 1 ? ' person' : ' people') +
            ' · <span class="mono">' + inc.lat.toFixed(4) + ', ' + inc.lng.toFixed(4) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="insp-score-pill ' + scoreClass + '">' +
          '<span class="big">' + inc.priorityScore + '</span>' +
          '<span class="lbl">PRIORITY</span>' +
        '</div>' +
      '</div>' +
      (reasonsLis ? '<ul class="insp-reasons-list">' + reasonsLis + '</ul>' : '');
  }

  function renderDispatchSection(inc) {
    var assignedUnit = inc.assignedUnitId ? getUnitById(inc.assignedUnitId) : null;
    var cmp = getCurrentComparison(inc);

    // Lightweight signature check so live 1fps WS refreshes don't interrupt unit card hover!
    var sigParts = [
      inc.id,
      inc.status,
      inc.assignedUnitId || '',
      inc.severity,
      inc.bleedingState,
      app.showReassign ? 'R1' : 'R0',
      assignedUnit ? (assignedUnit.status + ':' + Math.round((assignedUnit.routeProgress || 0) * 100) + ':' + assignedUnit.etaMin) : '',
      cmp ? cmp.options.map(function (o) {
        return o.unitId + ':' + o.etaMin + ':' + o.suggested + ':' + o.newlyUncoveredCount + ':' + o.kits;
      }).join('|') : ''
    ];
    var nextSig = sigParts.join('#');
    if (nextSig === app.dispatchRenderSig) return;
    app.dispatchRenderSig = nextSig;

    if (assignedUnit && !app.showReassign) {
      el.reassignToggleBtn.hidden = false;
      el.reassignToggleBtn.textContent = 'Reassign';
      el.dispatchSubhead.textContent = 'Unit assigned and tracked on KLH Hyderabad sector map.';

      var pct = Math.max(0, Math.min(100, Math.round((assignedUnit.routeProgress || 0) * 100)));
      var isOnSite = assignedUnit.status === 'on_site';
      el.dispatchBody.innerHTML =
        '<div class="assigned-box">' +
          '<div class="assigned-top">' +
            '<div><strong class="opt-callsign">' + escapeHtml(assignedUnit.callsign) + '</strong> · ' + escapeHtml(assignedUnit.name) + '</div>' +
            '<span class="status-chip' + (isOnSite ? ' is-onsite' : '') + '">' + escapeHtml(String(assignedUnit.status).replace(/_/g, ' ')) + '</span>' +
          '</div>' +
          '<div class="assigned-meta">' +
            escapeHtml(assignedUnit.crew) + ' · Kits ' + assignedUnit.kits + '/' + assignedUnit.maxKits +
            (assignedUnit.etaMin != null && !isOnSite ? (' · <strong class="mono">ETA ' + assignedUnit.etaMin + 'm</strong>') : '') +
            ' · Route ' + pct + '%' +
          '</div>' +
          '<div class="assigned-actions">' +
            (!isOnSite ? '<button type="button" class="btn-mini btn-mini-primary" data-action="sim-step" data-unit-id="' + escapeHtml(assignedUnit.id) + '">Fast-Forward Drive (Sim)</button>' : '') +
            '<button type="button" class="btn-mini" data-action="open-reassign">Compare Other Units</button>' +
          '</div>' +
        '</div>';
      return;
    }

    el.reassignToggleBtn.hidden = !assignedUnit;
    if (assignedUnit) el.reassignToggleBtn.textContent = 'Back to Assigned';
    el.dispatchSubhead.textContent = 'Hover or focus a unit card to preview 5-zone KLH coverage before dispatching.';

    if (!cmp || !cmp.options.length) {
      el.dispatchBody.innerHTML = '<div class="msg-empty">No available units right now. Wait for a unit to clear or reset the drill.</div>';
      return;
    }

    var cards = [];
    for (var i = 0; i < cmp.options.length; i++) {
      var opt = cmp.options[i];
      var cls = 'opt-card' +
        (opt.suggested ? ' is-suggested' : '') +
        (opt.criticalOverride ? ' is-override' : '') +
        (opt.newlyUncoveredCount > 0 ? ' has-uncovered' : '');

      var badgeHtml = '';
      if (opt.criticalOverride) {
        badgeHtml = '<span class="badge-opt badge-override">CRITICAL OVERRIDE</span>';
      } else if (opt.suggested) {
        badgeHtml = '<span class="badge-opt badge-suggested">SUGGESTED</span>';
      } else if (opt.newlyUncoveredCount > 0) {
        badgeHtml = '<span class="badge-opt badge-warn-gap">LEAVES ' + opt.newlyUncoveredCount + ' RED</span>';
      }

      var miniZones = opt.zonesAfter.map(function (z) {
        var shortTag = z.shortName.split(' ')[0].toUpperCase();
        var etaVal = z.etaMin !== null ? (z.etaMin + 'm') : '25m+';
        return '<span class="mini-zone-pill mz-' + z.status + '">' + escapeHtml(shortTag) + ' ' + escapeHtml(etaVal) + '</span>';
      }).join('');

      cards.push(
        '<div class="' + cls + '" tabindex="0" data-preview-unit="' + escapeHtml(opt.unitId) + '">' +
          '<div class="opt-top">' +
            '<div class="opt-unit-id">' +
              '<span class="opt-callsign">' + escapeHtml(opt.callsign) + '</span>' +
              badgeHtml +
            '</div>' +
            '<span class="opt-eta">' + opt.etaMin + ' min ETA</span>' +
          '</div>' +
          '<div class="opt-headline">' + escapeHtml(opt.headline) + '</div>' +
          '<div class="opt-reason">' + escapeHtml(opt.reason) + '</div>' +
          '<div class="opt-zones-row">' + miniZones + '</div>' +
          '<div class="opt-footer">' +
            '<span class="opt-meta">' + escapeHtml(opt.crew) + ' · ' + opt.distanceKm + ' km · Kits ' + opt.kits + '</span>' +
            '<button type="button" class="btn-dispatch" data-dispatch-unit="' + escapeHtml(opt.unitId) + '">Dispatch ' + escapeHtml(opt.callsign) + '</button>' +
          '</div>' +
        '</div>'
      );
    }

    el.dispatchBody.innerHTML = '<div class="dispatch-options">' + cards.join('') + '</div>';
  }

  function renderSceneFeed(inc) {
    // 1. Live 1fps Camera Feed
    var cached = app.frameCache[inc.id];
    if (inc.hasLiveFrame && (!cached || (inc.frameSeq && cached.seq < inc.frameSeq))) {
      fetchIncidentFrame(inc.id);
    }

    if (cached && cached.dataUrl) {
      if (el.liveCamImg.getAttribute('src') !== cached.dataUrl) {
        el.liveCamImg.setAttribute('src', cached.dataUrl);
      }
      el.liveCamImg.hidden = false;
      el.liveCamEmpty.hidden = true;
      el.liveCamOverlay.hidden = false;
      el.liveCamStamp.textContent = formatAge(cached.at || inc.frameAt || Date.now());
      el.liveFeedTag.textContent = 'LIVE 1FPS • AI UNCONFIRMED • DRILL';
      el.liveFeedTag.classList.add('is-live');
    } else {
      el.liveCamImg.hidden = true;
      el.liveCamEmpty.hidden = false;
      el.liveCamOverlay.hidden = true;
      el.liveFeedTag.textContent = inc.hasLiveFrame ? 'LOADING FRAME • DRILL' : 'STANDBY • DRILL';
      el.liveFeedTag.classList.remove('is-live');
    }

    // 2. Vetted First-Aid Card & Steps Checked
    var card = inc.activeCardId && Core.FIRST_AID_CARDS[inc.activeCardId] ? Core.FIRST_AID_CARDS[inc.activeCardId] : null;
    var stepsTaken = inc.stepsTaken || [];
    if (card) {
      var stepItems = card.steps.map(function (st, idx) {
        var matched = false;
        for (var s = 0; s < stepsTaken.length; s++) {
          var taken = String(stepsTaken[s]).toLowerCase();
          if (taken === st.toLowerCase() || st.toLowerCase().indexOf(taken) !== -1 || taken === ('step-' + (idx + 1))) {
            matched = true;
            break;
          }
        }
        return '<li class="fa-step' + (matched ? ' is-done' : '') + '"><span>' + (matched ? '✓' : '○') + '</span><span>' + escapeHtml(st) + '</span></li>';
      }).join('');

      el.firstAidBox.innerHTML =
        '<div class="fa-head">' +
          '<span class="fa-title">' + escapeHtml(card.title) + '</span>' +
          '<span class="fa-badge">' + escapeHtml(card.badge) + '</span>' +
        '</div>' +
        '<ul class="fa-steps">' + stepItems + '</ul>';
    } else if (stepsTaken.length) {
      el.firstAidBox.innerHTML =
        '<div class="fa-head"><span class="fa-title">Reporter Steps Taken</span><span class="fa-badge">VETTED CHECKLIST</span></div>' +
        '<ul class="fa-steps">' +
        stepsTaken.map(function (s) { return '<li class="fa-step is-done"><span>✓</span><span>' + escapeHtml(s) + '</span></li>'; }).join('') +
        '</ul>';
    } else {
      el.firstAidBox.innerHTML =
        '<div class="fa-head"><span class="fa-title">NHS / St John First-Aid Card</span><span class="fa-badge">READY</span></div>' +
        '<div style="font-size:12px;color:var(--ink-secondary)">No vetted first-aid card triggered yet for this incident.</div>';
    }

    // 3. Timestamped Observations Log
    var obs = inc.observations || [];
    if (!obs.length) {
      el.observationsBox.innerHTML = '';
    } else {
      var recent = obs.slice(-5).reverse();
      el.observationsBox.innerHTML = recent.map(function (o) {
        var isAi = o.source === 'gemini' || o.confidence === 'unconfirmed';
        var tag = isAi ? 'AI UNCONFIRMED' : String(o.source || 'REPORTER').toUpperCase();
        return '<div class="obs-item' + (isAi ? ' is-ai' : '') + '">' +
          '<div class="obs-meta mono"><span>' + escapeHtml(tag) + '</span><span>' + formatTime(o.at) + '</span></div>' +
          '<div>' + escapeHtml(o.text) + '</div>' +
        '</div>';
      }).join('');
    }
  }

  function fetchIncidentFrame(incidentId) {
    if (app.frameFetchInFlight[incidentId]) return;
    app.frameFetchInFlight[incidentId] = true;
    Sync.getFrame(incidentId).then(function (data) {
      if (data && data.dataUrl) {
        app.frameCache[incidentId] = {
          dataUrl: data.dataUrl,
          seq: data.seq || data.frameSeq || Date.now(),
          at: data.at || data.frameAt || Date.now()
        };
        var sel = getSelectedIncident();
        if (sel && sel.id === incidentId) renderSceneFeed(sel);
      }
    }).catch(function () {}).then(function () {
      app.frameFetchInFlight[incidentId] = false;
    });
  }

  var AGENCY_META = [
    { key: 'hospital', label: 'Hospital' },
    { key: 'police', label: 'Police' },
    { key: 'campusSecurity', label: 'Campus Security' }
  ];
  var AGENCY_CYCLE = ['not_notified', 'informed', 'en_route'];
  var AGENCY_LABELS = {
    not_notified: 'Not Notified',
    informed: 'Informed',
    en_route: 'En Route'
  };

  function renderAgencies(inc) {
    var agencies = inc.agencies || {};
    el.agencyChips.innerHTML = AGENCY_META.map(function (a) {
      var st = agencies[a.key] || 'not_notified';
      return '<button type="button" class="agency-chip state-' + escapeHtml(st) + '" data-agency="' + a.key + '">' +
        '<span class="agency-name">' + escapeHtml(a.label) + '</span>' +
        '<span class="agency-state">' + escapeHtml(AGENCY_LABELS[st] || st) + '</span>' +
      '</button>';
    }).join('');
  }

  function renderMessages(inc) {
    el.msgTargetBadge.textContent = inc.assignedUnitId ? ('TO ' + inc.assignedUnitId) : 'BROADCAST TO SCENE';
    var msgs = inc.messages || [];
    if (!msgs.length) {
      el.messagesList.innerHTML = '<div class="msg-empty">No direct messages yet. Tap a preset chip below or type instructions.</div>';
      return;
    }
    el.messagesList.innerHTML = msgs.map(function (m) {
      var from = String(m.from || 'operator').toLowerCase();
      return '<div class="msg-bubble from-' + escapeHtml(from) + '">' +
        '<div class="msg-bubble-meta mono"><span>' + escapeHtml(from.toUpperCase()) + '</span><span>' + formatTime(m.at) + '</span></div>' +
        '<div>' + escapeHtml(m.text) + '</div>' +
      '</div>';
    }).join('');
    el.messagesList.scrollTop = el.messagesList.scrollHeight;
  }

  // =========================================================================
  // BOTTOM STRIP: AUDIT TIMELINE & REWIND SLIDER
  // =========================================================================
  function renderAuditBar() {
    var tl = (app.state && app.state.timeline) || [];
    var total = Math.max(1, tl.length);
    var isRewinding = app.rewindIndex !== null && app.rewindIndex < total - 1;
    var activeIdx = isRewinding ? app.rewindIndex : (total - 1);
    var ev = tl[activeIdx] || null;

    el.auditSlider.min = '1';
    el.auditSlider.max = String(total);
    el.auditSlider.value = String(activeIdx + 1);
    el.auditCounter.textContent = (activeIdx + 1) + ' / ' + total;

    el.auditBar.classList.toggle('is-rewinding', isRewinding);
    el.returnLiveBtn.hidden = !isRewinding;

    if (isRewinding) {
      el.auditModeBadge.className = 'audit-badge audit-badge-rewind mono';
      el.auditModeBadge.textContent = 'REWINDING AUDIT EVENT #' + (activeIdx + 1) + ' OF ' + total;
    } else {
      el.auditModeBadge.className = 'audit-badge audit-badge-live mono';
      el.auditModeBadge.textContent = 'LIVE';
    }

    el.auditPlayBtn.textContent = app.auditPlayTimer ? 'Pause' : 'Play';

    if (ev) {
      var detailText = ev.detail ? (' — ' + ev.detail) : '';
      el.auditEventView.title = (ev.summary || '') + detailText;
      el.auditEventView.innerHTML =
        '<span class="audit-time mono">' + formatTime(ev.at) + '</span>' +
        '<span class="audit-actor mono">' + escapeHtml(ev.actor || 'System') + '</span>' +
        '<span class="audit-summary"><strong>' + escapeHtml(ev.summary || ev.action || '') + '</strong>' +
        (ev.detail ? ' <span style="color:var(--ink-secondary)">· ' + escapeHtml(ev.detail) + '</span>' : '') +
        '</span>';
    }
  }

  function stopAuditPlayback() {
    if (app.auditPlayTimer) {
      clearInterval(app.auditPlayTimer);
      app.auditPlayTimer = null;
    }
  }

  function returnToLiveAudit() {
    stopAuditPlayback();
    app.rewindIndex = null;
    renderAuditBar();
    renderQueue();
  }

  // =========================================================================
  // HOVER COVERAGE PREVIEW & SELECTION ACTIONS
  // =========================================================================
  function setHoveredUnit(unitId) {
    if (app.hoveredUnitId === unitId) return;
    app.hoveredUnitId = unitId;
    renderMap();
  }

  function clearHoveredUnit() {
    if (!app.hoveredUnitId) return;
    app.hoveredUnitId = null;
    renderMap();
  }

  function selectIncident(incidentId, shouldPan) {
    if (app.selectedIncidentId !== incidentId) {
      app.selectedIncidentId = incidentId;
      app.hoveredUnitId = null;
      app.showReassign = false;
      app.dispatchRenderSig = '';
    }
    var inc = getSelectedIncident();
    renderQueue();
    renderInspector();
    renderMap();
    if (shouldPan !== false && inc) {
      panMapTo(inc.lat, inc.lng);
    }
  }

  // =========================================================================
  // SERVER STATE APPLICATION & ESCALATION DETECTION
  // =========================================================================
  function applyServerState(nextState) {
    if (!nextState || !Array.isArray(nextState.incidents)) return;

    // Detect brand-new live escalations or bleeding reporter incidents
    var escalatedInc = null;
    for (var i = 0; i < nextState.incidents.length; i++) {
      var inc = nextState.incidents[i];
      var prevEsc = app.lastEscalationMap[inc.id];
      var isNew = !app.lastKnownIncidentIds[inc.id];
      var isBleed = inc.bleedingState === 'flowing' || inc.bleedingState === 'soaking';

      if (prevEsc !== undefined && ((inc.escalationCount || 0) > prevEsc.esc || (isBleed && !prevEsc.bleed))) {
        escalatedInc = inc;
      } else if (isNew && Object.keys(app.lastKnownIncidentIds).length > 0 && inc.reporterSource === 'reporter') {
        escalatedInc = inc;
      }

      app.lastEscalationMap[inc.id] = { esc: inc.escalationCount || 0, bleed: isBleed };
      app.lastKnownIncidentIds[inc.id] = true;
    }

    app.state = nextState;

    if (escalatedInc) {
      playChime(true);
      showToast('ALERT: ' + escalatedInc.title + ' (Priority ' + escalatedInc.priorityScore + ')', 'error');
      // Auto-focus newly arrived live reporter emergency during demo
      if (escalatedInc.reporterSource === 'reporter' || escalatedInc.bleedingState === 'soaking') {
        app.selectedIncidentId = escalatedInc.id;
        app.showReassign = false;
        app.dispatchRenderSig = '';
      }
    }

    // Keep rewind index bounded if demo was reset
    var tlLen = (app.state.timeline || []).length;
    if (app.rewindIndex !== null && app.rewindIndex >= tlLen) {
      app.rewindIndex = null;
    }

    renderAll();
  }

  function renderAll() {
    renderTopBar();
    renderQueue();
    renderInspector();
    renderMap();
    renderAuditBar();
  }

  // =========================================================================
  // JUDGE QR MODAL & /app.json METADATA
  // =========================================================================
  function getDemoOrigin() {
    if (root.location && root.location.origin && /^https?:/i.test(root.location.origin)) {
      return root.location.origin;
    }
    return 'https://resqlink-demo.example.workers.dev';
  }

  function renderQrModalContent() {
    var targetUrl = getDemoOrigin() + app.qrTargetPath;
    el.qrUrlText.textContent = targetUrl;
    try {
      el.qrSvgWrap.innerHTML = QR.toSvg(targetUrl, { ecLevel: 'M', margin: 4, dark: '#14171a', light: '#ffffff' });
    } catch (err) {
      el.qrSvgWrap.textContent = 'QR Error: ' + err.message;
    }

    var tabs = document.querySelectorAll('.qr-tab');
    for (var i = 0; i < tabs.length; i++) {
      var active = tabs[i].getAttribute('data-qr-path') === app.qrTargetPath;
      tabs[i].classList.toggle('is-active', active);
      tabs[i].setAttribute('aria-selected', active ? 'true' : 'false');
    }

    if (!app.appJsonLoaded) {
      app.appJsonLoaded = true;
      fetch('/app.json', { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (meta) {
          if (!meta) return;
          var repVer = meta.reporterVersion || (meta.reporter && meta.reporter.version) || meta.version;
          var rspVer = meta.responderVersion || (meta.responder && meta.responder.version) || meta.version;
          if (repVer && el.apkReporterVer) el.apkReporterVer.textContent = 'v' + String(repVer).replace(/^v/i, '');
          if (rspVer && el.apkResponderVer) el.apkResponderVer.textContent = 'v' + String(rspVer).replace(/^v/i, '');
        })
        .catch(function () {});
    }
  }

  function openQrModal() {
    el.qrModal.hidden = false;
    renderQrModalContent();
  }

  function closeQrModal() {
    el.qrModal.hidden = true;
  }

  // =========================================================================
  // RESET DEMO (WITH 403 PIN FLOW)
  // =========================================================================
  function triggerResetDemo(preset, pin) {
    var payload = { preset: preset || (app.state && app.state.preset) || 'medical' };
    if (pin !== undefined && pin !== '') payload.pin = pin;

    Sync.resetDemo(payload).then(function (res) {
      app.pendingResetPreset = null;
      el.pinModal.hidden = true;
      app.frameCache = {};
      app.hoveredUnitId = null;
      app.showReassign = false;
      app.dispatchRenderSig = '';
      app.rewindIndex = null;
      stopAutoDrive();
      stopAuditPlayback();
      if (res && res.state) {
        applyServerState(res.state);
      } else {
        Sync.getState().then(applyServerState).catch(function () {});
      }
      showToast('Demo reset to ' + payload.preset.toUpperCase() + ' preset', 'ok');
    }).catch(function (err) {
      if (err && err.status === 403) {
        app.pendingResetPreset = payload.preset;
        el.pinError.hidden = !pin;
        el.pinError.textContent = pin ? 'Invalid operator PIN. Try again.' : '';
        el.pinInput.value = '';
        el.pinModal.hidden = false;
        setTimeout(function () { el.pinInput.focus(); }, 30);
      } else {
        showToast('Reset failed: ' + (err ? err.message : 'Unknown error'), 'error');
      }
    });
  }

  // =========================================================================
  // EVENT WIRING
  // =========================================================================
  function wireEvents() {
    // Scenario Preset Switcher
    el.presetSwitcher.addEventListener('click', function (ev) {
      var btn = ev.target.closest('.preset-btn');
      if (!btn) return;
      var preset = btn.getAttribute('data-preset');
      if (preset) triggerResetDemo(preset);
    });

    // Rehearsal Mode Toggle
    el.rehearsalBtn.addEventListener('click', function () {
      var next = !(app.state && app.state.rehearsalMode);
      Sync.setRehearsal(next).then(function (res) {
        if (res && res.state) applyServerState(res.state);
        showToast('Rehearsal mode ' + (next ? 'ENABLED' : 'DISABLED'), 'ok');
      }).catch(function (err) {
        showToast('Rehearsal toggle failed: ' + err.message, 'error');
      });
    });

    // Escalation Sound Chime Toggle
    el.soundBtn.addEventListener('click', function () {
      app.soundEnabled = !app.soundEnabled;
      el.soundBtn.setAttribute('aria-pressed', app.soundEnabled ? 'true' : 'false');
      el.soundLabel.textContent = app.soundEnabled ? 'Sound On' : 'Sound Off';
      if (app.soundEnabled) playChime(false);
    });

    // Judge QR Modal
    el.qrOpenBtn.addEventListener('click', openQrModal);
    el.qrCloseBtn.addEventListener('click', closeQrModal);
    el.qrModal.addEventListener('click', function (ev) {
      if (ev.target === el.qrModal) closeQrModal();
    });
    el.qrModal.addEventListener('click', function (ev) {
      var tab = ev.target.closest('.qr-tab');
      if (!tab) return;
      app.qrTargetPath = tab.getAttribute('data-qr-path') || '/reporter';
      renderQrModalContent();
    });
    el.qrCopyBtn.addEventListener('click', function () {
      var url = el.qrUrlText.textContent;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () {
          showToast('Copied ' + url, 'ok');
        }).catch(function () {});
      }
    });

    // Reset Demo & PIN Modal
    el.resetBtn.addEventListener('click', function () {
      triggerResetDemo((app.state && app.state.preset) || 'medical');
    });
    el.pinCloseBtn.addEventListener('click', function () { el.pinModal.hidden = true; });
    el.pinCancelBtn.addEventListener('click', function () { el.pinModal.hidden = true; });
    el.pinForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      triggerResetDemo(app.pendingResetPreset || 'medical', el.pinInput.value.trim());
    });

    // Escape closes modals
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        el.qrModal.hidden = true;
        el.pinModal.hidden = true;
      }
    });

    // Left Panel: Manual Report Toggle & Form
    el.manualToggleBtn.addEventListener('click', function () {
      var nextOpen = el.manualFormWrap.hidden;
      el.manualFormWrap.hidden = !nextOpen;
      el.manualToggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    });
    el.manualCancelBtn.addEventListener('click', function () {
      el.manualFormWrap.hidden = true;
      el.manualToggleBtn.setAttribute('aria-expanded', 'false');
    });
    el.manualFormWrap.addEventListener('click', function (ev) {
      var chip = ev.target.closest('.pin-chip');
      if (!chip) return;
      var all = el.manualFormWrap.querySelectorAll('.pin-chip');
      for (var i = 0; i < all.length; i++) all[i].classList.remove('is-selected');
      chip.classList.add('is-selected');
      $('mLocation').value = chip.getAttribute('data-loc');
      $('mLat').value = chip.getAttribute('data-lat');
      $('mLng').value = chip.getAttribute('data-lng');
    });
    el.manualForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var payload = {
        title: $('mTitle').value.trim(),
        type: $('mType').value,
        severity: $('mSeverity').value,
        bleedingState: $('mBleeding').value,
        peopleAffected: Number($('mPeople').value) || 1,
        locationName: $('mLocation').value,
        lat: Number($('mLat').value),
        lng: Number($('mLng').value),
        reporterSource: 'operator'
      };
      if (!payload.title) return;
      Sync.createIncident(payload).then(function (res) {
        el.manualFormWrap.hidden = true;
        el.manualToggleBtn.setAttribute('aria-expanded', 'false');
        var newId = (res && res.incident && res.incident.id) || (res && res.id);
        if (res && res.state) applyServerState(res.state);
        if (newId) selectIncident(newId, true);
        showToast('Manual incident logged', 'ok');
      }).catch(function (err) {
        showToast('Could not log incident: ' + err.message, 'error');
      });
    });

    // Left Panel: Incident Queue Click
    el.incidentList.addEventListener('click', function (ev) {
      var card = ev.target.closest('.inc-card');
      if (!card) return;
      var id = card.getAttribute('data-inc-id');
      if (id) selectIncident(id, true);
    });

    // Center Panel: Map Controls & SVG Pin Click
    el.mapModeBtn.addEventListener('click', function () {
      if (typeof root.L === 'undefined') return;
      app.useSvgMap = !app.useSvgMap;
      updateMapModeUI();
      renderMap();
    });
    el.fitMapBtn.addEventListener('click', function () {
      fitLeafletToZones();
    });
    el.svgFallbackMap.addEventListener('click', function (ev) {
      var pin = ev.target.closest('.svg-inc-pin');
      if (!pin) return;
      var id = pin.getAttribute('data-inc-id');
      if (id) selectIncident(id, false);
    });
    el.mapFastForwardBtn.addEventListener('click', function () {
      var u = getActiveSimUnit();
      if (u) stepUnitDrive(u.id, 0.25);
    });
    el.mapAutoDriveBtn.addEventListener('click', toggleAutoDrive);

    // Right Panel: Dispatch Coverage Comparison Hover, Focus & Dispatch Click
    el.dispatchBody.addEventListener('mouseover', function (ev) {
      var card = ev.target.closest('[data-preview-unit]');
      if (card) {
        setHoveredUnit(card.getAttribute('data-preview-unit'));
      }
    });
    el.dispatchBody.addEventListener('mouseleave', function () {
      clearHoveredUnit();
    });
    el.dispatchBody.addEventListener('focusin', function (ev) {
      var card = ev.target.closest('[data-preview-unit]');
      if (card) setHoveredUnit(card.getAttribute('data-preview-unit'));
    });
    el.dispatchBody.addEventListener('focusout', function (ev) {
      if (!el.dispatchBody.contains(ev.relatedTarget)) {
        clearHoveredUnit();
      }
    });
    el.dispatchBody.addEventListener('click', function (ev) {
      var dispatchBtn = ev.target.closest('[data-dispatch-unit]');
      if (dispatchBtn) {
        var unitId = dispatchBtn.getAttribute('data-dispatch-unit');
        var inc = getSelectedIncident();
        if (!inc || !unitId) return;
        dispatchBtn.disabled = true;
        Sync.dispatch({ incidentId: inc.id, unitId: unitId }).then(function (res) {
          app.hoveredUnitId = null;
          app.showReassign = false;
          app.dispatchRenderSig = '';
          if (res && res.state) applyServerState(res.state);
          showToast('Dispatched ' + unitId + ' to ' + inc.id, 'ok');
        }).catch(function (err) {
          dispatchBtn.disabled = false;
          showToast('Dispatch failed: ' + err.message, 'error');
        });
        return;
      }

      var simBtn = ev.target.closest('[data-action="sim-step"]');
      if (simBtn) {
        stepUnitDrive(simBtn.getAttribute('data-unit-id'), 0.25);
        return;
      }

      var openRe = ev.target.closest('[data-action="open-reassign"]');
      if (openRe) {
        app.showReassign = true;
        app.dispatchRenderSig = '';
        renderInspector();
      }
    });

    el.reassignToggleBtn.addEventListener('click', function () {
      app.showReassign = !app.showReassign;
      app.hoveredUnitId = null;
      app.dispatchRenderSig = '';
      renderInspector();
      renderMap();
    });

    // Right Panel: Simulated Agency Status Chips
    el.agencyChips.addEventListener('click', function (ev) {
      var chip = ev.target.closest('.agency-chip');
      if (!chip) return;
      var inc = getSelectedIncident();
      if (!inc) return;
      var key = chip.getAttribute('data-agency');
      var cur = (inc.agencies && inc.agencies[key]) || 'not_notified';
      var next = AGENCY_CYCLE[(AGENCY_CYCLE.indexOf(cur) + 1) % AGENCY_CYCLE.length];
      var nextAgencies = Object.assign({}, inc.agencies || {});
      nextAgencies[key] = next;

      Sync.sendEvent(inc.id, {
        action: 'update_agencies',
        agency: key,
        status: next,
        agencies: nextAgencies
      }).then(function (res) {
        if (res && res.state) applyServerState(res.state);
        showToast(key + ' marked ' + AGENCY_LABELS[next] + ' (Simulated)', 'ok');
      }).catch(function (err) {
        showToast('Agency update failed: ' + err.message, 'error');
      });
    });

    // Right Panel: Direct Messages & Quick Preset Chips
    function sendDirectMsg(text) {
      var inc = getSelectedIncident();
      if (!inc || !text) return;
      Sync.sendMessage({
        incidentId: inc.id,
        unitId: inc.assignedUnitId || null,
        from: 'operator',
        text: text
      }).then(function (res) {
        if (res && res.state) applyServerState(res.state);
        showToast('Sent to ' + (inc.assignedUnitId || 'scene'), 'ok');
      }).catch(function (err) {
        showToast('Message failed: ' + err.message, 'error');
      });
    }

    el.msgPresets.addEventListener('click', function (ev) {
      var chip = ev.target.closest('.msg-chip');
      if (!chip) return;
      sendDirectMsg(chip.getAttribute('data-msg'));
    });

    el.msgForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var txt = el.msgInput.value.trim();
      if (!txt) return;
      el.msgInput.value = '';
      sendDirectMsg(txt);
    });

    // Bottom Strip: Audit Timeline Slider & Playback
    el.auditSlider.addEventListener('input', function () {
      stopAuditPlayback();
      var tl = (app.state && app.state.timeline) || [];
      var idx = Math.max(0, Math.min(tl.length - 1, Number(el.auditSlider.value) - 1));
      app.rewindIndex = (idx >= tl.length - 1) ? null : idx;
      renderAuditBar();
      renderQueue();
    });

    el.returnLiveBtn.addEventListener('click', returnToLiveAudit);

    el.auditPlayBtn.addEventListener('click', function () {
      var tl = (app.state && app.state.timeline) || [];
      if (tl.length <= 1) return;
      if (app.auditPlayTimer) {
        stopAuditPlayback();
        renderAuditBar();
        return;
      }
      if (app.rewindIndex === null || app.rewindIndex >= tl.length - 1) {
        app.rewindIndex = 0;
      }
      renderAuditBar();
      renderQueue();
      app.auditPlayTimer = setInterval(function () {
        var curTl = (app.state && app.state.timeline) || [];
        if (app.rewindIndex === null || app.rewindIndex >= curTl.length - 1) {
          returnToLiveAudit();
          return;
        }
        app.rewindIndex++;
        if (app.rewindIndex >= curTl.length - 1) {
          returnToLiveAudit();
          return;
        }
        renderAuditBar();
        renderQueue();
      }, 1200);
    });
  }

  // =========================================================================
  // BOOTSTRAP
  // =========================================================================
  function boot() {
    el = {
      drillBadge: $('drillBadge'),
      connPill: $('connPill'),
      connLabel: $('connLabel'),
      countCmd: $('countCmd'),
      countRep: $('countRep'),
      countRsp: $('countRsp'),
      presetSwitcher: $('presetSwitcher'),
      rehearsalBtn: $('rehearsalBtn'),
      soundBtn: $('soundBtn'),
      soundLabel: $('soundLabel'),
      qrOpenBtn: $('qrOpenBtn'),
      resetBtn: $('resetBtn'),
      queueCount: $('queueCount'),
      manualToggleBtn: $('manualToggleBtn'),
      manualFormWrap: $('manualFormWrap'),
      manualForm: $('manualForm'),
      manualCancelBtn: $('manualCancelBtn'),
      incidentList: $('incidentList'),
      sectorHealthPill: $('sectorHealthPill'),
      simRouteChip: $('simRouteChip'),
      mapModeBtn: $('mapModeBtn'),
      fitMapBtn: $('fitMapBtn'),
      leafletMap: $('leafletMap'),
      svgFallbackMap: $('svgFallbackMap'),
      mapPreviewCallout: $('mapPreviewCallout'),
      mapSimBar: $('mapSimBar'),
      simUnitLabel: $('simUnitLabel'),
      simStatusChip: $('simStatusChip'),
      simEtaLabel: $('simEtaLabel'),
      simProgressFill: $('simProgressFill'),
      mapFastForwardBtn: $('mapFastForwardBtn'),
      mapAutoDriveBtn: $('mapAutoDriveBtn'),
      inspectorEmpty: $('inspectorEmpty'),
      inspectorContent: $('inspectorContent'),
      escalationBanner: $('escalationBanner'),
      escalationTitle: $('escalationTitle'),
      escalationSub: $('escalationSub'),
      inspectorHeader: $('inspectorHeader'),
      dispatchSubhead: $('dispatchSubhead'),
      reassignToggleBtn: $('reassignToggleBtn'),
      dispatchBody: $('dispatchBody'),
      liveFeedTag: $('liveFeedTag'),
      liveCamImg: $('liveCamImg'),
      liveCamEmpty: $('liveCamEmpty'),
      liveCamOverlay: $('liveCamOverlay'),
      liveCamStamp: $('liveCamStamp'),
      firstAidBox: $('firstAidBox'),
      observationsBox: $('observationsBox'),
      agencyChips: $('agencyChips'),
      msgTargetBadge: $('msgTargetBadge'),
      messagesList: $('messagesList'),
      msgPresets: $('msgPresets'),
      msgForm: $('msgForm'),
      msgInput: $('msgInput'),
      auditBar: $('auditBar'),
      auditModeBadge: $('auditModeBadge'),
      returnLiveBtn: $('returnLiveBtn'),
      auditPlayBtn: $('auditPlayBtn'),
      auditSlider: $('auditSlider'),
      auditCounter: $('auditCounter'),
      auditEventView: $('auditEventView'),
      qrModal: $('qrModal'),
      qrCloseBtn: $('qrCloseBtn'),
      qrSvgWrap: $('qrSvgWrap'),
      qrUrlText: $('qrUrlText'),
      qrCopyBtn: $('qrCopyBtn'),
      apkReporterVer: $('apkReporterVer'),
      apkResponderVer: $('apkResponderVer'),
      pinModal: $('pinModal'),
      pinCloseBtn: $('pinCloseBtn'),
      pinCancelBtn: $('pinCancelBtn'),
      pinForm: $('pinForm'),
      pinInput: $('pinInput'),
      pinError: $('pinError'),
      toastStack: $('toastStack')
    };

    initMap();
    wireEvents();
    renderAll();

    // Connect real-time WebSocket + polling fallback client
    app.syncClient = Sync.createClient({
      role: 'dashboard',
      onStatus: function (mode) {
        renderConnectionStatus(mode);
      },
      onState: function (nextState) {
        applyServerState(nextState);
      },
      onFrame: function (msg) {
        if (!msg || !msg.incidentId) return;
        var dataUrl = msg.dataUrl || msg.frame;
        if (!dataUrl) return;
        app.frameCache[msg.incidentId] = {
          dataUrl: dataUrl,
          seq: msg.seq || msg.frameSeq || Date.now(),
          at: msg.at || Date.now()
        };
        var sel = getSelectedIncident();
        if (sel && sel.id === msg.incidentId) {
          renderSceneFeed(sel);
        }
      },
      onAlert: function (msg) {
        playChime(true);
        var text = (msg && (msg.message || msg.summary || msg.title)) || 'Live scene escalation received';
        showToast(text, 'error');
      }
    });

    // Periodically refresh relative age timestamps ("6m ago", "2s ago")
    setInterval(function () {
      var sel = getSelectedIncident();
      if (sel && app.frameCache[sel.id] && el.liveCamStamp && !el.liveCamOverlay.hidden) {
        el.liveCamStamp.textContent = formatAge(app.frameCache[sel.id].at);
      }
    }, 5000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(typeof window !== 'undefined' ? window : this);
