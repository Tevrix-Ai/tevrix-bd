// The approved-text check in Code.gs. Run: node tests/js/test_approved_text.js
const fs = require('fs'), vm = require('vm'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../apps-script/Code.gs'), 'utf8');
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }
const ago = (d) => new Date(Date.now() - d * 86400000);

// hasColumn false = the Sheet has no approved_text column yet.
function boot(rows, hasColumn = true) {
  const sent = [], logs = [], alerts = [], gate = [];
  const ctx = { console, Utilities: { sleep: () => {} }, SpreadsheetApp: { getActive: () => ({ getUrl: () => 'https://sheet' }) } };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const t = { lastRow: rows.length + 1, has: (c) => c !== 'approved_text' || hasColumn,
    get: (r, k) => { const v = rows[r - 2][k]; return v === undefined ? '' : v; }, set: (r, k, v) => { rows[r - 2][k] = v; } };
  let n = 0;
  Object.assign(ctx, {
    settings_: () => ({ MAILBOXES: 'bd@us.example', DAILY_CAP_PER_MAILBOX: '15', MAX_SENDS_PER_RUN: '9' }), me_: () => 'bd@us.example',
    table_: () => t, dncSet_: () => ({ emails: {}, domains: {} }), log_: (a, l, d) => logs.push([a, l, d]), alert_: (s, b) => alerts.push([s, b]),
    sendRaw_: (o) => { sent.push(o); return { threadId: 't', messageId: 'm' }; }, htmlFor_: () => null, inWindow_: () => true,
    addressGate_: () => { gate.push(1); return { ok: true }; }, checkThreadRow_: () => false, sentToday_: () => n, bumpSentToday_: () => { n++; },
  });
  return { ctx, t, sent, logs, alerts, gate, rows, send: () => ctx.runSends_(false) };
}
const draft = (o) => Object.assign({ lead_id: 'L', company: 'Co', country: 'UK', email: 'x@co.example', email_status: 'safe', subject: 'hello',
  email_1: 'One.\n\nTwo.', follow_up_1: 'fu one', follow_up_2: 'fu two', angle: 'volume', mailbox: 'bd@us.example', thread_id: '', stage: 'drafted' }, o);
// A row approved by typing "approve" in the Sheet, then changed.
function approved(change, after) {
  const R = boot([draft({ decision: 'approve' })]);
  R.ctx.applyDecision_(R.t, 2, { MAILBOXES: 'bd@us.example' });
  Object.assign(R.rows[0], after || {}, change || {});
  return R;
}
const day5 = { stage: 'sent_1', sent_1_at: ago(5), thread_id: 't' };

{
  const R = approved(); R.send();
  check(R.sent.length === 1 && R.rows[0].stage === 'sent_1', 'an approved email that has not changed is sent');
}
for (const [f, v, word] of [['email_1', 'Something else.', 'email 1'], ['subject', 'new subject', 'subject'], ['email', 'other@co.example', 'address']]) {
  const R = approved({ [f]: v }); R.send();
  const o = R.rows[0];
  check(!R.sent.length && o.stage === 'drafted' && o.decision === '' && new RegExp(word + ' changed after approval').test(o.reviewer_notes) &&
    R.logs.some((l) => l[0] === 'text_changed'), 'changed ' + word + ': not sent, back to Review with the reason');
  check(!R.gate.length, 'and no address check is spent on it');
  R.rows[0].decision = 'approve'; R.send();
  check(R.sent.length === 1, 'approving the new ' + word + ' sends it');
}
{
  const R = approved({ follow_up_1: 'changed later' }); R.send();
  check(R.sent.length === 1, 'a changed follow-up does not stop the first email');
  Object.assign(R.rows[0], day5); R.send(); R.send(); R.send();
  check(R.sent.length === 1 && R.rows[0].stage === 'sent_1' && /FOLLOW-UP HELD/.test(R.rows[0].reviewer_notes), 'but that follow-up is held');
  check(R.alerts.length === 1 && R.logs.filter((l) => l[0] === 'text_changed').length === 1, 'with one alert and one Log row, not one every 15 minutes');
  R.rows[0].approved_text = ''; R.send();
  check(R.sent.length === 2, 'clearing approved_text sends it as it is');
}
{
  const R = approved({ email_1: 'One.\r\n\r\nTwo.  ', subject: ' hello', email: 'X@co.example' }); R.send();
  check(R.sent.length === 1, 'line ends, outer spaces and capital letters in the address are not changes');
  const T = (a, b) => R.ctx.TEXT_PRINT('subject', a) === R.ctx.TEXT_PRINT('subject', b);
  check(T("'=SUM of roles", '=SUM of roles') && T(2026, '2026'), 'nor are the ways the Sheet stores text');
  check(!T('hire', 'Hire') && !T('£20', '£30') && !T('a b', 'ab') && !T('', 'x'), 'but any other difference is');
}
{
  const R = boot([draft({ stage: 'sent_1', sent_1_at: ago(5), thread_id: 't' })]); R.send();
  check(R.sent.length === 1 && /follow_up_2:/.test(R.rows[0].approved_text), 'a row from before the check is sent and stamped from then on');
  const N = boot([draft({ stage: 'approved', decision: 'approve' })], false); N.send();
  check(N.sent.length === 1 && N.rows[0].approved_text === undefined, 'without the column nothing changes');
}

console.log(fails ? fails + ' failed' : 'all approved-text checks passed');
process.exit(fails ? 1 : 0);
