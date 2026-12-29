// ResQLink shared deterministic engine (ES2015-safe for Android 8.1 WebView, Desktop, and Cloudflare Worker).
// Zero AI black boxes for priority or dispatch suggestions: every score and coverage tradeoff is explainable.
(function (root) {
  'use strict';

  var SITE_META = {
    name: 'KLH Hyderabad — Aziznagar Sector',
    shortName: 'KLH Hyderabad',
    center: [17.3480, 78.3400],
    zoom: 13,
    emergencyNumber: '112'
  };

  // Five coverage zones around KL University Hyderabad (Aziznagar / Moinabad Rd / TSPA / Gandipet / Himayat Sagar)
  var ZONES = [
    { id: 'zone-klh', name: 'KLH Aziznagar Campus', shortName: 'KLH Campus', lat: 17.3480, lng: 78.3400, radiusM: 1450, importance: 1.3 },
    { id: 'zone-tspa', name: 'TSPA / Appa Junction (ORR)', shortName: 'TSPA / ORR', lat: 17.3610, lng: 78.3830, radiusM: 1850, importance: 1.4 },
    { id: 'zone-himayat', name: 'Himayat Sagar / Kismatpur', shortName: 'Himayat Sagar', lat: 17.3390, lng: 78.3760, radiusM: 1650, importance: 1.1 },
    { id: 'zone-gandipet', name: 'Gandipet / Narsingi Corridor', shortName: 'Gandipet', lat: 17.3840, lng: 78.3560, radiusM: 1850, importance: 1.1 },
    { id: 'zone-moinabad', name: 'Moinabad / Chilkur Road', shortName: 'Moinabad', lat: 17.3250, lng: 78.2970, radiusM: 2000, importance: 1.0 }
  ];

  // Stationary fixed responder bases positioned to demonstrate the real coverage tradeoff on KLH Hyderabad incidents:
  // - AMB-01 (TSPA Post): Fastest to KLH (~5 min), but leaving leaves TSPA/ORR and Himayat Sagar uncovered (red)!
  // - AMB-02 (Gandipet Hub): ~3 min slower to KLH (~8 min), but keeps TSPA & Himayat Sagar green (covered by AMB-01)!
  // - RES-03 (Moinabad Quick-Bike): West-side rapid kit/supply unit (~9 min to KLH), keeps Moinabad covered.
  var DEFAULT_UNITS = [
    {
      id: 'AMB-01',
      name: 'Ambulance 01 — TSPA Medical Post',
      callsign: 'AMB-01',
      type: 'ambulance',
      baseName: 'TSPA Gate Medical Post (Moinabad Rd)',
      baseLat: 17.3515,
      baseLng: 78.3660,
      kits: 4,
      maxKits: 4,
      crew: 'EMT Ravi & Priya',
      capabilities: ['bleeding', 'trauma', 'medical', 'supplies']
    },
    {
      id: 'AMB-02',
      name: 'Ambulance 02 — Gandipet Central Hub',
      callsign: 'AMB-02',
      type: 'ambulance',
      baseName: 'Gandipet / Kokapet Hub',
      baseLat: 17.3855,
      baseLng: 78.3440,
      kits: 5,
      maxKits: 5,
      crew: 'EMT Karthik & Sneha',
      capabilities: ['bleeding', 'trauma', 'medical', 'flood']
    },
    {
      id: 'RES-03',
      name: 'Rapid Unit 03 — Moinabad Response Bike',
      callsign: 'RES-03',
      type: 'rapid_bike',
      baseName: 'Moinabad / Chilkur Base',
      baseLat: 17.3260,
      baseLng: 78.2990,
      kits: 3,
      maxKits: 3,
      crew: 'Responder Ajay',
      capabilities: ['bleeding', 'supplies', 'flood']
    }
  ];

  // Pre-written, checked first-aid guidance cards adapted from NHS / St John Ambulance guidance.
  // Gemini Live NEVER invents medical treatment; it selects one of these vetted card IDs.
  var FIRST_AID_CARDS = {
    bleeding_pressure: {
      id: 'bleeding_pressure',
      title: 'Severe Bleeding — Direct Pressure',
      source: 'NHS / St John First-Aid Reference (Demo)',
      badge: 'PRESS & HOLD 10 MIN',
      timerSeconds: 600,
      spokenPrompt: 'Apply firm, direct pressure right over the cut using a clean cloth. Keep pressing steadily for ten minutes. Do not lift the cloth to check.',
      steps: [
        'Check nothing is embedded in the wound before pressing.',
        'Place a clean cloth or sterile pad directly over the cut.',
        'Press firmly and steadily — hold continuous pressure for 10 minutes.',
        'Raise the injured hand above heart level if comfortable.',
        'Tap or say "Still bleeding" immediately if blood soaks through.'
      ],
      warning: 'If blood sprays, spurts, or will not stop, call 112 immediately.'
    },
    bleeding_soaking: {
      id: 'bleeding_soaking',
      title: 'Blood Soaking Through — Add Second Pad',
      source: 'NHS / St John First-Aid Reference (Demo)',
      badge: 'DO NOT REMOVE FIRST CLOTH',
      timerSeconds: 600,
      spokenPrompt: 'Do not remove the first cloth. Place a second clean cloth right on top and press harder. Dispatch has been escalated to critical priority.',
      steps: [
        'LEAVE the soaked cloth in place — removing it disturbs clotting.',
        'Place a fresh clean pad directly on top of the first cloth.',
        'Apply firmer, sustained pressure with both hands if available.',
        'Have the person sit or lie down and watch for dizziness or paleness.',
        'Keep line open — Responder unit has been alerted to escalation.'
      ],
      warning: 'Escalated to CRITICAL priority on Command Board and Responder phone.'
    },
    bleeding_embedded: {
      id: 'bleeding_embedded',
      title: 'Embedded Object — Press Around Edges',
      source: 'NHS / St John First-Aid Reference (Demo)',
      badge: 'DO NOT PULL OBJECT OUT',
      timerSeconds: 600,
      spokenPrompt: 'Do not pull the object out. Build padding on either side of the object and press firmly around the edges, never directly onto the object.',
      steps: [
        'DO NOT remove glass, metal, or any object stuck in the cut.',
        'Apply gentle pressure on either side of the object, never on top of it.',
        'Build rolled cloth padding around the object to stabilize it.',
        'Keep the person still and wait for emergency responders.'
      ],
      warning: 'Removing an embedded object can severely worsen bleeding.'
    },
    bleeding_slowing: {
      id: 'bleeding_slowing',
      title: 'Bleeding Slowing — Maintain & Monitor',
      source: 'NHS / St John First-Aid Reference (Demo)',
      badge: 'HOLD PRESSURE & MONITOR',
      timerSeconds: 300,
      spokenPrompt: 'Good — bleeding is slowing. Keep steady pressure until the responder arrives. Watch for chills, pale skin, or dizziness.',
      steps: [
        'Maintain gentle firm pressure until the assigned responder takes over.',
        'Bandage firmly once bleeding slows, without cutting off finger circulation.',
        'Check fingers stay warm and pink below the dressing.',
        'Watch for signs of shock: cold sweat, weakness, rapid breathing.'
      ],
      warning: 'Assigned unit remains en route for assessment.'
    },
    shock_care: {
      id: 'shock_care',
      title: 'Suspected Shock — Lie Flat & Keep Warm',
      source: 'NHS / St John First-Aid Reference (Demo)',
      badge: 'MONITOR BREATHING',
      timerSeconds: 300,
      spokenPrompt: 'Help the person lie down, keep them warm with a jacket, do not give food or water, and keep talking to them until responders arrive.',
      steps: [
        'Help the person lie flat; raise legs slightly if no leg/spine injury.',
        'Keep them warm with a coat or blanket.',
        'Do NOT give food, water, or medication.',
        'Monitor breathing and responsiveness continuously.'
      ],
      warning: 'Call 112 immediately if person becomes unresponsive.'
    }
  };

  var SEVERITY_BASE = { low: 18, medium: 36, high: 56, critical: 74 };
  var BLEEDING_BONUS = { none: 0, controlled: 4, slowing: 10, flowing: 28, soaking: 38 };

  function haversineKm(aLat, aLng, bLat, bLng) {
    var R = 6371;
    var rad = Math.PI / 180;
    var dLat = (bLat - aLat) * rad;
    var dLng = (bLng - aLng) * rad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(aLat * rad) * Math.cos(bLat * rad) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }

  // Honest prototype ETA estimate: straight-line distance * 1.32 road factor at ~36 km/h emergency-corridor average.
  // Always labelled as simulated/estimated in the UI.
  function estimateEtaMin(fromLat, fromLng, toLat, toLng) {
    var straightKm = haversineKm(fromLat, fromLng, toLat, toLng);
    var roadKm = straightKm * 1.32;
    var raw = (roadKm / 36) * 60;
    return Math.max(1.5, Math.round(raw * 10) / 10);
  }

  function computePriority(inc, now) {
    var ts = typeof now === 'number' ? now : Date.now();
    var sev = SEVERITY_BASE[inc.severity] || SEVERITY_BASE.medium;
    var score = sev;
    var reasons = [];
    reasons.push('Base severity: ' + String(inc.severity || 'medium').toUpperCase() + ' (+' + sev + ')');

    var bleed = inc.bleedingState || 'none';
    if (BLEEDING_BONUS[bleed]) {
      score += BLEEDING_BONUS[bleed];
      var bLabel = bleed === 'soaking' ? 'Blood soaking through cloth' :
        bleed === 'flowing' ? 'Active continuous bleeding' :
          bleed === 'slowing' ? 'Bleeding slowing (monitoring)' : 'Bleeding controlled';
      reasons.push(bLabel + ' (+' + BLEEDING_BONUS[bleed] + ')');
    }

    var people = Math.max(1, Number(inc.peopleAffected) || 1);
    if (people > 1) {
      var pBonus = Math.min(18, (people - 1) * 4);
      score += pBonus;
      reasons.push(people + ' people affected (+' + pBonus + ')');
    }

    var waitMin = Math.max(0, Math.floor((ts - (inc.createdAt || ts)) / 60000));
    if (inc.status === 'queued' && waitMin > 0) {
      var wBonus = Math.min(14, waitMin * 2);
      score += wBonus;
      reasons.push('Waiting ' + waitMin + 'm unassigned (+' + wBonus + ')');
    }

    if (inc.escalationCount && inc.escalationCount > 0) {
      var eBonus = Math.min(15, inc.escalationCount * 8);
      score += eBonus;
      reasons.push('Live scene escalation x' + inc.escalationCount + ' (+' + eBonus + ')');
    }

    if (inc.status === 'resolved') {
      score = 0;
      reasons = ['Resolved'];
    } else {
      score = Math.max(1, Math.min(100, Math.round(score)));
    }

    var level = inc.status === 'resolved' ? 'low' :
      score >= 80 ? 'critical' :
        score >= 60 ? 'high' :
          score >= 38 ? 'medium' : 'low';

    return { score: score, level: level, reasons: reasons };
  }

  function classifyZoneStatus(etaMin) {
    if (etaMin === null || etaMin > 10.5) return 'uncovered';
    if (etaMin > 7.5) return 'degraded';
    return 'covered';
  }

  function computeZoneCoverage(units, zones, excludeUnitId) {
    var zList = zones || ZONES;
    var available = [];
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (u.status === 'available' && u.id !== excludeUnitId) {
        available.push(u);
      }
    }
    var out = [];
    for (var z = 0; z < zList.length; z++) {
      var zone = zList[z];
      var bestEta = null;
      var bestUnit = null;
      for (var j = 0; j < available.length; j++) {
        var unit = available[j];
        var eta = estimateEtaMin(unit.lat, unit.lng, zone.lat, zone.lng);
        if (bestEta === null || eta < bestEta) {
          bestEta = eta;
          bestUnit = unit.id;
        }
      }
      out.push({
        id: zone.id,
        name: zone.name,
        shortName: zone.shortName,
        lat: zone.lat,
        lng: zone.lng,
        radiusM: zone.radiusM,
        importance: zone.importance,
        etaMin: bestEta,
        coveringUnitId: bestUnit,
        status: classifyZoneStatus(bestEta)
      });
    }
    return out;
  }

  // Headline differentiator: "What does this dispatch cost us?"
  // Evaluates every available unit for an incident: ETA to incident vs coverage impact on all 5 KLH Hyderabad zones.
  function compareDispatchOptions(incident, units, zones) {
    var zList = zones || ZONES;
    var baselineZones = computeZoneCoverage(units, zList, null);
    var baselineById = {};
    for (var b = 0; b < baselineZones.length; b++) {
      baselineById[baselineZones[b].id] = baselineZones[b];
    }

    var options = [];
    var isCriticalTrauma = incident.severity === 'critical' ||
      incident.bleedingState === 'flowing' ||
      incident.bleedingState === 'soaking';

    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (u.status !== 'available') continue;
      var distKm = Math.round(haversineKm(u.lat, u.lng, incident.lat, incident.lng) * 10) / 10;
      var etaMin = estimateEtaMin(u.lat, u.lng, incident.lat, incident.lng);
      var zonesAfter = computeZoneCoverage(units, zList, u.id);

      var newlyUncovered = [];
      var newlyDegraded = [];
      var maxDropMin = 0;
      var worstZoneName = '';
      var totalWeightedPenalty = 0;

      for (var z = 0; z < zonesAfter.length; z++) {
        var after = zonesAfter[z];
        var before = baselineById[after.id];
        var bEta = before && before.etaMin !== null ? before.etaMin : 20;
        var aEta = after.etaMin !== null ? after.etaMin : 25;
        var drop = Math.max(0, Math.round((aEta - bEta) * 10) / 10);
        after.deltaMin = drop;
        after.beforeEtaMin = before ? before.etaMin : null;
        if (drop > maxDropMin) {
          maxDropMin = drop;
          worstZoneName = after.shortName;
        }
        if (after.status === 'uncovered' && (!before || before.status !== 'uncovered')) {
          newlyUncovered.push(after);
          totalWeightedPenalty += (14 + drop) * (after.importance || 1);
        } else if (after.status === 'degraded' && (!before || before.status === 'covered')) {
          newlyDegraded.push(after);
          totalWeightedPenalty += (4 + drop * 0.6) * (after.importance || 1);
        } else {
          totalWeightedPenalty += drop * 0.25;
        }
      }

      var hasCap = !incident.type || (u.capabilities && u.capabilities.indexOf(incident.type) !== -1);
      var capPenalty = hasCap ? 0 : 12;
      var kitsPenalty = u.kits <= 0 ? 25 : 0;

      // Balanced composite cost: lower is better.
      // For standard incidents, preserving sector coverage outweighs saving 2-3 minutes.
      // For critical active bleeding, fast arrival carries higher weight while still flagging coverage cost!
      var etaWeight = isCriticalTrauma ? 3.2 : 1.6;
      var coverageWeight = isCriticalTrauma ? 0.55 : 1.15;
      var compositeCost = etaMin * etaWeight + totalWeightedPenalty * coverageWeight + capPenalty + kitsPenalty;

      options.push({
        unitId: u.id,
        unitName: u.name,
        callsign: u.callsign,
        unitType: u.type,
        baseName: u.baseName,
        kits: u.kits,
        crew: u.crew,
        hasCapability: hasCap,
        distanceKm: distKm,
        etaMin: etaMin,
        zonesAfter: zonesAfter,
        newlyUncoveredCount: newlyUncovered.length,
        newlyDegradedCount: newlyDegraded.length,
        newlyUncoveredNames: newlyUncovered.map(function (x) { return x.shortName; }),
        newlyDegradedNames: newlyDegraded.map(function (x) { return x.shortName; }),
        maxDropMin: maxDropMin,
        worstZoneName: worstZoneName,
        compositeCost: Math.round(compositeCost * 10) / 10,
        suggested: false,
        criticalOverride: false,
        headline: '',
        reason: ''
      });
    }

    if (options.length > 0) {
      // Find fastest by pure ETA and best by composite coverage-aware score
      var fastest = options[0];
      var best = options[0];
      for (var k = 1; k < options.length; k++) {
        if (options[k].etaMin < fastest.etaMin) fastest = options[k];
        if (options[k].compositeCost < best.compositeCost) best = options[k];
      }
      best.suggested = true;

      for (var m = 0; m < options.length; m++) {
        var opt = options[m];
        var extraMin = Math.round((opt.etaMin - fastest.etaMin) * 10) / 10;
        if (opt.newlyUncoveredCount > 0) {
          opt.headline = opt.etaMin + ' min ETA — leaves ' + opt.newlyUncoveredNames.join(' & ') + ' uncovered';
          var worstZ = null;
          for (var wz = 0; wz < opt.zonesAfter.length; wz++) {
            if (opt.zonesAfter[wz].shortName === opt.worstZoneName) worstZ = opt.zonesAfter[wz];
          }
          var fromT = worstZ && worstZ.beforeEtaMin !== null ? worstZ.beforeEtaMin : '?';
          var toT = worstZ && worstZ.etaMin !== null ? worstZ.etaMin : '25+';
          opt.reason = (opt.unitId === fastest.unitId ? 'Fastest arrival, but ' : '') +
            opt.worstZoneName + ' cover drops from ' + fromT + 'm to ' + toT + 'm (RED).';
          if (opt.suggested && isCriticalTrauma) {
            opt.criticalOverride = true;
            opt.reason = 'CRITICAL OVERRIDE: Fastest arrival (' + opt.etaMin + 'm) for active bleeding despite ' +
              opt.newlyUncoveredNames.join(' & ') + ' coverage gap.';
          }
        } else if (opt.newlyDegradedCount > 0) {
          opt.headline = opt.etaMin + ' min ETA — ' + (extraMin > 0 ? extraMin + 'm slower, ' : '') + '0 zones uncovered';
          opt.reason = 'Keeps TSPA & Himayat Sagar green; ' + opt.newlyDegradedNames.join(', ') +
            ' shifts to amber but stays under 10m SLA.';
        } else {
          opt.headline = opt.etaMin + ' min ETA — full sector coverage kept';
          opt.reason = 'All 5 KLH Hyderabad zones remain covered under 7 min.';
        }
      }

      // Sort: suggested first, then fastest ETA
      options.sort(function (a, b) {
        if (a.suggested !== b.suggested) return a.suggested ? -1 : 1;
        return a.etaMin - b.etaMin;
      });
    }

    return {
      incidentId: incident.id,
      isCriticalTrauma: isCriticalTrauma,
      baselineZones: baselineZones,
      options: options
    };
  }

  function makeUnit(def, now) {
    return {
      id: def.id,
      name: def.name,
      callsign: def.callsign,
      type: def.type,
      baseName: def.baseName,
      baseLat: def.baseLat,
      baseLng: def.baseLng,
      lat: def.baseLat,
      lng: def.baseLng,
      status: 'available',
      assignedIncidentId: null,
      kits: def.kits,
      maxKits: def.maxKits,
      crew: def.crew,
      capabilities: def.capabilities.slice(),
      route: null,
      routeProgress: 0,
      etaMin: null,
      updatedAt: now
    };
  }

  function makeIncident(raw, now) {
    var inc = {
      id: raw.id,
      title: raw.title,
      type: raw.type || 'medical',
      severity: raw.severity || 'medium',
      bleedingState: raw.bleedingState || 'none',
      peopleAffected: Math.max(1, Number(raw.peopleAffected) || 1),
      locationName: raw.locationName || 'KLH Aziznagar Campus',
      lat: Number(raw.lat),
      lng: Number(raw.lng),
      status: raw.status || 'queued',
      assignedUnitId: raw.assignedUnitId || null,
      priorityScore: 0,
      priorityReasons: [],
      escalationCount: raw.escalationCount || 0,
      activeCardId: raw.activeCardId || null,
      stepsTaken: (raw.stepsTaken || []).slice(),
      observations: (raw.observations || []).slice(),
      agencies: Object.assign({
        hospital: 'not_notified',
        police: 'not_notified',
        campusSecurity: 'informed'
      }, raw.agencies || {}),
      messages: (raw.messages || []).slice(),
      hasLiveFrame: Boolean(raw.hasLiveFrame),
      frameSeq: raw.frameSeq || 0,
      frameAt: raw.frameAt || null,
      reporterSource: raw.reporterSource || 'seeded',
      createdAt: raw.createdAt || now,
      updatedAt: raw.updatedAt || now,
      resolvedAt: raw.resolvedAt || null
    };
    var p = computePriority(inc, now);
    inc.priorityScore = p.score;
    inc.priorityReasons = p.reasons;
    return inc;
  }

  var PRESET_INCIDENTS = {
    medical: function (now) {
      return [
        makeIncident({
          id: 'INC-101',
          title: 'Heat Exhaustion — KLH Athletics Ground',
          type: 'medical',
          severity: 'high',
          bleedingState: 'none',
          peopleAffected: 2,
          locationName: 'KLH Sports Complex, Aziznagar',
          lat: 17.3468,
          lng: 78.3422,
          createdAt: now - 6 * 60000,
          observations: [
            { id: 'obs-101-1', at: now - 6 * 60000, text: 'Two students dizzy after track practice; moved to shade.', source: 'reporter', confidence: 'confirmed' }
          ],
          stepsTaken: ['Moved to shade', 'Cold water compress applied'],
          agencies: { hospital: 'not_notified', police: 'not_notified', campusSecurity: 'informed' }
        }, now),
        makeIncident({
          id: 'INC-102',
          title: 'Two-Wheeler Skid — Moinabad Rd Gate',
          type: 'trauma',
          severity: 'medium',
          bleedingState: 'controlled',
          peopleAffected: 1,
          locationName: 'Aziznagar Cross, Moinabad Rd',
          lat: 17.3502,
          lng: 78.3474,
          createdAt: now - 9 * 60000,
          observations: [
            { id: 'obs-102-1', at: now - 9 * 60000, text: 'Minor knee abrasion, rider conscious and walking.', source: 'reporter', confidence: 'confirmed' }
          ],
          stepsTaken: ['Rider moved off carriageway'],
          agencies: { hospital: 'not_notified', police: 'informed', campusSecurity: 'not_notified' }
        }, now),
        makeIncident({
          id: 'INC-103',
          title: 'First-Aid Kit Restock — Hostel Block B',
          type: 'supplies',
          severity: 'low',
          bleedingState: 'none',
          peopleAffected: 1,
          locationName: 'KLH Hostel Block B',
          lat: 17.3456,
          lng: 78.3372,
          createdAt: now - 14 * 60000,
          observations: [
            { id: 'obs-103-1', at: now - 14 * 60000, text: 'Warden requests sterile dressing & saline restock.', source: 'reporter', confidence: 'confirmed' }
          ],
          stepsTaken: [],
          agencies: { hospital: 'not_notified', police: 'not_notified', campusSecurity: 'informed' }
        }, now)
      ];
    },
    flood: function (now) {
      return [
        makeIncident({
          id: 'INC-201',
          title: 'Flash Waterlogging — Himayat Sagar Culvert',
          type: 'flood',
          severity: 'high',
          bleedingState: 'none',
          peopleAffected: 5,
          locationName: 'Himayat Sagar Bund Rd, Kismatpur',
          lat: 17.3404,
          lng: 78.3742,
          createdAt: now - 5 * 60000,
          observations: [
            { id: 'obs-201-1', at: now - 5 * 60000, text: 'Knee-deep runoff blocking commuter auto; 5 stranded.', source: 'reporter', confidence: 'confirmed' }
          ],
          agencies: { hospital: 'not_notified', police: 'informed', campusSecurity: 'not_notified' }
        }, now),
        makeIncident({
          id: 'INC-202',
          title: 'Bus Stranded — Gandipet Lake Causeway',
          type: 'flood',
          severity: 'medium',
          bleedingState: 'none',
          peopleAffected: 4,
          locationName: 'Gandipet Lake Rd',
          lat: 17.3792,
          lng: 78.3520,
          createdAt: now - 10 * 60000,
          observations: [
            { id: 'obs-202-1', at: now - 10 * 60000, text: 'Shuttle stalled in water; dry pickup van requested.', source: 'reporter', confidence: 'confirmed' }
          ]
        }, now),
        makeIncident({
          id: 'INC-203',
          title: 'Dry Blanket & Torch Supply — KLH Gate 2',
          type: 'supplies',
          severity: 'low',
          bleedingState: 'none',
          peopleAffected: 3,
          locationName: 'KLH Aziznagar Gate 2',
          lat: 17.3490,
          lng: 78.3412,
          createdAt: now - 12 * 60000
        }, now)
      ];
    },
    campus: function (now) {
      return [
        makeIncident({
          id: 'INC-301',
          title: 'O-Negative Blood Pack Urgent Transfer',
          type: 'supplies',
          severity: 'high',
          bleedingState: 'none',
          peopleAffected: 1,
          locationName: 'KLH Health Centre — Main Block',
          lat: 17.3484,
          lng: 78.3396,
          createdAt: now - 4 * 60000,
          observations: [
            { id: 'obs-301-1', at: now - 4 * 60000, text: 'Chilled courier transfer needed from TSPA blood bank.', source: 'reporter', confidence: 'confirmed' }
          ],
          agencies: { hospital: 'informed', police: 'not_notified', campusSecurity: 'informed' }
        }, now),
        makeIncident({
          id: 'INC-302',
          title: 'Stage Crowd Fainting — Tech Fest Auditorium',
          type: 'medical',
          severity: 'medium',
          bleedingState: 'none',
          peopleAffected: 3,
          locationName: 'KLH Main Auditorium',
          lat: 17.3474,
          lng: 78.3408,
          createdAt: now - 7 * 60000
        }, now),
        makeIncident({
          id: 'INC-303',
          title: 'ORS & Ice Pack Restock — Hackathon Hall',
          type: 'supplies',
          severity: 'low',
          bleedingState: 'none',
          peopleAffected: 2,
          locationName: 'KLH Innovation Block',
          lat: 17.3488,
          lng: 78.3388,
          createdAt: now - 11 * 60000
        }, now)
      ];
    }
  };

  function sortIncidents(incidents, now) {
    var ts = typeof now === 'number' ? now : Date.now();
    var copy = incidents.slice();
    for (var i = 0; i < copy.length; i++) {
      var p = computePriority(copy[i], ts);
      copy[i].priorityScore = p.score;
      copy[i].priorityReasons = p.reasons;
    }
    copy.sort(function (a, b) {
      var aRes = a.status === 'resolved' ? 1 : 0;
      var bRes = b.status === 'resolved' ? 1 : 0;
      if (aRes !== bRes) return aRes - bRes;
      if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });
    return copy;
  }

  function createInitialState(preset, now) {
    var ts = typeof now === 'number' ? now : Date.now();
    var pName = PRESET_INCIDENTS[preset] ? preset : 'medical';
    var units = DEFAULT_UNITS.map(function (u) { return makeUnit(u, ts); });
    var incidents = sortIncidents(PRESET_INCIDENTS[pName](ts), ts);
    var zones = computeZoneCoverage(units, ZONES, null);
    return {
      version: 1,
      preset: pName,
      drillMode: true,
      rehearsalMode: false,
      siteMeta: SITE_META,
      zones: zones,
      units: units,
      incidents: incidents,
      timeline: [
        {
          seq: 1,
          at: ts,
          actor: 'System',
          action: 'scene_reset',
          incidentId: null,
          unitId: null,
          summary: 'Control room initialized (' + pName + ' preset) — 3 KLH Hyderabad incidents queued, 3 units ready.',
          detail: 'DRILL MODE active. Coverage times are straight-line/road-factor prototype estimates.'
        }
      ],
      connectedClients: { dashboard: 0, reporter: 0, responder: 0 }
    };
  }

  function interpolateAlongRoute(coords, progress) {
    if (!coords || !coords.length) return null;
    var p = Math.max(0, Math.min(1, Number(progress) || 0));
    if (coords.length === 1 || p <= 0) return coords[0].slice();
    if (p >= 1) return coords[coords.length - 1].slice();
    var segs = [];
    var total = 0;
    for (var i = 1; i < coords.length; i++) {
      var d = haversineKm(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
      segs.push(d);
      total += d;
    }
    if (total <= 0) return coords[0].slice();
    var target = p * total;
    var acc = 0;
    for (var j = 0; j < segs.length; j++) {
      if (acc + segs[j] >= target || j === segs.length - 1) {
        var frac = segs[j] > 0 ? (target - acc) / segs[j] : 0;
        var a = coords[j];
        var b = coords[j + 1];
        return [
          Number((a[0] + (b[0] - a[0]) * frac).toFixed(6)),
          Number((a[1] + (b[1] - a[1]) * frac).toFixed(6))
        ];
      }
      acc += segs[j];
    }
    return coords[coords.length - 1].slice();
  }

  var api = {
    SITE_META: SITE_META,
    ZONES: ZONES,
    DEFAULT_UNITS: DEFAULT_UNITS,
    FIRST_AID_CARDS: FIRST_AID_CARDS,
    haversineKm: haversineKm,
    estimateEtaMin: estimateEtaMin,
    computePriority: computePriority,
    classifyZoneStatus: classifyZoneStatus,
    computeZoneCoverage: computeZoneCoverage,
    compareDispatchOptions: compareDispatchOptions,
    makeIncident: makeIncident,
    sortIncidents: sortIncidents,
    createInitialState: createInitialState,
    interpolateAlongRoute: interpolateAlongRoute
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ResQCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
