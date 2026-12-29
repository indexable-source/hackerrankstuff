# ResQLink — Emergency Resource Coordination Platform (KLH Hyderabad Demo)

**One shared live board for emergencies:** Report -> Prioritize -> Compare Coverage Cost -> Dispatch -> Live Scene Escalation -> Resolve & Free Unit.

Built as a lightweight, zero-bloat prototype modeled on a single Cloudflare Worker + SQLite Durable Object (`resqlink-demo`) serving a projector-ready Desktop Command Board plus two dedicated zero-Gradle Android APKs tailored to the exact demo hardware:

| Role | Target Device | App / Route | What It Does |
|---|---|---|---|
| **Operator (Command)** | Laptop / Projector | `/` (Desktop Web) | KLH Hyderabad tactical map, deterministic priority queue with explainable reasons, **Coverage Cost comparison** (*"What does this dispatch cost us?"*), live 1fps Reporter front-cam feed, operator messaging, audit timeline + Rewind slider, Judge QR |
| **Reporter (Scene Helper)** | **Android 13** phone | `ResQLink-Reporter.apk` or `/reporter` | **Front-camera** live viewfinder (`facingMode: 'user'`), Gemini Live multimodal intake (mic + 1fps frames via Worker ephemeral tokens), on-device tap-to-anchor **"PRESS HERE"** ring with occlusion hold + 10:00 timer, vetted NHS/St John first-aid cards read aloud, 1-tap fallback & Rehearsal mode, `Call 112` |
| **Responder (Field Unit)** | **Android 8.1** phone | `ResQLink-Responder.apk` or `/responder` | Ultra-light ES2015-safe dispatch screen (zero camera/mic), fixed base -> suggested KLH road route (OpenRouteService + cached corridors), simulated fast-forward drive, native buzzer + TTS alert when scene escalates, first-aid steps taken, operator messages, status flow (`Accept` -> `En Route` -> `On Site` -> `Resolved`) |

> **Prototype & Drill Notice:** All runs display a `DRILL` badge. Gemini Live performs intake & structured tool calls only — first-aid instructions are pre-written reference cards (adapted from NHS/St John guidance). Coverage estimates, traffic speeds, and agency status chips (`Hospital` / `Police` / `Campus Security`) are explicitly labelled as **simulated**.

---

## The Differentiator: Two Connected Moments

1. **"What does this dispatch cost us?" (Coverage-Aware Dispatch)**
   - Generic dispatch apps blindly send the closest ambulance.
   - Hovering over **`AMB-01` (TSPA Medical Post, ~5 min to KLH)** turns **TSPA / ORR** and **Himayat Sagar** zones from **Emerald -> Crimson RED** (coverage drops from ~4m to 13–15m).
   - Hovering over **`AMB-02` (Gandipet Hub, ~8 min to KLH)** shows it is only ~3 min slower while leaving **0 zones uncovered** — automatically suggested with a plain-English explanation (and a transparent *Critical Override* flag if bleeding is actively soaking through).
2. **"The person at the scene updates the queue just by talking."**
   - The helper shows a staged red-marker palm cut on the Android 13 front camera and says *"It's still bleeding / soaking through"* (or taps the 1-tap fallback button).
   - Gemini Live calls `set_bleeding(soaking)` / `escalate`, deterministic rules jump the incident's priority score to **CRITICAL**, and **all three screens react simultaneously** (projector queue flashes crimson, Android 8.1 Responder phone buzzes & speaks the alert, Reporter displays the *Add Second Pad* card).

---

## 2-Minute Live Demo Run of Show

| Time | Action | What Judges See |
|---|---|---|
| `0:00` | Open `/` on projector | Busy KLH Hyderabad control room with 3 queued incidents and 5 green coverage zones |
| `0:10` | Helper on Android 13 Reporter speaks *"My friend cut his palm badly at KLH"* (or taps `1. Report Hand Cut`) | Incident appears on KLH Campus, jumps to `#1` with explainable priority reasons |
| `0:25` | Tap wound on front camera | Pulsing **"PRESS HERE"** ring + 10:00 timer locks on (holds position when pressing hand covers cut); NHS/St John card reads aloud; 1fps feed appears on projector |
| `0:45` | Operator hovers `AMB-01` vs `AMB-02` and assigns `AMB-02` | TSPA & Himayat Sagar flash red on `AMB-01`, stay green on `AMB-02`; Responder's Android 8.1 phone buzzes with the KLH route |
| `1:05` | Helper swaps to stained cloth & says *"It's soaking through!"* (or taps `2. Still Bleeding`) | Priority jumps to CRITICAL; all 3 screens react at once; Android 8.1 phone buzzes + speaks escalation |
| `1:25` | Operator sends message + taps **Fast-Forward Drive (Sim)** | Responder marker glides along KLH road polyline; live ETA updates |
| `1:45` | Responder taps **Mark Resolved** | Unit freed back to base, kit count drops (`5/5 -> 4/5`), coverage restored; drag **Rewind Slider** to replay the audit trail |

---

## Quick Local Verification (No Cloudflare Account Needed)

```bash
npm install
npm test              # Runs pure core tests + Worker Durable Object SQLite & WS tests
npm run dev           # Starts local Worker + web UIs at http://localhost:8787
```

Open:
- Desktop Command Board: `http://localhost:8787/`
- Android 13 Reporter: `http://localhost:8787/reporter`
- Android 8.1 Responder: `http://localhost:8787/responder`

---

## Deploying to Your Separate Cloudflare Account & Building Both APKs

See **[docs/SETUP_SEPARATE_CLOUDFLARE.md](docs/SETUP_SEPARATE_CLOUDFLARE.md)** for the exact 5-minute setup using GitHub Secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SITE_URL`, optional `GEMINI_API_KEY` & `ORS_API_KEY`). Local deploys are guarded by `scripts/safe-deploy.mjs` so your personal Cloudflare login is never touched.
