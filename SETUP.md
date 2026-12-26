# Setup — only the steps a person must do

Do these in order. Nothing sends to a real lead until step 17 (TEST_MODE stays TRUE until then). `outreachdomain.com` below stands for the domain you buy in step 1.

### Domain and mailbox (start first: warm-up takes 2–3 weeks)
1. **Buy the outreach domain** (a get-, try- or -hq variant of hireminds, about ₹1,000/year). Point its website at hireminds.tevrixai.com with a redirect so it looks real to anyone who checks.
2. **Workspace Admin → Account → Domains → Manage domains → Add a domain** → *Secondary domain* → verify with the TXT record Google gives you.
3. **Admin → Directory → Users → the BD user → Alternate email addresses** → add `team@outreachdomain.com`. In the BD account's Gmail, *Settings → Accounts → Send mail as*, check the alias appears (add it there if not).
4. **DNS at the registrar** (records for the outreach domain only; do not touch tevrixai.com):

   | Type | Host | Value |
   |---|---|---|
   | MX | `@` | `smtp.google.com` priority 1 (so replies to the alias arrive) |
   | TXT | `@` | `v=spf1 include:_spf.google.com ~all` |
   | TXT | `google._domainkey` | the DKIM key from **Admin → Apps → Google Workspace → Gmail → Authenticate email**, choosing the outreach domain → *Generate new record* (2048-bit). After it propagates (up to 48 h), click **Start authentication** |
   | TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@tevrixai.com; adkim=r; aspf=r` |

   Use any mailbox you read for `rua`; reports start arriving within a day or two.
5. **Google Postmaster Tools** (postmaster.google.com) → add the outreach domain → verify with its TXT record.
6. **Warm up 2–3 weeks**: send real emails from the alias to people you know, ramping 5 → 20 a day, and get replies. Do not run outreach until this is done.

### Sheet, GitHub, Google Cloud, Apify
7. **Sheet ownership**: from tevrixmarketing@tevrixai.com, Share → the BD account → *Make owner* (it already has access, which is enough to start).
8. **GitHub**: create the **private** repo `tevrix-bd` under the BD account (or your org), unzip `tevrix-bd.zip`, and push to `main`:
   ```bash
   cd tevrix-bd && git init -b main && git add . && git commit -m "Initial tevrix-bd" \
     && git remote add origin git@github.com:OWNER/tevrix-bd.git && git push -u origin main
   ```
   The `tests` workflow runs on push and should go green.
9. **Google Cloud** (console.cloud.google.com, signed in as BD): new project `tevrix-bd` → *APIs & Services → Enable APIs* → **Google Sheets API** → *Credentials → Create credentials → Service account* → open it → *Keys → Add key → JSON*. Then:
   - GitHub repo → *Settings → Secrets and variables → Actions*: secret `GOOGLE_SERVICE_ACCOUNT_JSON` = the whole JSON file's text; secret `SHEET_ID` = `1cDZcswzXjaxnZSlheKE-OulPlAy2Yzj3sPAlrv-qM7k`.
   - Share the Sheet with the service account's `…@….iam.gserviceaccount.com` address as **Editor**.
   - Delete the downloaded key file from your computer.
10. **Apify**: free account at apify.com → *Settings → API & Integrations* → copy the token → GitHub secret `APIFY_TOKEN`. (Without it every address is marked risky and nothing becomes sendable.)
11. **GitHub token for the Apps Script**: *GitHub → Settings → Developer settings → Fine-grained tokens → Generate*: repository access *Only select repositories → tevrix-bd*, permission **Actions: Read and write**, expiry 1 year (put a reminder in your calendar). Keep it for step 12.
12. **Apps Script**: open the Sheet as BD → *Extensions → Apps Script*.
    - Replace `Code.gs` with `apps-script/Code.gs`.
    - *Project Settings* → tick **Show "appsscript.json"** → replace it with `apps-script/appsscript.json`.
    - *Services (+)* → **Gmail API** (v1) if it is not already listed.
    - *Project Settings → Script Properties*: `GITHUB_TOKEN` = the token from step 11.
    - Reload the Sheet → menu **Tevrix BD → Install triggers** → approve the permissions (Google warns that the app is unverified because it is your own script: *Advanced → Go to project*).
13. **Fill Settings**: `SEND_AS` (team@outreachdomain.com), `MAILBOXES` (the BD account's address), `SENDER_NAME`, `POSTAL_ADDRESS`, `BOOKING_LINK`, `ALERT_EMAILS`, `GITHUB_OWNER`, `TEST_RECIPIENT` (your own address, **not** the BD account, or the reply test below will not register). Fill `FOUNDERS` (the two founders' first names, comma-separated) so Claude alternates LinkedIn requests between you.
14. **Booking page**: in the BD Google Calendar, *Create → Appointment schedule*, 15 minutes → copy the booking link into `BOOKING_LINK`.
    - **Address check (free, optional)**: make an account at reoon.com/email-verifier (20 free checks a day and 100 at sign-up; they open API access after a short account review) and add its key as `REOON_API_KEY` in *Project Settings → Script Properties*. Every first email's address is then checked just before it goes out. The address is sent to Reoon for that. If the Log shows `verify_error`, the key or the credits need a look; sending carries on meanwhile.
    - **Standard reply (optional)**: add two rows to **Settings**. `STANDARD_REPLY` is your answer to an interested lead, with `{first_name}` and `{booking_link}` where those go. `STANDARD_REPLY_PARTNER` is the same for commission agents; leave it out and their replies wait for you. `STANDARD_REPLY_ON` is the switch for both. Try it first with TEST_MODE = TRUE: put `[standard reply]` in `reply_draft` and `interested` in `reply_label` on a test row that has a reply, then *Send now*. Also run Claude's replies task every hour instead of once in the evening, or a lead still waits until then.
    - **Phase 2 safety checks (optional)**: each does nothing until you switch it on. Switch them on one at a time, on a copy of the Sheet or with TEST_MODE = TRUE first.
        1. *Only approved text is sent*: add the header `approved_text` in the first empty column of **Outreach**.
        2. *Country list*: add `SEND_COUNTRIES` to **Settings**, e.g. `UK, Ireland, India`.
        3. *No company twice*: add the header `claimed_by` in the first empty column of **Leads**, and `BLOCK_DUPLICATES` = TRUE to **Settings**.
        4. *Evidence*: add a tab named **Evidence** with this first row: `lead_id`, `company`, `used_in`, `claim`, `source_url`, `source_date`, `exact_words`, `added_at`, `added_by`. When drafts made before that day have been sent or skipped, add `EVIDENCE_REQUIRED` = TRUE to **Settings**.

        Numbers 3 and 4 also need the current `claude/research_prompt.md` and `claude/partner_prompt.md` pasted into the scheduled tasks.
15. **Founders**: review `claude/angles.md`, mark the angles you approve, and confirm the six items at its top (name, one-line promise, proof point, role fit, price, candidate disclosure). Record a 60-second proof video.

### First run and test
- **Dry run in GitHub**: *Actions → intake → Run workflow*, tick *Dry run*, limit `5`. Check the log and the CSV artifact.
- **Real intake**: *Tevrix BD → Run intake now* (or wait for 01:00 IST). New rows appear in **Leads** with status `new`. Then tell Claude in this account to create the scheduled tasks (morning research, evening replies, Monday report).
16. **Optional, Customer.io**: *Settings → API credentials → Tracking API keys* → add `CIO_SITE_ID` and `CIO_API_KEY` to Script Properties. Optional `CHAT_WEBHOOK` (Google Chat) for alerts there too.
17. **Test with TEST_MODE = TRUE**:
    1. *Tevrix BD → Send test email to me* → check the From name, alias, signature, opt-out line and postal address.
    2. Add a test row to **Outreach**: your own company, `country` UK, your email, `email_status` safe, a subject and `email_1`, `follow_up_1`. Set `decision` = approve; `stage` becomes approved and `mailbox` fills in.
    3. *Tevrix BD → Send now* (in TEST_MODE it ignores the 09:00–16:00 window). The email arrives at TEST_RECIPIENT with `[TEST]`; `stage` = sent_1 and `thread_id`, `message_id`, `sent_1_at` fill in.
    4. Change `sent_1_at` to 5 days ago → *Send now* → the follow-up arrives **in the same thread** as "Re: …".
    5. Reply to that thread from TEST_RECIPIENT → *Check replies now* → `stage` = replied, `reply_text` fills in, and an alert email arrives.
    6. Write something in `reply_draft`, set `reply_decision` = send → *Send now* → the reply arrives in the thread.
    7. Delete the test row. Then, and only once warm-up is done, set **TEST_MODE = FALSE**.

## Automatic deploys (GitHub → Apps Script)

Once this is set up, every change to `apps-script/` on `main` goes live by itself: the
`deploy apps script` workflow runs the tests, uploads the four files to the Tevrix BD Apps Script
project, saves a new version and moves the BD console to it (same link). Nobody has to open the
Apps Script editor. Do this once, as **business@tevrixai.com**:

1. Open https://script.google.com/home/usersettings and turn **Google Apps Script API** on.
2. On any computer with Node.js 18 or newer, open a terminal in this repo and run `node tools/deploy_login.js`.
   A browser opens: sign in as business@tevrixai.com and click Allow. The screen must list Apps Script
   projects and deployments only. This writes a file called `.clasprc.json` in your home folder.
   (Do not use `clasp login` for this. It also asks for Google Cloud access, and the Workspace rule
   "Google Cloud session control" ends every sign-in with that access within 24 hours.)
3. GitHub → the tevrix-bd repo → *Settings → Secrets and variables → Actions → New repository secret*:
   name `CLASPRC_JSON`, value = the whole contents of that `.clasprc.json` file. Then delete the file from your
   computer. Never paste it into a chat or a file in the repo: it lets its holder change business@'s Apps Script
   projects.
4. GitHub → *Actions → deploy apps script → Run workflow*. When it is green, the console runs the code in the repo.

The workflow tests the sign-in before it uploads. If Google refuses it, the run stops at "Check the Google
sign-in" with Google's reason code and nothing is uploaded: repeat steps 2–3. The code `invalid_grant /
invalid_rapt` means the sign-in has Google Cloud access and the Workspace session rule ended it, so it was
made with `clasp login` and not with `tools/deploy_login.js`.
If your Workspace admin blocks third-party apps, allow "clasp" (Google's Apps Script command-line tool) in
*Admin → Security → API controls* first. Keep the repo private and only let founders merge to `main`, because
anything merged there goes live.

## The console on Cloudflare (optional, in testing)

A faster copy of the BD console runs on Cloudflare's free plan (see `worker/README.md`). It is read-only for now
and does not replace the Apps Script console yet. These are the steps only a person can do. Cloudflare's and
Google's menus change, so the names below may differ slightly.

1. **Cloudflare account.** Sign up at https://dash.cloudflare.com (free plan). Open *Zero Trust* once and pick
   the free plan and a team name. Note the team name: it goes in `ACCESS_TEAM`. Cloudflare may ask for a card
   here even though the plan is free.
2. **A service account for the console.** In Google Cloud, project `tevrix-bd`: *IAM & Admin → Service
   Accounts → Create*. Call it `bd-console`. Give it no project roles. Then share the Sheet *Tevrix BD —
   Outreach* with its address as **Editor** (Viewer is enough until the buttons are switched on).
   A separate account means the console's key opens this one Sheet and nothing else.
3. **Its key.** On that service account: *Keys → Add key → Create new key → JSON*. A file downloads. If Google
   says key creation is blocked by an organisation policy (`iam.disableServiceAccountKeyCreation`), an admin
   has to allow it for this project first. Never paste the file into a chat or put it in the repo.
4. **Deploy.** In the `worker` folder: `npx wrangler login`, then
   `npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON` (paste the file's contents when asked), then
   `npx wrangler deploy`. Delete the key file from your computer afterwards.
5. **Sign-in with Google, not a code by email.** People sign in with their own tevrixai.com Google account and
   password, the one they already use for Gmail. Nobody makes a new password, and no code is emailed.
   - In Google Cloud, project `tevrix-bd`: *APIs & Services → Credentials → Create credentials → OAuth client
     ID → Web application*. Under *Authorised redirect URIs* add
     `https://<team name>.cloudflareaccess.com/cdn-cgi/access/callback`. Note the client ID and client secret.
     If asked to set up the consent screen first, choose **Internal**, so only tevrixai.com accounts can use it.
   - In Zero Trust: *Settings → Authentication → Login methods → Add new → Google*. Paste the client ID and
     secret there (into Cloudflare's page only, never into a chat or the repo). Use its *Test* button.
   - In Zero Trust: *Access → Applications → Add an application → Self-hosted*, for the Worker's address. Add
     one policy: allow emails ending in `@tevrixai.com`. Under login methods tick **Google** only and leave
     *One-time PIN* off. Set *Session duration* to **1 month**, so people sign in about once a month per device.
   - Copy the application's **AUD tag** into `ACCESS_AUD` in `worker/wrangler.toml`, with the team name in
     `ACCESS_TEAM`, and deploy again. Until both are filled in, the console refuses everyone.
6. **Who gets in.** In the Sheet's Settings tab, list every address that should open the console in
   `DASHBOARD_USERS`, separated by commas. On Cloudflare this list is the only way in: being an editor of the
   Sheet is not enough, as it is for the Apps Script console.
7. **The Run buttons.** They work through a one-minute timer in the Apps Script (`runRequestTick`). Once the
   version of `Code.gs` that has it is live, open the Sheet as the BD account and use **Tevrix BD → Install
   triggers** once more. It replaces the existing timers and adds the new one. The timer runs about 1,440
   times a day and each run takes a second or two, well inside a Workspace account's daily limit for timers.
8. **The buttons are on** (`ALLOW_WRITES = "true"` in `worker/wrangler.toml`, since 17 Dec 2026, after a check
   against a copy of the Sheet). To make the console read-only again, set it to `"false"` and push to `main`.
9. **Automatic deploys (GitHub → Cloudflare).** Once this is set up, every change to the console on `main`
   goes live on Cloudflare by itself: the `deploy worker` workflow runs the tests, deploys, and then checks
   that the console still turns away anyone who is not signed in. Do this once:
   - Cloudflare dashboard → *My Profile → API Tokens → Create Token* → the **Edit Cloudflare Workers**
     template → limit it to the Business@tevrixai.com account → *Create Token*. Copy the token.
   - GitHub → the tevrix-bd repo → *Settings → Secrets and variables → Actions → New repository secret*:
     name `CLOUDFLARE_API_TOKEN`, value = the token. Never paste it into a chat or a file in the repo: it
     lets its holder replace the console.
   - GitHub → *Actions → deploy worker → Run workflow*. When it is green, the console runs the code in the repo.
   Until the secret exists the workflow runs the tests and stops with a notice. The Google key is not part of
   this: it stays in Cloudflare, and a deploy keeps it.
