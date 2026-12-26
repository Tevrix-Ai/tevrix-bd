// Checks that Web.gs gives the same answers on the Sheet-backed stand-in (src/gas.js) as on the
// console's existing one (console/preview/fakegas.js), from the same sample Sheet.  node tests/test_gas.mjs
import assert from 'node:assert';
import { makeContext, tabFromValues, writesToApi, serialToDate, dateToSerial, isDateHeader, dateToCellText, zoneOffsetMin } from '../src/gas.js';
import { bootFake, bootWorkerWeb, toApiValues, OFFSET_MIN } from './helpers.mjs';

const USER = 'founder@tevrix.example';
const plain = (v) => JSON.parse(JSON.stringify(v));
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function sampleApi(fake) {
  const api = {};
  Object.keys(fake.env.sheets).forEach((n) => { api[n] = toApiValues(fake.env.sheets[n].data); });
  return api;
}
function contextFor(api, opts) {
  opts = opts || {};
  const tabs = {};
  Object.keys(api).forEach((n) => {
    if ((opts.skip || []).indexOf(n) !== -1) return;
    const tail = opts.tail && opts.tail[n];
    if (tail && api[n].length - 1 > tail) {
      const first = api[n].length - tail + 1;
      tabs[n] = { header: api[n][0], rows: api[n].slice(first - 1), firstRow: first };
    } else tabs[n] = tabFromValues(api[n]);
  });
  return makeContext({
    tabs, appendOnly: opts.skip, user: USER, serviceEmail: 'bd@tevrix.example', editors: [USER],
    url: 'https://docs.google.com/spreadsheets/d/preview/edit', offsetMin: OFFSET_MIN
  });
}
// Parts that differ for a good reason: timings, and the clock moving between the two runs.
function comparable(state) {
  const s = plain(state);
  delete s.perf; delete s.now;
  return s;
}

test('dates: serial numbers and dates convert both ways in Sheet time', () => {
  const d = new Date('2026-12-15T04:30:00.000Z'); // 10:00 in India
  const serial = dateToSerial(d, OFFSET_MIN);
  assert.strictEqual(Math.floor(serial), 46371, '15 Dec 2026');
  assert.ok(Math.abs((serial % 1) - 10 / 24) < 1e-9, '10:00 is 10/24 of a day');
  assert.strictEqual(serialToDate(serial, OFFSET_MIN).getTime(), d.getTime());
  assert.strictEqual(dateToCellText(d, OFFSET_MIN), '2026-12-15 10:00:00');
  // Typed the way the Sheet's own locale shows a date, so it looks like the dates Apps Script writes.
  assert.strictEqual(dateToCellText(d, OFFSET_MIN, 'en_GB'), '15/12/2026 10:00:00');
  assert.strictEqual(dateToCellText(d, OFFSET_MIN, 'en_US'), '12/15/2026 10:00:00');
  assert.strictEqual(dateToCellText(d, OFFSET_MIN, 'de_DE'), '2026-12-15 10:00:00', 'a locale not on the list gets the form every locale reads alike');
  assert.strictEqual(zoneOffsetMin('Asia/Calcutta', d), 330);
  assert.strictEqual(zoneOffsetMin('Asia/Kolkata', d), 330);
  assert.strictEqual(zoneOffsetMin('Europe/London', d), 0);
  assert.strictEqual(zoneOffsetMin('Europe/London', new Date('2026-07-01T12:00:00Z')), 60);
  assert.strictEqual(zoneOffsetMin('America/New_York', d), -300);
  assert.ok(isDateHeader('sent_1_at') && isDateHeader('date') && isDateHeader('time') && isDateHeader('found_at'));
  assert.ok(!isDateHeader('score') && !isDateHeader('update') && !isDateHeader('status'));
});

test('load: the whole console state is the same on both stand-ins', async () => {
  const fake = bootFake(USER), want = comparable(fake.uiGetState());
  const { gas, web } = await bootWorkerWeb();
  const ctx = contextFor(sampleApi(fake));
  const got = comparable(gas.run(ctx, () => web.uiGetState()));
  assert.deepStrictEqual(got, want);
  assert.strictEqual(ctx.writes.length, 0, 'loading writes nothing');
  assert.deepStrictEqual(comparable(JSON.parse(gas.run(contextFor(sampleApi(fake)), () => web.uiGetStateJson()))), want);
});

test('load: reading only the last 2000 Log rows gives the same state', async () => {
  // Web.gs reads only the last 2000 rows of a long Log, so the Worker need not fetch the rest.
  const fake = bootFake(USER), log = fake.env.sheets.Log.data;
  const body = log.slice(1);
  while (log.length < 2501) log.push(body[log.length % body.length].slice());
  const want = comparable(fake.uiGetState());
  const { gas, web } = await bootWorkerWeb();
  const api = sampleApi(fake);
  const ctx = contextFor(api, { tail: { Log: 2000 } });
  assert.strictEqual(ctx.sheets.Log.firstRow, 502);
  assert.strictEqual(ctx.sheets.Log.rows.length, 2000);
  assert.deepStrictEqual(comparable(gas.run(ctx, () => web.uiGetState())), want);
  assert.throws(() => ctx.sheets.Log.getRange(5, 1, 1, 5).getValues(), /was not read/);
});

test('access: someone not on the list is refused', async () => {
  const fake = bootFake(USER);
  const { gas, web } = await bootWorkerWeb();
  const ctx = contextFor(sampleApi(fake));
  ctx.user = 'stranger@other.example';
  assert.throws(() => gas.run(ctx, () => web.uiGetState()), /No access for stranger@other.example/);
  assert.throws(() => web.uiGetState(), /outside gas.run/);
});

test('approve: same answer, and the writes come out as Sheets API ranges', async () => {
  const fake = bootFake(USER, { codeTables: true });
  const api = sampleApi(fake); // taken before the fake is changed
  const state = fake.uiGetState();
  const draft = plain(state.outreach).find((o) => o.stage === 'drafted' && o.email && o.email_status === 'safe');
  const want = plain(fake.uiDecide(draft.lead_id, 'approve'));
  const { gas, web } = await bootWorkerWeb();
  const ctx = contextFor(api, { skip: ['Log'] });
  const got = plain(gas.run(ctx, () => web.uiDecide(draft.lead_id, 'approve')));
  delete want.decided_at; delete got.decided_at;
  assert.deepStrictEqual(got, want);

  const head = api.Outreach[0], row = draft._row;
  const cell = (name) => { const n = head.indexOf(name) + 1; return "'Outreach'!" + a1(n) + row + ':' + a1(n) + row; };
  const out = writesToApi(ctx);
  const byRange = Object.fromEntries(out.data.map((d) => [d.range, d.values]));
  assert.deepStrictEqual(byRange[cell('decision')], [['approve']]);
  assert.deepStrictEqual(byRange[cell('stage')], [['approved']]);
  assert.match(byRange[cell('decided_at')][0][0], /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/, 'a date goes out as text the Sheet reads as a date');
  assert.strictEqual(byRange[cell('mailbox')][0][0], want.mailbox);
  assert.strictEqual(byRange[cell('approved_text')][0][0], want.approved_text);
  assert.match(want.approved_text, /^email:\w+ subject:\w+ /);
  assert.strictEqual(out.data.length, 5, 'five cells, nothing else');
  assert.strictEqual(out.appends.length, 1, 'one Log row, appended by the Sheets API');
  assert.strictEqual(out.appends[0].range, "'Log'!A1");
  assert.deepStrictEqual(out.appends[0].values[0].slice(1), [USER, 'approve', draft.lead_id, draft.company]);
});

test('approve twice: the second try is refused, as in Apps Script', async () => {
  const fake = bootFake(USER), api = sampleApi(fake);
  const draft = plain(fake.uiGetState().outreach).find((o) => o.stage === 'drafted' && o.email && o.email_status === 'safe');
  const { gas, web } = await bootWorkerWeb();
  const ctx = contextFor(api, { skip: ['Log'] });
  gas.run(ctx, () => web.uiDecide(draft.lead_id, 'approve'));
  assert.throws(() => gas.run(ctx, () => web.uiDecide(draft.lead_id, 'approve')), /already marked "approved"/);
});

test('add a lead: the new row lands straight after the last one', async () => {
  const fake = bootFake(USER), api = sampleApi(fake);
  const { gas, web } = await bootWorkerWeb();
  const ctx = contextFor(api, { skip: ['Log'] });
  const before = api.Leads.length;
  gas.run(ctx, () => web.uiAddLead({ company: 'Tern Street Bakery', website: 'https://ternstreet.example', country: 'UK' }));
  // Straight after the last filled row means "append": Google places it, and makes the tab longer if it is full.
  const out = writesToApi(ctx);
  assert.strictEqual(out.data.filter((d) => d.range.indexOf("'Leads'!") === 0).length, 0);
  const w = out.appends.filter((d) => d.range === "'Leads'!A1");
  assert.strictEqual(w.length, 1);
  assert.ok(w[0].values[0].indexOf('Tern Street Bakery') !== -1);
  assert.strictEqual(ctx.sheets.Leads.getLastRow(), before + 1, 'and Web.gs sees the row where it will land');
});

function a1(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; } return s; }

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 6).join('\n       ')); }
}
console.log(failed ? '\n' + failed + ' of ' + tests.length + ' failed' : '\nall ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
