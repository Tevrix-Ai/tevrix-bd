# Tevrix Reach

Multi-channel outbound platform (compliant build). Monorepo: a NestJS API and a Next.js web app, Postgres + Redis for data and agent jobs.

> Channels are compliant by design: email, X (official API), WhatsApp Business API, and first-party website intent. LinkedIn is human-in-the-loop only — no session automation or engagement scraping. See the project docs "ReachHunt teardown + clean-room build spec" and "unified system build plan".

## Phase 0 (this scaffold)
- npm workspaces monorepo
- Postgres + Redis via Docker
- `apps/api` — NestJS + Prisma with the full data model, health + workspaces endpoints
- `apps/web` — Next.js shell in the Tevrix design tokens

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
1. Lead store + email outreach pipeline (campaign engine, review console)
2. Agents (research / outreach / reply) + unified inbox
3. X API, WhatsApp API, website intent
4. CRM, integrations, billing/credits
