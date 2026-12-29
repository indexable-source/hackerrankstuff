// Preloaded real-road corridors around KLH Hyderabad (Aziznagar / Moinabad Rd / TSPA / Gandipet / Narsingi).
// Used as an instant zero-latency fallback when OpenRouteService is unavailable or unconfigured.
// All traffic times are explicitly labelled simulated/estimated for hackathon prototype transparency.
(function (root) {
  'use strict';

  // Key waypoints along real road corridors in West Hyderabad (Aziznagar - TSPA - Gandipet - Moinabad):
  // - Moinabad Road (SH-4 / Chevella Rd): Moinabad -> Aziznagar (KLH) -> TSPA / Appa Junction
  // - Gandipet / Osman Sagar Road: Gandipet / Narsingi -> Kokapet / CBIT -> Aziznagar link -> KLH
  // - Himayat Sagar Road: TSPA / Appa Junction -> Kismatpur -> Himayat Sagar Bund
  var CORRIDORS = {
    'AMB-01->klh': {
      label: 'Moinabad Rd via TSPA Gate',
      distanceM: 3150,
      durationMin: 5,
      coords: [
        [17.3515, 78.3660],
        [17.3522, 78.3622],
        [17.3518, 78.3578],
        [17.3506, 78.3532],
        [17.3496, 78.3484],
        [17.3488, 78.3442],
        [17.3480, 78.3400]
      ]
    },
    'AMB-02->klh': {
      label: 'Gandipet Lake Rd -> Aziznagar Link Rd',
      distanceM: 4650,
      durationMin: 8,
      coords: [
        [17.3855, 78.3440],
        [17.3802, 78.3436],
        [17.3744, 78.3428],
        [17.3680, 78.3445],
        [17.3612, 78.3452],
        [17.3550, 78.3434],
        [17.3504, 78.3418],
        [17.3480, 78.3400]
      ]
    },
    'RES-03->klh': {
      label: 'Chilkur - Moinabad Rd Eastbound',
      distanceM: 5200,
      durationMin: 9,
      coords: [
        [17.3260, 78.2990],
        [17.3302, 78.3065],
        [17.3340, 78.3138],
        [17.3378, 78.3210],
        [17.3414, 78.3278],
        [17.3448, 78.3342],
        [17.3480, 78.3400]
      ]
    },
    'AMB-01->tspa': {
      label: 'TSPA Service Rd -> Appa Junction ORR Exit 18',
      distanceM: 2150,
      durationMin: 4,
      coords: [
        [17.3515, 78.3660],
        [17.3542, 78.3705],
        [17.3574, 78.3756],
        [17.3596, 78.3798],
        [17.3610, 78.3830]
      ]
    },
    'AMB-02->tspa': {
      label: 'Narsingi -> ORR Service Rd -> Appa Junction',
      distanceM: 5900,
      durationMin: 12,
      coords: [
        [17.3855, 78.3440],
        [17.3842, 78.3525],
        [17.3806, 78.3610],
        [17.3748, 78.3695],
        [17.3682, 78.3765],
        [17.3610, 78.3830]
      ]
    },
    'AMB-01->himayat': {
      label: 'Himayat Sagar Bund Rd',
      distanceM: 2100,
      durationMin: 4,
      coords: [
        [17.3515, 78.3660],
        [17.3482, 78.3688],
        [17.3446, 78.3718],
        [17.3415, 78.3742],
        [17.3390, 78.3760]
      ]
    },
    'AMB-02->gandipet': {
      label: 'Gandipet Main Rd',
      distanceM: 1450,
      durationMin: 3,
      coords: [
        [17.3855, 78.3440],
        [17.3850, 78.3498],
        [17.3840, 78.3560]
      ]
    },
    'RES-03->moinabad': {
      label: 'Moinabad Town Rd',
      distanceM: 900,
      durationMin: 2,
      coords: [
        [17.3260, 78.2990],
        [17.3255, 78.2980],
        [17.3250, 78.2970]
      ]
    }
  };

  function dist2(aLat, aLng, bLat, bLng) {
    var dLat = aLat - bLat;
    var dLng = aLng - bLng;
    return dLat * dLat + dLng * dLng;
  }

  function haversineM(aLat, aLng, bLat, bLng) {
    var R = 6371000;
    var rad = Math.PI / 180;
    var dLat = (bLat - aLat) * rad;
    var dLng = (bLng - aLng) * rad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(aLat * rad) * Math.cos(bLat * rad) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }

  function buildRoadFallback(fromLat, fromLng, toLat, toLng, unitId) {
    // 1. Check if a preloaded KLH corridor matches start (near unit) and destination (within ~2.5km)
    var best = null;
    var bestScore = Infinity;
    var keys = Object.keys(CORRIDORS);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var c = CORRIDORS[k];
      var start = c.coords[0];
      var end = c.coords[c.coords.length - 1];
      var sDist = haversineM(fromLat, fromLng, start[0], start[1]);
      var eDist = haversineM(toLat, toLng, end[0], end[1]);
      if (unitId && k.indexOf(unitId + '->') === 0 && sDist < 1200 && eDist < 2500) {
        if (sDist + eDist < bestScore) {
          bestScore = sDist + eDist;
          best = c;
        }
      } else if (sDist < 900 && eDist < 1800) {
        if (sDist + eDist < bestScore) {
          bestScore = sDist + eDist;
          best = c;
        }
      }
    }

    if (best) {
      var pts = best.coords.slice();
      // Snap start/end smoothly to exact requested coordinates
      if (dist2(fromLat, fromLng, pts[0][0], pts[0][1]) > 1e-8) {
        pts.unshift([fromLat, fromLng]);
      }
      var last = pts[pts.length - 1];
      if (dist2(toLat, toLng, last[0], last[1]) > 1e-8) {
        pts.push([toLat, toLng]);
      }
      var totalM = 0;
      for (var j = 1; j < pts.length; j++) {
        totalM += haversineM(pts[j - 1][0], pts[j - 1][1], pts[j][0], pts[j][1]);
      }
      var eta = Math.max(2, Math.round((totalM / 1000) / 34 * 60));
      return {
        coords: pts,
        distanceM: Math.round(totalM),
        durationMin: eta,
        label: best.label,
        source: 'cached',
        simulatedTraffic: true
      };
    }

    // 2. Smooth 6-point curved corridor fallback for any custom judge pin near Hyderabad
    var midLat = (fromLat + toLat) / 2 + (toLng - fromLng) * 0.08;
    var midLng = (fromLng + toLng) / 2 - (toLat - fromLat) * 0.08;
    var curve = [];
    for (var t = 0; t <= 6; t++) {
      var u = t / 6;
      var inv = 1 - u;
      var lat = inv * inv * fromLat + 2 * inv * u * midLat + u * u * toLat;
      var lng = inv * inv * fromLng + 2 * inv * u * midLng + u * u * toLng;
      curve.push([Number(lat.toFixed(6)), Number(lng.toFixed(6))]);
    }
    var straightM = haversineM(fromLat, fromLng, toLat, toLng);
    var estRoadM = Math.round(straightM * 1.28);
    var estMin = Math.max(2, Math.round((estRoadM / 1000) / 32 * 60));
    return {
      coords: curve,
      distanceM: estRoadM,
      durationMin: estMin,
      label: 'Estimated corridor (prototype)',
      source: 'cached',
      simulatedTraffic: true
    };
  }

  var api = {
    CORRIDORS: CORRIDORS,
    buildRoadFallback: buildRoadFallback
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ResQRoutesCache = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
