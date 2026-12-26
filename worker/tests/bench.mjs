/*
 * Step 1 of the Cloudflare plan: how much computing does one console request need?
 *
 * Makes a made-up Sheet at several sizes, in the shape the Google Sheets API returns it, and times
 * what the Worker would have to do itself: read the API's JSON, then run Web.gs. Waiting on Google
 * is not counted, as Cloudflare does not count it either.
 *
 *   node tests/bench.mjs              all sizes
 *   node tests/bench.mjs 500 2000     chosen sizes
 *   node tests/bench.mjs 96:3456:5000 a real Sheet's shape: Outreach, Leads and Log rows
 *
 * Each case runs in its own process, so "first" is a true first run (code not yet optimised, as on
 * a Worker that has just started) and "warm" is the middle value of the runs after it.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeContext, tabFromValues } from '../src/gas.js';
import { bootWorkerWeb, toApiValues, OFFSET_MIN } from './helpers.mjs';

const LIMIT_MS = 10; // Cloudflare's free plan: computing time per request
const USER = 'founder@tevrix.example';
const SCENARIOS = {
  load_all: 'Open the console, whole Log read',
  load_tail: 'Open the console, last 2000 Log rows read',
  approve: 'Approve one draft, whole Outreach tab read',
  approve_narrow: 'Approve one draft, only what it needs read'
};
// What an approve looks at outside the row itself: which row is the lead, and how busy each mailbox is.
const APPROVE_COLUMNS = ['lead_id', 'stage', 'mailbox'];

// ---- made-up data, the same every run
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
const WORDS = ('hiring roles warehouse support team first round interview shortlist applicants recruiter talent ' +
  'clinic sites managers screening calls week month candidates volume agency placement drive operations ' +
  'your the and for with every across posted open since their one would short look this that have from').split(' ');
function words(r, n) { const o = []; for (let i = 0; i < n; i++) o.push(WORDS[Math.floor(r() * WORDS.length)]); return o.join(' '); }

const H = {
  Outreach: ['decision', 'stage', 'company', 'country', 'contact_name', 'contact_title', 'email', 'email_status', 'signal', 'score', 'angle', 'subject', 'email_1', 'follow_up_1', 'follow_up_2', 'linkedin_note', 'dossier', 'fit_reason', 'reviewer_notes', 'lead_id', 'mailbox', 'decided_at', 'thread_id', 'message_id', 'sent_1_at', 'sent_2_at', 'sent_3_at', 'replied_at', 'reply_label', 'reply_text', 'reply_draft', 'reply_decision', 'reply_sent_at', 'bounced_at', 'cio_synced_at', 'skip_reason', 'original_email', 'email_source', 'email_proof', 'verify_result', 'bounce_type', 'approved_text'],
  Leads: ['lead_id', 'found_at', 'source', 'segment', 'company', 'domain', 'website', 'country', 'company_size', 'open_roles', 'roles_sample', 'signal', 'job_urls', 'ceo_name', 'contact_name', 'contact_title', 'email', 'email_source', 'email_status', 'pattern', 'people_found', 'status', 'notes'],
  LinkedIn: ['date', 'founder', 'name', 'title', 'company', 'search_link', 'note', 'sent', 'accepted', 'lead_id'],
  'Do not contact': ['value', 'reason', 'added_at', 'source'],
  Log: ['time', 'mailbox', 'action', 'lead_id', 'detail'],
  Waitlist: ['date', 'name', 'company', 'role', 'country', 'channel', 'what_they_asked', 'stage', 'notes'],
  Playbook: ['id', 'added_at', 'type', 'rule', 'evidence', 'source', 'status', 'decided_at', 'decided_by'],
  Settings: ['key', 'value', 'notes']
};
const row = (tab, o) => H[tab].map((h) => (Object.prototype.hasOwnProperty.call(o, h) ? o[h] : ''));

/**
 * A Sheet with text as long as the real drafts. A size is either one number (n Outreach rows, 2n Leads,
 * 8n Log rows) or outreach:leads:log, to copy the shape of a real Sheet.
 */
function makeSheet(size) {
  const parts = String(size).split(':').map(Number), n = parts[0];
  const leadsN = parts[1] || 2 * n, logN = parts[2] || 8 * n;
  const r = rng(n), now = Date.now(), ago = (d) => new Date(now - d * 864e5);
  const countries = ['UK', 'US', 'India', 'Australia', 'UAE', 'Singapore', 'Canada', 'Ireland', 'New Zealand'];
  const angles = ['volume', 'general', 'recruiter_hire', 'agency', 'walk_in', 'startup'];
  const MB = ['team@tryhireminds.example', 'hello@tryhireminds.example'];
  const out = [], leads = [], log = [], li = [], dnc = [];
  let firstDraft = '';
  for (let i = 0; i < n; i++) {
    const lid = 'L-' + ('0000000' + i.toString(16)).slice(-8), company = 'Company ' + i, dom = 'company' + i + '.example';
    const p = r();
    const stage = i < 30 ? 'drafted' : i < 40 ? 'approved' : i < 55 ? 'replied'
      : p < 0.55 ? 'finished' : p < 0.75 ? 'skipped' : p < 0.81 ? 'sent_1' : p < 0.86 ? 'sent_2' : p < 0.9 ? 'sent_3'
      : p < 0.92 ? 'bounced' : p < 0.95 ? 'lost' : p < 0.98 ? 'demo' : p < 0.99 ? 'beta' : 'won';
    const age = 1 + Math.floor(r() * 120), sent = ['drafted', 'approved', 'skipped'].indexOf(stage) === -1;
    const o = {
      decision: stage === 'drafted' ? '' : stage === 'skipped' ? 'skip' : 'approve', stage, company, country: countries[i % countries.length],
      contact_name: 'Person ' + i, contact_title: 'Head of Talent', email: 'person' + i + '@' + dom, email_status: 'safe',
      signal: words(r, 16), score: 60 + (i % 35), angle: angles[i % angles.length], subject: words(r, 4),
      email_1: 'Hi Person,\n\n' + words(r, 88), follow_up_1: words(r, 58), follow_up_2: words(r, 40), linkedin_note: words(r, 45),
      dossier: words(r, 150), fit_reason: words(r, 22), lead_id: lid, mailbox: stage === 'drafted' ? '' : MB[i % 2],
      email_source: 'published', email_proof: 'https://' + dom + '/contact', verify_result: 'mx ok'
    };
    if (stage !== 'drafted') o.decided_at = ago(age + 1);
    if (sent) { o.sent_1_at = ago(age); o.thread_id = 't' + i; o.message_id = '<m' + i + '@mail.example>'; }
    if (sent && stage !== 'sent_1') o.sent_2_at = ago(Math.max(age - 4, 0));
    if (['sent_3', 'finished', 'lost'].indexOf(stage) !== -1) o.sent_3_at = ago(Math.max(age - 10, 0));
    if (['replied', 'demo', 'beta', 'won', 'lost'].indexOf(stage) !== -1) {
      o.replied_at = ago(Math.max(age - 2, 0)); o.reply_label = 'interested'; o.reply_text = words(r, 60); o.reply_draft = words(r, 70);
    }
    if (stage === 'bounced') { o.bounced_at = ago(age); o.bounce_type = 'hard'; }
    if (stage === 'skipped') o.skip_reason = 'size';
    if (r() < 0.15) o.original_email = JSON.stringify({ subject: o.subject, email_1: o.email_1 + ' ' + words(r, 20), follow_up_1: o.follow_up_1, follow_up_2: o.follow_up_2 });
    if (stage === 'drafted' && !firstDraft) firstDraft = lid;
    out.push(row('Outreach', o));
    for (let k = 0; k < 2 && leads.length < leadsN; k++) {
      leads.push(row('Leads', {
        lead_id: k ? lid + '-x' : lid, found_at: ago(age + 2).toISOString(), source: k ? 'google_maps' : 'jobspy', segment: 'smb', company: k ? 'Other ' + i : company,
        domain: k ? 'other' + i + '.example' : dom, website: 'https://' + dom, country: o.country, company_size: '50-200', open_roles: 3 + (i % 20),
        roles_sample: words(r, 9), signal: o.signal, job_urls: 'https://jobs.example/' + words(r, 30).replace(/ /g, '/'), contact_name: o.contact_name,
        contact_title: o.contact_title, email: o.email, email_source: 'published', email_status: 'safe', pattern: 'first', people_found: words(r, 25),
        status: k ? 'new' : 'drafted', notes: words(r, 8)
      }));
    }
    for (let k = 0; k < 8 && log.length < logN; k++) {
      log.push(row('Log', { time: ago(age - k * 0.4), mailbox: MB[i % 2], action: ['sent_1', 'sent_2', 'run', 'approve', 'stage', 'reply_in', 'sent_3', 'check'][k], lead_id: lid, detail: k === 4 ? 'demo' : company + ' ' + words(r, 6) }));
    }
    if (i % 5 === 0) li.push(row('LinkedIn', { date: ago(age), founder: 'Founder A', name: 'Person ' + i, title: 'Head of Talent', company, search_link: 'https://www.linkedin.example/search?k=' + i, note: words(r, 45), sent: i % 2 === 0, accepted: false, lead_id: lid }));
    if (i % 20 === 0) dnc.push(row('Do not contact', { value: '@blocked' + i + '.example', reason: 'Asked to stop', added_at: ago(age), source: 'reply' }));
  }
  // A real Sheet has many more leads than drafts: fill up with leads that were found but never drafted.
  for (let i = n; leads.length < leadsN; i++) {
    leads.push(row('Leads', {
      lead_id: 'L-x' + i, found_at: ago(1 + (i % 90)).toISOString(), source: 'jobspy', segment: 'smb', company: 'Lead ' + i, domain: 'lead' + i + '.example',
      website: 'https://lead' + i + '.example', country: countries[i % countries.length], company_size: '50-200', open_roles: 3 + (i % 20), roles_sample: words(r, 9),
      signal: words(r, 16), job_urls: 'https://jobs.example/' + words(r, 30).replace(/ /g, '/'), contact_name: 'Person ' + i, contact_title: 'HR Manager',
      email: 'hr@lead' + i + '.example', email_source: 'role-address', email_status: 'safe', pattern: '', people_found: words(r, 25), status: i % 4 ? 'parked' : 'new', notes: words(r, 8)
    }));
  }
  for (let i = 0; log.length < logN; i++) {
    log.push(row('Log', { time: ago(i * 0.01), mailbox: 'system', action: i % 3 ? 'check' : 'run', lead_id: '', detail: words(r, 8) }));
  }
  log.sort((a, b) => a[0] - b[0]);
  const settings = [['SENDING_PAUSED', false, ''], ['TEST_MODE', false, ''], ['MAILBOXES', MB.join(', '), ''], ['DASHBOARD_USERS', USER, ''],
    ['POSTAL_ADDRESS', '1 Example Road', ''], ['DAILY_CAP_PER_MAILBOX', 20, ''], ['SENDER_NAME', 'Founder', '']];
  for (let k = 0; k < 35; k++) settings.push(['SETTING_' + k, 'value ' + k, words(r, 8)]);
  const playbook = [], wait = [];
  for (let k = 0; k < 40; k++) playbook.push(row('Playbook', { id: 'P-' + k, added_at: ago(k), type: 'writing', rule: words(r, 14), evidence: words(r, 16), source: 'monday report', status: k % 3 ? 'approved' : 'proposed' }));
  for (let k = 0; k < 30; k++) wait.push(row('Waitlist', { date: ago(k), name: 'Name ' + k, company: 'Co ' + k, role: 'Founder', country: 'India', channel: 'LinkedIn', what_they_asked: words(r, 14), stage: 'Asked', notes: '' }));
  const tabs = { Outreach: out, Leads: leads, LinkedIn: li, 'Do not contact': dnc, Log: log, Waitlist: wait, Playbook: playbook, Settings: settings };
  const api = {};
  Object.keys(tabs).forEach((name) => { api[name] = toApiValues([H[name]].concat(tabs[name])); });
  return { api, firstDraft };
}

// ---- one case, in its own process
const batchGet = (ranges) => JSON.stringify({ spreadsheetId: 'bench', valueRanges: ranges.map((x) => ({ range: x.range, majorDimension: 'ROWS', values: x.values })) });
const ms = (from) => Number(process.hrtime.bigint() - from) / 1e6;
const mid = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

async function runOne(n, scenario) {
  const { api, firstDraft } = makeSheet(n);
  const head = api.Outreach[0], draftRow = api.Outreach.findIndex((x) => x[head.indexOf('lead_id')] === firstDraft) + 1;
  const logTail = api.Log.length - 1 > 2000 ? api.Log.length - 2000 + 1 : 2;
  // What the Worker would ask the Sheets API for, as the text it would get back.
  let body, toContext;
  if (scenario === 'approve_narrow') {
    // One call: the header, three columns top to bottom, the lead's own row (the page knows its row number), two small tabs.
    const cols = APPROVE_COLUMNS.map((h) => head.indexOf(h));
    const ranges = [{ range: 'Outreach!1:1', values: [head] }, { range: 'Outreach!' + draftRow + ':' + draftRow, values: [api.Outreach[draftRow - 1]] }]
      .concat(cols.map((c) => ({ range: 'Outreach!col' + c, values: api.Outreach.slice(1).map((x) => [x[c] === undefined ? '' : x[c]]) })))
      .concat(['Settings', 'Do not contact'].map((x) => ({ range: x, values: api[x] })));
    body = batchGet(ranges);
    toContext = (res) => {
      const v = res.valueRanges, colVals = cols.map((c, k) => v[2 + k].values), len = Math.max.apply(null, colVals.map((x) => x.length));
      const rows = new Array(len);
      for (let i = 0; i < len; i++) {
        const row = [];
        for (let k = 0; k < cols.length; k++) { const cell = colVals[k][i]; row[cols[k]] = cell && cell.length ? cell[0] : ''; }
        rows[i] = row;
      }
      rows[draftRow - 2] = v[1].values[0]; // the lead's own row, in full
      const tabs = { Outreach: { header: v[0].values[0], rows, firstRow: 2 }, Settings: tabFromValues(v[5].values), 'Do not contact': tabFromValues(v[6].values) };
      return makeContext({ tabs, appendOnly: ['Log'], user: USER, serviceEmail: 'bd@tevrix.example', offsetMin: OFFSET_MIN });
    };
  } else if (scenario === 'approve') {
    const names = ['Outreach', 'Settings', 'Do not contact'];
    body = batchGet(names.map((x) => ({ range: x, values: api[x] })));
    toContext = (res) => {
      const tabs = {};
      names.forEach((x, k) => { tabs[x] = tabFromValues(res.valueRanges[k].values); });
      return makeContext({ tabs, appendOnly: ['Log'], user: USER, serviceEmail: 'bd@tevrix.example', offsetMin: OFFSET_MIN });
    };
  } else {
    const names = Object.keys(api), tail = scenario === 'load_tail';
    const ranges = names.map((x) => ({ range: x, values: tail && x === 'Log' ? api.Log.slice(logTail - 1) : api[x] }));
    if (tail) ranges.push({ range: 'Log!1:1', values: [api.Log[0]] });
    body = batchGet(ranges);
    toContext = (res) => {
      const tabs = {};
      names.forEach((x, k) => {
        tabs[x] = tail && x === 'Log' ? { header: res.valueRanges[names.length].values[0], rows: res.valueRanges[k].values, firstRow: logTail }
          : tabFromValues(res.valueRanges[k].values);
      });
      return makeContext({ tabs, user: USER, serviceEmail: 'bd@tevrix.example', offsetMin: OFFSET_MIN });
    };
  }
  const { gas, web } = await bootWorkerWeb();
  const runs = [];
  let outKb = 0, lastAnswer = '';
  for (let i = 0; i < 16; i++) {
    gas.cache.clear(); // each run also works out who has access, as a Worker that has just started must
    let t = process.hrtime.bigint();
    const res = JSON.parse(body);
    const parse = ms(t);
    t = process.hrtime.bigint();
    const ctx = toContext(res);
    const result = gas.run(ctx, () => (scenario.indexOf('approve') === 0 ? JSON.stringify(web.uiDecide(firstDraft, 'approve')) : web.uiGetStateJson()));
    const run = ms(t);
    outKb = Math.round(result.length / 1024);
    if (scenario.indexOf('approve') === 0) {
      const o = JSON.parse(result);
      if (o.stage !== 'approved' || o.lead_id !== firstDraft || !o.mailbox || !o.email_1) throw new Error('approve gave the wrong answer: ' + result.slice(0, 200));
      lastAnswer = JSON.stringify([o.stage, o.mailbox, ctx.writes.map((w) => [w.tab, w.row, w.col, w.append ? 'append' : String(w.values[0][0]).slice(0, 12)])]).replace(/\d{4}-\d\d-\d\d[^"]*/g, 'DATE');
    }
    runs.push({ parse, run, total: parse + run });
  }
  const warm = runs.slice(1);
  process.stdout.write(JSON.stringify({
    n, scenario, answer: lastAnswer, inMb: +(body.length / 1048576).toFixed(2), outKb,
    first: runs[0], warm: { parse: mid(warm.map((x) => x.parse)), run: mid(warm.map((x) => x.run)), total: mid(warm.map((x) => x.total)) }
  }));
}

// ---- all cases
function main(sizes) {
  const me = fileURLToPath(import.meta.url), rows = [];
  for (const n of sizes) {
    for (const s of Object.keys(SCENARIOS)) {
      const p = spawnSync(process.execPath, [me, '--one', String(n), s], { encoding: 'utf8', maxBuffer: 1 << 26 });
      if (p.status !== 0) { console.error(p.stderr); process.exit(1); }
      rows.push(JSON.parse(p.stdout));
    }
    // Reading less must not change what an approve does: same stage, same mailbox, same cells written.
    const a = rows[rows.length - 2], b = rows[rows.length - 1];
    if (a.answer.replace(/"[^"]*GMT[^"]*"/g, '"DATE"') !== b.answer.replace(/"[^"]*GMT[^"]*"/g, '"DATE"')) { console.error('approve differs at ' + n + ':\n' + a.answer + '\n' + b.answer); process.exit(1); }
  }
  const f = (x) => x.toFixed(1).padStart(7);
  console.log('Computing time per request, in milliseconds. Free plan limit: ' + LIMIT_MS + ' ms.');
  console.log('Node ' + process.version + ' on this computer; Cloudflare\'s machines will differ.\n');
  console.log('Outreach       What                                        From    Back  | first run: read  Web.gs   total | warm: read  Web.gs   total');
  console.log('rows                                                      Google  to page|                                  |');
  rows.forEach((x) => {
    console.log(String(x.n).padEnd(14) + ' ' + SCENARIOS[x.scenario].padEnd(42) + (x.inMb + ' MB').padStart(8) + (x.outKb + ' KB').padStart(8) +
      ' |       ' + f(x.first.parse) + f(x.first.run) + f(x.first.total) + (x.first.total > LIMIT_MS ? ' ✗' : ' ✓') +
      ' |  ' + f(x.warm.parse) + f(x.warm.run) + f(x.warm.total) + (x.warm.total > LIMIT_MS ? ' ✗' : ' ✓'));
  });
  console.log('\n"read" is turning Google\'s reply into values. "Web.gs" is the console code itself, plus turning the answer into text.');
}

const args = process.argv.slice(2);
if (args[0] === '--one') await runOne(args[1], args[2]);
else main(args.length ? args : [100, 500, 2000, 5000]);
