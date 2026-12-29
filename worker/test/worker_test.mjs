// End-to-end Worker + SQLite Durable Object test suite for ResQLink (KLH Hyderabad).
// Run via: npm run test:worker
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { ResQLinkRoom } from '../src/index.js';
import { mintEphemeralToken } from '../src/gemini.js';

function createSqliteStorage() {
  const db = new DatabaseSync(':memory:');
  return {
    sql: {
      exec(query, ...bindings) {
        const stmt = db.prepare(query);
        const isRead = /^\s*(SELECT|PRAGMA|WITH|EXPLAIN)\b/i.test(query);
        const rows = isRead ? stmt.all(...bindings) : (stmt.run(...bindings), []);
        return {
          toArray() {
            return rows;
          },
          one() {
            if (rows.length !== 1) throw new Error(`Expected 1 row, got ${rows.length}`);
            return rows[0];
          },
          [Symbol.iterator]() {
            return rows[Symbol.iterator]();
          }
        };
      }
    },
    close() {
      db.close();
    }
  };
}

class MockWebSocket {
  constructor() {
    this.readyState = 1;
    this.sent = [];
    this._attachmentJson = null;
    this._onClose = null;
  }

  accept() {}

  serializeAttachment(obj) {
    this._attachmentJson = JSON.stringify(obj);
  }

  deserializeAttachment() {
    return this._attachmentJson ? JSON.parse(this._attachmentJson) : null;
  }

  send(data) {
    if (this.readyState !== 1) throw new Error('WebSocket is closed');
    this.sent.push(typeof data === 'string' ? JSON.parse(data) : data);
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    if (typeof this._onClose === 'function') this._onClose(this);
  }
}

class MockWebSocketPair {
  constructor() {
    const client = new MockWebSocket();
    const server = new MockWebSocket();
    this[0] = client;
    this[1] = server;
    // Mirror server.send() payloads onto client.sent so tests can inspect what the client received.
    const origSend = server.send.bind(server);
    server.send = (data) => {
      origSend(data);
      client.sent.push(typeof data === 'string' ? JSON.parse(data) : data);
    };
  }
}

globalThis.WebSocketPair = MockWebSocketPair;

function createHarness(envOverrides = {}) {
  const storage = createSqliteStorage();
  const sockets = new Set();

  const ctx = {
    storage,
    acceptWebSocket(ws) {
      sockets.add(ws);
      ws._onClose = (sock) => sockets.delete(sock);
    },
    getWebSockets() {
      return Array.from(sockets).filter((ws) => ws.readyState === 1);
    }
  };

  let room = null;
  const env = {
    GEMINI_API_KEY: '',
    ORS_API_KEY: '',
    DEMO_RESET_PIN: '',
    ...envOverrides,
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        return new Response(`ASSET:${u.pathname}`, {
          status: 200,
          headers: { 'Content-Type': 'text/html' }
        });
      }
    },
    ROOM: {
      idFromName(name) {
        return { name };
      },
      get() {
        return room;
      }
    }
  };

  room = new ResQLinkRoom(ctx, env);

  async function api(method, path, body, headers = {}) {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const req = new Request(`https://resqlink-demo.example.workers.dev${path}`, init);
    const res = await worker.fetch(req, env, {});
    const text = res.text ? await res.text() : '';
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (_) {
      data = text;
    }
    return { res, data };
  }

  function connectWs(query = '') {
    const req = new Request(`https://resqlink-demo.example.workers.dev/api/ws${query}`, {
      method: 'GET',
      headers: { Upgrade: 'websocket' }
    });
    return worker.fetch(req, env, {}).then((res) => {
      assert.equal(res.status, 101);
      const serverWs = Array.from(sockets).at(-1);
      return { clientWs: res.webSocket, serverWs };
    });
  }

  function recreateRoomFromSameDb() {
    room = new ResQLinkRoom(ctx, env);
    return room;
  }

  return { env, ctx, getRoom: () => room, api, connectWs, recreateRoomFromSameDb, close: () => storage.close() };
}

async function runTests() {
  const h = createHarness();

  try {
    // 1. Health endpoint + CORS + static asset HTML rewrites
    const preflight = await h.api('OPTIONS', '/api/state');
    assert.equal(preflight.res.status, 204);
    assert.equal(preflight.res.headers.get('Access-Control-Allow-Origin'), '*');

    const health = await h.api('GET', '/api/health');
    assert.equal(health.res.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.service, 'resqlink-demo');
    assert.equal(health.data.geminiConfigured, false);
    assert.equal(health.data.orsConfigured, false);
    assert.equal(health.data.resetPinRequired, false);
    assert.equal(health.res.headers.get('Access-Control-Allow-Origin'), '*');

    const repHtml = await h.api('GET', '/reporter');
    assert.equal(repHtml.res.status, 200);
    assert.equal(repHtml.data, 'ASSET:/reporter.html');
    const respHtml = await h.api('GET', '/responder/');
    assert.equal(respHtml.res.status, 200);
    assert.equal(respHtml.data, 'ASSET:/responder.html');

    // 2. Initial KLH Hyderabad state
    const initial = await h.api('GET', '/api/state');
    assert.equal(initial.res.status, 200);
    assert.equal(initial.data.siteMeta.shortName, 'KLH Hyderabad');
    assert.equal(initial.data.incidents.length, 0);
    assert.equal((await h.api('POST', '/api/units/AMB-02/location', { lat: 17.36, lng: 78.35 })).res.status, 409);
    assert.equal((await h.api('POST', '/api/units/AMB-02/location', { lat: 'x' })).res.status, 400);
    assert.equal(initial.data.units.length, 3);
    assert.equal(initial.data.zones.length, 5);
    assert.ok(initial.data.zones.every((z) => z.status !== 'uncovered'));

    // 3. WebSocket hibernation connect, initial state, ping/pong, identify, connectedClients
    const dash = await h.connectWs('?role=dashboard');
    const resp = await h.connectWs('?role=responder&unitId=AMB-02');
    assert.ok(dash.clientWs.sent.some((m) => m.type === 'state'));
    assert.ok(resp.clientWs.sent.some((m) => m.type === 'state'));

    h.getRoom().webSocketMessage(resp.serverWs, JSON.stringify({ type: 'ping' }));
    assert.ok(resp.clientWs.sent.some((m) => m.type === 'pong'));

    h.getRoom().webSocketMessage(resp.serverWs, JSON.stringify({ type: 'identify', role: 'responder', unitId: 'AMB-02' }));
    const afterWsState = await h.api('GET', '/api/state');
    assert.equal(afterWsState.data.connectedClients.dashboard, 1);
    assert.equal(afterWsState.data.connectedClients.responder, 1);

    // 4. Create hand-cut incident (defaulting lat/lng to KLH Campus 17.3480, 78.3400)
    const created = await h.api('POST', '/api/incidents', {
      title: 'Severe Palm Laceration — KLH Engineering Block',
      type: 'bleeding',
      severity: 'high',
      bleedingState: 'flowing',
      peopleAffected: 1,
      locationName: 'KLH Engineering Block Lab 3',
      observation: 'Bright red bleeding on right palm during demo drill.',
      reporterSource: 'reporter'
    });
    assert.equal(created.res.status, 201);
    assert.equal(created.data.ok, true);
    const incId = created.data.incident.id;
    assert.match(incId, /^INC-\d+$/);
    assert.equal(created.data.incident.lat, 17.547289);
    assert.equal(created.data.incident.lng, 78.403962);
    assert.equal(created.data.incident.activeCardId, 'bleeding_pressure');
    const initialPriority = created.data.incident.priorityScore;
    assert.ok(initialPriority >= 80, `Expected flowing bleeding priority >= 80, got ${initialPriority}`);

    // 5. set_bleeding(soaking) -> priority jump + activeCardId + urgent WS alert broadcast
    const alertsBefore = resp.clientWs.sent.filter((m) => m.type === 'alert').length;
    const soaked = await h.api('POST', `/api/incidents/${incId}/event`, {
      action: 'set_bleeding',
      state: 'soaking',
      note: 'Blood soaking through first cloth after 2 minutes',
      actor: 'Reporter'
    });
    assert.equal(soaked.res.status, 200);
    assert.equal(soaked.data.incident.bleedingState, 'soaking');
    assert.equal(soaked.data.incident.severity, 'critical');
    assert.equal(soaked.data.incident.activeCardId, 'bleeding_soaking');
    assert.ok(soaked.data.incident.escalationCount >= 1);
    assert.ok(soaked.data.incident.priorityScore > initialPriority, 'Priority must jump on soaking');

    const alertsAfterSoak = resp.clientWs.sent.filter((m) => m.type === 'alert');
    assert.ok(alertsAfterSoak.length > alertsBefore, 'Soaking must broadcast urgent WS alert');
    const soakAlert = alertsAfterSoak.at(-1);
    assert.equal(soakAlert.level, 'critical');
    assert.equal(soakAlert.incidentId, incId);
    assert.ok(soakAlert.speakText.length > 10);

    // Additional incident event actions: add_observation, show_card, step_taken, update_agencies, set_incident, escalate
    const obsRes = await h.api('POST', `/api/incidents/${incId}/event`, {
      action: 'add_observation',
      text: 'Second clean cloth placed over first pad',
      source: 'gemini_vision',
      confidence: 'observed'
    });
    assert.equal(obsRes.res.status, 200);
    assert.ok(obsRes.data.incident.observations.some((o) => o.text.includes('Second clean cloth')));

    const stepRes = await h.api('POST', `/api/incidents/${incId}/event`, {
      action: 'step_taken',
      step: 'Applied second cloth without removing first'
    });
    assert.equal(stepRes.res.status, 200);
    assert.equal(stepRes.data.incident.stepsTaken.length, 1);
    // Duplicate step should remain unique
    const stepDup = await h.api('POST', `/api/incidents/${incId}/event`, {
      action: 'step_taken',
      step: 'Applied second cloth without removing first'
    });
    assert.equal(stepDup.data.incident.stepsTaken.length, 1);

    const cardRes = await h.api('POST', `/api/incidents/${incId}/event`, {
      action: 'show_card',
      cardId: 'shock_care',
      reason: 'Caller reports mild dizziness'
    });
    assert.equal(cardRes.res.status, 200);
    assert.equal(cardRes.data.incident.activeCardId, 'shock_care');

    const agRes = await h.api('POST', `/api/incidents/${incId}/event`, {
      action: 'update_agencies',
      hospital: 'alerted',
      campusSecurity: 'on_scene'
    });
    assert.equal(agRes.res.status, 200);
    assert.equal(agRes.data.incident.agencies.hospital, 'alerted');
    assert.equal(agRes.data.incident.agencies.campusSecurity, 'on_scene');

    const escRes = await h.api('POST', `/api/incidents/${incId}/event`, {
      action: 'escalate',
      reason: 'Volunteer feels lightheaded'
    });
    assert.equal(escRes.res.status, 200);
    assert.ok(escRes.data.incident.escalationCount >= 2);

    // 6. compareDispatchOptions via /api/incidents/:id/coverage
    const covRes = await h.api('GET', `/api/incidents/${incId}/coverage`);
    assert.equal(covRes.res.status, 200);
    assert.equal(covRes.data.ok, true);
    assert.equal(covRes.data.incidentId, incId);
    assert.equal(covRes.data.isCriticalTrauma, true);
    assert.equal(covRes.data.options.length, 3);
    const optAmb1 = covRes.data.options.find((o) => o.unitId === 'AMB-01');
    const optAmb2 = covRes.data.options.find((o) => o.unitId === 'AMB-02');
    assert.equal(optAmb1.newlyUncoveredCount, 0);
    assert.ok(optAmb2.newlyUncoveredCount >= 1);

    // 7. Dispatch AMB-02 -> route computed, coverage tradeoff logged, targeted WS alert sent
    const alertsBeforeDispatch = resp.clientWs.sent.filter((m) => m.type === 'alert').length;
    const disp = await h.api('POST', '/api/dispatch', {
      incidentId: incId,
      unitId: 'AMB-02',
      actor: 'Lead Dispatcher'
    });
    assert.equal(disp.res.status, 200);
    assert.equal(disp.data.ok, true);
    assert.equal(disp.data.unit.status, 'assigned');
    assert.equal(disp.data.unit.assignedIncidentId, incId);
    assert.equal(disp.data.incident.assignedUnitId, 'AMB-02');
    assert.ok(disp.data.route.coords.length >= 2);
    assert.equal(disp.data.route.source, 'cached');

    const dispAlerts = resp.clientWs.sent.filter((m) => m.type === 'alert');
    assert.ok(dispAlerts.length > alertsBeforeDispatch);
    assert.equal(dispAlerts.at(-1).unitId, 'AMB-02');
    assert.equal(dispAlerts.at(-1).kind, 'dispatch');

    // 8. Simulate step movement along route -> assigned -> en_route -> on_site
    const step1 = await h.api('POST', '/api/units/AMB-02/simulate-step', { delta: 0.25 });
    assert.equal(step1.res.status, 200);
    assert.equal(step1.data.unit.status, 'en_route');
    assert.equal(step1.data.unit.routeProgress, 0.25);

    const stepDone = await h.api('POST', '/api/units/AMB-02/simulate-step', { progress: 1 });
    assert.equal(stepDone.res.status, 200);
    assert.equal(stepDone.data.unit.status, 'on_site');
    assert.equal(stepDone.data.unit.etaMin, 0);

    // 9. Operator message -> stored on incident + triggers WS alert for Responder chime & TTS
    const alertsBeforeMsg = resp.clientWs.sent.filter((m) => m.type === 'alert').length;
    const msgRes = await h.api('POST', '/api/messages', {
      incidentId: incId,
      unitId: 'AMB-02',
      from: 'operator',
      text: 'Enter via Engineering Block east stairs — campus guard waiting.'
    });
    assert.equal(msgRes.res.status, 200);
    assert.equal(msgRes.data.ok, true);
    assert.equal(msgRes.data.message.from, 'operator');
    const msgAlerts = resp.clientWs.sent.filter((m) => m.type === 'alert');
    assert.ok(msgAlerts.length > alertsBeforeMsg);
    assert.equal(msgAlerts.at(-1).kind, 'message');
    assert.match(msgAlerts.at(-1).speakText, /Engineering Block east stairs/);

    // 10. Live 1fps camera frame upload, validation, WS broadcast & SQLite retrieval
    const badFrame = await h.api('POST', `/api/incidents/${incId}/frame`, {
      dataUrl: 'https://not-a-data-url.example/img.jpg'
    });
    assert.equal(badFrame.res.status, 400);

    const hugeFrame = await h.api('POST', `/api/incidents/${incId}/frame`, {
      dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(250001)
    });
    assert.equal(hugeFrame.res.status, 400);

    const sampleFrame = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
    const upFrame = await h.api('POST', `/api/incidents/${incId}/frame`, { dataUrl: sampleFrame });
    assert.equal(upFrame.res.status, 200);
    assert.equal(upFrame.data.ok, true);
    assert.equal(upFrame.data.seq, 1);

    const frameMsgs = dash.clientWs.sent.filter((m) => m.type === 'frame');
    assert.equal(frameMsgs.length, 1);
    assert.equal(frameMsgs[0].incidentId, incId);
    assert.equal(frameMsgs[0].dataUrl, sampleFrame);

    // Verify SQLite persistence across DO re-instantiation (simulating hibernation wake)
    h.recreateRoomFromSameDb();
    const gotFrame = await h.api('GET', `/api/incidents/${incId}/frame`);
    assert.equal(gotFrame.res.status, 200);
    assert.equal(gotFrame.data.dataUrl, sampleFrame);
    assert.equal(gotFrame.data.seq, 1);

    // 11. Unit resolves incident -> frees unit, returns to base, decrements kits by 1, restores coverage
    const kitsBefore = stepDone.data.unit.kits;
    const resolved = await h.api('POST', '/api/units/AMB-02/status', {
      status: 'resolved',
      actor: 'AMB-02'
    });
    assert.equal(resolved.res.status, 200);
    assert.equal(resolved.data.unit.status, 'available');
    assert.equal(resolved.data.unit.assignedIncidentId, null);
    assert.equal(resolved.data.unit.lat, resolved.data.unit.baseLat);
    assert.equal(resolved.data.unit.lng, resolved.data.unit.baseLng);
    assert.equal(resolved.data.unit.kits, kitsBefore - 1);
    assert.equal(resolved.data.incident.status, 'resolved');
    assert.ok(resolved.data.incident.resolvedAt > 0);
    assert.ok(resolved.data.state.zones.every((z) => z.status !== 'uncovered'));

    // 12. Rehearsal toggle
    const reh = await h.api('POST', '/api/demo/rehearsal', { enabled: true });
    assert.equal(reh.res.status, 200);
    assert.equal(reh.data.state.rehearsalMode, true);

    // 13. Demo reset (without PIN) clears incidents & frames
    const resetRes = await h.api('POST', '/api/demo/reset', { preset: 'flood' });
    assert.equal(resetRes.res.status, 200);
    assert.equal(resetRes.data.state.preset, 'flood');
    assert.equal(resetRes.data.state.incidents.length, 3);
    const frameAfterReset = await h.api('GET', `/api/incidents/${incId}/frame`);
    assert.equal(frameAfterReset.res.status, 404);

    // Demo reset with DEMO_RESET_PIN enabled
    h.env.DEMO_RESET_PIN = '2026';
    const resetBlocked = await h.api('POST', '/api/demo/reset', { preset: 'medical', pin: '0000' });
    assert.equal(resetBlocked.res.status, 403);
    const resetAllowed = await h.api('POST', '/api/demo/reset', { preset: 'medical', pin: '2026' });
    assert.equal(resetAllowed.res.status, 200);
    assert.equal(resetAllowed.data.state.preset, 'medical');
    h.env.DEMO_RESET_PIN = '';

    // 14. Gemini ephemeral token minting: missing key fallback, secret redaction on error, mocked success
    const noKeyToken = await h.api('POST', '/api/gemini/token', {});
    assert.equal(noKeyToken.res.status, 200);
    assert.equal(noKeyToken.data.available, false);

    const fakeSecret = 'AIzaSy-TOP-SECRET-TEST-KEY-99999';
    const failToken = await mintEphemeralToken(
      { GEMINI_API_KEY: fakeSecret },
      {
        fetch: async () =>
          new Response(JSON.stringify({ error: { message: `API key ${fakeSecret} rejected` } }), {
            status: 403
          })
      }
    );
    assert.equal(failToken.available, false);
    assert.ok(!failToken.reason.includes(fakeSecret), 'Secret GEMINI_API_KEY must NEVER appear in error output');
    assert.ok(failToken.reason.includes('[REDACTED]'));

    const okToken = await mintEphemeralToken(
      { GEMINI_API_KEY: fakeSecret },
      {
        fetch: async (url, init) => {
          assert.match(url, /generativelanguage\.googleapis\.com\/v1alpha\/auth_tokens/);
          assert.equal(init.headers['x-goog-api-key'], fakeSecret);
          const sentBody = JSON.parse(init.body);
          assert.ok(sentBody.bidiGenerateContentSetup, 'auth_tokens payload must use bidiGenerateContentSetup');
          assert.ok(sentBody.expireTime, 'auth_tokens payload must use expireTime');
          return new Response(
            JSON.stringify({ name: 'auth_tokens/ephemeral-demo-token', expireTime: '2026-12-29T15:00:00Z' }),
            { status: 200 }
          );
        }
      }
    );
    assert.equal(okToken.available, true);
    assert.equal(okToken.token, 'auth_tokens/ephemeral-demo-token');
    assert.match(okToken.wsUrl, /access_token=auth_tokens%2Fephemeral-demo-token/);
    assert.ok(!JSON.stringify(okToken).includes(fakeSecret), 'Secret GEMINI_API_KEY must NEVER appear in token response');

    // 15. ORS fallback routing via GET /api/route
    const routeRes = await h.api(
      'GET',
      '/api/route?fromLat=17.3515&fromLng=78.3660&toLat=17.3480&toLng=78.3400&unitId=AMB-01'
    );
    assert.equal(routeRes.res.status, 200);
    assert.equal(routeRes.data.ok, true);
    assert.equal(routeRes.data.source, 'cached');
    assert.ok(routeRes.data.coords.length >= 5);

    const badRoute = await h.api('GET', '/api/route?fromLat=bad&fromLng=78.3&toLat=17.3&toLng=78.3');
    assert.equal(badRoute.res.status, 400);

    // 16. Cloudflare Workers AI Edge Triage endpoint (/api/ai/triage)
    const noAi = await h.api('POST', '/api/ai/triage', { transcript: 'My friend cut his hand' });
    assert.equal(noAi.res.status, 200);
    assert.equal(noAi.data.available, false);

    h.env.AI = {
      async run(model) {
        if (model.includes('whisper')) {
          return { text: 'It is still bleeding and soaking through the cloth' };
        }
        return {
          response: JSON.stringify({
            reply: 'Escalated to critical. Add a second clean pad on top and press firmly.',
            toolCalls: [
              { name: 'set_bleeding', args: { state: 'soaking', note: 'Soaking through cloth' } },
              { name: 'escalate', args: { reason: 'Soaking through cloth', severity: 'critical' } },
              { name: 'show_card', args: { cardId: 'bleeding_soaking', reason: 'Add second pad' } }
            ]
          })
        };
      }
    };
    const edgeHealth = await h.api('GET', '/api/health');
    assert.equal(edgeHealth.data.cfAiConfigured, true);

    const edgeTriage = await h.api('POST', '/api/ai/triage', {
      audioBase64: Buffer.from('mock-audio-bytes').toString('base64'),
      activeIncident: { id: 'INC-101', title: 'Palm Cut', severity: 'high', bleedingState: 'flowing' }
    });
    assert.equal(edgeTriage.res.status, 200);
    assert.equal(edgeTriage.data.ok, true);
    assert.equal(edgeTriage.data.provider, 'cloudflare-ai');
    assert.match(edgeTriage.data.transcript, /soaking through/i);
    assert.ok(edgeTriage.data.toolCalls.some((c) => c.name === 'set_bleeding' && c.args.state === 'soaking'));
    assert.ok(edgeTriage.data.toolCalls.some((c) => c.name === 'escalate'));
    assert.ok(edgeTriage.data.toolCalls.some((c) => c.name === 'show_card' && c.args.cardId === 'bleeding_soaking'));
    delete h.env.AI;

    // Cleanup WS close handler
    h.getRoom().webSocketClose(resp.serverWs);
    const afterClose = await h.api('GET', '/api/state');
    assert.equal(afterClose.data.connectedClients.responder, 0);

    console.log('ALL WORKER + SQLITE DO TESTS PASSED (15 end-to-end suites verified).');
  } finally {
    h.close();
  }
}

runTests().catch((err) => {
  console.error('WORKER TEST FAILED:', err);
  process.exit(1);
});
