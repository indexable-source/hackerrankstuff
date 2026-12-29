// ResQLink Cloudflare Workers AI Edge Triage (Free tier: 10,000 neurons/day, zero external API keys).
// Runs Whisper STT (audio -> text), optional front-cam vision observation, and structured intake tool
// selection (set_incident, add_observation, set_bleeding, escalate, show_card) on Cloudflare's edge.
// SAFETY RULE: Never invents medical treatment — always selects from the 5 vetted NHS / St John cards.

const ALLOWED_TYPES = new Set(['bleeding', 'trauma', 'medical', 'flood', 'supplies']);
const ALLOWED_SEVERITIES = new Set(['low', 'medium', 'high', 'critical']);
const ALLOWED_BLEEDING = new Set(['none', 'controlled', 'slowing', 'flowing', 'soaking']);
const ALLOWED_CARDS = new Set([
  'bleeding_pressure',
  'bleeding_soaking',
  'bleeding_embedded',
  'bleeding_slowing',
  'shock_care'
]);

const WHISPER_MODELS = ['@cf/openai/whisper-tiny-en', '@cf/openai/whisper'];
const LLM_MODELS = ['@cf/meta/llama-3.1-8b-instruct-fast', '@cf/meta/llama-3.1-8b-instruct'];

function stripDataUrlPrefix(value) {
  const s = String(value || '').trim();
  const idx = s.indexOf(',');
  return idx !== -1 && s.slice(0, idx).includes('base64') ? s.slice(idx + 1) : s;
}

function base64ToUint8Array(b64) {
  const clean = stripDataUrlPrefix(b64).replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function extractJsonObject(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {}
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced && fenced[1]) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch (_) {}
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch (_) {}
  }
  return null;
}

function sanitizeToolCalls(rawCalls) {
  if (!Array.isArray(rawCalls)) return [];
  const out = [];
  for (const call of rawCalls) {
    if (!call || typeof call !== 'object') continue;
    const name = String(call.name || '').trim();
    const args = call.args && typeof call.args === 'object' ? call.args : {};

    if (name === 'set_incident') {
      const clean = {
        title: String(args.title || 'Live Emergency Report — KLH Hyderabad').slice(0, 110),
        type: ALLOWED_TYPES.has(args.type) ? args.type : 'bleeding',
        severity: ALLOWED_SEVERITIES.has(args.severity) ? args.severity : 'high'
      };
      if (ALLOWED_BLEEDING.has(args.bleedingState)) clean.bleedingState = args.bleedingState;
      if (Number.isFinite(Number(args.peopleAffected))) {
        clean.peopleAffected = Math.max(1, Math.min(50, Math.round(Number(args.peopleAffected))));
      }
      if (args.locationName) clean.locationName = String(args.locationName).slice(0, 90);
      if (args.summary) clean.summary = String(args.summary).slice(0, 180);
      out.push({ name, args: clean });
    } else if (name === 'add_observation') {
      const text = String(args.text || '').trim().slice(0, 180);
      if (text) {
        out.push({
          name,
          args: {
            text,
            source: ['gemini_vision', 'gemini_audio', 'reporter'].includes(args.source)
              ? args.source
              : 'gemini_audio',
            confidence: ['observed', 'reported', 'confirmed'].includes(args.confidence)
              ? args.confidence
              : 'reported'
          }
        });
      }
    } else if (name === 'set_bleeding') {
      if (ALLOWED_BLEEDING.has(args.state)) {
        out.push({
          name,
          args: {
            state: args.state,
            note: args.note ? String(args.note).slice(0, 140) : ''
          }
        });
      }
    } else if (name === 'escalate') {
      out.push({
        name,
        args: {
          reason: String(args.reason || 'Live scene escalation reported').slice(0, 160),
          severity: args.severity === 'high' ? 'high' : 'critical'
        }
      });
    } else if (name === 'show_card') {
      if (ALLOWED_CARDS.has(args.cardId)) {
        out.push({
          name,
          args: {
            cardId: args.cardId,
            reason: args.reason ? String(args.reason).slice(0, 140) : ''
          }
        });
      }
    }
  }
  return out;
}

function applyDeterministicGuardrails(transcript, visionNote, toolCalls, activeIncident) {
  const clean = String(transcript || '').toLowerCase();
  const hasTool = (n) => toolCalls.some((c) => c.name === n);
  let replyHint = '';

  if (/(still\s+bleeding|soaking\s+through|soaked\s+through|bleeding\s+through|won'?t\s+stop|getting\s+worse|spraying|spurting)/i.test(clean)) {
    if (!hasTool('set_bleeding')) {
      toolCalls.push({ name: 'set_bleeding', args: { state: 'soaking', note: transcript.slice(0, 120) } });
    }
    if (!hasTool('escalate')) {
      toolCalls.push({ name: 'escalate', args: { reason: 'Bleeding soaking through or not stopping after pressure', severity: 'critical' } });
    }
    if (!hasTool('show_card')) {
      toolCalls.push({ name: 'show_card', args: { cardId: 'bleeding_soaking', reason: 'Blood soaking through — Add Second Pad' } });
    }
    replyHint = 'Escalated to critical priority. Do not remove the first cloth — place a second clean pad on top and press firmly.';
  } else if (/(embedded|glass|metal|shard|stuck\s+in)/i.test(clean)) {
    if (!hasTool('show_card')) {
      toolCalls.push({ name: 'show_card', args: { cardId: 'bleeding_embedded', reason: 'Possible embedded object reported' } });
    }
    if (!hasTool('add_observation')) {
      toolCalls.push({ name: 'add_observation', args: { text: transcript.slice(0, 160), source: 'gemini_audio', confidence: 'reported' } });
    }
    replyHint = 'Do not pull the object out. Follow the Embedded Object card and press gently around the edges.';
  } else if (/(slowing|bleeding\s+slow|less\s+blood|stopping|calmed)/i.test(clean)) {
    if (!hasTool('set_bleeding')) {
      toolCalls.push({ name: 'set_bleeding', args: { state: 'slowing', note: 'Bleeding slowing under direct pressure' } });
    }
    if (!hasTool('show_card')) {
      toolCalls.push({ name: 'show_card', args: { cardId: 'bleeding_slowing', reason: 'Bleeding slowing — maintain pressure' } });
    }
    replyHint = 'Good, bleeding is slowing. Keep steady pressure until your assigned responder arrives.';
  } else if (/(dizzy|faint|pale|shock|cold\s+sweat|shiver)/i.test(clean)) {
    if (!hasTool('show_card')) {
      toolCalls.push({ name: 'show_card', args: { cardId: 'shock_care', reason: 'Possible shock symptoms reported' } });
    }
    replyHint = 'Help the person lie flat and stay warm. Follow the Suspected Shock card on screen.';
  } else if (/(cut|palm|hand|bleeding|laceration|wound|blood)/i.test(clean)) {
    if (!activeIncident && !hasTool('set_incident')) {
      toolCalls.push({
        name: 'set_incident',
        args: {
          title: 'Severe Palm Laceration — KLH Engineering Block',
          type: 'bleeding',
          severity: 'high',
          bleedingState: 'flowing',
          peopleAffected: 1,
          locationName: 'KLH Engineering Block, Aziznagar',
          summary: transcript.slice(0, 160)
        }
      });
    }
    if (!hasTool('show_card')) {
      toolCalls.push({ name: 'show_card', args: { cardId: 'bleeding_pressure', reason: 'Active cut / bleeding reported' } });
    }
    replyHint = 'Logged on the KLH Command Board. Check nothing is embedded, then apply firm direct pressure with a clean cloth.';
  }

  if (visionNote && !hasTool('add_observation')) {
    toolCalls.push({
      name: 'add_observation',
      args: {
        text: `Edge Vision (AI, unconfirmed): ${visionNote}`.slice(0, 180),
        source: 'gemini_vision',
        confidence: 'observed'
      }
    });
  }

  return replyHint;
}

async function transcribeAudio(ai, audioBase64) {
  const bytes = base64ToUint8Array(audioBase64);
  if (bytes.length === 0 || bytes.length > 2 * 1024 * 1024) {
    return { text: '', model: null };
  }
  const audioArray = Array.from(bytes);
  for (const model of WHISPER_MODELS) {
    try {
      const res = await ai.run(model, { audio: audioArray });
      const text = res && typeof res.text === 'string' ? res.text.trim() : '';
      if (text) return { text, model };
    } catch (_) {}
  }
  return { text: '', model: null };
}

async function inspectSceneImage(ai, imageDataUrl) {
  const cleanUrl = String(imageDataUrl || '').trim();
  if (!cleanUrl.startsWith('data:image/') || cleanUrl.length > 260000) {
    return { note: '', model: null };
  }
  const prompt =
    'DRILL MODE simulated first-aid scene. In ONE concise factual sentence (max 18 words), note whether you see a hand/palm, red mark simulating a cut, or a cloth/pad pressed over it. No medical diagnosis.';

  try {
    const res = await ai.run('@cf/meta/llama-3.2-11b-vision-instruct', {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: cleanUrl } }
          ]
        }
      ],
      max_tokens: 60
    });
    const text =
      (res && typeof res.response === 'string' && res.response) ||
      (res && res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content) ||
      '';
    if (text.trim()) {
      return { note: text.trim().replace(/\s+/g, ' ').slice(0, 140), model: '@cf/meta/llama-3.2-11b-vision-instruct' };
    }
  } catch (_) {}

  try {
    const bytes = base64ToUint8Array(cleanUrl);
    if (bytes.length > 0) {
      const res = await ai.run('@cf/llava-hf/llava-1.5-7b-hf', {
        image: Array.from(bytes),
        prompt,
        max_tokens: 60
      });
      const text = res && (res.description || res.response) ? String(res.description || res.response) : '';
      if (text.trim()) {
        return { note: text.trim().replace(/\s+/g, ' ').slice(0, 140), model: '@cf/llava-hf/llava-1.5-7b-hf' };
      }
    }
  } catch (_) {}

  return { note: '', model: null };
}

export async function runEdgeTriage(env, body = {}) {
  const ai = env && env.AI && typeof env.AI.run === 'function' ? env.AI : null;
  if (!ai) {
    return {
      ok: false,
      available: false,
      provider: 'cloudflare-ai',
      reason: 'Cloudflare Workers AI binding (env.AI) is not enabled.'
    };
  }

  let transcript = typeof body.transcript === 'string' ? body.transcript.trim().slice(0, 500) : '';
  let sttModel = null;
  if (!transcript && typeof body.audioBase64 === 'string' && body.audioBase64.trim()) {
    const stt = await transcribeAudio(ai, body.audioBase64);
    transcript = stt.text;
    sttModel = stt.model;
  }

  let visionNote = '';
  let visionModel = null;
  if (body.analyzeImage && typeof body.imageDataUrl === 'string' && body.imageDataUrl.trim()) {
    const vis = await inspectSceneImage(ai, body.imageDataUrl);
    visionNote = vis.note;
    visionModel = vis.model;
  }

  if (!transcript && !visionNote) {
    return {
      ok: true,
      available: true,
      provider: 'cloudflare-ai',
      sttModel,
      visionModel,
      llmModel: null,
      transcript: '',
      visionNote: '',
      reply: 'No speech detected — try speaking closer to the mic or tap a Stage button below.',
      toolCalls: []
    };
  }

  const activeInc = body.activeIncident && typeof body.activeIncident === 'object' ? body.activeIncident : null;
  const sysPrompt = [
    'You are the ResQLink emergency intake assistant for a simulated KLH Hyderabad first-aid DRILL.',
    'STRICT SAFETY: Never invent medical treatment or diagnoses. Only extract structured intake tool calls and choose one vetted cardId from: bleeding_pressure, bleeding_soaking, bleeding_embedded, bleeding_slowing, shock_care.',
    'Respond with STRICT JSON ONLY (no markdown, no extra text):',
    '{"reply":"1 short calm sentence pointing to the vetted card","toolCalls":[{"name":"set_incident|add_observation|set_bleeding|escalate|show_card","args":{}}]}',
    'Tool arg schemas:',
    '- set_incident: {title, type:"bleeding|trauma|medical|flood|supplies", severity:"low|medium|high|critical", bleedingState:"none|controlled|slowing|flowing|soaking", peopleAffected:1, locationName, summary}',
    '- set_bleeding: {state:"none|controlled|slowing|flowing|soaking", note}',
    '- escalate: {reason, severity:"critical"}',
    '- show_card: {cardId:"bleeding_pressure|bleeding_soaking|bleeding_embedded|bleeding_slowing|shock_care", reason}',
    '- add_observation: {text, source:"gemini_vision|gemini_audio|reporter", confidence:"observed|reported"}'
  ].join('\n');

  const userPrompt = [
    `Active incident: ${activeInc ? JSON.stringify({ id: activeInc.id, title: activeInc.title, severity: activeInc.severity, bleedingState: activeInc.bleedingState }) : 'none (create one with set_incident if an emergency is reported)'}`,
    `Caller speech: ${transcript || '(none)'}`,
    `Camera observation: ${visionNote || '(none)'}`
  ].join('\n');

  let llmModel = null;
  let parsed = null;
  for (const model of LLM_MODELS) {
    try {
      const res = await ai.run(model, {
        messages: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPrompt }
        ],
        max_tokens: 260,
        temperature: 0.1
      });
      const raw =
        (res && typeof res.response === 'string' && res.response) ||
        (res && res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content) ||
        '';
      parsed = extractJsonObject(raw);
      llmModel = model;
      if (parsed) break;
    } catch (_) {}
  }

  const toolCalls = sanitizeToolCalls(parsed && parsed.toolCalls);
  const replyHint = applyDeterministicGuardrails(transcript, visionNote, toolCalls, activeInc);
  const reply =
    (parsed && typeof parsed.reply === 'string' && parsed.reply.trim().slice(0, 220)) ||
    replyHint ||
    'Intake updated on the KLH Command Board. Follow the vetted first-aid card on screen.';

  return {
    ok: true,
    available: true,
    provider: 'cloudflare-ai',
    sttModel,
    visionModel,
    llmModel,
    transcript,
    visionNote,
    reply,
    toolCalls
  };
}
