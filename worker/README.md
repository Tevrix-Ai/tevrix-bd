# The BD console on Cloudflare

A second home for the BD console, on Cloudflare's free plan, so it opens faster than the Apps Script web app. **Status: read-only (step 2 of 6).** It shows the live Sheet; buttons that change anything are refused until step 3. It is not deployed yet: the setup in SETUP.md ("The console on Cloudflare") comes first.

Only the console moves. The Sheet stays the single place the data lives, and the sender, the reply checks and the lead intake stay where they are.

## How it works

```
browser ──▶ Cloudflare Access (sign in with your tevrixai.com Google account, about once a month)
        ──▶ Worker: checks the sign-in, checks DASHBOARD_USERS, asks Google for the tabs
        ◀── Google's answer, passed on untouched
browser: runs Web.gs on those tabs and draws Dashboard.html
```

- **The same console code.** `apps-script/Web.gs` and `apps-script/Dashboard.html` are used unchanged. `build.mjs` packs them, and `src/gas.js` stands in for the Apps Script services `Web.gs` calls (`SpreadsheetApp`, `Session` and so on).
- **The browser builds the screens, not the Worker.** The free plan allows 10 ms of computing per request. Building the console's state from the Sheet takes 11 to 16 ms at today's size and far more later (`tests/bench.mjs`), so the Worker passes Google's answer straight through and the page does that work. The Worker's own share is about 0.2 ms, or 2 ms when it has just started (`tests/bench_worker.mjs`).
- **Smaller downloads after the first load.** The page remembers where the newest Leads and Log rows start and asks only for those next time (`src/plan.js`, `src/assemble.js`). If that no longer fits the Sheet, whole tabs are read again.
- **Two locks on the door.** Cloudflare Access signs each request; the Worker checks that signature itself (`src/access.js`) and then checks the address against `DASHBOARD_USERS` in the Settings tab. With no Access settings the Worker refuses everyone.
- **Read access only, for now.** The Worker asks Google for the read-only scope, so in this step it could not change the Sheet even by mistake.

## Files

| Path | What it does |
|---|---|
| `src/index.js` | The Worker: the page, `/api/data`, the access checks |
| `src/access.js` | Checks the Cloudflare Access sign-in token |
| `src/sheets.js` | Signs in to Google as the service account and reads the Sheet |
| `src/plan.js` | Which ranges one load asks Google for |
| `src/gas.js` | Stand-in for the Apps Script services, on Sheet values |
| `src/assemble.js` | Browser: turns Google's answer into tabs, works out the next load's hints |
| `src/client.js` | Browser: gives `Dashboard.html` the `google.script.run` it expects |
| `build.mjs` | Builds `dist/` from `apps-script/` and `src/` |
| `wrangler.toml` | Cloudflare settings (no secrets) |
| `tests/` | Tests, a pretend Google, the timing runs and a local server |

## On this computer

No accounts or keys are needed for any of these. Needs Node 20 or newer.

```bash
cd worker
node tests/test_gas.mjs       # Web.gs gives the same answers on the new stand-in as on the old one
node tests/test_worker.mjs    # the Worker end to end, against a pretend Google and a pretend Access
node tests/dev_server.mjs     # the console on sample data: http://localhost:8788  (--big for a Sheet the real size)
node tests/bench.mjs          # computing time if the Worker built the state itself (why it does not)
node tests/bench_worker.mjs   # computing time of the Worker as built
```

## Deploying

After the setup in SETUP.md. From the `worker` folder:

```bash
npx wrangler login
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON   # paste the key file's contents when asked
npx wrangler deploy
```

Fill `ACCESS_TEAM` and `ACCESS_AUD` in `wrangler.toml` before the deploy. The key goes in with `wrangler secret put` only: never in `wrangler.toml`, never in the repo, never in a chat.

## Not done yet

- Buttons that write (step 3). Approve-time country checks use tables from `Code.gs`; the build will need to carry those over.
- The Run buttons (step 4), automatic deploys (step 5), and pointing console.tevrixai.com here (step 6).
- Computing time has been measured on a laptop, not on Cloudflare. After the first deploy, check the Worker's CPU time in the Cloudflare dashboard.
