# Set up ResQLink for the first time

Get your own copy online, then try it with a laptop and two phones. You do not need the Android apps. A phone browser works too.

**You need:**

- A free [Cloudflare account](https://dash.cloudflare.com/sign-up)
- [Node.js](https://nodejs.org) 22 or newer, and [Git](https://git-scm.com)
- Optional: a [Gemini API key](https://aistudio.google.com/apikey) for live voice

## Part 1: Put it online

**1. Download the code**

```bash
git clone https://github.com/indexable-source/hackerrankstuff.git
cd hackerrankstuff
npm ci
```

**2. Get two things from Cloudflare**

- **Account ID:** open **Workers & Pages** and copy it from that page. If Cloudflare asks you to pick a `workers.dev` name, pick any.
- **API token:** open **My Profile > API Tokens > Create Token**. Use the **Edit Cloudflare Workers** template, choose your account, create the token and copy it.

**3. Save them in a file**

In the project folder, make a file named `.env.cf.local`:

```
CLOUDFLARE_API_TOKEN=your-token
CLOUDFLARE_ACCOUNT_ID=your-account-id
```

Keep this file private. Git already ignores it.

**4. Put it online**

```bash
npm run deploy
```

Your web address appears near the end. It looks like `https://resqlink-demo.your-name.workers.dev`.

**5. Add live voice (optional)**

```bash
npm run secret:put -- GEMINI_API_KEY
```

Paste your Gemini key when asked. If you skip this, voice still works, but you tap to talk and wait for each answer.

**6. Check it**

Open your address with `/api/health` at the end. If you see `"ok":true`, it works. A new address can take a few minutes to start.

## Part 2: Try it

Open these, and allow the camera, microphone and location when asked:

| Device | Address |
|---|---|
| Laptop | `https://YOUR-ADDRESS/` |
| Phone 1, reporter | `https://YOUR-ADDRESS/reporter` |
| Phone 2, responder | `https://YOUR-ADDRESS/responder` |

1. **Phone 2:** choose **AMB-01**.
2. **Phone 1:** tap **Talk to get help** and say what happened, or tap **Type instead**.
3. **Laptop:** click the report, then press **Send** next to **AMB-01**.
4. **Phone 2:** tap **Accept job**, **Start driving**, **I have arrived**, then **Job done** twice.
5. **Laptop:** press **Clear board** to start again.

If both phones are in the same room, the route becomes almost zero after **Start driving**. That is normal, because it uses real GPS.

## Part 3: Make the Android apps (optional)

GitHub builds them for you.

1. Fork this repository.
2. In your fork, open **Settings > Secrets and variables > Actions > Variables**. Add `SITE_URL` with your web address and no slash at the end.
3. Open **Actions** and enable workflows if asked.
4. Choose **Release > Run workflow**, type a new tag such as `v1.0.0`, and run it.
5. Download both APKs from your fork's **Releases** page and open them on your phones.

Android may warn you because the apps are not from the Play Store. If an update does not install, uninstall the old app first.

## Something is wrong?

| Problem | Try this |
|---|---|
| Deploy says a variable is missing | Check the `.env.cf.local` file. |
| No camera or microphone | Use the `https://` address and allow both in phone settings. |
| The button says "Tap to talk" | Live voice is not available. Check your Gemini key and its limits. |
| The pin is in the wrong place | Turn on location on the reporter phone. |
| The Android app shows an error page | Check `SITE_URL`, then build the apps again. |

## Use your own city

Edit the map centre (`SITE_META`), areas (`ZONES`) and units (`DEFAULT_UNITS`) in `web/shared/core.js`. Run `npm run deploy`, then press **Clear board**.

The tests expect the original location. Update them too, or the Android build will stop.

## Stay safe

There is no login. Anyone with your link can see the camera and locations. Use it only for demos, with no real patient details. On Gemini's free tier, Google may use what you send to improve its products.

## Turn it off

In Cloudflare, open **Workers & Pages > resqlink-demo > Settings** and delete it. This also deletes its data. Then delete your token under **My Profile > API Tokens**.
