# tevrix-bd

Lead intake and outreach for HireMinds. GitHub Actions finds companies that are hiring, recruitment agencies and hiring startups, finds and verifies a contact, and appends rows to the **Leads** tab of the Google Sheet *Tevrix BD — Outreach*. Nothing in the Python code sends email: the Apps Script in `apps-script/` sends only what a founder approved in the BD console or the Sheet.

```
Apps Script (01:00 IST) ──dispatch──▶ intake.yml / agencies.yml ──▶ Leads tab (status new)
Claude (before 06:00) researches and drafts ──▶ Outreach tab (stage drafted) ──▶ founder approves in the console
Apps Script (every 15 min) sends approved emails and follow-ups; hourly checks replies, bounces, unsubscribes
Claude (18:43) labels replies and drafts answers ──▶ founder sends them from the console (reply_decision = send)
```

## Layout
| Path | What it does |
|---|---|
| `config/search.yaml` | Countries, boards, search terms, filters, Maps queries, startup sources, crawler, OSINT and Apify settings |
| `schema/headers.json` | The Sheet's column names. Python, Apps Script and tests all check against it |
| `bd/intake_jobs.py` | JobSpy (Indeed, LinkedIn, Bayt, Naukri) → one record per company → keep rules → lead candidates |
| `bd/intake_maps.py` | Parses the gosom Google Maps CSV into agency leads |
| `bd/intake_startups.py` | YC companies that are hiring (yc-oss dataset) and the Hacker News "Who is hiring?" thread |
| `bd/websites.py` | Finds a company's own website by web search when the source gave none; unsure means blank |
| `bd/contacts.py` | Crawls up to 6 pages per site (robots.txt respected), extracts emails and people, infers the email pattern, picks the contact |
| `bd/osint.py` | ColdReach (`--quick --no-reacher`, no port 25) for leads the crawl could not solve; theHarvester is supported but off. Secrets are stripped from their environment |
| `bd/verify.py` | MX check for published / pattern-confirmed / role addresses; Apify `pnda~email-finder` for guesses |
| `bd/sheets.py` | gspread, signed in with a service-account key or keyless (Application Default Credentials); reads and appends by header name, `RAW` so nothing is evaluated as a formula |
| `bd/main.py` | CLI |
| `apps-script/` | The Apps Script project bound to the Sheet: `Code.gs` (sender, reply and bounce checks, triggers), `Web.gs` and `Dashboard.html` (the BD console), `appsscript.json`. Deployed automatically, see Workflows |
| `console/` | The console's README, a preview build on sample data, and its server and browser tests |
| `console-link/` | The branded redirect page at console.tevrixai.com |
| `worker/` | The same console on Cloudflare Workers, in testing (deployed read-only). Uses `Web.gs` and `Dashboard.html` unchanged; see `worker/README.md` |
| `claude/` | Claude's scheduled-task prompts, voice rules, ICP, lead signals and the outreach angles (draft) |
| `SETUP.md` | The steps only a person can do, in order |

## CLI
```bash
pip install -r requirements.txt          # Python 3.10+
python -m bd.main jobs --dry-run --limit 5 --searches 6   # quick test, no Sheet writes
python -m bd.main jobs [--countries IN,UK] # full nightly run (optionally some countries only)
python -m bd.main startups [--dry-run]    # YC + Hacker News
python -m bd.main maps-queries --out queries.txt
python -m bd.main maps results.csv [--dry-run]
python -m bd.main pharmacy-queries --out queries.txt   # medical stores in Kanpur and Lucknow
python -m bd.main pharmacy results.csv --sender NAME    # sample pages + visit list in out/pharmacy (no Sheet, no sending)
python -m bd.main pharmacy-emails hospitals.csv --sender NAME --title TITLE --address ADDRESS   # drafts only, sends nothing
python -m bd.main check-sheet             # live headers vs schema/headers.json
```
Environment: `GOOGLE_SERVICE_ACCOUNT_JSON` (the key's JSON text, or a path; without it the code uses Application Default Credentials, which is how the workflows sign in), `SHEET_ID` (optional, defaults to `sheet_id` in `config/search.yaml`), `APIFY_TOKEN` (optional). A dry run without Sheet credentials skips dedupe against Leads.
Every run writes its leads to `out/<kind>-<timestamp>.csv`, uploaded as a workflow artifact.

## Rules the code applies
- **Keep a company** when it has 3+ volume roles (sales, support, care, warehouse and the other `filters.volume_keywords`) in 7 days, or a recruiter / HR hire plus 3+ roles with at least one volume role, or it is an agency with 2+ roles. Size 20–500 when the board gives it (India up to 5,000); unknown size is kept. Names in `filters.exclude` are dropped (matched at the start of a word; `=name` matches the whole name only).
- **Segment** `agency` when the name matches `agency_keywords` (recruit, staffing, talent, resourcing, personnel, placement, manpower and so on) or the board files it under staffing / recruiting; `startup` for YC and Hacker News leads; otherwise `smb`.
- **Dedupe** against Leads (domain or normalised name) and Do not contact (`@domain`). Caps per run: 40 job-board leads (12 per country, India 20), 80 Maps agencies (25 per country), 15 startups.
- **email_source**: `published` (the person's own address is on the site), `pattern-confirmed` (a colleague's address proves the pattern), `role-address` (careers@, jobs@, hr@, talent@, recruitment@, people@), `pattern-guess` (name known, pattern not; Apify finds it), `none`.
- **email_status**: published / pattern-confirmed / role-address → `safe` if the domain has MX records. Pattern-guess → Apify `found` = `safe`, `catch-all` = `risky`, anything else = `bad` (falls back to a published role address if there is one). **With no `APIFY_TOKEN`, every address is `risky`** (the build spec's rule), so no lead becomes sendable until the token is set.
- **The sender's address gate** is stricter than intake: a first email goes out only when the Outreach row's `email_source` is `published` (with the page in `email_proof`) or `verified`, and the domain accepts email. With a `REOON_API_KEY` (or `ZEROBOUNCE_API_KEY`) Script Property it also asks that service, and stops the email when the address is clearly dead. "Not sure" does not stop a published address, because checkers often cannot tell for shared inboxes. Claude's morning research checks every address on the company's own site before drafting.
- **Approved text**: approving a draft saves a fingerprint of its address, subject, email and follow-ups in the last Outreach column, `approved_text`. The sender compares before every email. If a first email's text changed since, it goes back to Review; a changed follow-up is held and a founder is told. Saving an edit in the console approves the new text. Editing an approved email straight in the Sheet does not. Works only once the column exists.
- **Country list**: with `SEND_COUNTRIES` filled in (Settings, e.g. "UK, Ireland, India"), only those countries are emailed. A first email to any other goes back to Review, its follow-ups are held, and the console will not approve it. Blank means every country the sender knows.
- **Duplicates**: with `BLOCK_DUPLICATES` = TRUE, a first email goes back to Review when another row for the same lead or address has already gone out, or is approved higher up. Claude's research also claims leads in the Leads column `claimed_by` before it works on them, once that column exists.
- **Evidence**: the Evidence tab holds one row per fact used in an email: the link, its date and the exact words. With `EVIDENCE_REQUIRED` = TRUE, a first email without a source for `email_1` goes back to Review. Claude fills the tab in once it exists.
- **Send order**: answers to replies, then follow-ups (the company first written to longest ago goes first), then first emails to new companies. At the daily cap it is the new emails that wait.
- **Standard reply**: with `STANDARD_REPLY_ON` = TRUE in Settings, a plainly interested lead gets the founder's own text from `STANDARD_REPLY` (partners: `STANDARD_REPLY_PARTNER`) without a click, once per company. Claude only marks the row; it never writes what goes out. Off by default. See SETUP.md.
- **Extra finders**: when the crawl finds no published or pattern-confirmed address, ColdReach (and theHarvester, if switched on) adds any same-domain emails it finds, and the contact is picked again. A colleague's address from them can confirm the pattern. Their names are written to `notes` (source kept for DPDP). Capped at 20 domains and 10 minutes per run; GitHub Free gives private repos 2,000 minutes a month.
- **Indeed extras**: company size and revenue are kept (`company_size`, `notes`). JobSpy 1.4.1 no longer returns a CEO name, so `ceo_name` is usually blank; the crawl and Claude's research fill the contact instead.
- `lead_id` = `L-` + 8 hex characters of SHA-1 of the domain (or the normalised company name).

## Workflows
- `intake.yml` and `agencies.yml` are `workflow_dispatch` only: the Apps Script starts them at 01:00 IST (agencies on `AGENCIES_DAY`), because scheduled runs on private Free-plan repos have been unreliable. Intake runs the `jobs` and then the `startups` source (60-minute timeout each); agencies scrapes Google Maps in Docker first (100-minute timeout). Both have a concurrency group and a `dry_run` input, and sign in to Google keylessly with Workload Identity Federation (no key stored anywhere).
- `deploy-apps-script.yml` runs on every push to `apps-script/` on `main`: tests first, then clasp uploads the project, saves a version and moves the console deployment to it (same link). It needs the `CLASPRC_JSON` secret, see SETUP.md.
- `deploy-worker.yml` runs on every push to `main` that changes the console on Cloudflare (`worker/`, or the `Web.gs`, `Dashboard.html`, `Code.gs` and schema files it is built from): tests, then a deploy, then a check that the console still refuses anyone who is not signed in. It needs the `CLOUDFLARE_API_TOKEN` secret, see SETUP.md.
- `tests.yml` runs on every push and pull request.

If job boards block GitHub's runner IPs, JobSpy accepts `proxies`; the fallbacks are Apify's free credit or a small Oracle box. Claude's chat workspace usually cannot reach job boards, so live scraping is tested in Actions.

## Tests
```bash
python -m pytest -q
node tests/js/test_bounces.js
node tests/js/test_email_format.js
node tests/js/test_run_requests.js
cd console && node tests/test_server.js
cd worker && node tests/test_gas.mjs && node tests/test_worker.mjs && node tests/test_calls.mjs
```
The Python tests cover domain normalisation, size parsing, aggregation on a fake DataFrame, keep and dedupe rules, the startup sources, website matching, email and people extraction, pattern inference, email building, the verification rules, the OSINT parsers, the Maps CSV parser, `node --check` on `Code.gs`, Apps Script helpers and the email signature, and that the column names in Python, Apps Script and Claude's prompts all match `schema/headers.json`. The JS tests cover the address gate, bounce types and brake, email formatting, and the console's server functions.

## Not used, and why
OpenLeads (non-commercial licence), self-hosted Reacher (needs outbound port 25), any LinkedIn automation or cookie-based scraper (account ban risk), Glassdoor and ZipRecruiter boards (frequent 400/403 errors). Customer.io gets only opted-in people (beta clients), never scraped leads.
