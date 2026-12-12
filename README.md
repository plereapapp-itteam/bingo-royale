# 👑 BINGO ROYALE

BINGO ROYALE is a real-time multiplayer 75-ball Bingo game for up to 10 players. It runs on **Cloudflare Workers + Durable Objects**, and you can serve the frontend from **Cloudflare Pages** or from the Worker itself.

- Private rooms with six-character codes and share links
- A host dashboard with START, DRAW BALL, AUTO DRAW (5/10/15/20 s), PAUSE, RESUME, END ROUND, NEXT ROUND, RESTART and END GAME
- The host can watch every player's card and marks, plus a log of Bingo claims showing which were valid
- The server checks every Bingo against the player's card, the balls drawn so far, the player's marks and the round's pattern
- Patterns: Any Line, Horizontal, Vertical, Diagonal, Four Corners, Full Card / Blackout
- Scoring: 100 / 70 / 50 points for the first three winners, then 25 for each later winner. Scores carry across rounds.
- If a player refreshes or switches device they get their same seat and card back. Duplicate names and duplicate tabs are blocked.
- Visuals: animated ball machine, voice announcer, synthesised sound effects with mute, confetti and fireworks
- Installable as a PWA and responsive on desktop, tablet, Android and iPhone

---

## Project structure

```
bingo-royale/
├── wrangler.jsonc        Worker + Durable Object + static assets config
├── package.json          npm scripts (dev / deploy)
├── src/
│   ├── worker.js         HTTP API + BingoRoom Durable Object (WebSockets, alarms, rules)
│   └── game.js           Pure game rules: cards, patterns, scoring, validation
└── public/               Frontend (deploy this folder to Pages)
    ├── index.html
    ├── style.css
    ├── app.js
    ├── config.js         ← where the frontend finds the backend
    ├── manifest.json     PWA manifest
    ├── sw.js             Service worker
    └── icons/            App icons
```

### How it works

| Piece | Role |
|---|---|
| **Worker** (`src/worker.js`) | `POST /api/rooms` creates a room, `GET /api/rooms/:code` checks one, and `GET /api/rooms/:code/ws` opens the WebSocket. |
| **Durable Object `BingoRoom`** | Each room code gets one instance. It holds the authoritative state (players, cards, balls, scores, history) in SQLite-backed storage and accepts hibernatable WebSockets. It uses **alarms** to run the automatic draw timer, so every device gets the same ball at the same moment. |
| **Host token** | A random 48-character secret is returned only to the room creator. It is required for every host command. |
| **Player token** | Each device stores a random token per room. On reconnect it maps back to the same seat and card. |

---

## Prerequisites

- A free **Cloudflare account**: https://dash.cloudflare.com/sign-up
- A **GitHub account**
- **Node.js 18 or newer**: https://nodejs.org (includes `npm`)
- **Git**: https://git-scm.com

---

## 1 · Create the GitHub repository

1. On GitHub, click **New repository**, name it `bingo-royale`, and set it to Public or Private.
2. Don't add a README, .gitignore or license. The project already has them.
3. Click **Create repository** and copy the repository URL.

## 2 · Upload the project files

Unzip the project, open a terminal **inside the `bingo-royale` folder**, and run:

```bash
git init
git add .
git commit -m "BINGO ROYALE initial commit"
git branch -M main
git remote add origin https://github.com/<YOUR-USERNAME>/bingo-royale.git
git push -u origin main
```

> Prefer not to use the command line? On the new repository page, click **uploading an existing file** and drag in everything inside the folder, including `src/` and `public/`. Then commit.

## 3 · Create the Cloudflare Worker (multiplayer backend)

```bash
npm install              # installs wrangler locally
npx wrangler login       # opens the browser to authorise your Cloudflare account
npx wrangler deploy      # builds and deploys the Worker + Durable Object + assets
```

When it finishes, Wrangler prints the Worker URL, for example:

```
https://bingo-royale.<your-subdomain>.workers.dev
```

**Copy this URL.** This one Worker URL already gives you a complete, playable game. The Worker serves the frontend too, so you can test right away.

> **Alternative: deploy from GitHub with no local tools.** In the Cloudflare dashboard go to **Workers & Pages → Create → Import a repository**, pick `bingo-royale`, leave the build command empty, set the deploy command to `npx wrangler deploy`, and click **Deploy**. Every push to `main` then redeploys the Worker automatically.

## 4 · Configure Durable Objects

The Durable Object is already declared in `wrangler.jsonc`, so `wrangler deploy` sets it up for you:

```jsonc
"durable_objects": { "bindings": [ { "name": "BINGO_ROOM", "class_name": "BingoRoom" } ] },
"migrations":      [ { "tag": "v1", "new_sqlite_classes": ["BingoRoom"] } ]
```

To check it, open **Dashboard → Workers & Pages → bingo-royale → Settings → Bindings**. You should see **Durable Object `BINGO_ROOM` → BingoRoom**.

Notes:
- SQLite-backed Durable Objects work on the **Workers Free plan**, so you don't need a paid plan to get started.
- Keep the `migrations` block. If you ever rename the class, add a new migration with a new tag (for example `v2`). Don't edit `v1`.

## 5 · Deploy the frontend on Cloudflare Pages

**Option A: Pages connected to GitHub (recommended)**

1. Go to **Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
2. Select the `bingo-royale` repository.
3. Use these build settings:
   - **Framework preset:** None
   - **Build command:** *(leave empty)*
   - **Build output directory:** `public`
4. Click **Save and Deploy**. Your site will be at `https://bingo-royale.pages.dev` (or a similar name).

**Option B: direct upload from your computer**

```bash
npx wrangler pages project create bingo-royale --production-branch main
npx wrangler pages deploy public --project-name bingo-royale
```

## 6 · Connect the frontend to the multiplayer backend

Open `public/config.js` and set the Worker URL from step 3:

```js
window.BINGO_CONFIG = {
  serverUrl: "https://bingo-royale.<your-subdomain>.workers.dev"
};
```

Commit and push. Pages redeploys automatically:

```bash
git add public/config.js
git commit -m "Point frontend at the multiplayer Worker"
git push
```

**Optional: lock the API to your site.** In `wrangler.jsonc`, change `"ALLOWED_ORIGINS": "*"` to your Pages address(es), then run `npx wrangler deploy` again:

```jsonc
"vars": { "ALLOWED_ORIGINS": "https://bingo-royale.pages.dev,https://your-custom-domain.com" }
```

> If you only use the Worker URL from step 3, leave `serverUrl` as `""`. The frontend and backend are then on the same origin and nothing else needs connecting.

## 7 · Test with up to 10 players on different devices

1. **Host:** open your Pages URL on a laptop, choose **CREATE GAME**, pick the pattern and draw mode, then **CREATE ROOM**.
2. Share the room using **📋 Code**, **🔗 Link** or **📤 Share** (on mobile).
3. **Players:** on phones, tablets or other computers, open the link (or tap **JOIN GAME** and type the code) and enter a nickname. Each player shows up live in the host's player list.
4. As soon as at least one player has joined, the host can press **START GAME**. Everyone sees a 3-2-1-GO countdown.
5. Use **DRAW BALL**, or turn on **AUTO DRAW** and pick an interval. Players tap called numbers to daub them and press **BINGO!**
6. Things worth checking:
   - Press BINGO too early: that player sees **NOT YET BINGO!** and the host sees the failed claim.
   - Refresh a player's phone or turn off Wi-Fi for a moment: they reconnect with the same card and score.
   - Open the same player in a second tab: the older tab is closed so there are never two copies of a seat.
   - Use **PAUSE / RESUME**, **END ROUND → NEXT ROUND** (new cards, scores kept), and **RESTART GAME** (scores reset).
7. **Install as an app:** on Android/Chrome, tap **📲 Install app** on the menu (or use the browser menu → *Install app*). On iPhone/Safari, use **Share → Add to Home Screen**.

**Local testing on one machine:** run `npx wrangler dev` and open `http://localhost:8787` in several browser windows. Use private/incognito windows so each one acts as a separate player.

## 8 · Update the deployed game

| What changed | How to update |
|---|---|
| Frontend (`public/`) | `git add . && git commit -m "…" && git push`. Pages redeploys automatically. |
| Backend (`src/`, `wrangler.jsonc`) | `npx wrangler deploy` (or just push, if you set up Workers Builds from GitHub) |

After a frontend update, bump `VERSION` in `public/sw.js` (for example `bingo-royale-v1.0.1`) so installed PWAs pick up the new files straight away.

Useful commands:

```bash
npx wrangler tail          # live server logs
npx wrangler deployments list
npx wrangler rollback      # roll the Worker back to the previous version
```

---

## Game rules (server-enforced)

- There is no minimum: a round can start once one player has joined. A room never holds more than 10, and the host can set a lower cap.
- Once a round has started, new players can't join unless the host turns on **Allow late joining**.
- Balls are drawn from a server-side shuffled pool, so a number can never repeat.
- A cell only counts as marked if its number has really been called. The FREE centre always counts.
- Each player can win once per round. Repeat claims are ignored and there is a 2.5-second cooldown between claims.
- Players only ever receive their own card. Other players' cards and the host token never leave the server.
- The pattern is locked while a round is running. The host changes it between rounds.
- Rooms that sit idle for 48 hours with nobody connected are deleted automatically.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Can't reach the game server" on the join screen | Check `public/config.js` → `serverUrl` matches your Worker URL exactly (https, no trailing slash). |
| `403 Origin not allowed` | Add your Pages URL to `ALLOWED_ORIGINS` in `wrangler.jsonc` and redeploy the Worker. |
| Deploy error about Durable Object migrations | Make sure the `migrations` block with `new_sqlite_classes` is present and unchanged. |
| No sound on iPhone | Tap anywhere once (iOS needs a user gesture before audio plays) and check the silent switch. |
| Old version still showing | Bump `VERSION` in `public/sw.js`, redeploy, then reload twice. |
