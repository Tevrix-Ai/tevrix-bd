// The country list, the duplicate check and the evidence check in Code.gs. Run: node tests/js/test_sheet_safety.js
const fs = require('fs'), vm = require('vm'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../apps-script/Code.gs'), 'utf8');
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }
const ago = (d) => new Date(Date.now() - d * 86400000);

function table(rows, cols) {
  return { lastRow: rows.length + 1, has: (c) => !cols || cols.includes(c),
    get: (r, k) => { const v = rows[r - 2][k]; return v === undefined ? '' : v; }, set: (r, k, v) => { rows[r - 2][k] = v; } };
}
const EV_COLS = ['lead_id', 'company', 'used_in', 'claim', 'source_url', 'source_date', 'exact_words', 'added_at', 'added_by'];
// evidence: rows of the Evidence tab, or null when the Sheet has no such tab.
function boot(rows, settings, evidence = null, evCols = EV_COLS) {
  const sent = [], logs = [], gate = [];
  const ctx = { console, Utilities: { sleep: () => {} }, SpreadsheetApp: { getActive: () => ({ getUrl: () => 'https://sheet' }) } };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const t = table(rows), S = Object.assign({ MAILBOXES: 'bd@us.example', DAILY_CAP_PER_MAILBOX: '15', MAX_SENDS_PER_RUN: '9' }, settings);
  let n = 0;
  Object.assign(ctx, {
    settings_: () => S, me_: () => 'bd@us.example', dncSet_: () => ({ emails: {}, domains: {} }),
    table_: (name) => { if (name !== 'Evidence') return t; if (!evidence) throw new Error('Missing tab: Evidence'); return table(evidence, evCols); },
    log_: (a, l, d) => logs.push([a, l, d]), alert_: () => {},
    sendRaw_: (o) => { sent.push(o); return { threadId: 't', messageId: 'm' }; }, htmlFor_: () => null, inWindow_: () => true,
    addressGate_: () => { gate.push(1); return { ok: true }; }, checkThreadRow_: () => false, sentToday_: () => n, bumpSentToday_: () => { n++; },
  });
  return { ctx, sent, logs, gate, rows, send: () => ctx.runSends_(false), logged: (a) => logs.filter((l) => l[0] === a).length };
}
let k = 0;
const row = (o) => { k++; return Object.assign({ lead_id: 'L-' + k, company: 'Co ' + k, country: 'UK', email: 'x@co' + k + '.example', email_status: 'safe', subject: 'hello',
  email_1: 'One.', follow_up_1: 'fu one', follow_up_2: 'fu two', angle: 'volume', mailbox: 'bd@us.example', thread_id: '', stage: 'approved', decision: 'approve' }, o); };
const gone = (o) => row(Object.assign({ stage: 'sent_1', sent_1_at: ago(1), thread_id: 't' }, o));
const inReview = (o, re) => o.stage === 'drafted' && o.decision === '' && re.test(o.reviewer_notes);

// ---- everything off, as on the day this goes live
{
  const a = row(), R = boot([a, row({ lead_id: a.lead_id, email: a.email }), row({ country: 'India' })], {}); R.send();
  check(R.sent.length === 3, 'with no new Settings the sender works as before');
}

// ---- country list
{
  const R = boot([row(), row({ country: 'India' })], { SEND_COUNTRIES: 'Ireland, India' }); R.send();
  check(R.sent.length === 1 && R.rows[1].stage === 'sent_1', 'a country on the list is emailed');
  check(inReview(R.rows[0], /UK is not on the country list/) && R.logged('country_blocked') === 1 && R.gate.length === 1, 'any other goes back to Review, with no address check spent');
  R.send();
  check(R.logged('country_blocked') === 1, 'and stays there quietly');
}
{
  const R = boot([row({ stage: 'sent_1', sent_1_at: ago(5), thread_id: 't' })], { SEND_COUNTRIES: 'India' }); R.send(); R.send();
  check(!R.sent.length && R.rows[0].stage === 'sent_1' && R.rows[0].reviewer_notes.match(/FOLLOW-UP HELD/g).length === 1, 'a country taken off the list later: its follow-ups are held, with one note');
}
{
  const { ctx } = boot([], {}), L = ctx.COUNTRY_LISTED;
  check(L('United Kingdom', 'uk, IE') && L('England', 'UK') && L('Ireland', 'uk, IE') && L('UAE', 'United Arab Emirates;India'), 'names for the same country count as one');
  check(!L('Ireland', 'UK') && !L('UK', 'Irland') && !L('', 'UK') && !L('constructor', 'UK'), 'a different, misspelt or missing country does not match');
  check(L('UK', '') && L('UK', undefined) && L('UK', ' , '), 'a blank list allows all');
}

// ---- duplicates
const DUP = { BLOCK_DUPLICATES: 'TRUE' };
{
  const a = row(), R = boot([a, row({ lead_id: a.lead_id })], DUP); R.send();
  check(R.sent.length === 1 && a.stage === 'sent_1' && inReview(R.rows[1], /row 2 is already writing/), 'two approved rows for one lead: the first is sent, the second goes back to Review');
}
{
  const a = gone(), R = boot([row({ email: ' ' + a.email.toUpperCase() }), a], DUP); R.send();
  check(!R.sent.length && inReview(R.rows[0], /row 3/) && R.logged('duplicate_blocked') === 1, 'an address already written to under another lead id is caught, wherever its row is');
}
{
  const a = gone({ bounced_at: ago(1), stage: 'bounced' });
  const R = boot([a, row({ lead_id: a.lead_id }), row({ lead_id: 'L-x', email: a.email })], DUP); R.send();
  check(R.sent.length === 1 && R.rows[1].stage === 'sent_1', 'after a bounce the same lead may be tried at a new address');
  check(R.rows[2].stage === 'drafted', 'but not at the one that bounced');
}
{
  const a = row({ stage: 'skipped', decision: 'skip' }), b = row({ stage: 'drafted', decision: '' });
  const R = boot([a, b, row({ lead_id: a.lead_id }), row({ lead_id: b.lead_id }), row({ lead_id: '' }), row({ lead_id: '' })], DUP); R.send();
  check(R.sent.length === 4, 'skipped rows, unapproved drafts and blank lead ids do not block');
}
{
  const a = row({ stage: 'sent_1', sent_1_at: ago(5), thread_id: 't' }), R = boot([a, gone({ lead_id: a.lead_id })], DUP); R.send();
  check(R.sent.length === 1 && a.stage === 'sent_2', 'follow-ups already under way are not stopped');
}

// ---- evidence
const EV = { EVIDENCE_REQUIRED: 'TRUE' };
const fact = (o) => Object.assign({ lead_id: 'L-ev', used_in: 'email_1, follow_up_1', claim: 'Six roles', source_url: 'https://co.example/jobs', exact_words: 'We are hiring six' }, o);
{
  const R = boot([row({ lead_id: 'L-ev' })], EV, [fact({ lead_id: 'L-other' }), fact()]); R.send();
  check(R.sent.length === 1, 'an email with a source is sent');
}
for (const [o, what] of [[{ lead_id: 'L-other' }, 'only for another lead'], [{ used_in: 'follow_up_1' }, 'only for a follow-up'], [{ source_url: 'their site' }, 'with no link'], [{ exact_words: ' ' }, 'with no exact words']]) {
  const R = boot([row({ lead_id: 'L-ev' })], EV, [fact(o)]); R.send();
  check(!R.sent.length && inReview(R.rows[0], /no source for email 1/) && R.logged('evidence_missing') === 1 && !R.gate.length, 'evidence ' + what + ': back to Review');
}
{
  const R = boot([row({ lead_id: '' })], EV, [fact({ lead_id: '' })]); R.send();
  check(!R.sent.length, 'a blank lead id matches nothing');
}
for (const [ev, cols, what] of [[null, EV_COLS, 'no Evidence tab'], [[fact()], ['lead_id', 'claim'], 'a column missing']]) {
  const R = boot([row({ lead_id: 'L-ev' })], EV, ev, cols); R.send(); R.send();
  check(!R.sent.length && R.rows[0].stage === 'approved' && R.rows[0].reviewer_notes.match(/NOT SENT/g).length === 1, what + ': nothing is sent, and approvals are kept');
}
{
  const R = boot([row({ stage: 'sent_1', sent_1_at: ago(5), thread_id: 't' })], EV, []); R.send();
  check(R.sent.length === 1, 'follow-ups to rows from before the tab still go');
}

console.log(fails ? fails + ' failed' : 'all sheet safety checks passed');
process.exit(fails ? 1 : 0);
