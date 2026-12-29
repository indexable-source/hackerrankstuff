# Host and use ResQLink for the first time

You will put your own copy online, then try it with two phones and a laptop. The Android apps are optional, because everything also works in a phone browser.

## What you need

- A free [Cloudflare account](https://dash.cloudflare.com/sign-up)
- [Node.js](https://nodejs.org) 22 or newer, and [Git](https://git-scm.com)
- Optional: a [Gemini API key](https://aistudio.google.com/apikey) for live voice. Without it, voice uses the slower tap-to-talk backup.

Free plans have daily limits. Check the current limits on each provider's website.

## Part 1: Put it online

### 1. Get the code

```bash
git clone https://github.com/indexable-source/hackerrankstuff.git
cd hackerrankstuff
npm ci
```

### 2. Get your Cloudflare details

1. Open **Workers & Pages** in the Cloudflare dashboard. If asked, choose your free `workers.dev` name.
2. Copy your **Account ID** from that page.
3. Open **My Profile > API Tokens > Create Token** and choose the **Edit Cloudflare Workers** template.
4. Under **Account Resources**, choose your account. Create the token and copy it.

### 3. Save them on your computer

Create a file named `.env.cf.local` in the project folder:

```
CLOUDFLARE_API_TOKEN=paste-your-token
CLOUDFLARE_ACCOUNT_ID=paste-your-account-id
```

Git ignores this file. Never commit it or share it. The deploy command uses only these details, not any other Cloudflare login on your computer.

### 4. Deploy

```bash
npm run deploy
```

The last lines show your address, for example `https://resqlink-demo.your-name.workers.dev`.

### 5. Turn on live voice (optional)

```bash
npm run secret:put -- GEMINI_API_KEY
```

Paste your key when asked. It is stored on Cloudflare, not in the apps.

### 6. Check it

Open `https://YOUR-ADDRESS/api/health`. You should see `"ok":true`. If you added a Gemini key, you should also see `"geminiConfigured":true`.

## Part 2: Use it

| Device | Open |
|---|---|
| Laptop | `https://YOUR-ADDRESS/` |
| Reporter phone | `https://YOUR-ADDRESS/reporter` |
| Responder phone | `https://YOUR-ADDRESS/responder` |

Allow the camera, microphone and location when the phones ask.

1. **Responder phone:** choose a unit, for example AMB-01.
2. **Reporter phone:** tap **Talk to get help** and say what happened. You can also tap **Type instead**.
3. **Laptop:** select the new report. Check the camera picture, then press **Send** next to the unit you chose on the responder phone.
4. **Responder phone:** tap **Accept job**, **Start driving**, **I have arrived**, then **Job done**. Tap again to confirm.
5. **Laptop:** press **Clear board** to start again.

The unit starts at its set position. After **Start driving**, it uses the phone's real GPS. If both phones are in the same room, the route is almost zero.

## Part 3: Make the Android apps (optional)

GitHub builds them, so you do not need Android Studio. The APKs on the original Releases page do not work, because they point to the old demo.

1. Fork the repository on GitHub.
2. In your fork, open **Settings > Secrets and variables > Actions > Variables**.
3. Add a variable named `SITE_URL` with your address from Part 1, without a slash at the end.
4. Open the **Actions** tab and enable workflows if GitHub asks.
5. Choose **Release > Run workflow**, enter a new tag such as `v1.0.0`, and run it.
6. When it finishes, download both APKs from your fork's **Releases** page to the phones and open them.

Android may warn you because the apps are not from the Play Store. The Reporter app needs Android 6 or newer. The Responder app needs Android 5 or newer.

Each release can have a new signing key. If an update does not install, uninstall the old app first.

## Change the location

Edit `web/shared/core.js`, then run `npm run deploy` again:

- `SITE_META`: the name and centre of the map
- `ZONES`: the areas that need cover
- `DEFAULT_UNITS`: the units and their starting points

Then press **Clear board** to load the new units. The tests check the original Bowrampet positions, so update them too if you build the Android apps.

## If something does not work

| Problem | Try this |
|---|---|
| Deploy says a variable is missing | Check the name and contents of `.env.cf.local`. |
| The page does not open after the first deploy | Wait a few minutes. A new `workers.dev` address can take time to start. |
| No camera or microphone | Use the `https://` address and allow both in the phone settings. |
| The voice button says "Tap to talk" | The backup is active. Check your Gemini key and its limits. |
| The pin is in the wrong place | Turn on location. Without GPS, the pin sits at the map centre. |
| The Android app shows an error page | Check `SITE_URL`, then build the apps again. |

## Before you share the link

There is no login. Anyone with the link can see camera pictures and locations, and can clear the board. Use it only for demos, and do not use real patient details. On Gemini's free tier, Google may use what you send to improve its products.

## Turn it off

```bash
npx wrangler delete --config worker/wrangler.toml
```

Wrangler uses your normal Cloudflare login here, not `.env.cf.local`, so check the account name before you confirm. You can also delete `resqlink-demo` in the dashboard under **Workers & Pages**. This also deletes its stored data. Then delete the API token under **My Profile > API Tokens**.
