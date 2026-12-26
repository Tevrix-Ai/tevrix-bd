'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/index.js');

test('normalizeEmail / isValidEmail', () => {
  assert.equal(core.normalizeEmail('  Foo@Bar.COM '), 'foo@bar.com');
  assert.equal(core.normalizeEmail(null), '');
  assert.equal(core.domainOf('a@b.co.uk'), 'b.co.uk');
  assert.ok(core.isValidEmail('x@y.com'));
  assert.ok(!core.isValidEmail('no-at'));
  assert.ok(!core.isValidEmail('a@b'));
  assert.ok(!core.isValidEmail('a b@c.com'));
});

test('isSuppressed: exact, domain, blank-is-suppressed', () => {
  const list = ['blocked@acme.com', '@competitor.com'];
  assert.ok(core.isSuppressed('blocked@acme.com', list));
  assert.ok(core.isSuppressed('BLOCKED@ACME.COM', list)); // case-insensitive
  assert.ok(core.isSuppressed('anyone@competitor.com', list)); // whole domain
  assert.ok(!core.isSuppressed('ok@acme.com', list)); // same domain, different address, not blocked
  assert.ok(core.isSuppressed('', list)); // no address -> never send
  assert.ok(core.isSuppressed('garbage', list)); // invalid -> never send
});

test('dedupeLeads: existing, within-batch, invalid', () => {
  const existing = ['has@x.com'];
  const incoming = [
    { email: 'HAS@x.com', fullName: 'Dup of existing' },
    { email: 'new1@x.com' },
    { email: 'new1@x.com', fullName: 'Dup within batch' },
    { email: 'bad' },
    { fullName: 'no email' },
    { email: 'new2@x.com' },
  ];
  const r = core.dedupeLeads(incoming, existing);
  assert.deepEqual(r.unique.map((l) => l.email), ['new1@x.com', 'new2@x.com']);
  assert.equal(r.duplicates.length, 2);
  assert.equal(r.invalid.length, 2);
  // emails on unique are normalized
  assert.ok(r.unique.every((l) => l.email === l.email.toLowerCase()));
});

test('renderTemplate: fill, fallback, missing', () => {
  const tpl = 'Hi {{fullName}} at {{company}} — saw {{signal}}.';
  const a = core.renderTemplate(tpl, { fullName: 'Sam', company: 'Acme', signal: 'your hiring post' });
  assert.equal(a.text, 'Hi Sam at Acme — saw your hiring post.');
  assert.deepEqual(a.missing, []);
  const b = core.renderTemplate(tpl, { fullName: 'Sam', company: '' }, { fallback: { company: 'your team' } });
  assert.equal(b.text, 'Hi Sam at your team — saw .');
  assert.deepEqual(b.missing, ['signal']); // empty, no fallback -> reported
});

test('canSend: full gate', () => {
  const base = { to: 'a@b.com', isDraft: false, approvedAt: new Date(), sentAt: null };
  assert.deepEqual(core.canSend(base, { suppression: [] }), { ok: true });
  assert.equal(core.canSend({ ...base, isDraft: true }).reason, 'still_draft');
  assert.equal(core.canSend({ ...base, approvedAt: null }).reason, 'not_approved');
  assert.equal(core.canSend({ ...base, sentAt: new Date() }).reason, 'already_sent');
  assert.equal(core.canSend({ ...base, to: 'nope' }).reason, 'invalid_recipient');
  assert.equal(core.canSend(base, { suppression: ['a@b.com'] }).reason, 'suppressed');
  assert.equal(core.canSend(null).reason, 'no_message');
});

test('selectSendable: only approved, unsent, un-suppressed go out', () => {
  const now = new Date();
  const msgs = [
    { id: '1', to: 'ok@x.com', isDraft: false, approvedAt: now, sentAt: null },
    { id: '2', to: 'draft@x.com', isDraft: true, approvedAt: null, sentAt: null },
    { id: '3', to: 'sent@x.com', isDraft: false, approvedAt: now, sentAt: now },
    { id: '4', to: 'blocked@x.com', isDraft: false, approvedAt: now, sentAt: null },
    { id: '5', to: 'notok@x.com', isDraft: false, approvedAt: null, sentAt: null },
  ];
  const { sendable, skipped } = core.selectSendable(msgs, { suppression: ['blocked@x.com'] });
  assert.deepEqual(sendable.map((m) => m.id), ['1']);
  const reasons = Object.fromEntries(skipped.map((s) => [s.message.id, s.reason]));
  assert.deepEqual(reasons, { '2': 'still_draft', '3': 'already_sent', '4': 'suppressed', '5': 'not_approved' });
});

test('unsubscribe token: round-trips and rejects tampering', () => {
  const secret = 's3cr3t';
  const tok = core.unsubscribeToken('ws_1', 'Person@Acme.com', secret);
  const v = core.verifyUnsubscribe(tok, secret);
  assert.deepEqual(v, { workspaceId: 'ws_1', email: 'person@acme.com' });
  assert.equal(core.verifyUnsubscribe(tok, 'wrong-secret'), null); // bad secret
  assert.equal(core.verifyUnsubscribe(tok + 'x', secret), null); // tampered sig
  assert.equal(core.verifyUnsubscribe('garbage', secret), null);
  assert.equal(core.verifyUnsubscribe('', secret), null);
  const url = core.unsubscribeUrl('https://app.tevrixai.com/', 'ws_1', 'p@a.com', secret);
  assert.ok(url.startsWith('https://app.tevrixai.com/u/'));
  assert.ok(!url.includes('//u/')); // trailing slash trimmed
});

test('withUnsubscribeFooter: appends once, idempotent', () => {
  const url = 'https://app.tevrixai.com/u/abc';
  const once = core.withUnsubscribeFooter('Hello there.', url);
  assert.ok(once.includes(url));
  const twice = core.withUnsubscribeFooter(once, url);
  assert.equal(once, twice); // not appended again
});

test('classifyReply: priority order', () => {
  assert.equal(core.classifyReply('Please unsubscribe me'), 'UNSUBSCRIBE');
  assert.equal(core.classifyReply('I am out of office until Monday'), 'OUT_OF_OFFICE');
  assert.equal(core.classifyReply('You want the wrong person, reach out to Dana'), 'WRONG_PERSON');
  assert.equal(core.classifyReply('Not right now, circle back next quarter'), 'NOT_NOW');
  assert.equal(core.classifyReply('Interested — tell me more about pricing'), 'INTERESTED');
  assert.equal(core.classifyReply('ok'), 'OTHER');
  // unsubscribe beats interested when both appear
  assert.equal(core.classifyReply('interested but please remove me'), 'UNSUBSCRIBE');
});
