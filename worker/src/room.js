// ResQLinkRoom — Cloudflare SQLite Durable Object with WebSocket Hibernation.
// Coordinates live KLH Hyderabad incidents, coverage-aware dispatch, 1fps camera frames,
// and real-time broadcasts across Desktop Command, Android 13 Reporter, and Android 8.1 Responder.
import { DurableObject } from 'cloudflare:workers';
import ResQCore from '../../web/shared/core.js';
import { computeRoute } from './routes.js';

const {
  SITE_META,
  ZONES,
  FIRST_AID_CARDS,
  computeZoneCoverage,
  compareDispatchOptions,
  makeIncident,
  sortIncidents,
  createInitialState,
  interpolateAlongRoute
} = ResQCore;

const MAX_FRAME_DATA_URL_LEN = 250000;
const MAX_TIMELINE_ENTRIES = 200;
const VALID_BLEEDING_STATES = new Set(['none', 'controlled', 'slowing', 'flowing', 'soaking']);
const VALID_UNIT_STATUSES = new Set(['accepted', 'en_route', 'on_site', 'resolved', 'available']);
const VALID_ROLES = new Set(['dashboard', 'reporter', 'responder']);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

async function readJsonBody(request) {
  try {
    const text = await request.text();
    if (!text || !text.trim()) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return null;
  }
}

function normalizeRole(role) {
  const clean = String(role || 'dashboard').trim().toLowerCase();
  return VALID_ROLES.has(clean) ? clean : 'dashboard';
}

function makeId(prefix, now) {
  return `${prefix}-${now}-${Math.random().toString(36).slice(2, 7)}`;
}

function nextIncidentId(incidents) {
  let maxNum = 400;
  for (const inc of incidents) {
    const m = /^INC-(\d+)$/i.exec(String(inc && inc.id ? inc.id : ''));
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `INC-${maxNum + 1}`;
}

function cardForBleeding(bleedingState) {
  if (bleedingState === 'soaking') return 'bleeding_soaking';
  if (bleedingState === 'flowing') return 'bleeding_pressure';
  if (bleedingState === 'slowing') return 'bleeding_slowing';
  return null;
}

export class ResQLinkRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this._schemaReady = false;
    this._state = null;
    this._fallbackSockets = new Set();
    this.ensureSchema();
  }

  ensureSchema() {
    if (this._schemaReady) return;
    const sql = this.ctx && this.ctx.storage && this.ctx.storage.sql;
    if (!sql) {
      throw new Error('ResQLinkRoom requires SQLite Durable Object storage (ctx.storage.sql)');
    }
    sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    sql.exec(
      'CREATE TABLE IF NOT EXISTS frames (incident_id TEXT PRIMARY KEY, data_url TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL)'
    );
    this._schemaReady = true;
  }

  getSockets() {
    if (this.ctx && typeof this.ctx.getWebSockets === 'function') {
      return this.ctx.getWebSockets();
    }
    return Array.from(this._fallbackSockets);
  }

  getAttachment(ws) {
    if (ws && typeof ws.deserializeAttachment === 'function') {
      try {
        const att = ws.deserializeAttachment();
        if (att && typeof att === 'object') return att;
      } catch (_) {
        // Fallback below.
      }
    }
    return (ws && ws._attachment) || { role: 'dashboard', unitId: '' };
  }

  setAttachment(ws, attachment) {
    const clean = {
      role: normalizeRole(attachment && attachment.role),
      unitId: String((attachment && attachment.unitId) || '').trim()
    };
    if (ws && typeof ws.serializeAttachment === 'function') {
      ws.serializeAttachment(clean);
    } else if (ws) {
      ws._attachment = clean;
    }
    return clean;
  }

  countConnectedClients() {
    const counts = { dashboard: 0, reporter: 0, responder: 0 };
    for (const ws of this.getSockets()) {
      if (ws && typeof ws.readyState === 'number' && ws.readyState >= 2) continue;
      const att = this.getAttachment(ws);
      const role = normalizeRole(att && att.role);
      counts[role] += 1;
    }
    return counts;
  }

  loadState(now = Date.now()) {
    this.ensureSchema();
    if (!this._state) {
      const rows = this.ctx.storage.sql.exec('SELECT v FROM kv WHERE k = ?', 'state').toArray();
      if (rows.length > 0 && rows[0] && typeof rows[0].v === 'string') {
        try {
          this._state = JSON.parse(rows[0].v);
        } catch (_) {
          this._state = null;
        }
      }
      if (!this._state || !Array.isArray(this._state.units) || !Array.isArray(this._state.incidents)) {
        this._state = createInitialState('live', now);
        this.persistState(this._state, now);
      }
    }
    return this.refreshState(this._state, now);
  }

  refreshState(state, now = Date.now()) {
    state.zones = computeZoneCoverage(state.units, ZONES, null);
    state.incidents = sortIncidents(state.incidents, now);
    state.connectedClients = this.countConnectedClients();
    return state;
  }

  persistState(state, now = Date.now()) {
    this.ensureSchema();
    this.refreshState(state, now);
    this._state = state;
    this.ctx.storage.sql.exec(
      'INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      'state',
      JSON.stringify(state)
    );
    return state;
  }

  appendTimeline(state, entry, now = Date.now()) {
    if (!Array.isArray(state.timeline)) state.timeline = [];
    const lastSeq = state.timeline.length > 0 ? Number(state.timeline[state.timeline.length - 1].seq) || 0 : 0;
    state.timeline.push({
      seq: lastSeq + 1,
      at: now,
      actor: entry.actor || 'System',
      action: entry.action || 'update',
      incidentId: entry.incidentId || null,
      unitId: entry.unitId || null,
      summary: entry.summary || '',
      detail: entry.detail || ''
    });
    if (state.timeline.length > MAX_TIMELINE_ENTRIES) {
      state.timeline = state.timeline.slice(state.timeline.length - MAX_TIMELINE_ENTRIES);
    }
  }

  broadcast(payload, filterFn) {
    const raw = JSON.stringify(payload);
    for (const ws of this.getSockets()) {
      if (ws && typeof ws.readyState === 'number' && ws.readyState >= 2) continue;
      if (typeof filterFn === 'function') {
        const att = this.getAttachment(ws);
        if (!filterFn(att, ws)) continue;
      }
      try {
        ws.send(raw);
      } catch (_) {
        this._fallbackSockets.delete(ws);
      }
    }
  }

  broadcastState(state) {
    this.broadcast({ type: 'state', state });
  }

  broadcastAlert(alert, now = Date.now()) {
    this.broadcast({
      type: 'alert',
      id: makeId('alert', now),
      at: now,
      level: alert.level || 'high',
      kind: alert.kind || 'alert',
      incidentId: alert.incidentId || null,
      unitId: alert.unitId || null,
      title: alert.title || 'ResQLink Alert',
      text: alert.text || '',
      speakText: alert.speakText || alert.text || alert.title || 'Urgent ResQLink alert',
      vibrate: alert.vibrate !== false
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    try {
      if (method === 'GET' && path === '/api/state') {
        const state = this.loadState(Date.now());
        return json(state);
      }

      if (method === 'GET' && path === '/api/ws') {
        return this.handleWebSocket(request, url);
      }

      if (method === 'POST' && path === '/api/incidents') {
        return this.handleCreateIncident(request);
      }

      const eventMatch = /^\/api\/incidents\/([^/]+)\/event$/.exec(path);
      if (method === 'POST' && eventMatch) {
        return this.handleIncidentEvent(decodeURIComponent(eventMatch[1]), request);
      }

      const frameMatch = /^\/api\/incidents\/([^/]+)\/frame$/.exec(path);
      if (frameMatch && method === 'POST') {
        return this.handleUploadFrame(decodeURIComponent(frameMatch[1]), request);
      }
      if (frameMatch && method === 'GET') {
        return this.handleGetFrame(decodeURIComponent(frameMatch[1]));
      }

      const coverageMatch = /^\/api\/incidents\/([^/]+)\/coverage$/.exec(path);
      if (method === 'GET' && coverageMatch) {
        return this.handleGetCoverage(decodeURIComponent(coverageMatch[1]));
      }

      if (method === 'POST' && path === '/api/dispatch') {
        return this.handleDispatch(request);
      }

      const unitStatusMatch = /^\/api\/units\/([^/]+)\/status$/.exec(path);
      if (method === 'POST' && unitStatusMatch) {
        return this.handleUnitStatus(decodeURIComponent(unitStatusMatch[1]), request);
      }

      const locationMatch = /^\/api\/units\/([^/]+)\/location$/.exec(path);
      if (method === 'POST' && locationMatch) {
        return await this.handleUnitLocation(decodeURIComponent(locationMatch[1]), request);
      }

      const simStepMatch = /^\/api\/units\/([^/]+)\/simulate-step$/.exec(path);
      if (method === 'POST' && simStepMatch) {
        return this.handleSimulateStep(decodeURIComponent(simStepMatch[1]), request);
      }

      if (method === 'POST' && path === '/api/messages') {
        return this.handleMessage(request);
      }

      if (method === 'POST' && path === '/api/demo/reset') {
        return this.handleDemoReset(request);
      }

      if (method === 'POST' && path === '/api/demo/rehearsal') {
        return this.handleDemoRehearsal(request);
      }

      return json({ ok: false, error: `Not found: ${method} ${path}` }, 404);
    } catch (err) {
      return json(
        { ok: false, error: err && err.message ? err.message : 'Internal room error' },
        500
      );
    }
  }

  handleWebSocket(request, url) {
    const upgrade = (request.headers.get('Upgrade') || '').toLowerCase();
    if (upgrade !== 'websocket') {
      return json({ ok: false, error: 'Expected WebSocket upgrade' }, 426);
    }
    const PairCtor = globalThis.WebSocketPair;
    if (typeof PairCtor !== 'function') {
      return json({ ok: false, error: 'WebSocketPair is not available' }, 500);
    }

    const pair = new PairCtor();
    const client = pair[0];
    const server = pair[1];
    const role = normalizeRole(url.searchParams.get('role'));
    const unitId = String(url.searchParams.get('unitId') || '').trim();

    if (this.ctx && typeof this.ctx.acceptWebSocket === 'function') {
      this.ctx.acceptWebSocket(server);
    } else {
      if (typeof server.accept === 'function') server.accept();
      this._fallbackSockets.add(server);
    }
    this.setAttachment(server, { role, unitId });

    const state = this.loadState(Date.now());
    try {
      server.send(JSON.stringify({ type: 'state', state }));
    } catch (_) {
      // Ignore send error on immediately closed socket.
    }
    // Notify other connected clients of updated connectedClients count.
    this.broadcast({ type: 'state', state }, (_att, ws) => ws !== server);

    try {
      return new Response(null, { status: 101, webSocket: client });
    } catch (_) {
      // Node's standard Fetch Response rejects status 101; return a Response-like object for unit tests.
      return {
        status: 101,
        ok: true,
        webSocket: client,
        headers: new Headers()
      };
    }
  }

  webSocketMessage(ws, message) {
    let text = '';
    if (typeof message === 'string') {
      text = message;
    } else if (message instanceof ArrayBuffer || ArrayBuffer.isView(message)) {
      text = new TextDecoder().decode(message);
    } else {
      return;
    }

    let msg = null;
    try {
      msg = JSON.parse(text);
    } catch (_) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ping') {
      try {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } catch (_) {}
      return;
    }

    if (msg.type === 'identify') {
      const prev = this.getAttachment(ws);
      this.setAttachment(ws, {
        role: msg.role !== undefined ? msg.role : prev.role,
        unitId: msg.unitId !== undefined ? msg.unitId : prev.unitId
      });
      const state = this.loadState(Date.now());
      this.broadcastState(state);
    }
  }

  webSocketClose(ws) {
    this._fallbackSockets.delete(ws);
    try {
      if (ws && typeof ws.close === 'function' && ws.readyState !== 3) {
        ws.close(1000, 'closed');
      }
    } catch (_) {}
    const state = this.loadState(Date.now());
    this.broadcastState(state);
  }

  webSocketError(ws) {
    this._fallbackSockets.delete(ws);
    try {
      if (ws && typeof ws.close === 'function' && ws.readyState !== 3) {
        ws.close(1011, 'error');
      }
    } catch (_) {}
    const state = this.loadState(Date.now());
    this.broadcastState(state);
  }

  async handleCreateIncident(request) {
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, error: 'Invalid JSON body' }, 400);

    const now = Date.now();
    const state = this.loadState(now);

    const latRaw = body.lat !== undefined && body.lat !== null && body.lat !== '' ? Number(body.lat) : SITE_META.center[0];
    const lngRaw = body.lng !== undefined && body.lng !== null && body.lng !== '' ? Number(body.lng) : SITE_META.center[1];
    const lat = Number.isFinite(latRaw) ? latRaw : SITE_META.center[0];
    const lng = Number.isFinite(lngRaw) ? lngRaw : SITE_META.center[1];

    const bleedingState = VALID_BLEEDING_STATES.has(body.bleedingState) ? body.bleedingState : 'none';
    let severity = ['low', 'medium', 'high', 'critical'].includes(body.severity) ? body.severity : 'medium';
    if (bleedingState === 'soaking') {
      severity = 'critical';
    } else if (bleedingState === 'flowing' && (severity === 'low' || severity === 'medium')) {
      severity = 'high';
    }

    let activeCardId = body.activeCardId && FIRST_AID_CARDS[body.activeCardId] ? body.activeCardId : null;
    if (!activeCardId) {
      activeCardId = cardForBleeding(bleedingState);
    }

    const observations = Array.isArray(body.observations) ? body.observations.slice() : [];
    if (typeof body.observation === 'string' && body.observation.trim()) {
      observations.push({
        id: makeId('obs', now),
        at: now,
        text: body.observation.trim(),
        source: body.reporterSource || 'reporter',
        confidence: 'reported'
      });
    }

    const id = nextIncidentId(state.incidents);
    const incident = makeIncident(
      {
        id,
        title: String(body.title || 'Emergency report').trim(),
        type: body.type || (bleedingState === 'flowing' || bleedingState === 'soaking' ? 'bleeding' : 'medical'),
        severity,
        bleedingState,
        peopleAffected: Math.max(1, Number(body.peopleAffected) || 1),
        locationName: String(body.locationName || 'Location not given').trim(),
        lat,
        lng,
        activeCardId,
        stepsTaken: Array.isArray(body.stepsTaken)
          ? body.stepsTaken.map((s) => String(s).trim()).filter(Boolean)
          : [],
        observations,
        reporterSource: body.reporterSource || 'reporter',
        agencies: body.agencies && typeof body.agencies === 'object' ? body.agencies : undefined,
        createdAt: now,
        updatedAt: now
      },
      now
    );

    // Without GPS the pin sits at the site centre; the UI must say so.
    incident.locationApprox = body.lat == null || body.lng == null;
    state.incidents.push(incident);
    this.appendTimeline(
      state,
      {
        actor: body.actor || (incident.reporterSource === 'gemini' ? 'Gemini Intake' : 'Reporter'),
        action: 'incident_created',
        incidentId: incident.id,
        summary: `New ${incident.severity.toUpperCase()} incident ${incident.id}: ${incident.title} (${incident.locationName}).`,
        detail: bleedingState !== 'none' ? `Bleeding state: ${bleedingState}` : ''
      },
      now
    );

    this.persistState(state, now);
    this.broadcastState(state);

    const urgent =
      incident.severity === 'high' ||
      incident.severity === 'critical' ||
      incident.bleedingState === 'flowing' ||
      incident.bleedingState === 'soaking';
    if (urgent) {
      this.broadcastAlert(
        {
          level: incident.severity === 'critical' || incident.bleedingState === 'soaking' ? 'critical' : 'high',
          kind: 'incident_created',
          incidentId: incident.id,
          title: `NEW ${incident.severity.toUpperCase()} INCIDENT`,
          text: `${incident.title} at ${incident.locationName} (Priority ${incident.priorityScore}).`,
          speakText: `Urgent ${incident.severity} incident reported: ${incident.title} at ${incident.locationName}.`
        },
        now
      );
    }

    return json({ ok: true, incident, state }, 201);
  }

  async handleIncidentEvent(incidentId, request) {
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, error: 'Invalid JSON body' }, 400);

    const now = Date.now();
    const state = this.loadState(now);
    const inc = state.incidents.find((item) => item.id === incidentId);
    if (!inc) return json({ ok: false, error: `Incident not found: ${incidentId}` }, 404);

    const action = String(body.action || body.type || '').trim();
    const actor = String(body.actor || 'Reporter').trim();
    let alertPayload = null;

    if (action === 'set_bleeding') {
      const nextState = String(body.state || '').trim();
      if (!VALID_BLEEDING_STATES.has(nextState)) {
        return json({ ok: false, error: `Invalid bleeding state: ${nextState}` }, 400);
      }
      inc.bleedingState = nextState;
      if (nextState === 'soaking') {
        inc.severity = 'critical';
        inc.escalationCount = (inc.escalationCount || 0) + 1;
      } else if (nextState === 'flowing') {
        if (inc.severity === 'low' || inc.severity === 'medium') inc.severity = 'high';
        inc.escalationCount = (inc.escalationCount || 0) + 1;
      }
      const autoCard = cardForBleeding(nextState);
      if (autoCard) inc.activeCardId = autoCard;

      const note = typeof body.note === 'string' ? body.note.trim() : '';
      if (note) {
        inc.observations.push({
          id: makeId('obs', now),
          at: now,
          text: note,
          source: body.source || 'reporter',
          confidence: 'observed'
        });
      }

      this.appendTimeline(
        state,
        {
          actor,
          action: 'set_bleeding',
          incidentId: inc.id,
          unitId: inc.assignedUnitId,
          summary: `${inc.id} bleeding updated to ${nextState.toUpperCase()}.`,
          detail: note
        },
        now
      );

      if (nextState === 'flowing' || nextState === 'soaking') {
        const isSoaking = nextState === 'soaking';
        alertPayload = {
          level: isSoaking ? 'critical' : 'high',
          kind: 'bleeding_escalation',
          incidentId: inc.id,
          unitId: inc.assignedUnitId,
          title: isSoaking ? 'CRITICAL — BLOOD SOAKING THROUGH' : 'URGENT — ACTIVE BLEEDING',
          text: `${inc.title}: bleeding ${nextState}${note ? ' — ' + note : ''}.`,
          speakText: isSoaking
            ? `Critical escalation on ${inc.title}. Blood is soaking through the cloth. Priority raised to critical.`
            : `Urgent update on ${inc.title}. Active continuous bleeding reported.`
        };
      }
    } else if (action === 'escalate') {
      const reason = String(body.reason || 'Live scene escalation').trim();
      const targetSev = body.severity === 'high' && inc.severity !== 'critical' ? 'high' : 'critical';
      inc.severity = targetSev;
      inc.escalationCount = (inc.escalationCount || 0) + 1;
      inc.observations.push({
        id: makeId('obs', now),
        at: now,
        text: `Escalated: ${reason}`,
        source: body.source || 'reporter',
        confidence: 'confirmed'
      });
      this.appendTimeline(
        state,
        {
          actor,
          action: 'escalate',
          incidentId: inc.id,
          unitId: inc.assignedUnitId,
          summary: `${inc.id} escalated to ${targetSev.toUpperCase()}: ${reason}`,
          detail: `Escalation count: ${inc.escalationCount}`
        },
        now
      );
      alertPayload = {
        level: targetSev,
        kind: 'escalation',
        incidentId: inc.id,
        unitId: inc.assignedUnitId,
        title: `ESCALATED — ${targetSev.toUpperCase()}`,
        text: `${inc.title}: ${reason}`,
        speakText: `Critical escalation for ${inc.title}. ${reason}.`
      };
    } else if (action === 'add_observation') {
      const text = String(body.text || '').trim();
      if (!text) return json({ ok: false, error: 'Observation text is required' }, 400);
      inc.observations.push({
        id: makeId('obs', now),
        at: now,
        text,
        source: body.source || 'reporter',
        confidence: body.confidence || 'observed'
      });
      this.appendTimeline(
        state,
        {
          actor,
          action: 'add_observation',
          incidentId: inc.id,
          summary: `${inc.id} observation: ${text}`,
          detail: `${body.source || 'reporter'} (${body.confidence || 'observed'})`
        },
        now
      );
    } else if (action === 'show_card') {
      const cardId = String(body.cardId || '').trim();
      const card = FIRST_AID_CARDS[cardId];
      if (!card) return json({ ok: false, error: `Unknown first-aid cardId: ${cardId}` }, 400);
      inc.activeCardId = cardId;
      this.appendTimeline(
        state,
        {
          actor,
          action: 'show_card',
          incidentId: inc.id,
          summary: `${inc.id} displaying vetted card: ${card.title}`,
          detail: body.reason ? String(body.reason).trim() : card.badge
        },
        now
      );
    } else if (action === 'step_taken') {
      const step = String(body.step || '').trim();
      if (!step) return json({ ok: false, error: 'step is required' }, 400);
      if (!Array.isArray(inc.stepsTaken)) inc.stepsTaken = [];
      if (!inc.stepsTaken.includes(step)) {
        inc.stepsTaken.push(step);
      }
      this.appendTimeline(
        state,
        {
          actor,
          action: 'step_taken',
          incidentId: inc.id,
          summary: `${inc.id} step completed: ${step}`,
          detail: ''
        },
        now
      );
    } else if (action === 'update_agencies') {
      const src = body.agencies && typeof body.agencies === 'object' ? body.agencies : body;
      const changes = [];
      for (const key of ['hospital', 'police', 'campusSecurity']) {
        if (typeof src[key] === 'string' && src[key].trim()) {
          inc.agencies[key] = src[key].trim();
          changes.push(`${key}=${inc.agencies[key]}`);
        }
      }
      this.appendTimeline(
        state,
        {
          actor,
          action: 'update_agencies',
          incidentId: inc.id,
          summary: `${inc.id} simulated agency status updated (${changes.join(', ') || 'no changes'}).`,
          detail: 'Simulated agency coordination log'
        },
        now
      );
    } else if (action === 'set_incident') {
      if (typeof body.title === 'string' && body.title.trim()) inc.title = body.title.trim();
      if (typeof body.type === 'string' && body.type.trim()) inc.type = body.type.trim();
      if (['low', 'medium', 'high', 'critical'].includes(body.severity)) inc.severity = body.severity;
      if (VALID_BLEEDING_STATES.has(body.bleedingState)) {
        inc.bleedingState = body.bleedingState;
        const autoCard = cardForBleeding(inc.bleedingState);
        if (autoCard && !inc.activeCardId) inc.activeCardId = autoCard;
      }
      if (body.peopleAffected !== undefined && Number.isFinite(Number(body.peopleAffected))) {
        inc.peopleAffected = Math.max(1, Math.round(Number(body.peopleAffected)));
      }
      if (typeof body.locationName === 'string' && body.locationName.trim()) {
        inc.locationName = body.locationName.trim();
      }
      if (body.lat !== undefined && Number.isFinite(Number(body.lat))) inc.lat = Number(body.lat);
      if (body.lat != null && body.lng != null) inc.locationApprox = false;
      if (body.lng !== undefined && Number.isFinite(Number(body.lng))) inc.lng = Number(body.lng);
      if (typeof body.summary === 'string' && body.summary.trim()) {
        inc.observations.push({
          id: makeId('obs', now),
          at: now,
          text: body.summary.trim(),
          source: body.source || 'gemini_audio',
          confidence: 'reported'
        });
      }
      this.appendTimeline(
        state,
        {
          actor,
          action: 'set_incident',
          incidentId: inc.id,
          summary: `${inc.id} intake updated: ${inc.title} (${inc.severity.toUpperCase()}).`,
          detail: inc.locationName
        },
        now
      );
    } else {
      return json({ ok: false, error: `Unknown event action: ${action}` }, 400);
    }

    inc.updatedAt = now;
    this.persistState(state, now);
    this.broadcastState(state);
    if (alertPayload) {
      this.broadcastAlert(alertPayload, now);
    }

    return json({ ok: true, incident: inc, state });
  }

  async handleUploadFrame(incidentId, request) {
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, error: 'Invalid JSON body' }, 400);

    const now = Date.now();
    const state = this.loadState(now);
    const inc = state.incidents.find((item) => item.id === incidentId);
    if (!inc) return json({ ok: false, error: `Incident not found: ${incidentId}` }, 404);

    const dataUrl = body.dataUrl;
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      return json({ ok: false, error: 'dataUrl must be a valid data:image/* string' }, 400);
    }
    if (dataUrl.length > MAX_FRAME_DATA_URL_LEN) {
      return json(
        { ok: false, error: `Frame exceeds maximum size of ${MAX_FRAME_DATA_URL_LEN} characters` },
        400
      );
    }

    const seq = (Number(inc.frameSeq) || 0) + 1;
    this.ctx.storage.sql.exec(
      'INSERT INTO frames (incident_id, data_url, seq, at) VALUES (?, ?, ?, ?) ON CONFLICT(incident_id) DO UPDATE SET data_url = excluded.data_url, seq = excluded.seq, at = excluded.at',
      inc.id,
      dataUrl,
      seq,
      now
    );

    const firstFrame = !inc.hasLiveFrame;
    inc.hasLiveFrame = true;
    inc.frameSeq = seq;
    inc.frameAt = now;
    inc.updatedAt = now;
    this.persistState(state, now);

    this.broadcast({
      type: 'frame',
      incidentId: inc.id,
      dataUrl,
      seq,
      at: now
    });
    if (firstFrame) {
      this.broadcastState(state);
    }

    return json({ ok: true, seq, at: now });
  }

  handleGetFrame(incidentId) {
    this.ensureSchema();
    const rows = this.ctx.storage.sql
      .exec('SELECT incident_id, data_url, seq, at FROM frames WHERE incident_id = ?', incidentId)
      .toArray();
    if (rows.length === 0) {
      return json({ ok: false, error: `No frame stored for ${incidentId}` }, 404);
    }
    const row = rows[0];
    return json({
      ok: true,
      incidentId: row.incident_id,
      dataUrl: row.data_url,
      seq: row.seq,
      at: row.at
    });
  }

  handleGetCoverage(incidentId) {
    const state = this.loadState(Date.now());
    const inc = state.incidents.find((item) => item.id === incidentId);
    if (!inc) return json({ ok: false, error: `Incident not found: ${incidentId}` }, 404);
    const coverage = compareDispatchOptions(inc, state.units, ZONES);
    return json({ ok: true, ...coverage });
  }

  async handleDispatch(request) {
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, error: 'Invalid JSON body' }, 400);

    const incidentId = String(body.incidentId || '').trim();
    const unitId = String(body.unitId || '').trim();
    const actor = String(body.actor || 'Dispatcher').trim();

    const now = Date.now();
    const state = this.loadState(now);
    const inc = state.incidents.find((item) => item.id === incidentId);
    if (!inc) return json({ ok: false, error: `Incident not found: ${incidentId}` }, 404);
    if (inc.status === 'resolved') {
      return json({ ok: false, error: `Incident ${incidentId} is already resolved` }, 400);
    }

    const unit = state.units.find((item) => item.id === unitId);
    if (!unit) return json({ ok: false, error: `Unit not found: ${unitId}` }, 404);

    // Evaluate coverage tradeoff BEFORE mutating unit status so timeline captures the decision rationale.
    const coverage = compareDispatchOptions(inc, state.units, ZONES);
    const chosenOption = coverage.options.find((o) => o.unitId === unit.id);
    const tradeoffSummary = chosenOption
      ? `${chosenOption.headline}. ${chosenOption.reason}`
      : `Dispatched ${unit.id} to ${inc.locationName}.`;

    // Free unit from any prior incident if it was already assigned elsewhere.
    if (unit.assignedIncidentId && unit.assignedIncidentId !== inc.id) {
      const priorInc = state.incidents.find((item) => item.id === unit.assignedIncidentId);
      if (priorInc && priorInc.status !== 'resolved' && priorInc.assignedUnitId === unit.id) {
        priorInc.assignedUnitId = null;
        priorInc.status = 'queued';
        priorInc.updatedAt = now;
      }
    }

    // If this incident previously had a different unit assigned, release that unit.
    if (inc.assignedUnitId && inc.assignedUnitId !== unit.id) {
      const oldUnit = state.units.find((item) => item.id === inc.assignedUnitId);
      if (oldUnit) {
        oldUnit.status = 'available';
        oldUnit.assignedIncidentId = null;
        oldUnit.route = null;
        oldUnit.routeProgress = 0;
        oldUnit.etaMin = null;
        oldUnit.updatedAt = now;
      }
    }

    const route = await computeRoute(this.env, {
      fromLat: unit.lat,
      fromLng: unit.lng,
      toLat: inc.lat,
      toLng: inc.lng,
      unitId: unit.id
    });

    unit.status = 'assigned';
    unit.assignedIncidentId = inc.id;
    unit.route = route;
    unit.routeProgress = 0;
    unit.etaMin = route.durationMin;
    unit.updatedAt = now;

    inc.status = 'assigned';
    inc.assignedUnitId = unit.id;
    inc.updatedAt = now;

    this.appendTimeline(
      state,
      {
        actor,
        action: 'dispatch',
        incidentId: inc.id,
        unitId: unit.id,
        summary: `Dispatched ${unit.callsign} to ${inc.id} (${inc.title}) — ETA ~${route.durationMin}m (${route.source}).`,
        detail: tradeoffSummary
      },
      now
    );

    this.persistState(state, now);
    this.broadcastState(state);
    this.broadcastAlert(
      {
        level: inc.severity === 'critical' || inc.bleedingState === 'soaking' ? 'critical' : 'high',
        kind: 'dispatch',
        incidentId: inc.id,
        unitId: unit.id,
        title: `DISPATCH ${unit.callsign} — ${inc.severity.toUpperCase()}`,
        text: `${inc.title} at ${inc.locationName}. Est. ${route.durationMin} min via ${route.label}.`,
        speakText: `New dispatch for ${unit.callsign}. ${inc.title} at ${inc.locationName}. Estimated arrival ${route.durationMin} minutes.`
      },
      now
    );

    return json({ ok: true, unit, incident: inc, route, state });
  }

  async handleUnitStatus(unitId, request) {
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, error: 'Invalid JSON body' }, 400);

    const status = String(body.status || '').trim();
    if (!VALID_UNIT_STATUSES.has(status)) {
      return json({ ok: false, error: `Invalid unit status: ${status}` }, 400);
    }

    const now = Date.now();
    const state = this.loadState(now);
    const unit = state.units.find((item) => item.id === unitId);
    if (!unit) return json({ ok: false, error: `Unit not found: ${unitId}` }, 404);

    const actor = String(body.actor || unit.callsign).trim();
    const inc = unit.assignedIncidentId
      ? state.incidents.find((item) => item.id === unit.assignedIncidentId) || null
      : null;

    if (status === 'accepted') {
      unit.status = 'accepted';
      if (inc && inc.status === 'queued') {
        inc.status = 'assigned';
        inc.updatedAt = now;
      }
    } else if (status === 'en_route') {
      unit.status = 'en_route';
      if (inc && inc.status !== 'resolved') {
        inc.status = 'en_route';
        inc.updatedAt = now;
      }
    } else if (status === 'on_site') {
      unit.status = 'on_site';
      unit.routeProgress = 1;
      unit.etaMin = 0;
      if (inc) {
        unit.lat = inc.lat;
        unit.lng = inc.lng;
        if (inc.status !== 'resolved') {
          inc.status = 'on_site';
          inc.updatedAt = now;
        }
      }
    } else if (status === 'resolved') {
      if (inc) {
        inc.status = 'resolved';
        inc.resolvedAt = now;
        inc.updatedAt = now;
      }
      unit.lat = unit.baseLat;
      unit.lng = unit.baseLng;
      unit.status = 'available';
      unit.assignedIncidentId = null;
      unit.route = null;
      unit.routeProgress = 0;
      unit.etaMin = null;
      unit.kits = Math.max(0, (Number(unit.kits) || 0) - 1);
    } else if (status === 'available') {
      if (inc && inc.status !== 'resolved' && inc.assignedUnitId === unit.id) {
        inc.assignedUnitId = null;
        inc.status = 'queued';
        inc.updatedAt = now;
      }
      unit.lat = unit.baseLat;
      unit.lng = unit.baseLng;
      unit.status = 'available';
      unit.assignedIncidentId = null;
      unit.route = null;
      unit.routeProgress = 0;
      unit.etaMin = null;
    }

    unit.updatedAt = now;
    this.appendTimeline(
      state,
      {
        actor,
        action: 'unit_status',
        incidentId: inc ? inc.id : null,
        unitId: unit.id,
        summary:
          status === 'resolved'
            ? `${unit.callsign} resolved ${inc ? inc.id : 'incident'}, returned to ${unit.baseName} (${unit.kits} kits left).`
            : `${unit.callsign} status -> ${status.replace('_', ' ').toUpperCase()}.`,
        detail: inc ? inc.title : ''
      },
      now
    );

    this.persistState(state, now);
    this.broadcastState(state);

    return json({ ok: true, unit, incident: inc, state });
  }

  // Real GPS position from the responder phone while it is on a job.
  async handleUnitLocation(unitId, request) {
    const body = await readJsonBody(request);
    const lat = Number(body && body.lat);
    const lng = Number(body && body.lng);
    if (!body || body.lat == null || body.lng == null || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) {
      return json({ ok: false, error: 'Valid lat and lng are required' }, 400);
    }
    const now = Date.now();
    const state = this.loadState(now);
    const unit = state.units.find((item) => item.id === unitId);
    if (!unit) return json({ ok: false, error: `Unit not found: ${unitId}` }, 404);
    const inc = state.incidents.find((item) => item.id === unit.assignedIncidentId);
    if (!inc) return json({ ok: false, error: `Unit ${unitId} has no active job` }, 409);

    unit.lat = lat;
    unit.lng = lng;
    unit.gpsAt = now;
    if (unit.status !== 'on_site') {
      // Refresh the road route at most every 20 seconds; estimate in between.
      if (!unit.routedAt || now - unit.routedAt > 20000) {
        unit.routedAt = now;
        const route = await computeRoute(this.env, { fromLat: lat, fromLng: lng, toLat: inc.lat, toLng: inc.lng, unitId });
        if (unit.assignedIncidentId !== inc.id) return json({ ok: true, unit });
        unit.route = route;
        unit.routeProgress = 0;
        unit.etaMin = route.durationMin;
      }
    }
    unit.updatedAt = now;
    this.persistState(state, now);
    this.broadcastState(state);
    return json({ ok: true, unit });
  }

  async handleSimulateStep(unitId, request) {
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, error: 'Invalid JSON body' }, 400);

    const now = Date.now();
    const state = this.loadState(now);
    const unit = state.units.find((item) => item.id === unitId);
    if (!unit) return json({ ok: false, error: `Unit not found: ${unitId}` }, 404);
    if (!unit.route || !Array.isArray(unit.route.coords) || unit.route.coords.length < 2) {
      return json({ ok: false, error: `Unit ${unitId} has no active route` }, 400);
    }

    let nextProgress;
    if (body.progress !== undefined && Number.isFinite(Number(body.progress))) {
      nextProgress = Number(body.progress);
    } else {
      const delta = body.delta !== undefined && Number.isFinite(Number(body.delta)) ? Number(body.delta) : 0.25;
      nextProgress = (Number(unit.routeProgress) || 0) + delta;
    }
    nextProgress = Math.max(0, Math.min(1, Number(nextProgress.toFixed(4))));
    unit.routeProgress = nextProgress;

    const pos = interpolateAlongRoute(unit.route.coords, nextProgress);
    if (pos && pos.length >= 2) {
      unit.lat = pos[0];
      unit.lng = pos[1];
    }

    const totalDur = Number(unit.route.durationMin) || 5;
    const inc = unit.assignedIncidentId
      ? state.incidents.find((item) => item.id === unit.assignedIncidentId) || null
      : null;

    if (nextProgress >= 1) {
      unit.status = 'on_site';
      unit.etaMin = 0;
      if (inc && inc.status !== 'resolved') {
        inc.status = 'on_site';
        inc.updatedAt = now;
      }
    } else {
      unit.etaMin = Math.max(0.5, Math.round(totalDur * (1 - nextProgress) * 10) / 10);
      if (unit.status === 'assigned' || unit.status === 'accepted') {
        unit.status = 'en_route';
        if (inc && inc.status !== 'resolved') {
          inc.status = 'en_route';
          inc.updatedAt = now;
        }
      }
    }

    unit.updatedAt = now;
    this.persistState(state, now);
    this.broadcastState(state);

    return json({ ok: true, unit, state });
  }

  async handleMessage(request) {
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, error: 'Invalid JSON body' }, 400);

    const text = String(body.text || '').trim();
    if (!text) return json({ ok: false, error: 'Message text is required' }, 400);

    const from = String(body.from || 'operator').trim();
    const now = Date.now();
    const state = this.loadState(now);

    let inc = null;
    if (body.incidentId) {
      inc = state.incidents.find((item) => item.id === body.incidentId) || null;
    }
    if (!inc && body.unitId) {
      const unit = state.units.find((item) => item.id === body.unitId);
      if (unit && unit.assignedIncidentId) {
        inc = state.incidents.find((item) => item.id === unit.assignedIncidentId) || null;
      }
    }
    if (!inc) {
      inc = state.incidents.find((item) => item.status !== 'resolved') || state.incidents[0] || null;
    }

    const targetUnitId = body.unitId || (inc && inc.assignedUnitId) || null;
    const message = {
      id: makeId('msg', now),
      at: now,
      from,
      text,
      incidentId: inc ? inc.id : null,
      unitId: targetUnitId
    };

    if (inc) {
      if (!Array.isArray(inc.messages)) inc.messages = [];
      inc.messages.push(message);
      inc.updatedAt = now;
    }

    this.appendTimeline(
      state,
      {
        actor: from,
        action: 'message',
        incidentId: inc ? inc.id : null,
        unitId: targetUnitId,
        summary: `${from}: ${text}`,
        detail: targetUnitId ? `Target: ${targetUnitId}` : ''
      },
      now
    );

    this.persistState(state, now);
    this.broadcastState(state);

    if (from === 'operator' || Boolean(body.urgent)) {
      this.broadcastAlert(
        {
          level: body.urgent ? 'critical' : 'high',
          kind: 'message',
          incidentId: inc ? inc.id : null,
          unitId: targetUnitId,
          title: 'OPERATOR MESSAGE',
          text,
          speakText: `Message from Command: ${text}`
        },
        now
      );
    }

    return json({ ok: true, message, state });
  }

  async handleDemoReset(request) {
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, error: 'Invalid JSON body' }, 400);

    const requiredPin =
      this.env && typeof this.env.DEMO_RESET_PIN === 'string' ? this.env.DEMO_RESET_PIN.trim() : '';
    if (requiredPin) {
      const suppliedPin = String(body.pin || '').trim();
      if (suppliedPin !== requiredPin) {
        return json({ ok: false, error: 'Forbidden: valid DEMO_RESET_PIN required' }, 403);
      }
    }

    const now = Date.now();
    this.ensureSchema();
    this.ctx.storage.sql.exec('DELETE FROM frames');
    const state = createInitialState(body.preset || 'live', now);
    this.persistState(state, now);
    this.broadcastState(state);

    return json({ ok: true, state });
  }

  async handleDemoRehearsal(request) {
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, error: 'Invalid JSON body' }, 400);

    const now = Date.now();
    const state = this.loadState(now);
    const enabled = Boolean(body.enabled);
    state.rehearsalMode = enabled;

    this.appendTimeline(
      state,
      {
        actor: body.actor || 'Operator',
        action: 'rehearsal_mode',
        summary: `Rehearsal mode ${enabled ? 'ENABLED' : 'DISABLED'}.`,
        detail: enabled ? 'Simulated AI intake script ready.' : 'Live intake mode active.'
      },
      now
    );

    this.persistState(state, now);
    this.broadcastState(state);

    return json({ ok: true, state });
  }
}
