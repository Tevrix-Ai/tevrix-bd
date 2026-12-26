/*
 * The Worker on this computer, on the console's sample data, with a pretend Google behind it.
 * No accounts, no keys, nothing sent anywhere.
 *
 *   node tests/dev_server.mjs          then open http://localhost:8788
 *   node tests/dev_server.mjs --big    a Sheet as large as the real one (3,450 leads, 5,000 Log rows)
 */
import http from 'node:http';
import { buildAll } from '../build.mjs';
import { bootFake, toApiValues } from './helpers.mjs';
import { makeFakeGoogle } from './fake_google.mjs';

const PORT = Number(process.env.PORT) || 8788, USER = 'founder@tevrix.example';
buildAll();
const worker = await import('../src/index.js');

const data = bootFake(USER).env.sheets;
data.Settings.data.find((r) => r[0] === 'DASHBOARD_USERS')[1] = USER;
if (process.argv.includes('--big')) {
  const leads = data.Leads.data, log = data.Log.data, lBody = leads.slice(1), gBody = log.slice(1);
  for (let i = 0; leads.length < 3451; i++) { const r = lBody[i % lBody.length].slice(); r[0] += '-' + i; r[4] += ' ' + i; leads.splice(1, 0, r); }
  for (let i = 0; log.length < 5001; i++) log.splice(1, 0, gBody[i % gBody.length].slice());
}
const api = {};
Object.keys(data).forEach((n) => { api[n] = toApiValues(data[n].data); });
const google = makeFakeGoogle(api);
globalThis.fetch = google.fetch;
// Buttons are on here: changes go to the pretend Sheet in this process and are gone when it stops. --read-only turns them off.
const env = {
  SHEET_ID: google.sheetId, GOOGLE_SERVICE_ACCOUNT_JSON: google.serviceAccountJson, DEV_USER: USER,
  ALLOW_WRITES: process.argv.includes('--read-only') ? '' : 'true', BD_ACCOUNT: 'bd@tevrix.example'
};

// Stands in for the one-minute timer in Code.gs (runRequestTick): answers each Run request in the pretend Log
// after a few seconds, with the kind of message the real steps give. Nothing is sent anywhere.
const SAID = { send: 'Sent 2 first emails, 1 follow-up to the test inbox.', replies: 'No new replies, bounces or unsubscribes.',
  intake: 'Lead search started on GitHub. New leads reach the Leads tab in about 40 minutes.', test: 'Test email sent to test-inbox@tevrix.example.' };
const answered = new Set();
setInterval(() => {
  for (const r of api.Log.slice()) {
    if (r[2] !== 'run_request' || answered.has(r[3])) continue;
    answered.add(r[3]);
    api.Log.push([r[0], 'bd@tevrix.example', 'run_done', r[3], SAID[r[4]] || 'Done.']);
    console.log('pretend timer ran: ' + r[4]);
  }
}, 4000);

http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const out = await worker.default.fetch(new Request('http://localhost:' + PORT + req.url, { method: req.method, headers: req.headers, body: hasBody ? Buffer.concat(chunks) : undefined }), env);
    const headers = {};
    out.headers.forEach((v, k) => { headers[k] = v; });
    res.writeHead(out.status, headers);
    res.end(Buffer.from(await out.arrayBuffer()));
    console.log(req.method + ' ' + req.url + ' -> ' + out.status);
  } catch (e) { console.error(e); res.writeHead(500); res.end('dev server error'); }
}).listen(PORT, () => console.log('Console on sample data: http://localhost:' + PORT));
