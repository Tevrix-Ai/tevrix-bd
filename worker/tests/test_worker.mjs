// The Worker end to end, against a pretend Google and a pretend Cloudflare Access.  node tests/test_worker.mjs
import assert from 'node:assert';
import { buildAll } from '../build.mjs';
import { makeContext } from '../src/gas.js';
import { tabsFromData, hintsFrom, isNotRead, StaleHints } from '../src/assemble.js';
import { planData } from '../src/plan.js';
import { bootFake, bootWorkerWeb, toApiValues } from './helpers.mjs';
import { makeFakeGoogle, readRange } from './fake_google.mjs';

buildAll();
const worker = await import('../src/index.js');
const sheetsLib = await import('../src/sheets.js');
const accessLib = await import('../src/access.js');
const realFetch = globalThis.fetch;

const USER = 'founder@tevrix.example';
const plain = (v) => JSON.parse(JSON.stringify(v));
const comparable = (state) => { const s = plain(state); delete s.perf; delete s.now; return s; };
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

/** A fresh sample Sheet behind the pretend Google, and the settings a deployed Worker would have. */
function setup(opts) {
  opts = opts || {};
  const fakeGas = bootFake(USER), data = fakeGas.env.sheets;
  const set = data.Settings.data, k = set.findIndex((r) => r[0] === 'DASHBOARD_USERS');
  set[k][1] = opts.users === undefined ? USER + ', Cofounder@Tevrix.example' : opts.users;
  if (opts.grow) opts.grow(data);
  const api = {};
  Object.keys(data).forEach((n) => { api[n] = toApiValues(data[n].data); });
  const google = makeFakeGoogle(api, { extraRows: opts.extraRows });
  globalThis.fetch = google.fetch;
  sheetsLib.forgetForTests(); accessLib.forgetForTests(); worker.forgetForTests();
  const env = { SHEET_ID: google.sheetId, ACCESS_TEAM: 'tevrix-test', ACCESS_AUD: google.aud, GOOGLE_SERVICE_ACCOUNT_JSON: google.serviceAccountJson };
  const ask = (path, o) => {
    o = o || {};
    const headers = {};
    const token = o.token !== undefined ? o.token : google.accessToken(o.email || USER);
    if (token) headers['cf-access-jwt-assertion'] = token;
    return worker.default.fetch(new Request((o.origin || 'https://console.tevrix.example') + path, { method: o.method || 'GET', headers }), o.env || env);
  };
  return { fakeGas, api, google, env, ask };
}

/** What src/client.js does with a load, without the browser. */
async function loadAsBrowser(s, query) {
  const qs = new URLSearchParams(query || {}).toString();
  const res = await s.ask('/api/data' + (qs ? '?' + qs : ''));
  assert.strictEqual(res.status, 200, await res.clone().text());
  const meta = JSON.parse(decodeURIComponent(res.headers.get('x-console-meta')));
  const tabs = tabsFromData(meta, await res.json());
  const { gas, web } = await bootWorkerWeb();
  const ctx = makeContext({ tabs, user: meta.user, editors: [meta.user], url: meta.sheetUrl });
  return { meta, tabs, state: gas.run(ctx, () => web.uiGetState()), run: (fn) => gas.run(ctx, () => fn(web)) };
}

test('page: a signed-in person on the list gets the console', async () => {
  const s = setup();
  const res = await s.ask('/');
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.strictEqual(res.headers.get('cache-control'), 'no-store');
  assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
  const html = await res.text();
  assert.ok(html.indexOf('<!doctype html>') === 0 && html.indexOf('id="previewBar"') !== -1 && html.indexOf('__makeWeb') !== -1);
  assert.ok(html.indexOf('private_key') === -1 && html.indexOf(s.google.clientEmail) === -1, 'nothing about the key is on the page');
  assert.strictEqual(s.google.state.scope, 'https://www.googleapis.com/auth/spreadsheets.readonly', 'step 2 asks Google for read access only');
});

test('the tab icon is served, and the page points at it', async () => {
  const s = setup();
  const page = await (await s.ask('/')).text();
  assert.ok(page.indexOf('<link rel="icon" type="image/png" href="/icon.png">') !== -1 && page.indexOf('rel="apple-touch-icon"') !== -1);
  for (const path of ['/icon.png', '/favicon.ico', '/apple-touch-icon.png']) {
    const res = await s.ask(path);
    assert.strictEqual(res.status, 200, path);
    assert.strictEqual(res.headers.get('content-type'), 'image/png');
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepStrictEqual(Array.from(bytes.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10], path + ' is a PNG');
    assert.ok(bytes.length > 3000 && bytes.length < 60000, path + ': ' + bytes.length + ' bytes');
  }
  assert.strictEqual((await s.ask('/icon.png', { method: 'POST' })).status, 404);
  assert.strictEqual((await s.ask('/icon.jpg')).status, 404);
});

test('sign-in: no token, a forged token or the wrong application is refused', async () => {
  const s = setup(), g = s.google, now = Math.floor(Date.now() / 1000);
  const bad = {
    'no token': '',
    'not a token': 'abc',
    'signed by someone else': g.accessToken(USER, {}, g.otherKey),
    'for another application': g.accessToken(USER, { aud: ['some-other-app'] }),
    'from another team': g.accessToken(USER, { iss: 'https://evil.cloudflareaccess.com' }),
    'expired': g.accessToken(USER, { exp: now - 10 }),
    'not valid yet': g.accessToken(USER, { nbf: now + 3600 }),
    'no email': g.accessToken('', {}),
    'unsigned (alg none)': g.accessToken(USER, {}, undefined, { alg: 'none' }),
    'unknown key': g.accessToken(USER, {}, undefined, { kid: 'key-9' })
  };
  for (const why of Object.keys(bad)) {
    for (const path of ['/', '/api/data']) {
      const res = await s.ask(path, { token: bad[why] });
      assert.strictEqual(res.status, 403, why + ' on ' + path);
      const text = await res.text();
      assert.ok(text.indexOf('Northwind') === -1 && text.indexOf('valueRanges') === -1, why + ': no Sheet data in the answer');
    }
  }
  assert.ok(!s.google.state.calls.some((c) => c.indexOf('sheets.googleapis.com') !== -1), 'the Sheet is not even read for a bad sign-in');
});

test('access: only people in DASHBOARD_USERS get in, whatever the capitals', async () => {
  const s = setup();
  assert.strictEqual((await s.ask('/', { email: 'COFOUNDER@tevrix.example' })).status, 200);
  const res = await s.ask('/', { email: 'stranger@tevrix.example' });
  assert.strictEqual(res.status, 403);
  assert.match(await res.text(), /No access for stranger@tevrix\.example[\s\S]*DASHBOARD_USERS/);
  const api = await s.ask('/api/data', { email: 'stranger@tevrix.example' });
  assert.strictEqual(api.status, 403);
  assert.match((await api.json()).error, /DASHBOARD_USERS/);
  assert.strictEqual((await setup({ users: '' }).ask('/')).status, 403, 'an empty list lets nobody in');
});

test('access: someone added to the list gets in without waiting for the five minutes', async () => {
  const s = setup();
  assert.strictEqual((await s.ask('/', { email: 'new@tevrix.example' })).status, 403);
  const set = s.api.Settings, row = set.find((r) => r[0] === 'DASHBOARD_USERS');
  row[1] += ', new@tevrix.example';
  assert.strictEqual((await s.ask('/', { email: 'new@tevrix.example' })).status, 403, 'a refusal is not looked up again within 30 seconds');
  const realNow = Date.now;
  Date.now = () => realNow() + 40e3;
  try { assert.strictEqual((await s.ask('/', { email: 'new@tevrix.example' })).status, 200); } finally { Date.now = realNow; }
});

test('settings: fails closed when sign-in is not set up; a test user only works on this computer', async () => {
  const s = setup();
  const bare = { SHEET_ID: s.env.SHEET_ID, GOOGLE_SERVICE_ACCOUNT_JSON: s.env.GOOGLE_SERVICE_ACCOUNT_JSON };
  assert.strictEqual((await s.ask('/', { env: bare, token: '' })).status, 500);
  const dev = Object.assign({ DEV_USER: USER }, bare);
  assert.strictEqual((await s.ask('/', { env: dev, token: '' })).status, 500, 'DEV_USER is ignored on a real address');
  assert.strictEqual((await s.ask('/', { env: dev, token: '', origin: 'http://localhost:8787' })).status, 200);
  const both = Object.assign({ DEV_USER: USER }, s.env);
  assert.strictEqual((await s.ask('/', { env: both, token: '', origin: 'http://localhost:8787' })).status, 403, 'with Access set, DEV_USER is ignored everywhere');
  assert.strictEqual((await s.ask('/', { env: Object.assign({}, s.env, { ACCESS_AUD: '' }), token: '' })).status, 403, 'half-set Access refuses');
  const noKey = await s.ask('/', { env: Object.assign({}, s.env, { GOOGLE_SERVICE_ACCOUNT_JSON: '' }) });
  assert.strictEqual(noKey.status, 500);
  assert.match(await noKey.text(), /GOOGLE_SERVICE_ACCOUNT_JSON/);
});

test('data: the browser builds the same state from it as Apps Script would', async () => {
  const s = setup();
  const want = comparable(s.fakeGas.uiGetState());
  const got = await loadAsBrowser(s);
  assert.strictEqual(got.meta.user, USER);
  assert.strictEqual(got.meta.readOnly, true);
  assert.ok(got.meta.parts.every((p) => p.kind === 'all'), 'no hints, so whole tabs');
  want.sheetUrl = 'https://docs.google.com/spreadsheets/d/sample-sheet/edit';
  assert.deepStrictEqual(comparable(got.state), want);
  assert.strictEqual(s.google.state.tokens, 1);
  await loadAsBrowser(s);
  assert.strictEqual(s.google.state.tokens, 1, 'the Google token is reused');
  assert.strictEqual(s.google.state.calls.filter((c) => /access\/certs/.test(c)).length, 1, 'the Access keys are fetched once');
});

test('data: waiting for a run reads only the newest Log rows', async () => {
  const s = setup({ grow });
  const res = await s.ask('/api/data?only=log&logFrom=2590&logWidth=5');
  const meta = JSON.parse(decodeURIComponent(res.headers.get('x-console-meta')));
  assert.deepStrictEqual(meta.parts.map((p) => p.range), ["'Log'!1:1", "'Log'!A2590:E"]);
  const log = tabsFromData(meta, await res.json()).Log;
  assert.strictEqual(log.firstRow, 2590);
  assert.strictEqual(log.rows.length, 12);
  assert.deepStrictEqual(log.header, ['time', 'mailbox', 'action', 'lead_id', 'detail']);
  const whole = await s.ask('/api/data?only=log');
  assert.deepStrictEqual(JSON.parse(decodeURIComponent(whole.headers.get('x-console-meta'))).parts.map((p) => p.range), ["'Log'"]);
});

test('data: opening one row reads only Settings and Outreach', async () => {
  const s = setup();
  const res = await s.ask('/api/data?only=outreach');
  const meta = JSON.parse(decodeURIComponent(res.headers.get('x-console-meta')));
  assert.deepStrictEqual(meta.parts.map((p) => p.tab), ['Settings', 'Outreach']);
  const closed = plain(s.fakeGas.uiGetState()).outreach.find((o) => !o._full);
  const want = plain(s.fakeGas.uiGetRow(closed.lead_id));
  const { gas, web } = await bootWorkerWeb();
  const ctx = makeContext({ tabs: tabsFromData(meta, await res.json()), user: meta.user, editors: [meta.user] });
  assert.deepStrictEqual(plain(gas.run(ctx, () => web.uiGetRow(closed.lead_id))), want);
});

// A Sheet the size of the real one in the two tabs that grow: Leads and Log.
function grow(data) {
  const leads = data.Leads.data, log = data.Log.data, lBody = leads.slice(1), gBody = log.slice(1);
  for (let i = 0; leads.length < 1501; i++) { const r = lBody[i % lBody.length].slice(); r[0] = r[0] + '-' + i; r[4] = i % 97 === 0 ? '' : r[4] + ' ' + i; leads.push(r); }
  for (let i = 0; log.length < 2601; i++) log.push(gBody[i % gBody.length].slice());
}

test('hints: the second load reads far less and builds the same state', async () => {
  const s = setup({ grow });
  const want = comparable(s.fakeGas.uiGetState());
  want.sheetUrl = 'https://docs.google.com/spreadsheets/d/sample-sheet/edit';
  const first = await loadAsBrowser(s), firstBytes = s.google.state.bytes;
  assert.deepStrictEqual(comparable(first.state), want);
  const hints = hintsFrom(first.tabs);
  assert.deepStrictEqual(hints, { logFrom: 602, logWidth: 5 });
  const second = await loadAsBrowser(s, hints), secondBytes = s.google.state.bytes;
  assert.deepStrictEqual(second.meta.parts.filter((p) => p.tab === 'Leads').map((p) => p.range), ["'Leads'"]);
  assert.deepStrictEqual(second.meta.parts.filter((p) => p.tab === 'Log').map((p) => p.range), ["'Log'!1:1", "'Log'!A602:E"]);
  assert.deepStrictEqual(comparable(second.state), want);
  // Leads is read whole now (per-programme correctness); the saving comes from the cached Log tail.
  assert.ok(secondBytes < firstBytes, 'Log cache still trims the download: ' + firstBytes + ' -> ' + secondBytes);
  assert.deepStrictEqual(hintsFrom(second.tabs), hints, 'the hints stay put while the Sheet does');
});

test('hints: rows added since the last load are picked up', async () => {
  const s = setup({ grow });
  const hints = hintsFrom((await loadAsBrowser(s)).tabs);
  const stamp = s.api.Log[s.api.Log.length - 1][0] + 1;
  s.api.Log.push([stamp, 'system', 'run', '', 'Find leads: 5 found, 2 new']);
  s.api.Leads.push(s.api.Leads[1].map((v, j) => (j === 0 ? 'L-fresh' : j === 4 ? 'Freshly Found Ltd' : v)));
  const again = await loadAsBrowser(s, hints);
  assert.strictEqual(again.state.log[0].detail, 'Find leads: 5 found, 2 new');
  assert.strictEqual(again.state.leads[0].company, 'Freshly Found Ltd');
  assert.strictEqual(again.state.metrics.leadsTotal, plain(await loadAsBrowser(s)).state.metrics.leadsTotal);
});

test('hints: ones that no longer fit the Sheet fall back to whole tabs', async () => {
  // Past the end of the tab: Google refuses the range, and the Worker reads everything instead.
  const s = setup({ grow, extraRows: 0 });
  const res = await s.ask('/api/data?leadsFrom=9000&leadsCol=5&leadsWidth=23&logFrom=9000&logWidth=5');
  assert.strictEqual(res.status, 200);
  assert.ok(JSON.parse(decodeURIComponent(res.headers.get('x-console-meta'))).parts.every((p) => p.kind === 'all'));
  // The Leads tab got shorter, or its columns moved: the browser sees it and asks again without hints.
  const meta = { parts: planData({ leadsFrom: 1400, leadsCol: 5, leadsWidth: 23 }, ['Leads']) };
  const body = { valueRanges: meta.parts.map((p) => readRange(s.api, p.range)) };
  assert.throws(() => tabsFromData(meta, body), StaleHints);
  const moved = { parts: planData({ leadsFrom: 902, leadsCol: 4, leadsWidth: 23 }, ['Leads']) };
  assert.throws(() => tabsFromData(moved, { valueRanges: moved.parts.map((p) => readRange(s.api, p.range)) }), /columns have moved/);
  // The Log got shorter: Web.gs reaches for a row that was not read.
  const stale = await s.ask('/api/data?logFrom=1200&logWidth=5');
  const m2 = JSON.parse(decodeURIComponent(stale.headers.get('x-console-meta')));
  const { gas, web } = await bootWorkerWeb();
  const ctx = makeContext({ tabs: tabsFromData(m2, await stale.json()), user: USER, editors: [USER] });
  let err = null;
  try { gas.run(ctx, () => web.uiGetState()); } catch (e) { err = e; }
  assert.ok(err && isNotRead(err), 'client.js retries on this');
  // Nonsense in the address is ignored, not passed to Google.
  const odd = planData({ leadsFrom: '12; drop', leadsCol: '-1', logFrom: '1e9', logWidth: 'x', only: 'everything' }, ['Leads', 'Log']);
  assert.deepStrictEqual(odd.map((p) => p.range), ["'Leads'", "'Log'"]);
});

test('optional tabs: a Sheet without Waitlist or Playbook still loads', async () => {
  const s = setup();
  delete s.api.Waitlist; delete s.api.Playbook;
  const got = await loadAsBrowser(s);
  assert.strictEqual(got.state.hasWaitlist, false);
  assert.strictEqual(got.state.hasPlaybook, false);
  assert.ok(got.state.outreach.length > 50);
  const calls = s.google.state.calls.length;
  await loadAsBrowser(s);
  assert.strictEqual(s.google.state.calls.length - calls, 1, 'the next load knows which tabs exist: one call to Google');
  const s2 = setup();
  delete s2.api.Leads;
  const res = await s2.ask('/api/data');
  assert.strictEqual(res.status, 502);
  assert.match((await res.json()).error, /"Leads" tab is missing/);
});

test('read-only: nothing can be written through the Worker', async () => {
  const s = setup();
  const res = await s.ask('/api/call', { method: 'POST' });
  assert.strictEqual(res.status, 403);
  assert.match((await res.json()).error, /read-only/);
  assert.strictEqual((await s.ask('/api/data', { method: 'POST' })).status, 405);
  assert.strictEqual((await s.ask('/anything-else')).status, 404);
  assert.ok(s.google.state.calls.every((c) => !/batchUpdate|append|clear/.test(c)));
});

test('Google says no: a clear message, and no key or token in it', async () => {
  const s = setup();
  s.google.state.shared = false;
  const res = await s.ask('/');
  assert.strictEqual(res.status, 502);
  const text = await res.text();
  assert.match(text, /Share the Sheet with console-test@/);
  assert.ok(text.indexOf('token-') === -1 && text.indexOf('PRIVATE KEY') === -1);
  const api = await s.ask('/api/data');
  assert.strictEqual(api.status, 502);
  const wrong = await setup().ask('/', { env: Object.assign({}, s.env, { SHEET_ID: 'another-sheet' }) });
  assert.strictEqual(wrong.status, 502);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 7).join('\n       ')); }
}
globalThis.fetch = realFetch;
console.log(failed ? '\n' + failed + ' of ' + tests.length + ' failed' : '\nall ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
