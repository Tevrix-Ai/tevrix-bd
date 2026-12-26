// Every console action that writes, run two ways from the same sample Sheet and compared cell by cell:
//   - Web.gs on the console's existing stand-in (console/preview/fakegas.js), which is how the tests have
//     always pinned down what Apps Script does
//   - the Worker: POST /api/call, a partial read, Web.gs, and the writes sent to a pretend Google
// The answer given back to the page and every cell of every tab must match.  node tests/test_calls.mjs
import assert from 'node:assert';
import { buildAll } from '../build.mjs';
import { NEEDS } from '../src/needs.js';
import { bootFake, toApiValues } from './helpers.mjs';
import { makeFakeGoogle } from './fake_google.mjs';

// The clock stands still, on a whole second, so "now" is the same moment on both sides.
const RealDate = Date, NOW = Math.floor(RealDate.now() / 1000) * 1000;
class FrozenDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(NOW); }
  static now() { return NOW; }
}
globalThis.Date = FrozenDate;

buildAll();
const worker = await import('../src/index.js');
const sheetsLib = await import('../src/sheets.js');
const accessLib = await import('../src/access.js');
const realFetch = globalThis.fetch;

const USER = 'founder@tevrix.example', ORIGIN = 'https://console.tevrix.example';
const plain = (v) => JSON.parse(JSON.stringify(v));
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function setup(opts) {
  opts = opts || {};
  const old = bootFake(USER, { codeTables: true }), data = old.env.sheets;
  const set = data.Settings.data;
  set.find((r) => r[0] === 'DASHBOARD_USERS')[1] = USER;
  set.find((r) => r[0] === 'POSTAL_ADDRESS')[1] = opts.noPostal ? '' : '1 Example Road, Leeds';
  set.push(['BOUNCE_COUNT_FROM', new Date(NOW - 5 * 864e5), '']);
  set.push(['NEW_EMAILS_HELD', true, '']);
  if (opts.prep) opts.prep(data);
  const api = {};
  Object.keys(data).forEach((n) => { api[n] = toApiValues(data[n].data); });
  const google = makeFakeGoogle(api, { locale: opts.locale, gridRows: opts.gridRows });
  const ranges = [], inner = google.fetch;
  globalThis.fetch = (input, init) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    if (/values:batchGet$/.test(u.pathname)) ranges.push(u.searchParams.getAll('ranges').map((x) => (u.searchParams.get('majorDimension') === 'COLUMNS' ? 'column ' : '') + x));
    return inner(input, init);
  };
  sheetsLib.forgetForTests(); accessLib.forgetForTests(); worker.forgetForTests();
  const env = Object.assign({
    SHEET_ID: google.sheetId, ACCESS_TEAM: 'tevrix-test', ACCESS_AUD: google.aud, GOOGLE_SERVICE_ACCOUNT_JSON: google.serviceAccountJson,
    ALLOW_WRITES: 'true', BD_ACCOUNT: 'bd@tevrix.example'
  }, opts.env || {});
  const background = [];
  async function call(fn, args, o) {
    o = o || {};
    const headers = Object.assign({ 'cf-access-jwt-assertion': google.accessToken(o.email || USER), 'content-type': 'application/json', 'x-console': '1', origin: ORIGIN }, o.headers || {});
    Object.keys(headers).forEach((k) => { if (headers[k] === null) delete headers[k]; });
    // As on Cloudflare: work handed to waitUntil carries on after the answer has gone back to the page.
    const cf = { waitUntil: (p) => background.push(p) };
    const res = await worker.default.fetch(new Request(ORIGIN + '/api/call', {
      method: o.method || 'POST', headers, body: o.body !== undefined ? o.body : JSON.stringify({ fn, args, hint: o.hint })
    }), env, o.noWait ? cf : undefined);
    return { status: res.status, body: await res.json() };
  }
  const row = (tab, id) => { const h = api[tab][0].indexOf('lead_id'); return api[tab].findIndex((r) => r[h] === id) + 1; };
  const pick = (pred) => plain(old.uiGetState()).outreach.find(pred);
  return { old, api, google, env, call, ranges, row, pick, background };
}

/** Runs one action both ways and compares the answer and every cell. Returns what the Worker did. */
async function same(s, fn, args, o) {
  let want;
  try { want = { result: plain(s.old[fn].apply(null, plain(args))) }; } catch (e) { want = { error: e.message }; }
  if (want.result === undefined) want.result = null;
  const before = s.ranges.length, wrote = s.google.state.written.length;
  const got = await s.call(fn, args, o);
  if (want.error) {
    assert.strictEqual(got.status, 400, fn + ' should be refused: ' + JSON.stringify(got.body));
    assert.strictEqual(got.body.error, want.error); // what was set before the refusal is compared below, with the rest
  } else {
    assert.strictEqual(got.status, 200, fn + ': ' + JSON.stringify(got.body));
    assert.deepStrictEqual(got.body.result, want.result, fn + ': the answer to the page');
  }
  Object.keys(s.old.env.sheets).forEach((tab) => {
    const a = toApiValues(s.old.env.sheets[tab].data), b = s.google.state.sheets[tab];
    for (let r = 0; r < Math.max(a.length, b.length); r++) {
      // As text: the old stand-in's rows come from another JavaScript realm, which deepStrictEqual counts as a difference.
      assert.strictEqual(JSON.stringify(b[r] || []), JSON.stringify(a[r] || []), fn + ': row ' + (r + 1) + ' of ' + tab);
    }
  });
  // "ranges" is everything asked of Google, request by request. A partial read is two requests sent side by side
  // (rows, and single columns), so "reads" counts the rounds: 1 with a good row hint, 2 when a row or tab is fetched after.
  const asked = s.ranges.slice(before), partial = asked.some((x) => x.some((y) => /^column /.test(y)));
  return { ranges: asked, all: [].concat(...asked), reads: asked.length - (partial ? 1 : 0), written: s.google.state.written.slice(wrote), body: got.body, want };
}

const drafted = (o) => o.stage === 'drafted' && o.email && o.email_status === 'safe';

test('approve: same cells, and only three columns plus the one row are read', async () => {
  const s = setup(), d = s.pick((o) => drafted(o) && o.country === 'UK');
  const r = await same(s, 'uiDecide', [d.lead_id, 'approve'], { hint: { Outreach: s.row('Outreach', d.lead_id) } });
  assert.strictEqual(r.reads, 1, 'one read');
  const n = s.row('Outreach', d.lead_id);
  assert.deepStrictEqual(r.all, ["'Settings'", "'Do not contact'", "'Outreach'!1:1", "'Outreach'!" + n + ':' + n, "column 'Outreach'!T2:T", "column 'Outreach'!B2:B", "column 'Outreach'!U2:U"]);
  assert.strictEqual(r.body.result.stage, 'approved');
  assert.ok(r.body.result.mailbox && r.body.result.email_1 && r.body.result._full);
  assert.deepStrictEqual(r.written.slice(-1), ['Log +1']);
});

test('approved text: stamped, re-stamped on edit and cleared on undo, with the same fingerprints', async () => {
  const s = setup(), d = s.pick(drafted);
  const cell = () => s.api.Outreach[s.row('Outreach', d.lead_id) - 1][s.api.Outreach[0].indexOf('approved_text')] || '';
  await same(s, 'uiDecide', [d.lead_id, 'approve']);
  const first = cell();
  assert.match(first, /^email:\w+ subject:\w+ email_1:\w+ follow_up_1:\w+ follow_up_2:\w+$/);
  await same(s, 'uiSaveDraft', [d.lead_id, { email_1: 'Hi,\n\nNew text \u2013 with a dash and \u00a3.' }]);
  assert.notStrictEqual(cell(), first);
  assert.strictEqual(cell().split(' ').filter((p, i) => p !== first.split(' ')[i]).length, 1, 'only the edited part');
  await same(s, 'uiUndo', [d.lead_id]);
  assert.strictEqual(cell(), '');
});

test('approve: no row hint, or a wrong one, costs a second read and gives the same result', async () => {
  for (const hint of [undefined, { Outreach: 3 }, { Outreach: 'x' }, { Outreach: 999999 }]) {
    const s = setup(), d = s.pick((o) => drafted(o) && o.country === 'UK');
    const r = await same(s, 'uiDecide', [d.lead_id, 'approve'], { hint });
    assert.ok(r.reads === 2, 'reads with hint ' + JSON.stringify(hint) + ': ' + r.reads);
  }
});

test('approve with edits, and text that starts with = stays text', async () => {
  const s = setup(), d = s.pick((o) => drafted(o) && o.country === 'UK');
  await same(s, 'uiDecide', [d.lead_id, 'approve', { subject: '=1+1 roles', email_1: 'Hi Priya,\n\n+ one more line\n\nWorth a look?', reviewer_notes: '@sparsh check' }]);
  const s2 = setup(), d2 = s2.pick((o) => drafted(o) && o.country === 'UK');
  await same(s2, 'uiSaveDraft', [d2.lead_id, { follow_up_1: 'A shorter follow-up.', linkedin_note: '' }]);
  await same(s2, 'uiSaveDraft', [d2.lead_id, { follow_up_1: 'A shorter follow-up.' }]); // nothing changed: no Log row either
});

test('approve is refused for the same reasons, in the same words', async () => {
  const s = setup({ noPostal: true });
  await same(s, 'uiDecide', [s.pick((o) => drafted(o) && o.country === 'Germany').lead_id, 'approve']);  // by hand only
  await same(s, 'uiDecide', [s.pick((o) => drafted(o) && o.country === 'US').lead_id, 'approve']);       // no postal address
  await same(s, 'uiDecide', [s.pick((o) => o.stage === 'drafted' && !o.email).lead_id, 'approve']);     // no address
  await same(s, 'uiDecide', [s.pick((o) => o.stage === 'drafted' && o.email_status === 'risky').lead_id, 'approve']);
  await same(s, 'uiDecide', [s.pick((o) => o.stage === 'finished').lead_id, 'approve']);                 // already past review
  await same(s, 'uiDecide', ['L-nobody', 'approve']);                                                   // no such lead
  await same(s, 'uiDecide', [s.pick(drafted).lead_id, 'maybe']);
  await same(s, 'uiDecide', [s.pick(drafted).lead_id, 'skip', null, 'because']);
  const s2 = setup({ prep: (data) => { data.Outreach.data[1][data.Outreach.data[0].indexOf('country')] = 'Atlantis'; } });
  await same(s2, 'uiDecide', [s2.pick(drafted).lead_id, 'approve']);                                     // a country the sender does not know
  const s4 = setup({ prep: (data) => { data.Settings.data.push(['SEND_COUNTRIES', 'Ireland, India', '']); } });
  await same(s4, 'uiDecide', [s4.pick((o) => drafted(o) && o.country === 'UK').lead_id, 'approve']);      // not on the founder's list
  const s3 = setup(), d = s3.pick((o) => drafted(o) && o.country === 'UK');
  await same(s3, 'uiDncAdd', [d.email, 'asked to stop']);
  await same(s3, 'uiUndo', [d.lead_id]); // stopped rows cannot go back to review
});

test('a tab full to its last row: the new row is appended, not written below the grid', async () => {
  // The real LinkedIn tab has no spare rows. Google refuses a write below the last grid row, so the new row
  // has to go in as an append, which makes the tab one row longer.
  const s = setup({ gridRows: { LinkedIn: 6 }, prep: (data) => { data.LinkedIn.data.length = 6; } }), d = s.pick((o) => drafted(o) && o.country === 'UK'); // not on the LinkedIn list yet
  assert.strictEqual(s.api.LinkedIn.length, 6);
  const r = await same(s, 'uiToLinkedIn', [d.lead_id]);
  assert.ok(r.written.indexOf('LinkedIn +1') !== -1, r.written.join(' | '));
  assert.strictEqual(s.api.LinkedIn.length, 7);
  // Tick-box columns holding FALSE all the way down: the new row goes straight after the last real one,
  // inside the grid, as Web.gs works out. That one is an ordinary write.
  const ticks = (data) => { for (let i = 0; i < 5; i++) data.LinkedIn.data.push(['', '', '', '', '', '', '', false, false, '']); };
  const s2 = setup({ prep: (data) => { data.LinkedIn.data.length = 6; ticks(data); }, gridRows: { LinkedIn: 11 } }), d2 = s2.pick((o) => drafted(o) && o.country === 'UK');
  const r2 = await same(s2, 'uiToLinkedIn', [d2.lead_id]);
  assert.ok(r2.written.some((w) => /^'LinkedIn'!A7:J7$/.test(w)), r2.written.join(' | '));
  assert.strictEqual(s2.api.LinkedIn.length, 11);
});

test('dates are typed the way the Sheet\'s locale shows them, and land as the same moment', async () => {
  for (const locale of ['en_GB', 'en_US', 'fr_FR', '']) {
    const s = setup({ locale }), d = s.pick((o) => drafted(o) && o.country === 'UK');
    let typed = '';
    const inner = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (/values:batchUpdate$/.test(String(typeof input === 'string' ? input : input.url))) {
        for (const x of JSON.parse(init.body).data) if (/!V\d+:V\d+$/.test(x.range)) typed = x.values[0][0];
      }
      return inner(input, init);
    };
    await same(s, 'uiDecide', [d.lead_id, 'approve']);   // same() checks the cell holds the same moment as the old stand-in's
    globalThis.fetch = inner;
    const shape = locale === 'en_GB' || locale === 'en_US' ? /^\d\d\/\d\d\/\d{4} \d\d:\d\d:\d\d$/ : /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;
    assert.match(typed, shape, locale + ': ' + typed);
    const day = new Date(NOW + 330 * 60000).getUTCDate(), month = new Date(NOW + 330 * 60000).getUTCMonth() + 1;
    if (locale === 'en_GB') assert.strictEqual(Number(typed.slice(0, 2)), day);
    if (locale === 'en_US') assert.strictEqual(Number(typed.slice(0, 2)), month);
  }
});

test('the page gets its answer once the change is saved; the Log line follows', async () => {
  const s = setup(), d = s.pick((o) => drafted(o) && o.country === 'UK'), before = s.api.Log.length;
  let logAppends = 0, release;
  const hold = new Promise((ok) => { release = ok; });
  const inner = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (/'Log'!A1:append|%27Log%27!A1:append/.test(String(typeof input === 'string' ? input : input.url))) { logAppends++; await hold; }
    return inner(input, init);
  };
  const r = await s.call('uiDecide', [d.lead_id, 'approve'], { noWait: true });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.result.stage, 'approved');
  assert.strictEqual(s.api.Outreach[s.row('Outreach', d.lead_id) - 1][1], 'approved', 'the change is in the Sheet when the answer comes back');
  assert.strictEqual(s.api.Log.length, before, 'the Log line is still on its way');
  assert.strictEqual(s.background.length, 1, 'and Cloudflare was asked to keep going until it is saved');
  release();
  await Promise.all(s.background);
  globalThis.fetch = inner;
  assert.strictEqual(logAppends, 1);
  assert.strictEqual(s.api.Log.length, before + 1);
  assert.deepStrictEqual(s.api.Log[before].slice(1, 4), [USER, 'approve', d.lead_id]);
});

test('skip, undo, and the least busy mailbox', async () => {
  const s = setup({ prep: (data) => { data.Settings.data.find((r) => r[0] === 'MAILBOXES')[1] = 'team@tryhireminds.example, second@tryhireminds.example'; } });
  const d = s.pick((o) => drafted(o) && o.country === 'UK');
  await same(s, 'uiDecide', [d.lead_id, 'skip', null, 'weak_hook']);
  await same(s, 'uiUndo', [d.lead_id]);
  const r = await same(s, 'uiDecide', [d.lead_id, 'approve']);
  assert.strictEqual(r.body.result.mailbox, 'second@tryhireminds.example', 'every other active row is on the first mailbox');
  await same(s, 'uiUndo', [d.lead_id]);
  await same(s, 'uiUndo', [s.pick((o) => o.stage === 'sent_1').lead_id]);
});

test('move to LinkedIn: a new LinkedIn row with its tick boxes, once', async () => {
  const s = setup(), d = s.pick((o) => o.stage === 'drafted' && !o.email);
  const r = await same(s, 'uiToLinkedIn', [d.lead_id]);
  assert.ok(r.all.indexOf("'LinkedIn'") !== -1);
  await same(s, 'uiToLinkedIn', [d.lead_id]);
  await same(s, 'uiToLinkedIn', [s.pick((o) => o.stage === 'sent_2').lead_id]);
});

test('replies: save, send, cancel, label and stage', async () => {
  const s = setup(), d = s.pick((o) => o.stage === 'replied' && !o.reply_decision);
  await same(s, 'uiReply', [d.lead_id, 'Thanks. Thursday at 3 works.', 'save']);
  await same(s, 'uiReply', [d.lead_id, undefined, 'send']);
  await same(s, 'uiReply', [d.lead_id, null, 'cancel']);
  await same(s, 'uiReply', [d.lead_id, '', 'send']);                       // nothing to send
  await same(s, 'uiSetLabel', [d.lead_id, 'not_now']);
  await same(s, 'uiSetLabel', [d.lead_id, 'thrilled']);
  await same(s, 'uiSetLabel', [s.pick((o) => o.stage === 'sent_1').lead_id, 'interested']);
  await same(s, 'uiSetStage', [d.lead_id, 'demo', 'interested']);
  await same(s, 'uiSetStage', [d.lead_id, 'drafted']);
  const sent = s.pick((o) => o.reply_sent_at);
  await same(s, 'uiReply', [sent.lead_id, 'again', 'send']);               // already answered
});

test('do not contact: from a stage, by address and by domain, stopping open rows', async () => {
  const s = setup(), d = s.pick((o) => o.stage === 'replied');
  const r = await same(s, 'uiSetStage', [d.lead_id, 'dnc']);
  assert.ok(r.written.indexOf('Do not contact +1') !== -1, r.written.join(' | '));
  await same(s, 'uiReply', [s.pick((o) => o.stage === 'replied').lead_id, 'Hello again', 'send']);
  const open = s.pick((o) => o.stage === 'sent_1');
  const r2 = await same(s, 'uiDncAdd', ['@' + open.email.split('@')[1], '']);
  assert.strictEqual(r2.body.result.stopped, 1);
  assert.deepStrictEqual(r2.all.filter((x) => /Outreach/.test(x)), ["'Outreach'!1:1", "column 'Outreach'!B2:B", "column 'Outreach'!G2:G"]);
  await same(s, 'uiDncAdd', ['@' + open.email.split('@')[1], 'twice']);
  await same(s, 'uiDncAdd', ['Someone@Elsewhere.example', 'asked']);
  await same(s, 'uiDncAdd', ['elsewhere.example/about', '']);
  await same(s, 'uiDncAdd', ['not an address@', '']);
  await same(s, 'uiDncAdd', ['', '']);
});

test('leads: add by hand (checked against every lead), park and restore', async () => {
  const s = setup();
  const r = await same(s, 'uiAddLead', [{ company: 'Tern Street Bakery', website: 'ternstreet.example', country: 'UK', email: 'Owner@ternstreet.example', signal: '6 bakers before the holidays', notes: 'Referral' }]);
  assert.deepStrictEqual(r.all, ["'Settings'", "'Do not contact'", "'Leads'!1:1", "'Outreach'!1:1", "column 'Leads'!A2:A", "column 'Leads'!F2:F", "column 'Leads'!E2:E", "column 'Outreach'!C2:C"]);
  assert.ok(r.written.indexOf('Leads +1') !== -1, 'the new lead is appended by Google: ' + r.written.join(' | '));
  await same(s, 'uiAddLead', [{ company: 'Tern Street Bakery' }]);                                    // same company
  await same(s, 'uiAddLead', [{ company: 'Another Name', website: 'https://www.ternstreet.example/jobs' }]); // same domain
  await same(s, 'uiAddLead', [{ company: 'northwind FREIGHT' }]);                                      // already in Outreach
  await same(s, 'uiAddLead', [{ company: 'Old Client Ltd', email: 'jane@oldclient.example' }]);         // do not contact
  await same(s, 'uiAddLead', [{ company: 'Bad Mail', email: 'nope' }]);
  await same(s, 'uiAddLead', [{}]);
  await same(s, 'uiAddLead', [{ company: 'No Website Co' }]);
  const lead = plain(s.old.uiGetState()).leads.find((l) => l.status === 'new');
  const r2 = await same(s, 'uiSetLeadStatus', [lead.lead_id, 'parked'], { hint: { Leads: s.row('Leads', lead.lead_id) } });
  assert.strictEqual(r2.reads, 1);
  await same(s, 'uiSetLeadStatus', [lead.lead_id, 'new']);
  await same(s, 'uiSetLeadStatus', [lead.lead_id, 'deleted']);
  await same(s, 'uiSetLeadStatus', ['L-nobody', 'parked']);
});

test('LinkedIn, waitlist and playbook rows', async () => {
  const s = setup(), st = plain(s.old.uiGetState());
  const li = st.linkedin.find((l) => l.sent !== true);
  await same(s, 'uiLinkedIn', [li._row, li.name, { sent: true, founder: 'Founder B' }]);
  await same(s, 'uiLinkedIn', [li._row, li.name, { accepted: true, note: 'Hi, a shorter note.' }]);
  await same(s, 'uiLinkedIn', [li._row, 'Someone Else', { sent: true }]);       // the row has moved
  await same(s, 'uiLinkedIn', [li._row, li.name, { company: 'Other' }]);        // not a field to change here
  const w = st.waitlist[0];
  await same(s, 'uiWaitlistUpdate', [w._row, w.name, { stage: 'Committed to pay', notes: 'Yes at $599' }]);
  await same(s, 'uiWaitlistUpdate', [99, w.name, { stage: 'Talked' }]);
  await same(s, 'uiWaitlistAdd', [{ name: 'Asha Rao', company: 'Fieldnote', role: 'COO', country: 'India', what_they_asked: 'Can it run our renewals?' }]);
  await same(s, 'uiWaitlistAdd', [{ company: 'No name' }]);
  const pb = st.playbook.find((p) => p.status === 'proposed');
  await same(s, 'uiPlaybookDecide', [pb._row, pb.id, 'approved']);
  await same(s, 'uiPlaybookDecide', [pb._row, pb.id, 'retired']);
  await same(s, 'uiPlaybookDecide', [pb._row, pb.id, 'maybe']);
  await same(s, 'uiPlaybookDecide', [pb._row, 'P-other', 'rejected']);
  await same(s, 'uiPlaybookAdd', [{ rule: 'No companies under 20 staff in the UAE', type: 'segment' }]);
  await same(s, 'uiPlaybookAdd', [{ rule: '' }]);
});

test('settings: true/false, numbers, text, and resuming resets the bounce count', async () => {
  const s = setup();
  await same(s, 'uiSetSetting', ['TEST_MODE', false]);
  await same(s, 'uiSetSetting', ['TEST_MODE', 'TRUE']);
  await same(s, 'uiSetSetting', ['DAILY_CAP_PER_MAILBOX', '25']);
  await same(s, 'uiSetSetting', ['DAILY_CAP_PER_MAILBOX', 'lots']);
  await same(s, 'uiSetSetting', ['SENDER_NAME', '  Sparsh  ']);
  await same(s, 'uiSetSetting', ['NOT_A_SETTING', 'x']);
  const before = s.google.state.sheets.Settings.find((r) => r[0] === 'BOUNCE_COUNT_FROM')[1];
  const r = await same(s, 'uiSetSetting', ['NEW_EMAILS_HELD', false]);
  const after = s.google.state.sheets.Settings.find((r) => r[0] === 'BOUNCE_COUNT_FROM')[1];
  assert.ok(typeof after === 'number' && after > before + 4.9, 'the date went in as a date: ' + before + ' -> ' + after);
  assert.strictEqual(typeof r.body.result.BOUNCE_COUNT_FROM, 'string', 'and comes back to the page as text, like any date');
  await same(s, 'uiSetSetting', ['DASHBOARD_USERS', USER + ', new@tevrix.example']);
});

test('columns in another order: the guess is seen to be wrong and whole tabs are read', async () => {
  const swap = (data) => {
    ['Outreach', 'Leads'].forEach((tab) => data[tab].data.forEach((r) => { while (r.length < data[tab].data[0].length) r.push(''); r.push(r.shift()); }));
  };
  const s = setup({ prep: swap }), d = s.pick((o) => drafted(o) && o.country === 'UK');
  assert.notStrictEqual(s.api.Outreach[0][19], 'lead_id');
  const r = await same(s, 'uiDecide', [d.lead_id, 'approve']);
  assert.ok(r.all.indexOf("'Outreach'") !== -1, 'the whole Outreach tab was read: ' + JSON.stringify(r.ranges));
  // The Worker now knows the real order, so the next action is back to a partial read, on the right columns.
  const d2 = s.pick((o) => drafted(o) && o.country === 'Australia');
  const r2 = await same(s, 'uiDecide', [d2.lead_id, 'skip', null, 'size'], { hint: { Outreach: s.row('Outreach', d2.lead_id) } });
  assert.strictEqual(r2.reads, 1);
  assert.ok(r2.all.indexOf("column 'Outreach'!S2:S") !== -1 && r2.all.indexOf("'Outreach'") === -1, JSON.stringify(r2.ranges));
  await same(s, 'uiAddLead', [{ company: 'Tern Street Bakery', website: 'ternstreet.example' }]);
});

test('an action that looks beyond what was read is run again on whole tabs, never on blanks', async () => {
  const s = setup(), open = s.pick((o) => o.stage === 'sent_1');
  const keep = NEEDS.uiDncAdd;
  NEEDS.uiDncAdd = { sparse: { Outreach: { keys: ['stage'] } }, all: keep.all }; // as if the list forgot the email column
  try {
    const r = await same(s, 'uiDncAdd', ['@' + open.email.split('@')[1], '']);
    assert.strictEqual(r.body.result.stopped, 1, 'the row is still found and stopped');
    assert.strictEqual(r.reads, 2);
    assert.ok(r.all.indexOf("'Outreach'") !== -1, 'second read: the whole tab');
  } finally { NEEDS.uiDncAdd = keep; }
  const keep2 = NEEDS.uiDecide, d = s.pick((o) => drafted(o) && o.country === 'UK');
  NEEDS.uiDecide = { sparse: { Outreach: { keys: ['lead_id'], rowArg: 0, idColumn: 'lead_id' } }, all: keep2.all }; // forgot stage and mailbox
  try { await same(s, 'uiDecide', [d.lead_id, 'approve']); } finally { NEEDS.uiDecide = keep2; }
});

test('a row whose lead id appears twice: the first one is used, as in Apps Script', async () => {
  const dup = (data) => { const o = data.Outreach.data, id = o[0].indexOf('lead_id'); o[40][id] = o[3][id]; };
  const s = setup({ prep: dup }), id = s.api.Outreach[2][s.api.Outreach[0].indexOf('lead_id')];
  const r = await same(s, 'uiSaveDraft', [id, { reviewer_notes: 'which row?' }], { hint: { Outreach: 41 } });
  assert.ok(r.written.some((w) => /!S3:S3$/.test(w)), r.written.join(' | '));
});

test('switched off, or not from the console: nothing is run and nothing is written', async () => {
  const off = setup({ env: { ALLOW_WRITES: '' } }), d = off.pick(drafted);
  const r = await off.call('uiDecide', [d.lead_id, 'approve']);
  assert.strictEqual(r.status, 403);
  assert.match(r.body.error, /read-only/);
  assert.strictEqual(off.google.state.scope, 'https://www.googleapis.com/auth/spreadsheets.readonly');
  assert.strictEqual(off.google.state.written.length, 0);

  const s = setup(), id = s.pick(drafted).lead_id;
  const refused = async (o, status, why) => { const x = await s.call('uiDecide', [id, 'approve'], o); assert.strictEqual(x.status, status, why + ': ' + JSON.stringify(x.body)); };
  await refused({ headers: { 'x-console': null } }, 403, 'no console header');
  await refused({ headers: { origin: 'https://evil.example' } }, 403, 'another site');
  await refused({ method: 'PUT' }, 405, 'not a POST');
  await refused({ body: 'not json' }, 400, 'bad body');
  await refused({ body: JSON.stringify({ fn: 'uiDecide', args: 'x' }) }, 400, 'args not a list');
  await refused({ body: JSON.stringify({ fn: 'uiDecide', args: [id, 'approve', { email_1: 'x'.repeat(210000) }] }) }, 413, 'too large');
  for (const fn of ['uiSet_', 'uiGuard_', 'uiGetState', 'doGet', 'constructor', '__proto__', 'toString', '']) {
    const x = await s.call(fn, []);
    assert.strictEqual(x.status, 400, fn);
  }
  assert.strictEqual(s.google.state.written.length, 0, 'none of that wrote anything');
  assert.strictEqual(s.google.state.scope, 'https://www.googleapis.com/auth/spreadsheets');
});

test('Run buttons: a request goes into the Log for the one-minute timer in Code.gs', async () => {
  const s = setup(), before = s.api.Log.length;
  const r = await s.call('uiRun', ['send']);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const res = r.body.result;
  assert.ok(res.ok && res.queued && /^R-[a-z0-9]+-[0-9a-f]{8}$/.test(res.id), JSON.stringify(res));
  assert.strictEqual(res.label, 'Send due emails');
  assert.strictEqual(s.api.Log.length, before + 1);
  const row = s.api.Log[before];
  assert.deepStrictEqual(row.slice(1), [USER, 'run_request', res.id, 'send']);
  assert.ok(typeof row[0] === 'number' && Math.abs(row[0] - ((NOW + 330 * 60000) / 86400000 + 25569)) < 1e-9, 'the time is a real date, in Sheet time');
  assert.deepStrictEqual(s.google.state.written, ['Log +1'], 'nothing else is written, and nothing is sent from here');
  const other = await s.call('uiRun', ['replies']);
  assert.notStrictEqual(other.body.result.id, res.id);
  for (const bad of ['everything', 'constructor', '__proto__', '']) {
    const x = await s.call('uiRun', [bad]);
    assert.strictEqual(x.status, 400, bad);
  }
  assert.strictEqual(s.api.Log.length, before + 2);
  // Off, or no longer on the list: no request is left.
  const off = setup({ env: { ALLOW_WRITES: 'false' } });
  assert.strictEqual((await off.call('uiRun', ['send'])).status, 403);
  assert.strictEqual(off.google.state.written.length, 0);
  const s2 = setup({ prep: (data) => { data.Settings.data.find((x) => x[0] === 'DASHBOARD_USERS')[1] = USER + ', temp@tevrix.example'; } });
  assert.strictEqual((await s2.call('uiRun', ['test'], { email: 'temp@tevrix.example' })).status, 200);
  s2.api.Settings.find((x) => x[0] === 'DASHBOARD_USERS')[1] = USER;
  const gone = await s2.call('uiRun', ['send'], { email: 'temp@tevrix.example' });
  assert.strictEqual(gone.status, 400);
  assert.match(gone.body.error, /No access for temp@tevrix\.example/);
  assert.deepStrictEqual(s2.google.state.written, ['Log +1']);
});

test('someone taken off the list is stopped at once, though the Worker remembers the list for five minutes', async () => {
  const s = setup({ prep: (data) => { data.Settings.data.find((r) => r[0] === 'DASHBOARD_USERS')[1] = USER + ', temp@tevrix.example'; } });
  const ids = plain(s.old.uiGetState()).outreach.filter(drafted).map((o) => o.lead_id);
  assert.strictEqual((await s.call('uiDecide', [ids[0], 'skip'], { email: 'temp@tevrix.example' })).status, 200);
  s.api.Settings.find((r) => r[0] === 'DASHBOARD_USERS')[1] = USER;
  const wrote = s.google.state.written.length;
  const r = await s.call('uiDecide', [ids[1], 'skip'], { email: 'temp@tevrix.example' });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /No access for temp@tevrix\.example/);
  assert.strictEqual(s.google.state.written.length, wrote);
  assert.strictEqual((await s.call('uiDecide', [ids[1], 'skip'], { email: 'stranger@tevrix.example' })).status, 403);
});

test('Google fails while saving: the page is told, and a lost Log line does not fail the click', async () => {
  const s = setup(), d = s.pick((o) => drafted(o) && o.country === 'UK');
  s.google.state.failWrites = true;
  const r = await s.call('uiDecide', [d.lead_id, 'approve']);
  assert.strictEqual(r.status, 502);
  assert.match(r.body.error, /Could not read the Sheet|Internal error/);
  s.google.state.failWrites = false;
  const inner = globalThis.fetch;
  globalThis.fetch = (input, init) => (/:append/.test(String(typeof input === 'string' ? input : input.url))
    ? Promise.resolve(new Response('{"error":{"message":"backend error"}}', { status: 500 })) : inner(input, init));
  const r2 = await s.call('uiDecide', [d.lead_id, 'approve']);
  globalThis.fetch = inner;
  assert.strictEqual(r2.status, 200, JSON.stringify(r2.body));
  assert.strictEqual(r2.body.result.stage, 'approved');
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 14).join('\n       ')); }
}
globalThis.fetch = realFetch;
console.log(failed ? '\n' + failed + ' of ' + tests.length + ' failed' : '\nall ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
