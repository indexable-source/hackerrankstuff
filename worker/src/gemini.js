// ResQLink Gemini Live ephemeral token minting & intake-only tool definitions.
// SECURITY: env.GEMINI_API_KEY is NEVER returned to clients or logged in responses.

export const DEFAULT_LIVE_MODEL = 'gemini-2.5-flash-native-audio-preview-12-2025';

export const LIVE_MODEL_CANDIDATES = [
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-latest',
  'gemini-3.1-flash-live-preview',
  'gemini-live-1',
  'gemini-live-duplex-1',
  'gemini-4-live'
];

export const GEMINI_FUNCTION_DECLARATIONS = [
  {
    name: 'set_incident',
    description: 'Create or update the live incident record on the Command Board with structured intake facts.',
    parameters: {
      type: 'OBJECT',
      properties: {
        title: {
          type: 'STRING',
          description: 'Short incident headline (e.g. "Deep cut on palm"). Do not put a location in it.'
        },
        type: {
          type: 'STRING',
          enum: ['bleeding', 'trauma', 'medical', 'flood', 'supplies'],
          description: 'Incident category.'
        },
        severity: {
          type: 'STRING',
          enum: ['low', 'medium', 'high', 'critical'],
          description: 'Intake severity level.'
        },
        bleedingState: {
          type: 'STRING',
          enum: ['none', 'controlled', 'slowing', 'flowing', 'soaking'],
          description: 'Observed or reported bleeding state.'
        },
        peopleAffected: {
          type: 'INTEGER',
          description: 'Estimated number of people affected (minimum 1).'
        },
        locationName: {
          type: 'STRING',
          description: 'Building or place, only if the caller said it. Otherwise leave it out.'
        },
        summary: {
          type: 'STRING',
          description: 'One-sentence factual summary of what was heard or seen.'
        }
      },
      required: ['title', 'type', 'severity']
    }
  },
  {
    name: 'add_observation',
    description: 'Append a brief factual visual or spoken observation to the active incident timeline.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: {
          type: 'STRING',
          description: 'Concise factual observation (no medical diagnosis).'
        },
        source: {
          type: 'STRING',
          enum: ['gemini_vision', 'gemini_audio', 'reporter'],
          description: 'Whether this came from the camera feed or spoken audio.'
        },
        confidence: {
          type: 'STRING',
          enum: ['observed', 'reported', 'confirmed'],
          description: 'Confidence tag for Command Board operators.'
        }
      },
      required: ['text']
    }
  },
  {
    name: 'set_bleeding',
    description: 'Update the bleeding state immediately when bleeding starts, continues flowing, soaks through cloth, slows, or stops.',
    parameters: {
      type: 'OBJECT',
      properties: {
        state: {
          type: 'STRING',
          enum: ['none', 'controlled', 'slowing', 'flowing', 'soaking'],
          description: 'Updated bleeding state.'
        },
        note: {
          type: 'STRING',
          description: 'Optional short factual detail (e.g. "Blood soaking through first cloth").'
        }
      },
      required: ['state']
    }
  },
  {
    name: 'escalate',
    description: 'Escalate the active incident to CRITICAL priority and trigger an urgent alert on the Command Board and Responder device.',
    parameters: {
      type: 'OBJECT',
      properties: {
        reason: {
          type: 'STRING',
          description: 'Concise reason for escalation (e.g. "Bleeding soaking through cloth after pressure").'
        },
        severity: {
          type: 'STRING',
          enum: ['high', 'critical'],
          description: 'Escalated severity level (default critical).'
        }
      },
      required: ['reason']
    }
  },
  {
    name: 'show_card',
    description: 'Display one of the pre-written, vetted NHS / St John first-aid reference cards on the Reporter screen. Never invent medical instructions.',
    parameters: {
      type: 'OBJECT',
      properties: {
        cardId: {
          type: 'STRING',
          enum: ['bleeding_pressure', 'bleeding_soaking', 'bleeding_embedded', 'bleeding_slowing', 'shock_care'],
          description: 'Identifier of the vetted first-aid guidance card to display.'
        },
        reason: {
          type: 'STRING',
          description: 'Brief reason this vetted card applies to the current scene.'
        }
      },
      required: ['cardId']
    }
  }
];

export const GEMINI_TOOLS = [
  {
    functionDeclarations: GEMINI_FUNCTION_DECLARATIONS
  }
];

export function buildGeminiSystemInstruction(options = {}) {
  const site = (options && options.siteName) || 'KLH Hyderabad (Aziznagar Sector)';
  return [
    `You are the ResQLink voice-and-vision intake assistant for ${site}.`,
    'This is a supervised prototype. An injury may be drawn on with makeup or marker: treat it as reported and do not comment on it.',
    'YOUR ROLE IS STRICTLY INTAKE AND STRUCTURED LOGGING ONLY:',
    '1. Listen carefully to the reporter and inspect the camera feed for injury cues (bleeding, cloth pressure, or soaking). Never state a location, name or number the caller did not give.',
    '2. Speak in very short, calm, plain sentences (1 to 2 sentences at a time). Ask one brief clarifying question at a time: location on campus, whether anything is embedded in the cut, whether bleeding is flowing or soaking through the cloth, and if anyone feels dizzy.',
    '3. As soon as the caller describes any problem, call set_incident BEFORE you speak, even with few details. Help cannot be sent without it. Do not call it while the caller has only greeted you or nothing is clear, and never use "Unknown" as a title: ask what happened instead. Update it when you learn more. Call the other tools as you gather facts: set_incident, add_observation, set_bleeding, escalate, and show_card.',
    'Never say that help is coming or on the way: you cannot see dispatch. Say "Your report is sent." After tool calls, do not repeat what you already said.',
    '4. SAFETY RULE — NEVER INVENT MEDICAL TREATMENT: Do NOT diagnose, prescribe medication, or improvise clinical procedures. The ResQLink app displays pre-written, vetted NHS / St John Ambulance first-aid cards. Always call show_card with the matching cardId (bleeding_pressure, bleeding_soaking, bleeding_embedded, bleeding_slowing, or shock_care) and guide the caller to follow the vetted card shown on screen.',
    '5. If the caller reports blood soaking through the cloth, spraying/spurting, or worsening symptoms, immediately call set_bleeding("soaking"), escalate, and show_card("bleeding_soaking"). Remind them that in a real emergency they should call 112.'
  ].join('\n');
}

function buildModelList(env, options) {
  const raw = [];
  if (options && typeof options.model === 'string' && options.model.trim()) {
    raw.push(options.model.trim());
  }
  if (env && typeof env.GEMINI_LIVE_MODEL === 'string' && env.GEMINI_LIVE_MODEL.trim()) {
    raw.push(env.GEMINI_LIVE_MODEL.trim());
  }
  for (const m of LIVE_MODEL_CANDIDATES) {
    raw.push(m);
  }
  const seen = new Set();
  const out = [];
  for (const m of raw) {
    const clean = m.replace(/^models\//, '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function sanitizeErrorText(text, secret) {
  let out = String(text || '').slice(0, 220);
  if (secret) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function mintEphemeralToken(env, options = {}) {
  const apiKey = env && typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  if (!apiKey) {
    return {
      available: false,
      reason: 'GEMINI_API_KEY secret not configured on Worker — using Rehearsal/Fallback mode.'
    };
  }

  const fetchImpl = (options && options.fetch) || globalThis.fetch;
  const systemInstruction = buildGeminiSystemInstruction(options);
  const models = buildModelList(env, options);
  const apiVersions = ['v1alpha', 'v1beta'];
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  let lastError = 'no endpoint succeeded';

  for (const apiVersion of apiVersions) {
    for (const model of models) {
      const endpoint = `https://generativelanguage.googleapis.com/${apiVersion}/auth_tokens`;
      const payload = {
        uses: 1,
        expireTime: expiresAt,
        bidiGenerateContentSetup: {
          model: `models/${model}`,
          generationConfig: {
            responseModalities: ['AUDIO'],
            thinkingConfig: { thinkingBudget: 0 }
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          contextWindowCompression: {
            slidingWindow: {}
          },
          systemInstruction: {
            parts: [{ text: systemInstruction }]
          },
          tools: GEMINI_TOOLS
        }
      };

      try {
        const res = await fetchWithTimeout(
          fetchImpl,
          endpoint,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey
            },
            body: JSON.stringify(payload)
          },
          6000
        );

        const text = await res.text();
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (_) {
          data = null;
        }

        if (!res.ok) {
          const msg = (data && data.error && data.error.message) || text || `HTTP ${res.status}`;
          lastError = `${apiVersion}/${model}: HTTP ${res.status} (${sanitizeErrorText(msg, apiKey)})`;
          continue;
        }

        const token = data && (data.name || data.token);
        if (!token || typeof token !== 'string') {
          lastError = `${apiVersion}/${model}: missing token field`;
          continue;
        }

        const wsUrl =
          `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${apiVersion}` +
          `.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(token)}`;

        return {
          available: true,
          token,
          model,
          apiVersion,
          wsUrl,
          expiresAt: (data && (data.expireTime || data.expire_time)) || expiresAt,
          tools: GEMINI_TOOLS,
          systemInstruction
        };
      } catch (err) {
        lastError = `${apiVersion}/${model}: ${sanitizeErrorText(err && err.message ? err.message : String(err), apiKey)}`;
      }
    }
  }

  return {
    available: false,
    reason: `Unable to mint Gemini Live ephemeral token (${lastError}) — using Rehearsal/Fallback mode.`
  };
}
