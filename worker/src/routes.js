// ResQLink road routing helper: OpenRouteService driving-car GeoJSON with zero-failure KLH Hyderabad fallback.
import routesCache from '../../web/shared/routes-cache.js';

const ORS_URL = 'https://api.openrouteservice.org/v2/directions/driving-car/geojson';
const ORS_TIMEOUT_MS = 3500;

export async function computeRoute(env, params = {}) {
  const fromLat = Number(params.fromLat);
  const fromLng = Number(params.fromLng);
  const toLat = Number(params.toLat);
  const toLng = Number(params.toLng);
  const unitId = params.unitId ? String(params.unitId) : undefined;

  if (![fromLat, fromLng, toLat, toLng].every(Number.isFinite)) {
    throw new Error('Invalid route coordinates');
  }

  const orsKey = env && typeof env.ORS_API_KEY === 'string' ? env.ORS_API_KEY.trim() : '';
  const fetchImpl = (params && params.fetch) || globalThis.fetch;

  if (orsKey && typeof fetchImpl === 'function') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ORS_TIMEOUT_MS);
    try {
      const res = await fetchImpl(ORS_URL, {
        method: 'POST',
        headers: {
          Authorization: orsKey,
          'Content-Type': 'application/json',
          Accept: 'application/json, application/geo+json'
        },
        body: JSON.stringify({
          coordinates: [
            [fromLng, fromLat],
            [toLng, toLat]
          ]
        }),
        signal: controller.signal
      });

      if (res.ok) {
        const data = await res.json();
        const feature = data && Array.isArray(data.features) ? data.features[0] : null;
        const rawCoords = feature && feature.geometry && Array.isArray(feature.geometry.coordinates)
          ? feature.geometry.coordinates
          : null;

        if (rawCoords && rawCoords.length >= 2) {
          const coords = rawCoords
            .filter((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
            .map((pt) => [Number(Number(pt[1]).toFixed(6)), Number(Number(pt[0]).toFixed(6))]);

          if (coords.length >= 2) {
            const summary = (feature.properties && feature.properties.summary) || {};
            const distanceM = Number.isFinite(Number(summary.distance))
              ? Math.round(Number(summary.distance))
              : routesCache.buildRoadFallback(fromLat, fromLng, toLat, toLng, unitId).distanceM;
            const durationMin = Number.isFinite(Number(summary.duration))
              ? Math.max(1, Math.round((Number(summary.duration) / 60) * 10) / 10)
              : Math.max(1, Math.round((distanceM / 1000) / 32 * 60));

            return {
              coords,
              distanceM,
              durationMin,
              label: 'OpenRouteService suggested route',
              source: 'ors',
              simulatedTraffic: true
            };
          }
        }
      }
    } catch (_) {
      // Seamless fallback to preloaded KLH Hyderabad corridors below.
    } finally {
      clearTimeout(timer);
    }
  }

  return routesCache.buildRoadFallback(fromLat, fromLng, toLat, toLng, unitId);
}
