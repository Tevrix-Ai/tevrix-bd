/*
 * Google sign-in for a service account, and reads from the Sheets API.
 * No library: the key signs a short token request with Web Crypto, Google answers with an access
 * token that lasts an hour, and the token is kept in memory for as long as this Worker instance lives.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://sheets.googleapis.com/v4/spreadsheets/';
// Read-only unless the Worker is told that the buttons may write (ALLOW_WRITES). With the read-only
// scope Google itself refuses every change, whatever the code does.
export const SCOPE_READ = 'https://www.googleapis.com/auth/spreadsheets.readonly';
export const SCOPE_WRITE = 'https://www.googleapis.com/auth/spreadsheets';

export class GoogleError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const utf8 = (s) => new TextEncoder().encode(s);

/** The key file's text, as stored in the GOOGLE_SERVICE_ACCOUNT_JSON secret. Never logged, never sent on. */
export function parseServiceAccount(text) {
  let sa;
  try { sa = JSON.parse(text || ''); } catch (e) { sa = null; }
  if (!sa || !sa.client_email || !sa.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is missing or is not a service account key file.');
  }
  return sa;
}

let keyCache = null;   // { email, key }
let tokenCache = null; // { id, token, until }

async function signingKey(sa) {
  if (keyCache && keyCache.email === sa.client_email) return keyCache.key;
  const pem = sa.private_key.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  keyCache = { email: sa.client_email, key };
  return key;
}

export async function googleToken(sa, scope) {
  scope = scope || SCOPE_READ;
  const id = sa.client_email + ' ' + scope, now = Math.floor(Date.now() / 1000);
  if (tokenCache && tokenCache.id === id && tokenCache.until > now + 60) return tokenCache.token;
  const head = b64url(utf8(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = b64url(utf8(JSON.stringify({ iss: sa.client_email, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 })));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await signingKey(sa), utf8(head + '.' + claims));
  const res = await fetch(TOKEN_URL, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + head + '.' + claims + '.' + b64url(new Uint8Array(sig))
  });
  if (!res.ok) throw new GoogleError(res.status, 'Google refused the service account sign-in: ' + (await errorText(res)));
  const out = await res.json();
  tokenCache = { id, token: out.access_token, until: now + (out.expires_in || 3600) };
  return out.access_token;
}

async function errorText(res) {
  const text = await res.text();
  try { const j = JSON.parse(text); return (j.error && (j.error.message || j.error_description || j.error)) || text; } catch (e) { return text.slice(0, 300); }
}

/** Values as Apps Script sees them: real numbers and booleans, dates as serial numbers. */
const RENDER = 'valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER';

/**
 * Several ranges in one call. Returns Google's response untouched, so the Worker can pass the body
 * straight to the browser without spending computing time on reading it.
 */
export async function batchGetRaw(token, sheetId, ranges, byColumn) {
  const url = API + encodeURIComponent(sheetId) + '/values:batchGet?' + RENDER + (byColumn ? '&majorDimension=COLUMNS' : '') +
    ranges.map((r) => '&ranges=' + encodeURIComponent(r)).join('');
  const res = await fetch(url, { headers: { authorization: 'Bearer ' + token } });
  if (!res.ok) throw new GoogleError(res.status, await errorText(res));
  return res;
}

/**
 * Several ranges in one call, read here in the Worker: an array of values, one per range, in order.
 * byColumn asks for each range column by column. A single column then comes back as one list, which
 * takes far less computing to read than thousands of one-cell rows.
 */
export async function batchGet(token, sheetId, ranges, byColumn) {
  if (!ranges.length) return [];
  const res = await batchGetRaw(token, sheetId, ranges, byColumn);
  return ((await res.json()).valueRanges || []).map((v) => v.values || []);
}

/**
 * Writes cells. USER_ENTERED is the nearest match to Apps Script's setValue: a leading apostrophe marks
 * text, and "2026-12-15 10:00:00" becomes a real date and time.
 */
export async function batchUpdate(token, sheetId, data) {
  if (!data.length) return;
  const res = await fetch(API + encodeURIComponent(sheetId) + '/values:batchUpdate', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data })
  });
  if (!res.ok) throw new GoogleError(res.status, await errorText(res));
  await res.arrayBuffer();
}

/**
 * Adds rows after the last filled row of a tab, into the blank rows already there (as Apps Script's appendRow and the
 * Python intake do). Google finds the end itself, so two people adding at once cannot land on the same row.
 */
export async function appendRows(token, sheetId, range, values) {
  const res = await fetch(API + encodeURIComponent(sheetId) + '/values/' + encodeURIComponent(range) + ':append?valueInputOption=USER_ENTERED', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ values })
  });
  if (!res.ok) throw new GoogleError(res.status, await errorText(res));
  await res.arrayBuffer();
}

/** One small range, read here in the Worker. */
export async function getValues(token, sheetId, range) {
  const res = await fetch(API + encodeURIComponent(sheetId) + '/values/' + encodeURIComponent(range) + '?' + RENDER, { headers: { authorization: 'Bearer ' + token } });
  if (!res.ok) throw new GoogleError(res.status, await errorText(res));
  return (await res.json()).values || [];
}

/** The Sheet's locale and time zone (File > Settings in the Sheet): how dates are typed, and what "now" is there. */
export async function sheetSettings(token, sheetId) {
  const res = await fetch(API + encodeURIComponent(sheetId) + '?fields=properties(locale,timeZone)', { headers: { authorization: 'Bearer ' + token } });
  if (!res.ok) throw new GoogleError(res.status, await errorText(res));
  const p = (await res.json()).properties || {};
  return { locale: p.locale || '', timeZone: p.timeZone || 'Asia/Kolkata' };
}

/** The tab names, for a Sheet that lacks one of the optional tabs. */
export async function tabNames(token, sheetId) {
  const res = await fetch(API + encodeURIComponent(sheetId) + '?fields=sheets.properties.title', { headers: { authorization: 'Bearer ' + token } });
  if (!res.ok) throw new GoogleError(res.status, await errorText(res));
  return ((await res.json()).sheets || []).map((s) => s.properties.title);
}

/** What to tell a person when Google says no. */
/** What to tell a person when Google says no to a save. */
export function explainSave(e, sa) {
  if (e.status === 403) return explain(e, sa);
  return 'That could not be saved to the Sheet (' + e.message + '). Reload and check before trying again.';
}

export function explain(e, sa) {
  if (e.status === 403) return 'Google refused access to the Sheet. Share the Sheet with ' + (sa ? sa.client_email : 'the service account') + ' as Editor and try again.';
  if (e.status === 404) return 'Google could not find the Sheet. Check SHEET_ID in the Worker settings.';
  if (e.status === 429) return 'Google is limiting requests for a moment. Try again shortly.';
  return 'Could not read the Sheet: ' + e.message;
}

export function forgetForTests() { keyCache = null; tokenCache = null; }
