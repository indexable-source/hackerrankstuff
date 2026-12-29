# ResQLink

Report an emergency by talking to your phone. A dispatcher sees it on a map and sends help. The responder gets the job on their phone.

**Status: finished.** It worked, the live demo is now off, and there will be no more updates. You can still [host your own copy](docs/SETUP_SEPARATE_CLOUDFLARE.md).

**This is a hackathon prototype. Never use it for a real emergency.**

## How it works

1. **Someone reports.** They tap one button and say "my friend cut his palm". The AI writes the report. The phone sends its location and camera pictures, and shows first-aid steps.
2. **A dispatcher sends help.** The web page shows the report, the camera and a map. It also shows which areas lose cover if you send each unit.
3. **A responder goes.** Their phone buzzes, shows the route and shares their location while they drive.

If the caller says "it's still bleeding", the report becomes more urgent for everyone.

## Run your own

You need a free Cloudflare account, Git and Node.js 22 or newer.

```bash
git clone https://github.com/indexable-source/hackerrankstuff.git
cd hackerrankstuff
npm ci
```

Then add your Cloudflare details and run `npm run deploy`. The [setup guide](docs/SETUP_SEPARATE_CLOUDFLARE.md) explains each step, including the Android apps.

## Good to know

- There is no login. Anyone with the link can see and change everything.
- Travel times are estimates.
- It worked on the live site in browser tests. The last "Job done" tap and the Android install were not formally tested.
- The Android apps on the Releases page no longer work, because the old demo is off. The guide shows how to build new ones.

## What is inside

| Folder | What it is |
|---|---|
| `web/` | The three screens |
| `worker/` | The server (Cloudflare Workers) |
| `android/` | The two Android apps |
| `docs/` | The setup guide |

Voice uses Gemini Live. Maps use OpenFreeMap and OpenStreetMap.

Built by [indexable-source](https://github.com/indexable-source). See the [license](LICENSE).

---

my fastest vibe coding time to ship these did in under 40 min. holy trinity of subagents smart models and delusional vibecoding. dont use this it is slop
