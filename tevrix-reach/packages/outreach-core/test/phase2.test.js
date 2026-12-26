'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const core = require('../src/index.js');

const H = (h) => ({ order: 0, delayHours: h });
const steps = [H(0), H(48), H(72)]; // step0 immediate, step1 +48h, step2 +72h

test('planFollowup: not a follow-up until the first step has been sent', () => {
  assert.equal(core.planFollowup({ steps, sentCount: 0 }).reason, 'not_started');
});

test('planFollowup: stops on reply, never stacks drafts', () => {
  assert.equal(core.planFollowup({ steps, sentCount: 1, replied: true, lastSentAt: new Date() }).reason, 'replied');
  assert.equal(core.planFollowup({ steps, sentCount: 1, hasOpenDraft: true, lastSentAt: new Date() }).reason, 'draft_pending');
});

test('planFollowup: waits out the delay, then becomes due', () => {
  const lastSentAt = new Date('2026-01-01T00:00:00Z');
  const tooSoon = new Date('2026-01-02T00:00:00Z'); // +24h, step1 needs +48h
  const r1 = core.planFollowup({ steps, sentCount: 1, lastSentAt, now: tooSoon });
  assert.equal(r1.due, false);
  assert.equal(r1.reason, 'waiting');
  const later = new Date('2026-01-03T01:00:00Z'); // +49h
  const r2 = core.planFollowup({ steps, sentCount: 1, lastSentAt, now: later });
  assert.equal(r2.due, true);
  assert.equal(r2.stepIndex, 1);
});

test('planFollowup: sequence completes after the last step', () => {
  assert.equal(core.planFollowup({ steps, sentCount: 3, lastSentAt: new Date('2000-01-01') }).reason, 'sequence_complete');
});

test('planFollowup: missing last-send time is not due', () => {
  assert.equal(core.planFollowup({ steps, sentCount: 1, lastSentAt: null }).reason, 'no_last_send');
});

test('verifyWebhookSignature: accepts a valid HMAC, rejects everything else', () => {
  const secret = 'whsec_123';
  const body = JSON.stringify({ email: 'a@b.com', workspaceId: 'ws_1' });
  const hex = crypto.createHmac('sha256', secret).update(body).digest('hex');
  assert.ok(core.verifyWebhookSignature(body, hex, secret));
  assert.ok(core.verifyWebhookSignature(body, 'sha256=' + hex, secret)); // prefixed form
  assert.ok(core.verifyWebhookSignature(Buffer.from(body), hex, secret)); // buffer body
  assert.ok(!core.verifyWebhookSignature(body, hex, 'wrong-secret'));
  assert.ok(!core.verifyWebhookSignature(body + ' ', hex, secret)); // body tampered
  assert.ok(!core.verifyWebhookSignature(body, 'deadbeef', secret)); // short/junk sig
  assert.ok(!core.verifyWebhookSignature(body, '', secret)); // no sig
  assert.ok(!core.verifyWebhookSignature(body, hex, '')); // no secret
});
