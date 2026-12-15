/*
 * How much computing the Worker itself does to answer GET /api/data, now that it passes Google's
 * answer on without reading it. Google's and Cloudflare Access's answers are recorded first and
 * replayed, so only the Worker's own work is timed (the body it passes on is not read here either).
 *
 *   node tests/bench_worker.mjs
 *
 * "just started": a Worker instance with nothing remembered: it imports the key, signs the token
 * request, reads the Access keys and the DASHBOARD_USERS list. "running": all of that is remembered.
 */
import { buildAll } from '../build.mjs';
import { bootFake, toApiValues } from './helpers.mjs';
import { makeFakeGoogle } from './fake_google.mjs';

buildAll();
const worker = await import('../src/index.js');
const sheetsLib = await import('../src/sheets.js');
const accessLib = await import('../src/access.js');

const USER = 'founder@tevrix.example';
const ms = (from) => Number(process.hrtime.bigint() - from) / 1e6;
const mid = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
const f = (x) => x.toFixed(2).padStart(6) + ' ms';
const forget = () => { sheetsLib.forgetForTests(); accessLib.forgetForTests(); worker.forgetForTests(); };

/** The sample Sheet, made longer: rows are copied with new lead ids until the tabs are the sizes asked for. */
function sheetOf(outreachN, leadsN) {
  const data = bootFake(USER).env.sheets;
  data.Settings.data.find((r) => r[0] === 'DASHBOARD_USERS')[1] = USER;
  const grow = (tab, n, idCol, nameCol) => {
    const rows = data[tab].data, body = rows.slice(1).filter((r) => r[1] !== 'drafted');
    for (let i = 0; rows.length < n + 1; i++) { const r = body[i % body.length].slice(); r[idCol] = r[idCol] + '-' + i; r[nameCol] = r[nameCol] + ' ' + i; rows.push(r); }
  };
  grow('Outreach', outreachN, 19, 2);
  grow('Leads', leadsN, 0, 4);
  const api = {};
  Object.keys(data).forEach((n) => { api[n] = toApiValues(data[n].data); });
  return api;
}

/** Answers from the pretend Google are recorded once and then replayed at no cost, so only the Worker's own work is timed. */
function replaying(google) {
  const recorded = new Map();
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input.url, key = ((init && init.method) || 'GET') + ' ' + url;
    // Saves are accepted and dropped, so the same action can be timed again and again on the same Sheet.
    if (init && init.method === 'POST' && url.indexOf('sheets.googleapis.com') !== -1) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    if (!recorded.has(key)) { const r = await google.fetch(input, init); recorded.set(key, { status: r.status, text: await r.text() }); }
    const hit = recorded.get(key);
    return new Response(hit.text, { status: hit.status, headers: { 'content-type': 'application/json' } });
  };
}

async function timeCalls(label, outreachN, leadsN) {
  const api = sheetOf(outreachN, leadsN), google = makeFakeGoogle(api);
  globalThis.fetch = replaying(google);
  forget(); // new keys and a new Sheet: nothing remembered from the run before
  const env = { SHEET_ID: google.sheetId, ACCESS_TEAM: 'tevrix-test', ACCESS_AUD: google.aud, GOOGLE_SERVICE_ACCOUNT_JSON: google.serviceAccountJson, ALLOW_WRITES: 'true' };
  const token = google.accessToken(USER);
  const post = (fn, args, hint) => worker.default.fetch(new Request('https://console.tevrix.example/api/call', {
    method: 'POST', headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json', 'x-console': '1' }, body: JSON.stringify({ fn, args, hint })
  }), env);
  const col = (tab, name) => api[tab][0].indexOf(name);
  const draftRow = api.Outreach.findIndex((r) => r[col('Outreach', 'stage')] === 'drafted' && r[col('Outreach', 'email_status')] === 'safe' && r[col('Outreach', 'country')] === 'UK');
  const draft = api.Outreach[draftRow][col('Outreach', 'lead_id')];
  const leadRow = api.Leads.length - 5, lead = api.Leads[leadRow][0];
  const cases = [
    ['Approve a draft', 'uiDecide', [draft, 'approve'], { Outreach: draftRow + 1 }],
    ['Approve, row not known (two reads)', 'uiDecide', [draft, 'approve'], undefined],
    ['Save an edited draft', 'uiSaveDraft', [draft, { email_1: 'Hi,\n\nA rewritten first email of ordinary length, about this long.\n\nWorth a look?' }], { Outreach: draftRow + 1 }],
    ['Add a lead by hand', 'uiAddLead', [{ company: 'Tern Street Bakery', website: 'ternstreet.example', country: 'UK' }], undefined],
    ['Park a lead', 'uiSetLeadStatus', [lead, 'parked'], { Leads: leadRow + 1 }],
    ['Add a domain to do-not-contact', 'uiDncAdd', ['@nobody.example', ''], undefined],
    ['Change a setting', 'uiSetSetting', ['DAILY_CAP_PER_MAILBOX', '25'], undefined]
  ];
  console.log('\n' + label + ': ' + outreachN + ' Outreach rows, ' + leadsN + ' Leads rows');
  for (const [name, fn, args, hint] of cases) {
    const check = await post(fn, args, hint);
    if (check.status !== 200) throw new Error(name + ' -> ' + check.status + ' ' + (await check.text()).slice(0, 200));
    const cold = [], warm = [];
    for (let i = 0; i < 12; i++) { forget(); const t = process.hrtime.bigint(); await post(fn, args, hint); cold.push(ms(t)); }
    for (let i = 0; i < 25; i++) { const t = process.hrtime.bigint(); await post(fn, args, hint); warm.push(ms(t)); }
    console.log('  ' + name.padEnd(38) + ' just started ' + f(mid(cold)) + '   running ' + f(mid(warm)) + '   worst ' + Math.max(...cold, ...warm).toFixed(2));
  }
}

const data = bootFake(USER).env.sheets;
data.Settings.data.find((r) => r[0] === 'DASHBOARD_USERS')[1] = USER;
const api = {};
Object.keys(data).forEach((n) => { api[n] = toApiValues(data[n].data); });
const google = makeFakeGoogle(api);

// Record each answer once, then replay it at no cost.
const recorded = new Map();
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  if (!recorded.has(url)) { const r = await google.fetch(input, init); recorded.set(url, { status: r.status, text: await r.text() }); }
  const hit = recorded.get(url);
  return new Response(hit.text, { status: hit.status, headers: { 'content-type': 'application/json' } });
};
const env = { SHEET_ID: google.sheetId, ACCESS_TEAM: 'tevrix-test', ACCESS_AUD: google.aud, GOOGLE_SERVICE_ACCOUNT_JSON: google.serviceAccountJson };
const token = google.accessToken(USER);
const ask = (path) => worker.default.fetch(new Request('https://console.tevrix.example' + path, { headers: { 'cf-access-jwt-assertion': token } }), env);

async function time(path, cold) {
  if (cold) forget();
  const from = process.hrtime.bigint();
  const res = await ask(path);
  const took = ms(from);
  if (res.status !== 200) throw new Error(path + ' -> ' + res.status + ' ' + (await res.text()).slice(0, 200));
  return took;
}

await ask('/api/data'); // fill the recording
forget();
const cold = [], warm = [], page = [];
for (let i = 0; i < 30; i++) cold.push(await time('/api/data', true));
for (let i = 0; i < 30; i++) warm.push(await time('/api/data', false));
for (let i = 0; i < 30; i++) page.push(await time('/', false));
console.log('The Worker\'s own work per request (limit on the free plan: 10 ms). Node ' + process.version + ' on this computer.\n');
console.log('GET /api/data, Worker just started                  ' + f(mid(cold)) + '   (worst of 30: ' + Math.max(...cold).toFixed(2) + ')');
console.log('GET /api/data, Worker running                       ' + f(mid(warm)) + '   (worst of 30: ' + Math.max(...warm).toFixed(2) + ')');
console.log('GET /, the page, Worker running                     ' + f(mid(page)) + '   (worst of 30: ' + Math.max(...page).toFixed(2) + ')');
console.log('\nActions that write (POST /api/call): reading what the action needs, running Web.gs, preparing the cells to save.');
await timeCalls('About the size of the Sheet today', 96, 3450);
await timeCalls('A much longer Sheet', 2000, 10000);
await timeCalls('Longer still', 5000, 20000);
console.log('\nThis is elapsed time, which is never less than computing time, so the real figure is at or below these.');
