// Send order and the standard reply in Code.gs. Run: node tests/js/test_replies.js
const fs = require('fs'), vm = require('vm'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../apps-script/Code.gs'), 'utf8');
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }

const DAY = 86400000, ago = (days) => new Date(Date.now() - days * DAY);
const US = 'panshul@team.example', THEM = 'nora@lead.example';
const TEXT = 'Hi {first_name},\n\nThanks for coming back to me. You can pick a time here: {booking_link}';
const ON = { STANDARD_REPLY_ON: 'TRUE', STANDARD_REPLY: TEXT, BOOKING_LINK: 'https://cal.example/demo' };

// msgs: the Gmail thread, oldest first, as { from, at, draft }.
function run(rows, settings = {}, msgs = [], opts = {}) {
  const sent = [], logs = [], alerts = [];
  let count = opts.sentToday || 0;
  const ctx = {
    console, Utilities: { sleep: () => {}, formatDate: () => '2026-12-23' },
    SpreadsheetApp: { getActive: () => ({ getUrl: () => 'https://sheet' }) },
    Gmail: { Users: { Threads: { get: () => ({ messages: msgs.map((m, i) => ({
      internalDate: String(m.at.getTime()), labelIds: m.draft ? ['DRAFT'] : ['INBOX'],
      payload: { headers: [{ name: 'From', value: 'X <' + m.from + '>' }, { name: 'Message-ID', value: '<m' + i + '>' }] } })) }) } } },
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const S = Object.assign({ MAILBOXES: 'bd@us.example', DAILY_CAP_PER_MAILBOX: '15', MAX_SENDS_PER_RUN: '50' }, settings);
  const t = { lastRow: rows.length + 1, has: () => true, get: (r, k) => { const v = rows[r - 2][k]; return v === undefined ? '' : v; },
    set: (r, k, v) => { rows[r - 2][k] = v; } };
  Object.assign(ctx, {
    settings_: () => S, me_: () => 'bd@us.example', table_: () => t, dncSet_: () => ({ emails: opts.dnc || {}, domains: {} }),
    ourAddresses_: () => ['bd@us.example', US], log_: (a, l, d) => logs.push([a, l, d]), alert_: (s, b) => alerts.push([s, b]),
    sendRaw_: (o) => { sent.push(o); return { threadId: 't', messageId: 'm' }; }, htmlFor_: () => null,
    inWindow_: () => true, addressGate_: () => ({ ok: true }), checkThreadRow_: () => false,
    sentToday_: () => count, bumpSentToday_: () => { count++; },
  });
  ctx.runSends_(false);
  return { sent, logs, alerts, rows, ctx };
}
const lead = (o) => Object.assign({ lead_id: 'L', company: 'Co', country: 'UK', email: 'x@co.example', email_status: 'safe',
  subject: 'hello', email_1: 'one', follow_up_1: 'two', follow_up_2: 'three', angle: 'volume', mailbox: 'bd@us.example', thread_id: 't' }, o);
const kinds = (R) => R.logs.filter((l) => /^sent_/.test(l[0])).map((l) => l[0] + ':' + l[1]);

// ---------------------------------------------------------------- send order
const mixed = () => [
  lead({ lead_id: 'new1', stage: 'approved', decision: 'approve', thread_id: '' }),
  lead({ lead_id: 'day5', stage: 'sent_1', sent_1_at: ago(5) }),
  lead({ lead_id: 'day12', stage: 'sent_2', sent_1_at: ago(12) }),
  lead({ lead_id: 'answer', stage: 'replied', reply_draft: 'Sure.', reply_decision: 'send', sent_1_at: ago(3) }),
  lead({ lead_id: 'day9', stage: 'sent_1', sent_1_at: ago(9) }),
];
{
  const R = run(mixed(), {}, [{ from: THEM, at: ago(1) }]);
  check(kinds(R).join(' ') === 'sent_reply:answer sent_fu2:day12 sent_fu1:day9 sent_fu1:day5 sent_first:new1',
    'answers, then follow-ups (oldest first), then new emails');
  const C = run(mixed(), { DAILY_CAP_PER_MAILBOX: '3' }, [{ from: THEM, at: ago(1) }]);
  check(!kinds(C).some((k) => /first/.test(k)) && kinds(C).length === 4, 'at the daily cap it is the new email that waits');
}
{
  const R = run([lead({ lead_id: 'b', stage: 'approved', decision: 'approve' }), lead({ lead_id: 'c', stage: 'approved', decision: 'approve' })]);
  check(kinds(R).join(' ') === 'sent_first:b sent_first:c', 'new emails keep the Sheet order among themselves');
}

// ---------------------------------------------------------------- standard reply
const got = ago(0.05);
const interested = (o) => lead(Object.assign({ stage: 'replied', reply_label: 'interested', reply_draft: '[standard reply]',
  reply_text: 'Happy to have a call.', replied_at: got, contact_name: 'Nora Quinn', sent_1_at: ago(2) }, o));
const thread = [{ from: US, at: ago(2) }, { from: THEM, at: got }];
{
  const R = run([interested()], ON, thread), b = R.sent[0] && R.sent[0].body;
  check(R.sent.length === 1 && R.sent[0].to === THEM, 'goes to the person who wrote back, with no click');
  check(/^Hi Nora,/.test(b) && b.includes('https://cal.example/demo') && !/[{}[\]]/.test(b), 'name and booking link are filled in');
  check(R.rows[0].reply_sent_at && /^Hi Nora/.test(R.rows[0].reply_draft), 'the row records the text that went out');
  check(R.alerts.length === 1 && /Interested: Co/.test(R.alerts[0][0]), 'the founder is alerted');
  check(R.logs.some((l) => l[0] === 'sent_reply' && /standard reply/.test(l[2])), 'the Log says it was the standard reply');
}
const waits = (msg, row, settings, msgs, opts) => {
  const R = run([interested(row)], Object.assign({}, ON, settings), msgs || thread, opts);
  check(R.sent.length === 0 && !R.rows[0].reply_sent_at, 'waits for a person: ' + msg);
  return R;
};
waits('the switch is off', {}, { STANDARD_REPLY_ON: 'FALSE' });
waits('the switch is missing from Settings', {}, { STANDARD_REPLY_ON: undefined });
waits('sending is paused', {}, { SENDING_PAUSED: 'TRUE' });
waits('Claude wrote a draft of its own', { reply_draft: 'Hi, about pricing: ...' });
waits('not labelled interested', { reply_label: 'other' });
waits('a second message from the same company', { reply_text: '[new reply] And the price?' });
{
  const R = waits('partner lead, while there is no partner text', { angle: 'partner' });
  check(/STANDARD_REPLY_PARTNER is blank/.test(R.rows[0].reviewer_notes), 'and the notes say which setting is blank');
  const PT = Object.assign({}, ON, { STANDARD_REPLY_PARTNER: 'Hi {first_name}, about the partnership: {booking_link}' });
  const P = run([interested({ angle: 'partner' })], PT, thread), Q = run([interested()], PT, thread);
  check(P.sent.length === 1 && /about the partnership/.test(P.sent[0].body) && !/coming back to me/.test(P.sent[0].body), 'a partner gets the partner text');
  check(Q.sent.length === 1 && !/partnership/.test(Q.sent[0].body), 'a product lead never does');
}
waits('booking link blank', {}, { BOOKING_LINK: '' });
waits('standard text blank', {}, { STANDARD_REPLY: '' });
waits('standard text without the booking link', {}, { STANDARD_REPLY: 'Hi, call me.' });
waits('standard text with an unknown blank to fill', {}, { STANDARD_REPLY: TEXT + ' {company}' });
waits('someone already answered in Gmail', {}, {}, thread.concat({ from: US, at: ago(0.01) }));
waits('they wrote again after Claude read it', {}, {}, thread.concat({ from: THEM, at: ago(0.01) }));
waits('address is on Do not contact', {}, {}, thread, { dnc: { [THEM]: true } });
{
  const R = waits('no message found in Gmail', {}, {}, []);
  check(/STANDARD REPLY NOT SENT/.test(R.rows[0].reviewer_notes), 'and the reason is in the notes');
}
{
  const R = run([interested()], ON, thread.concat({ from: US, at: ago(0.01), draft: true }));
  check(R.sent.length === 1, 'an unsent Gmail draft does not count as an answer');
}
{
  const R = run([interested({ reply_decision: 'send', reply_label: '' })], Object.assign({}, ON, { STANDARD_REPLY_ON: 'FALSE' }), thread);
  check(R.sent.length === 1 && /cal\.example/.test(R.sent[0].body), 'a founder pressing Send on the mark sends the real text');
  const B = run([interested({ reply_decision: 'send' })], { STANDARD_REPLY_ON: 'FALSE' }, thread);
  check(B.sent.length === 0 && B.rows[0].reply_decision === '', 'the mark itself is never emailed, even when Send is pressed');
}
{
  const { ctx } = run([]);
  check(ctx.greetingName_('Nora Quinn', 'nora.quinn@x.example') === 'Nora' && ctx.greetingName_('Sam Lee', 'info@x.example') === 'there' &&
    ctx.greetingName_('', THEM) === 'there', 'a shared inbox is greeted "there", not by the name of someone else');
}

console.log(fails ? fails + ' failed' : 'all reply and send-order checks passed');
process.exit(fails ? 1 : 0);
