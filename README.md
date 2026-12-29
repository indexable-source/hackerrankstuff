# ResQLink

A live emergency coordination board. Someone reports an emergency from a phone, a dispatcher sends a unit from the web, and the responder gets the job on a second phone.

> **Status: concluded (29 December 2026).** The project worked and is finished. The live demo is switched off and no further updates are planned. The code stays here so that anyone can host a copy. See the **[setup guide](docs/SETUP_SEPARATE_CLOUDFLARE.md)**.

> **This is a prototype.** Do not use it for real emergencies. Call your local emergency number.

Built by [indexable-source](https://github.com/indexable-source) for a hackathon, set around KLH Bowrampet in Hyderabad.

## The three screens

| Who | Where | What they do |
|---|---|---|
| Reporter | `/reporter` or the Android app | Says what happened. The AI files the report. The phone sends its camera picture and GPS position, and shows first-aid steps one at a time. |
| Dispatcher | `/` in a desktop browser | Sees reports by priority, the live camera picture and the map. Sends a unit and messages the crew. |
| Responder | `/responder` or the Android app | Gets the job, the route and an alert. Updates the status and shares GPS while driving. |

## What makes it different

- **Reporting by voice.** If the caller says "it's still bleeding", the priority changes on the board.
- **The cost of each dispatch.** Before you send a unit, the board shows which areas lose cover.
- **Fixed first-aid text.** The app shows steps written in advance. The AI is told to choose a card and not to invent treatment.

## What was tested

These parts worked on the live site, tested in a desktop browser with a test camera and a recorded voice:

- A spoken or typed report appeared on the board with its GPS position.
- Camera pictures reached the dispatcher and the responder, about one each second.
- A unit was sent, followed a road route and moved with GPS.
- A dropped voice call reconnected.

The final "Job done" tap and the Android install were not formally tested.

## Known limits

- There is no login. Anyone with the link can see reports, send units and clear the board.
- Travel times are estimates and do not include live traffic.
- The three units and their starting points are examples, set in `web/shared/core.js`.
- The Android apps are thin wrappers around the website, so they need internet.
- The APKs on the Releases page point to the old demo, which is off. Build your own with the setup guide.

## How it is built

- One Cloudflare Worker with a SQLite Durable Object stores the data and updates the screens live.
- Voice uses Gemini Live. Cloudflare Workers AI is the backup.
- Maps use OpenFreeMap and OpenStreetMap data. Routes use the public OSRM server.
- The screens are plain HTML, CSS and JavaScript.

| Folder | Contents |
|---|---|
| `web/` | The three screens and shared logic |
| `worker/` | Server code and tests |
| `android/` | The two Android apps |
| `docs/` | Setup guide and the screen mockup |

## License

See [LICENSE](LICENSE).
