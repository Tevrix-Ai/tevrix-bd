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
const forget = () => { sheetsLib.forgetForTests(); accessLib.forgetForTests(); worker.forgetForTests(); };
const ms = (from) => Number(process.hrtime.bigint() - from) / 1e6;
const mid = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];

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
const f = (x) => x.toFixed(2).padStart(6) + ' ms';
console.log('The Worker\'s own work per request (limit on the free plan: 10 ms). Node ' + process.version + ' on this computer.\n');
console.log('GET /api/data, Worker just started                  ' + f(mid(cold)) + '   (worst of 30: ' + Math.max(...cold).toFixed(2) + ')');
console.log('GET /api/data, Worker running                       ' + f(mid(warm)) + '   (worst of 30: ' + Math.max(...warm).toFixed(2) + ')');
console.log('GET /, the page, Worker running                     ' + f(mid(page)) + '   (worst of 30: ' + Math.max(...page).toFixed(2) + ')');
console.log('\nThis is elapsed time, which is never less than computing time, so the real figure is at or below these.');
