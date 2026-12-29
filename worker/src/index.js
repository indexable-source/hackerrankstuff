// ResQLink Cloudflare Worker entrypoint.
// Serves /api/* (health, route, Gemini ephemeral token, singleton KLH Durable Object)
// and clean HTML routes (/reporter, /responder) over static ASSETS.
import { ResQLinkRoom } from './room.js';
import { mintEphemeralToken } from './gemini.js';
import { computeRoute } from './routes.js';
import { runEdgeTriage } from './cf-ai.js';

export { ResQLinkRoom };

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With'
};

function withCors(response) {
  if (!response) return response;
  // Never reconstruct a WebSocket 101 upgrade response (would strip response.webSocket).
  if (response.status === 101 || response.webSocket) {
    return response;
  }
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function jsonApi(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS
    }
  });
}

async function readOptionalJson(request) {
  try {
    const text = await request.text();
    if (!text || !text.trim()) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

export default {
  async fetch(request, env, _ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    if (pathname.startsWith('/api/')) {
      if (method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      if (method === 'GET' && (pathname === '/api/health' || pathname === '/api/health/')) {
        return jsonApi({
          ok: true,
          service: 'resqlink-demo',
          version: '0.0.2',
          geminiConfigured: Boolean(env && env.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim()),
          cfAiConfigured: Boolean(env && env.AI && typeof env.AI.run === 'function'),
          orsConfigured: Boolean(env && env.ORS_API_KEY && String(env.ORS_API_KEY).trim()),
          resetPinRequired: Boolean(env && env.DEMO_RESET_PIN && String(env.DEMO_RESET_PIN).trim()),
          ts: Date.now()
        });
      }

      if (method === 'GET' && (pathname === '/api/route' || pathname === '/api/route/')) {
        try {
          const route = await computeRoute(env, {
            fromLat: url.searchParams.get('fromLat'),
            fromLng: url.searchParams.get('fromLng'),
            toLat: url.searchParams.get('toLat'),
            toLng: url.searchParams.get('toLng'),
            unitId: url.searchParams.get('unitId') || undefined
          });
          return jsonApi({ ok: true, ...route });
        } catch (err) {
          return jsonApi({ ok: false, error: err && err.message ? err.message : 'Route error' }, 400);
        }
      }

      if (method === 'POST' && (pathname === '/api/gemini/token' || pathname === '/api/gemini/token/')) {
        const body = await readOptionalJson(request);
        const result = await mintEphemeralToken(env, body);
        return jsonApi(result);
      }

      if (method === 'POST' && (pathname === '/api/ai/triage' || pathname === '/api/ai/triage/')) {
        const body = await readOptionalJson(request);
        const result = await runEdgeTriage(env, body);
        return jsonApi(result);
      }

      if (!env || !env.ROOM) {
        return jsonApi({ ok: false, error: 'ROOM Durable Object binding unavailable' }, 500);
      }

      const id = env.ROOM.idFromName('klh-main');
      const stub = env.ROOM.get(id);
      const res = await stub.fetch(request);
      return withCors(res);
    }

    if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
      return new Response('Static assets binding unavailable', { status: 404 });
    }

    if (pathname === '/' || pathname === '') {
      const target = new URL(url.toString());
      target.pathname = '/index.html';
      return env.ASSETS.fetch(new Request(target.toString(), request));
    }

    if (pathname === '/reporter' || pathname === '/reporter/') {
      const target = new URL(url.toString());
      target.pathname = '/reporter.html';
      return env.ASSETS.fetch(new Request(target.toString(), request));
    }

    if (pathname === '/responder' || pathname === '/responder/') {
      const target = new URL(url.toString());
      target.pathname = '/responder.html';
      return env.ASSETS.fetch(new Request(target.toString(), request));
    }

    return env.ASSETS.fetch(request);
  }
};
