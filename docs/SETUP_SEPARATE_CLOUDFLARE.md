# Deploying ResQLink to a Separate Cloudflare Account

This guide deploys **ResQLink** (`resqlink-demo`) to your **separate** Cloudflare account using GitHub Actions on `indexable-source/hackerrankstuff`, without ever touching your personal Cloudflare login on your laptop.

---

## 1. Create a Scoped API Token in Your Separate Cloudflare Account

1. Open an **Incognito / separate browser profile** and sign into your **separate** Cloudflare account at <https://dash.cloudflare.com>.
2. If this account has never deployed a Worker before:
   - Go to **Workers & Pages** in the left sidebar and claim your free `*.workers.dev` subdomain (e.g., `resqlink-klh.workers.dev`). No credit card is required for Workers + SQLite Durable Objects on the free plan.
3. Copy your **Account ID**:
   - On the Cloudflare Dashboard home or Workers & Pages overview, copy the 32-character **Account ID** from the right sidebar.
4. Create an API Token:
   - Go to **My Profile -> API Tokens -> Create Token**.
   - Pick the **Edit Cloudflare Workers** template.
   - Under **Account Resources**, select **Include -> \<your separate account\>**.
   - Click **Continue to summary -> Create Token**, and copy the token once.

---

## 2. Add Secrets & Variables in `indexable-source/hackerrankstuff` (GitHub Web UI)

Open `https://github.com/indexable-source/hackerrankstuff/settings/secrets/actions` in your browser (signed in as `indexable-source`).

### Repository Secrets (**Secrets** tab -> New repository secret)

| Secret Name | Required? | Value |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | **Yes** | API token from your separate Cloudflare account (Step 1) |
| `GEMINI_API_KEY` | Optional (for live voice/cam AI) | Free-tier API key from <https://aistudio.google.com/apikey> (kept only on the Worker; never put in any APK!) |
| `ORS_API_KEY` | Optional (for live street routing) | Free API key from <https://openrouteservice.org> (if omitted, KLH Hyderabad cached road corridors are used automatically) |
| `APK_KEYSTORE_B64` | Optional (for consistent Release APK upgrades) | Base64 of your Android signing keystore (`release.yml` falls back to a build key if omitted) |
| `APK_KEYSTORE_PASS` | Optional | Password for `APK_KEYSTORE_B64` |

### Repository Variables (**Variables** tab -> New repository variable)

| Variable Name | Required? | Example Value |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | **Yes** | 32-character Account ID from your separate Cloudflare account |
| `SITE_URL` | **Yes** | `https://resqlink-demo.<your-separate-subdomain>.workers.dev` (no trailing slash) |

---

## 3. Trigger First Deploy & Build Both Android APKs

1. Push to `main` (or click **Actions -> CI -> Run workflow** on GitHub).
2. GitHub Actions automatically:
   - Runs all unit & Durable Object SQLite tests (`npm run test:core`, `npm run test:worker`) and verifies Android 8.1 ES2015 compatibility.
   - Builds BOTH zero-Gradle Android APKs with `SITE_URL` baked in:
     - `ResQLink-Reporter.apk` (Android 13 — front camera + mic + Gemini Live + wound ring)
     - `ResQLink-Responder.apk` (Android 8.1 — lightweight map + buzzer/TTS + zero camera/mic)
   - Deploys the Cloudflare Worker (`resqlink-demo`) and static web dashboard to your **separate** Cloudflare account.
   - Syncs `GEMINI_API_KEY` and `ORS_API_KEY` (if configured) to Cloudflare Worker secrets automatically.
   - Hosts both APKs directly on your Worker site so you can install them on phones with one tap!

---

## 4. Install on Both Demo Phones

- **Android 13 Phone (Reporter — Front Camera):**
  Open `https://resqlink-demo.<your-subdomain>.workers.dev/ResQLink-Reporter.apk` in Chrome, tap **Install**, open **ResQLink Reporter**, and allow Camera + Mic + Location when prompted.
- **Android 8.1 Phone (Responder / Dispatcher):**
  Open `https://resqlink-demo.<your-subdomain>.workers.dev/ResQLink-Responder.apk` in Chrome, allow "Install unknown apps" if asked, tap **Install**, and open **ResQLink Responder**. Select `AMB-01` or `AMB-02` at the top.
- **Laptop / Projector (Command Board):**
  Open `https://resqlink-demo.<your-subdomain>.workers.dev/` in Chrome/Edge. Click **Judge QR** to let judges scan and file live test reports from their own phones.

---

## 5. Local Deploy Guard (Why Your Personal Cloudflare Account Stays Untouched)

If you ever run `npm run deploy` locally on your laptop, `scripts/safe-deploy.mjs` **refuses to run** unless BOTH `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are explicitly provided via environment variables or a gitignored `.env.cf.local` file. It never falls back to your laptop's ambient `wrangler login` session.

```dotenv
# Optional local-only file: .env.cf.local (gitignored!)
CLOUDFLARE_API_TOKEN=your-separate-account-token
CLOUDFLARE_ACCOUNT_ID=your-separate-account-id
```
