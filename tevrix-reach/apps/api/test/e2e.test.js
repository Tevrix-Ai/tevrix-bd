'use strict';
// Drives the built API over HTTP against a real Postgres (DATABASE_URL, schema already pushed).
// Run: npm run build && npm run test:e2e
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');

process.env.SCHEDULER_ENABLED = 'false';
process.env.SMTP_URL = '';
process.env.WEBHOOK_SECRET = '';
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/prisma/prisma.service');

let app, base, db;
const uniq = Date.now().toString(36);
const mail = (n) => `${n}-${uniq}@example.com`;

async function call(method, path, body, token) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}

test.before(async () => {
  app = await NestFactory.create(AppModule, { rawBody: true, logger: ['error'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0);
  base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  db = app.get(PrismaService);
});
test.after(async () => { await app?.close(); });

test('the whole loop: sign up, import, campaign, approve, send, follow up, reply, unsubscribe', async () => {
  // --- accounts and isolation
  assert.equal((await call('GET', '/workspaces')).status, 401);
  const a = (await call('POST', '/auth/register', { email: mail('owner'), password: 'password1' })).body.token;
  const b = (await call('POST', '/auth/register', { email: mail('stranger'), password: 'password1' })).body.token;
  assert.ok(a && b);
  assert.equal((await call('POST', '/auth/login', { email: mail('owner'), password: 'wrong-password' })).status, 401);
  assert.equal((await call('POST', '/auth/login', { email: mail('nobody'), password: 'wrong-password' })).status, 401);
  const ws = (await call('POST', '/workspaces', { name: 'Acme' }, a)).body.id;
  const other = (await call('POST', '/workspaces', { name: 'Other' }, b)).body.id;
  assert.equal((await call('GET', `/workspaces/${ws}/leads`, null, b)).status, 403);
  const W = `/workspaces/${ws}`;

  // --- leads
  await call('POST', `${W}/suppression`, { value: '@blocked.com' }, a);
  const imp = await call('POST', `${W}/leads/import`, { leads: [
    { email: mail('ann'), fullName: 'Ann Lee', company: 'Cafe One' },
    { email: mail('bob'), fullName: 'Bob Roy', company: 'Cafe Two' },
    { email: mail('cat'), fullName: 'Cat Fox', company: 'Cafe Three' },
    { email: mail('ann').toUpperCase() }, { email: 'junk' }, { email: 'x@blocked.com' },
  ] }, a);
  assert.deepEqual([imp.body.created, imp.body.duplicates, imp.body.invalid, imp.body.suppressed], [3, 1, 1, 1]);
  const leads = (await call('GET', `${W}/leads`, null, a)).body;
  assert.equal(leads.length, 3);

  // --- campaign
  const C = (await call('POST', `${W}/campaigns`, { name: 'Launch', steps: [
    { template: { name: 's1', subject: 'Hi {{firstName}}', body: 'Hello {{firstName}} at {{company}}' } },
    { delayHours: 48, template: { name: 's2', subject: 'Following up', body: 'Any thoughts, {{firstName}}?' } },
  ] }, a)).body;
  assert.equal(C.steps.length, 2);
  const stolen = await call('POST', `/workspaces/${other}/campaigns`, { name: 'Steal', steps: [{ templateId: C.steps[0].templateId }] }, b);
  assert.equal(stolen.status, 400, "another workspace's template cannot be used");
  const K = `${W}/campaigns/${C.id}`;
  const add = { leadIds: leads.map((l) => l.id) };
  assert.equal((await call('POST', `${K}/leads`, add, a)).body.added, 3);
  assert.equal((await call('POST', `${K}/leads`, add, a)).body.added, 0);
  assert.equal((await call('POST', `${K}/generate-drafts`, null, a)).body.created, 3);
  assert.equal((await call('POST', `${K}/generate-drafts`, null, a)).body.created, 0, 're-running makes no duplicates');

  // --- review, and nothing leaves until approved AND running
  const queue = (await call('GET', `${W}/review-queue`, null, a)).body;
  assert.equal(queue.length, 3);
  const annDraft = queue.find((d) => d.lead.fullName === 'Ann Lee');
  assert.equal(annDraft.subject, 'Hi Ann');
  assert.match(annDraft.body, /Hello Ann at Cafe One/);
  const send = () => call('POST', `${W}/send-approved`, null, a);
  await call('POST', `${K}/status`, { status: 'RUNNING' }, a);
  assert.equal((await send()).body.sent, 0, 'unapproved drafts are not sent');
  for (const d of queue) await call('POST', `${W}/messages/${d.id}/approve`, null, a);
  await call('POST', `${K}/status`, { status: 'PAUSED' }, a);
  assert.equal((await send()).body.sent, 0, 'a paused campaign does not send');
  await call('POST', `${K}/status`, { status: 'RUNNING' }, a);
  const twice = await Promise.all([send(), send()]);
  assert.equal(twice[0].body.sent + twice[1].body.sent, 3, 'overlapping runs send each email once');

  // --- follow-ups wait, then become drafts
  assert.equal((await call('POST', `${K}/generate-followups`, null, a)).body.created, 0);
  await db.message.updateMany({ where: { conversation: { workspaceId: ws } }, data: { sentAt: new Date(Date.now() - 49 * 3600e3) } });
  assert.equal((await call('POST', `${K}/generate-followups`, null, a)).body.created, 3);
  for (const d of (await call('GET', `${W}/review-queue`, null, a)).body) await call('POST', `${W}/messages/${d.id}/approve`, null, a);

  // --- Ann replies no, Bob unsubscribes by link: neither gets the follow-up already approved for them
  const r = await call('POST', '/webhooks/email/inbound', { workspaceId: ws, from: mail('ann'), text: 'Not interested, thanks' });
  assert.equal(r.body.label, 'NOT_NOW');
  const link = new URL(queue.find((d) => d.lead.fullName === 'Bob Roy').body.match(/https?:\S+\/u\/\S+/)[0]);
  assert.equal((await call('GET', link.pathname)).status, 200);
  assert.equal((await call('GET', `${W}/suppression`, null, a)).body.length, 1, 'only opening the link does nothing');
  assert.equal((await call('POST', link.pathname)).status, 200);
  assert.equal((await call('GET', `${W}/suppression`, null, a)).body.length, 2);
  assert.equal((await send()).body.sent, 1, 'only Cat gets the follow-up');

  // --- inbox and dashboard agree
  const inbox = (await call('GET', `${W}/inbox?label=NOT_NOW`, null, a)).body;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].lastMessage.snippet, 'Not interested, thanks');
  const m = (await call('GET', `${W}/metrics`, null, a)).body;
  assert.deepEqual([m.leads, m.sent, m.contacted, m.byLabel.NOT_NOW], [3, 4, 3, 1]);
  assert.equal(m.replied, 1, 'an unsubscribe by link is not a reply');
});
