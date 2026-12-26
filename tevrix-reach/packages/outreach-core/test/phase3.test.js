'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/index.js');

test('stripQuotedReply: keeps only the new text (Gmail)', () => {
  const body = [
    'Thanks, this is interesting — can you send pricing?',
    '',
    'On Mon, 22 Dec 2026 at 10:00, Panshul <p@tevrixai.com> wrote:',
    '> Hi there, wanted to introduce HireMind AI...',
    '> It automates the first hiring round.',
  ].join('\n');
  assert.equal(core.stripQuotedReply(body), 'Thanks, this is interesting — can you send pricing?');
});

test('stripQuotedReply: Outlook From: block and Original Message', () => {
  const outlook = ['Not right now, thanks.', '', 'From: Panshul', 'Sent: Monday', 'To: Jo'].join('\n');
  assert.equal(core.stripQuotedReply(outlook), 'Not right now, thanks.');
  const orig = ['Please remove me.', '', '----- Original Message -----', 'blah'].join('\n');
  assert.equal(core.stripQuotedReply(orig), 'Please remove me.');
});

test('stripQuotedReply: plain reply unchanged; mobile signature cut', () => {
  assert.equal(core.stripQuotedReply('Sounds good, let us talk.'), 'Sounds good, let us talk.');
  assert.equal(core.stripQuotedReply('Yes please.\n\nSent from my iPhone'), 'Yes please.');
});

test('classifyReply works on stripped text', () => {
  const body = 'please remove me\n\nOn Mon wrote:\n> original';
  assert.equal(core.classifyReply(core.stripQuotedReply(body)), 'UNSUBSCRIBE');
});
