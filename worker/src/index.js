/*
 * The BD console on Cloudflare.
 *
 *   GET  /            the console page (apps-script/Dashboard.html with the browser side built in)
 *   GET  /api/data    the Sheet's tabs, passed straight on from the Google Sheets API
 *   POST /api/call    one console action that writes (approve, skip, edit and so on): runs the Web.gs
 *                     function here and sends the changed cells to the Sheet. Off unless ALLOW_WRITES is "true".
 *                     A Run button (uiRun) cannot run here: it leaves a request in the Log, which a
 *                     one-minute timer in Code.gs picks up (runRequestTick).
 *
 * Every request is checked twice: Cloudflare Access must have signed it (src/access.js), and the
 * person's address must be in DASHBOARD_USERS in the Sheet's Settings tab.
 *
 * The Worker never reads the tabs it passes on. Building the console's state from them happens in
 * the browser, because the free plan allows 10 ms of computing per request and that work needs more.
 * An action that writes reads only what it needs (src/needs.js), for the same reason.
 *
 * Settings (wrangler.toml [vars], and one secret):
 *   SHEET_ID                      the Google Sheet
 *   ACCESS_TEAM, ACCESS_AUD       the Cloudflare Access team name and this application's AUD tag
 *   GOOGLE_SERVICE_ACCOUNT_JSON   secret: the service account's key file
 *   ALLOW_WRITES                  "true" switches the buttons on. Anything else: read-only, and Google is
 *                                 asked for read access only, so nothing can change the Sheet.
 *   BD_ACCOUNT                    optional: the address the Apps Script console runs as (the BD account)
 *   DEV_USER                      local testing only (.dev.vars): who to be when there is no Access
 */
import PAGE from '../dist/page.js';
import { accessEmail, AccessError } from './access.js';
import { makeWeb } from '../dist/web.js';
import SCHEMA from '../dist/schema.js';
import ICONS from '../dist/icons.js';
import { parseServiceAccount, googleToken, batchGetRaw, batchGet, batchUpdate, appendRows, getValues, tabNames, sheetSettings, explain, explainSave, GoogleError, SCOPE_READ, SCOPE_WRITE } from './sheets.js';
import { planData, hasHints, TABS, OPTIONAL_TABS } from './plan.js';
import { createGas, makeContext, writesToApi, dateToCellText, zoneOffsetMin, NotRead } from './gas.js';
import { NEEDS, APPEND_ONLY, readFor } from './needs.js';

// Web.gs, ready to run. Its "who is allowed" list is not kept between calls here: each call reads Settings afresh.
const gas = createGas({ keepCache: false });
const web = makeWeb(gas.globals, {});
const headersSeen = {}; // sheet id -> { tab: its header row as last read }, starting from the schema
const MAX_CALL_BYTES = 200000;
const iconBytes = {};
const SHEET_SETTINGS_MAX_AGE = 10 * 60e3;
let sheetInfo = null; // { sheet, at, locale, timeZone }

/** The Sheet's locale and time zone, kept for ten minutes: dates are written the way that Sheet shows them. */
async function settingsOf(env, token) {
  if (sheetInfo && sheetInfo.sheet === env.SHEET_ID && Date.now() - sheetInfo.at < SHEET_SETTINGS_MAX_AGE) return sheetInfo;
  const s = await sheetSettings(token, env.SHEET_ID);
  sheetInfo = { sheet: env.SHEET_ID, at: Date.now(), locale: s.locale, timeZone: s.timeZone, offsetMin: zoneOffsetMin(s.timeZone, new Date()) };
  return sheetInfo;
}
const READ_ONLY = 'This console is read-only for now. Make changes in the main console.';

const ALLOWED_MAX_AGE = 5 * 60e3;
let allowed = null; // { sheet, at, list }
let tabsKnown = null; // { sheet, tabs }: set only when the Sheet lacks an optional tab

const SECURITY = {
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer'
};
function json(status, obj, extra) {
  return new Response(JSON.stringify(obj), { status, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, SECURITY, extra || {}) });
}
function html(status, body) {
  return new Response(body, { status, headers: Object.assign({ 'content-type': 'text/html; charset=utf-8' }, SECURITY) });
}
function esc(s) { return String(s).replace(/[<>&"']/g, (c) => '&#' + c.charCodeAt(0) + ';'); }
function notice(title, text) {
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tevrix BD Console</title>' +
    '<div style="font:16px/1.5 system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px;color:#0B0B12">' +
    '<p style="font:500 12px/1 monospace;letter-spacing:.12em;text-transform:uppercase;color:#5A5866">Tevrix BD Console</p>' +
    '<h1 style="font-size:32px;line-height:1.05;letter-spacing:-.03em;margin:12px 0">' + esc(title) + '</h1><p>' + text + '</p></div>';
}

function isLocal(host) { return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || /\.localhost$/.test(host); }

/** The signed-in person. Fails closed: with no Access settings, only a local test address may name a user. */
async function whoIs(request, env) {
  if (env.ACCESS_TEAM || env.ACCESS_AUD) return accessEmail(request, env);
  const host = new URL(request.url).hostname;
  if (env.DEV_USER && isLocal(host)) return String(env.DEV_USER).trim().toLowerCase();
  throw new Error('Sign-in is not set up: ACCESS_TEAM and ACCESS_AUD are missing from the Worker settings.');
}

/** DASHBOARD_USERS from the Settings tab, kept for five minutes. A new name is looked up again at once. */
async function allowedList(env, token, email, now) {
  const fresh = !now && allowed && allowed.sheet === env.SHEET_ID && Date.now() - allowed.at < ALLOWED_MAX_AGE;
  if (fresh && (allowed.list.indexOf(email) !== -1 || Date.now() - allowed.at < 30e3)) return allowed.list;
  const rows = await getValues(token, env.SHEET_ID, "'Settings'!A:B");
  const head = (rows[0] || []).map((h) => String(h).trim()), k = head.indexOf('key'), v = head.indexOf('value');
  let list = [];
  if (k !== -1 && v !== -1) {
    for (const r of rows) {
      if (String(r[k] || '').trim() === 'DASHBOARD_USERS') list = String(r[v] || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    }
  }
  allowed = { sheet: env.SHEET_ID, at: Date.now(), list };
  return list;
}

async function readTabs(env, token, query) {
  const tabs = tabsKnown && tabsKnown.sheet === env.SHEET_ID ? tabsKnown.tabs : TABS;
  let parts = planData(query, tabs);
  try {
    return { parts, res: await batchGetRaw(token, env.SHEET_ID, parts.map((p) => p.range)) };
  } catch (e) {
    if (!(e instanceof GoogleError) || e.status !== 400) throw e;
    // A 400 is a range Google could not serve: a hint past the end of a tab, or an optional tab that is not there.
    const have = await tabNames(token, env.SHEET_ID);
    const missing = TABS.filter((t) => have.indexOf(t) === -1);
    const needed = missing.filter((t) => OPTIONAL_TABS.indexOf(t) === -1);
    if (needed.length) throw new GoogleError(400, 'The "' + needed[0] + '" tab is missing from the Sheet.');
    const use = TABS.filter((t) => have.indexOf(t) !== -1);
    if (missing.length) tabsKnown = { sheet: env.SHEET_ID, tabs: use };
    if (!missing.length && !hasHints(parts)) throw e;
    parts = planData(query.only ? { only: query.only } : {}, use);
    return { parts, res: await batchGetRaw(token, env.SHEET_ID, parts.map((p) => p.range)) };
  }
}

export async function handle(request, env, cf) {
  const url = new URL(request.url), path = url.pathname, api = path.indexOf('/api/') === 0;
  const fail = (status, title, text) => (api ? json(status, { error: text.replace(/<[^>]+>/g, '') }) : html(status, notice(title, text)));

  // The tab icon and the home-screen icon: only a logo, so it needs no check of its own.
  if (Object.prototype.hasOwnProperty.call(ICONS, path) && (request.method === 'GET' || request.method === 'HEAD')) {
    const bytes = iconBytes[path] || (iconBytes[path] = Uint8Array.from(atob(ICONS[path]), (c) => c.charCodeAt(0)));
    return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
  }
  if (path !== '/' && !api) return html(404, notice('Not found', 'There is nothing at this address. <a href="/">Open the console</a>.'));

  let me;
  try { me = await whoIs(request, env); }
  catch (e) {
    if (e instanceof AccessError) return fail(403, 'Sign-in needed', 'Your sign-in could not be checked (' + esc(e.message) + '). Reload the page to sign in again.');
    return fail(500, 'Not set up', esc(e.message));
  }

  const writes = String(env.ALLOW_WRITES || '').toLowerCase() === 'true';
  let sa, token;
  try {
    if (!env.SHEET_ID) throw new Error('SHEET_ID is missing from the Worker settings.');
    sa = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
    token = await googleToken(sa, writes ? SCOPE_WRITE : SCOPE_READ);
    const list = await allowedList(env, token, me);
    if (list.indexOf(me) === -1) {
      return fail(403, 'No access for ' + me, 'This console is open to people listed in <b>DASHBOARD_USERS</b> in the Settings tab of the Tevrix BD Sheet. ' +
        'Ask a founder to add your address there, then reload this page.');
    }
  } catch (e) {
    if (e instanceof GoogleError) return fail(502, 'Could not reach the Sheet', esc(explain(e, sa)));
    return fail(500, 'Not set up', esc(e.message));
  }

  if (path === '/') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return html(405, notice('Not allowed', 'This address only shows the console.'));
    return html(200, PAGE);
  }

  if (path === '/api/data') {
    if (request.method !== 'GET') return json(405, { error: 'Use GET.' });
    const query = {};
    ['only', 'leadsFrom', 'leadsCol', 'leadsWidth', 'logFrom', 'logWidth'].forEach((k) => { if (url.searchParams.has(k)) query[k] = url.searchParams.get(k); });
    try {
      const { parts, res } = await readTabs(env, token, query);
      const meta = { user: me, readOnly: !writes, sheetUrl: 'https://docs.google.com/spreadsheets/d/' + env.SHEET_ID + '/edit', parts };
      // Google's answer goes on as it is. What each range holds travels beside it in a header.
      return new Response(res.body, { status: 200, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'x-console-meta': encodeURIComponent(JSON.stringify(meta)) }, SECURITY) });
    } catch (e) {
      if (e instanceof GoogleError) return json(502, { error: explain(e, sa) });
      throw e;
    }
  }

  if (path === '/api/call') {
    if (request.method !== 'POST') return json(405, { error: 'Use POST.' });
    if (!writes) return json(403, { error: READ_ONLY });
    // Only this console's own page may ask for a change: a page on another site cannot send this header or this origin.
    const origin = request.headers.get('origin');
    if ((origin && origin !== url.origin) || request.headers.get('x-console') !== '1') return json(403, { error: 'This request did not come from the console.' });
    try { return await call(request, env, me, token, sa, cf); }
    catch (e) {
      if (e instanceof GoogleError) return json(502, { error: e.saving ? explainSave(e, sa) : explain(e, sa) });
      throw e;
    }
  }
  return json(404, { error: 'Unknown address.' });
}

/** One console action: read what it needs, run the Web.gs function, write what it changed. */
async function call(request, env, me, token, sa, cf) {
  const text = await request.text();
  if (text.length > MAX_CALL_BYTES) return json(413, { error: 'That is too much text for one save.' });
  let body;
  try { body = JSON.parse(text); } catch (e) { body = null; }
  const fn = body && body.fn, args = body && body.args;
  if (typeof fn !== 'string' || !Array.isArray(args)) return json(400, { error: 'The console sent a request it should not have.' });
  const info = await settingsOf(env, token);
  if (fn === 'uiRun') return queueRun(env, me, token, args, info);
  if (!Object.prototype.hasOwnProperty.call(NEEDS, fn) || typeof web[fn] !== 'function') return json(400, { error: 'Script function not found: ' + fn });

  const headers = headersSeen[env.SHEET_ID] || (headersSeen[env.SHEET_ID] = Object.assign({}, SCHEMA));
  const read = (ranges, byColumn) => batchGet(token, env.SHEET_ID, ranges, byColumn);
  const attempt = async (mode) => {
    const got = await readFor(fn, args, { read, headers, hint: body.hint, mode });
    const ctx = makeContext({
      tabs: got.tabs, appendOnly: APPEND_ONLY, user: me, serviceEmail: String(env.BD_ACCOUNT || '').trim().toLowerCase(),
      url: 'https://docs.google.com/spreadsheets/d/' + env.SHEET_ID + '/edit', tz: info.timeZone, offsetMin: info.offsetMin, locale: info.locale
    });
    let result;
    try { result = gas.run(ctx, () => web[fn].apply(null, args)); }
    catch (e) { if (!(e instanceof NotRead)) e.ctx = ctx; throw e; }
    return { ctx, out: JSON.stringify(result === undefined ? null : result) };
  };
  let done;
  try {
    try { done = await attempt('partial'); }
    catch (e) {
      // The action looked at something the partial read left out, or a guessed range did not exist: read the tabs whole.
      if (!(e instanceof NotRead) && !(e instanceof GoogleError && e.status === 400)) throw e;
      done = await attempt('full');
    }
  } catch (e) {
    if (e instanceof GoogleError) throw e;
    // What Web.gs says to the person ("already approved", "no email address"): shown in the console as it is.
    // In Apps Script each cell is saved the moment Web.gs sets it, so what it set before stopping stays saved
    // (an approve that is refused still keeps the edits made with it). The same here.
    if (e && e.ctx) await save(e.ctx, token, env, cf);
    return json(400, { error: String((e && e.message) || e) });
  }
  await save(done.ctx, token, env, cf);
  return new Response('{"result":' + done.out + '}', { status: 200, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, SECURITY) });
}

/**
 * A Run button. The steps live in Code.gs, which only Apps Script can run, so the Worker adds a request to the
 * Log (Google appends it, so two requests cannot collide). runRequestTick in Code.gs runs it within a minute
 * and logs run_done with the same id; the page waits for that row.
 */
async function queueRun(env, me, token, args, info) {
  const key = String(args[0]), spec = Object.prototype.hasOwnProperty.call(web.UI_RUN, key) ? web.UI_RUN[key] : null;
  if (!spec) return json(400, { error: 'Unknown action "' + key + '".' });
  // Starting an email run is checked against the Settings tab as it is now, not as it was five minutes ago.
  if ((await allowedList(env, token, me, true)).indexOf(me) === -1) return json(400, { error: 'No access for ' + me + '. Ask a founder to add you to DASHBOARD_USERS in Settings.' });
  const rand = crypto.getRandomValues(new Uint8Array(4));
  const id = 'R-' + Date.now().toString(36) + '-' + Array.from(rand, (b) => ('0' + b.toString(16)).slice(-2)).join('');
  const cells = { time: dateToCellText(new Date(), info.offsetMin, info.locale), mailbox: me, action: 'run_request', lead_id: id, detail: key };
  await appendRows(token, env.SHEET_ID, "'Log'!A1", [SCHEMA.Log.map((h) => (h in cells ? cells[h] : ''))]);
  return json(200, { result: { ok: true, queued: true, id, label: spec.label, message: spec.label + ' is queued. It starts within a minute.' } });
}

async function save(ctx, token, env, cf) {
  const w = writesToApi(ctx);
  const isLog = (a) => /^'Log'!/.test(a.range);
  try {
    await batchUpdate(token, env.SHEET_ID, w.data);
    for (const a of w.appends.filter((x) => !isLog(x))) await appendRows(token, env.SHEET_ID, a.range, a.values);
  } catch (e) { if (e instanceof GoogleError) e.saving = true; throw e; }
  // The change itself is saved by now, so the page gets its answer; the Log line follows. A Log line that fails
  // to save does not undo the change or fail the click.
  const logged = (async () => {
    for (const a of w.appends.filter(isLog)) {
      try { await appendRows(token, env.SHEET_ID, a.range, a.values); } catch (e) { console.error('Log row not saved: ' + (e && e.message)); }
    }
  })();
  if (cf && typeof cf.waitUntil === 'function') cf.waitUntil(logged); else await logged;
}

export default {
  async fetch(request, env, cf) {
    try { return await handle(request, env, cf); }
    catch (e) {
      console.error(e && e.stack || e);
      const api = new URL(request.url).pathname.indexOf('/api/') === 0;
      return api ? json(500, { error: 'The console hit an error. Try again.' }) : html(500, notice('Something went wrong', 'The console hit an error. Reload to try again.'));
    }
  }
};

export function forgetForTests() { allowed = null; tabsKnown = null; sheetInfo = null; Object.keys(headersSeen).forEach((k) => delete headersSeen[k]); }
