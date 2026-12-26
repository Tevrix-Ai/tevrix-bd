# Tevrix Reach

Multi-channel outbound platform (compliant build). Monorepo: a NestJS API and a Next.js web app, Postgres + Redis for data and agent jobs.

> Channels are compliant by design: email, X (official API), WhatsApp Business API, and first-party website intent. LinkedIn is human-in-the-loop only — no session automation or engagement scraping. See the project docs "ReachHunt teardown + clean-room build spec" and "unified system build plan".

## Phase 0 (this scaffold)
- npm workspaces monorepo
- Postgres + Redis via Docker
- `apps/api` — NestJS + Prisma with the full data model, health + workspaces endpoints
- `apps/web` — Next.js shell in the Tevrix design tokens

## Phase 1 (lead store + compliant email outreach)
Everything here is **draft-first**: nothing is emailed until a human approves it, and every send is
re-checked against the suppression list at the moment of sending.

- `packages/outreach-core` — framework-free, fully unit-tested logic shared by the API and the send
  worker: email normalization/validation, suppression matching (exact address or whole domain),
  lead dedupe, template rendering, the send-gate (`canSend` / `selectSendable`), stateless
  one-click unsubscribe (HMAC), and lightweight reply classification. Run `npm test`.
- **Leads** — `POST /workspaces/:ws/leads/import` dedupes against the workspace and within the batch,
  drops invalid addresses, and skips anyone suppressed. `GET .../leads` lists/searches.
- **Suppression** — `GET/POST /workspaces/:ws/suppression`. Store an address or a whole `@domain`.
- **Campaigns** — `POST /workspaces/:ws/campaigns` (name + ordered steps; a step reuses a template or
  defines one inline). `POST .../campaigns/:id/leads` queues leads (skips suppressed / no-email / dupes).
- **Drafts & review** — `POST .../campaigns/:id/generate-drafts` builds first-step email drafts
  (placeholders filled from the lead, unsubscribe footer appended). `GET .../review-queue` shows them;
  `POST .../messages/:id/approve` and `.../reject` clear the queue.
- **Send** — `POST .../send-approved` sends only approved, unsent, un-suppressed messages through the
  email transport. No `SMTP_URL` set → the **dev transport** logs and sends nothing, so the full
  pipeline runs locally without touching the network. Set `SMTP_URL` for real SMTP (nodemailer).
- **Unsubscribe** — public `GET /u/:token` (the link in every email) shows a button; pressing it suppresses the address.
  Opening the link alone does nothing, because mail scanners open links. **Bounces** — `POST /webhooks/email/bounce` marks the lead and suppresses the address.

### Config (see `apps/api/.env.example`)
`SMTP_URL` (blank = dev transport), `MAIL_FROM`, `API_PUBLIC_URL` (base for unsubscribe links),
`UNSUBSCRIBE_SECRET`.

## Phase 2 (sequences, scheduling, webhook auth)
- **Sequence follow-ups** — `POST .../campaigns/:id/generate-followups` advances members to their next
  email step when it is due. Follow-ups are still **draft-first** (next step created as a draft for
  review), stop the moment a lead replies or unsubscribes, never stack a second pending draft, and
  respect each step's `delayHours` since the last send. The decision lives in `planFollowup` (core, tested).
- **Scheduler** — a BullMQ repeatable job (`SchedulerService`) runs the pipeline every
  `SCHEDULER_INTERVAL_MINUTES`: for each workspace it generates due follow-ups for RUNNING campaigns,
  then sends approved, unsent mail. It never approves anything itself. No `REDIS_URL`, or
  `SCHEDULER_ENABLED=false`, and it stays off — the manual endpoints still work.
- **Webhook signature verification** — `POST /webhooks/email/bounce` now requires an HMAC-SHA256 of the
  raw body in `X-Tevrix-Signature` when `WEBHOOK_SECRET` is set (`verifyWebhookSignature`, core, tested,
  timing-safe). With no secret set the check is skipped (dev only, logged).

### Config (Phase 2)
`REDIS_URL`, `SCHEDULER_ENABLED` (default on), `SCHEDULER_INTERVAL_MINUTES` (default 10),
`WEBHOOK_SECRET` (blank = webhook auth off, dev only).

## Phase 3 (inbound ingestion + unified inbox)
- **Inbound ingestion** — signed `POST /webhooks/email/inbound` (JSON: `workspaceId`, `from`, `text`, optional `subject`, `inReplyTo`; SendGrid or Postmark need a small
  adapter first, as their payloads and signatures differ). It matches the reply to the right conversation (In-Reply-To
  threading first, then the lead's latest email thread, creating the lead/thread if unknown), stores the
  INBOUND message, and **classifies** it with `classifyReply` over `stripQuotedReply`-cleaned text.
- **Closes the loop with Phase 2** — a reply sets the conversation's `replyLabel` and moves the campaign
  membership to `replied`, so follow-ups stop. An `UNSUBSCRIBE`-classified reply also suppresses the address.
- **Unified inbox** — `GET /workspaces/:ws/inbox?label=INTERESTED` lists conversations (newest first) with
  the lead and a clean last-message snippet; `GET .../conversations/:id` returns the full thread;
  `POST .../conversations/:id/label` and `.../assign` triage manually. Labels: INTERESTED, NOT_NOW,
  WRONG_PERSON, UNSUBSCRIBE, OUT_OF_OFFICE, OTHER.
- Both webhook routes share the same HMAC signature check (`WEBHOOK_SECRET`).

## Prerequisites
Node 20+, Docker Desktop.

## Setup
```bash
cp .env.example .env
cp apps/api/.env.example apps/api/.env   # Prisma reads this
npm install
npm run db:up            # start Postgres + Redis
npm run db:migrate       # create the schema
```

## Run (two terminals)
```bash
npm run dev:api          # http://localhost:4000/health
npm run dev:web          # http://localhost:3000
```

## Next phases
1. ~~Lead store + email outreach pipeline~~ ✅ done (Phase 1)
2. ~~Sequence follow-ups, BullMQ scheduling, webhook signature verification~~ ✅ done (Phase 2)
3. ~~Inbound email ingestion + reply classification into a unified inbox~~ ✅ done (Phase 3)
4. ~~Auth + multi-user~~ ✅ done (Phase 4): email/password + JWT, a global guard that enforces workspace membership on every `:workspaceId` route, web login; agents (research / outreach / reply) next
5. X API, WhatsApp API, website intent
6. CRM, integrations, billing/credits

_Dashboard now runs on a live `GET /workspaces/:ws/metrics` endpoint (sent, contacted, replies, reply rate, drafts pending, leads, suppressed, replies-by-intent)._

## Using it
Leads (import a CSV) → Campaigns (write the emails) → add leads → **Start** → **Create drafts** → approve in the
Review queue. Only approved emails in RUNNING campaigns are sent, and never to someone who has replied.
With `SMTP_URL` blank, emails are marked as sent but nothing leaves.

## Tests
`npm test` (logic), and `npm run build -w apps/api && npm run test:e2e -w apps/api` for the whole loop against
Postgres. CI runs both on every change here. In production set `NODE_ENV=production`: the API then refuses to
start or accept webhooks without real `JWT_SECRET`, `UNSUBSCRIBE_SECRET` and `WEBHOOK_SECRET` values.
