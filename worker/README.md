# The BD console on Cloudflare

A second home for the BD console, on Cloudflare's free plan, so it opens faster than the Apps Script web app. **Status: step 6 of 6, in side-by-side use.** It is live at https://tevrix-bd-console.tevrix.workers.dev with the buttons on (`ALLOW_WRITES = "true"` since 17 Dec 2026), next to the Apps Script console. Every action was run against a copy of the real Sheet first. The main link, console.tevrixai.com, has not been moved here yet.

Only the console moves. The Sheet stays the single place the data lives, and the sender, the reply checks and the lead intake stay where they are.

## How it works

```
browser ──▶ Cloudflare Access (sign in with your tevrixai.com Google account, about once a month)
        ──▶ Worker: checks the sign-in, checks DASHBOARD_USERS, asks Google for the tabs
        ◀── Google's answer, passed on untouched
browser: runs Web.gs on those tabs and draws Dashboard.html

a click that changes something:
browser ──▶ Worker: reads the few columns and the one row the action needs, runs the Web.gs function,
            sends the changed cells to Google, appends the Log row
        ◀── what Web.gs answered (the updated row), or its message ("already approved")

a Run button (find leads, send due emails, check replies, send a test email):
browser ──▶ Worker: adds a run_request row to the Log
Apps Script, every minute (runRequestTick in Code.gs): runs the step, logs run_done with what happened
browser: looks at the newest Log rows every 5 seconds until run_done is there, then shows its message
```

- **The same console code.** `apps-script/Web.gs` and `apps-script/Dashboard.html` are used unchanged. `build.mjs` packs them, and `src/gas.js` stands in for the Apps Script services `Web.gs` calls (`SpreadsheetApp`, `Session` and so on).
- **The browser builds the screens, not the Worker.** The free plan allows 10 ms of computing per request. Building the console's state from the Sheet takes 11 to 16 ms at today's size and far more later (`tests/bench.mjs`), so the Worker passes Google's answer straight through and the page does that work. The Worker's own share is about 0.2 ms, or 2 ms when it has just started (`tests/bench_worker.mjs`).
- **Smaller downloads after the first load.** The page remembers where the newest Leads and Log rows start and asks only for those next time (`src/plan.js`, `src/assemble.js`). If that no longer fits the Sheet, whole tabs are read again.
- **Two locks on the door.** Cloudflare Access signs each request; the Worker checks that signature itself (`src/access.js`) and then checks the address against `DASHBOARD_USERS` in the Settings tab. With no Access settings the Worker refuses everyone.
- **Read-only unless switched on.** With `ALLOW_WRITES` not `"true"`, the Worker refuses every change and asks Google for the read-only scope, so it could not change the Sheet even by mistake. That is also the quick way back if something looks wrong: set it to `"false"` and deploy.
- **A click reads little.** Outreach and Leads grow, and reading a whole tab costs computing in proportion. An action reads a few columns top to bottom and the one row it works on (`src/needs.js`). That list is a cost saving, not a safety rule: if `Web.gs` reaches for a cell that was not read, `src/gas.js` stops it, and the Worker reads the whole tabs and runs the action again.
- **Same results as Apps Script.** `tests/test_calls.mjs` runs every action two ways from the same sample Sheet, the old stand-in and the Worker, and compares the answer and every cell of every tab, refusals included.

## Files

| Path | What it does |
|---|---|
| `src/index.js` | The Worker: the page, `/api/data`, `/api/call`, the access checks |
| `src/needs.js` | What each action that writes has to read, and the reader that checks its guesses |
| `src/access.js` | Checks the Cloudflare Access sign-in token |
| `src/sheets.js` | Signs in to Google as the service account; reads and writes the Sheet |
| `src/plan.js` | Which ranges one load asks Google for |
| `src/gas.js` | Stand-in for the Apps Script services, on Sheet values |
| `src/assemble.js` | Browser: turns Google's answer into tabs, works out the next load's hints |
| `src/client.js` | Browser: gives `Dashboard.html` the `google.script.run` it expects |
| `build.mjs` | Builds `dist/` from `apps-script/` and `src/` |
| `assets/` | The tab icon and the phone home-screen icon: the Tevrix AI brain mark, cut from `console-link/logo.jpg` |
| `wrangler.toml` | Cloudflare settings (no secrets) |
| `tests/` | Tests, a pretend Google, the timing runs and a local server |

## On this computer

No accounts or keys are needed for any of these. Needs Node 20 or newer.

```bash
cd worker
node tests/test_gas.mjs       # Web.gs gives the same answers on the new stand-in as on the old one
node tests/test_worker.mjs    # the Worker end to end, against a pretend Google and a pretend Access
node tests/test_calls.mjs     # every action that writes, compared cell by cell with the old stand-in
node tests/dev_server.mjs     # the console on sample data, buttons on: http://localhost:8788
                              #   --big: a Sheet the real size.  --read-only: buttons off, as deployed
node tests/bench.mjs          # computing time if the Worker built the state itself (why it does not)
node tests/bench_worker.mjs   # computing time of the Worker as built
```

## Deploying

**From GitHub:** `.github/workflows/deploy-worker.yml` deploys on every push to `main` that touches `worker/`, `apps-script/Web.gs`, `apps-script/Dashboard.html`, `apps-script/Code.gs` or the schema. It runs the tests first, and afterwards checks that the console still refuses anyone who is not signed in. It needs the `CLOUDFLARE_API_TOKEN` repo secret (SETUP.md); without it, it only runs the tests.

**By hand**, after the setup in SETUP.md. From the `worker` folder:

```bash
npx wrangler login
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON   # paste the key file's contents when asked
npx wrangler deploy
```

Fill `ACCESS_TEAM` and `ACCESS_AUD` in `wrangler.toml` before the deploy. The key goes in with `wrangler secret put` only: never in `wrangler.toml`, never in the repo, never in a chat.

## Where it differs from the Apps Script console

- **Who gets in:** only addresses in `DASHBOARD_USERS`. Being an editor of the Sheet is not enough here.
- **No shared lock.** Apps Script queues console actions behind one lock. Here each action is a quick read, run and write. Two people changing the same row in the same half second can overwrite each other; new Leads and Log rows are appended by Google, so those cannot collide.
- **Text is entered as if typed** (`USER_ENTERED`), which is the nearest match to Apps Script's `setValue`. Checked on a copy of the real Sheet on 17 Dec 2026: dates land as real dates, true/false and numbers keep their type, and text that starts with `=` or `+` stays text.
- **Dates are typed in the Sheet's own locale** (`17/12/2026 15:10:40` in a UK-locale Sheet), read from the Sheet's settings together with its time zone. Apps Script's `setValue` shows a date without its time in the Outreach tab; here the time shows too. The value underneath is the same.
- **A new row straight after the last filled row is appended by Google**, not written to a numbered row. A tab can be full to its last grid row (LinkedIn is), and Google refuses a write below the grid.
- **The Log line is saved after the answer goes back to the page**, so a click does not wait for it.
- **The Run buttons start within a minute, not at once.** The steps are functions in `Code.gs`, which only Apps Script can run. A request older than 10 minutes is not run. If no answer comes within two and a half minutes, the page says so and points at **Install triggers**.

## Not done yet

- **The one-minute timer is not live.** It arrives when this branch reaches `main` (the Apps Script deploy), and then someone has to use **Tevrix BD → Install triggers** in the Sheet once, as the BD account. Until then a Run button here waits and then says there is no result.
- **Automatic deploys are not live**: they start once this branch is on `main` and the `CLOUDFLARE_API_TOKEN` secret exists.
- Pointing console.tevrixai.com here (step 6), after a week of side-by-side use.
- Computing time has been measured on a laptop, not on Cloudflare (`tests/bench_worker.mjs`). After a deploy, check the Worker's CPU time in the Cloudflare dashboard. Adding a lead by hand is the heaviest action: about 4 to 6 ms with 3,450 Leads rows, and it would pass 10 ms near 10,000 rows. `Web.gs` normalises the company name twice for every row in that check; doing it once would halve the cost.
