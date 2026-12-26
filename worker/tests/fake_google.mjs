/*
 * A pretend Google and a pretend Cloudflare Access for the tests and the local server: the token
 * endpoint, the Sheets API reads the Worker uses, and the Access public keys. Nothing leaves this
 * computer. Keys are made fresh each run and exist only in memory.
 */
import crypto from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const filled = (v) => v !== '' && v !== null && v !== undefined;

function colNumber(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }

/** "Tab", "'Tab name'!1:1", "Tab!E2:E90", "Tab!A300:W" -> the cells, cut the way the API cuts them. */
export function readRange(sheets, a1, extraRows) {
  const m = /^(?:'((?:[^']|'')+)'|([^!']+))(?:!(.+))?$/.exec(a1);
  if (!m) return { error: 'Unable to parse range: ' + a1 };
  const name = m[1] ? m[1].replace(/''/g, "'") : m[2], values = sheets[name];
  if (!values) return { error: 'Unable to parse range: ' + a1 };
  const gridRows = values.length + (extraRows === undefined ? 50 : extraRows);
  const gridCols = Math.max(1, ...values.map((r) => r.length));
  let r1 = 1, c1 = 1, r2 = gridRows, c2 = gridCols;
  if (m[3]) {
    const p = /^([A-Z]*)(\d*)(?::([A-Z]*)(\d*))?$/.exec(m[3]);
    if (!p) return { error: 'Unable to parse range: ' + a1 };
    if (p[1]) c1 = colNumber(p[1]);
    if (p[2]) r1 = Number(p[2]);
    if (p[3] === undefined && p[4] === undefined) { c2 = p[1] ? c1 : gridCols; r2 = p[2] ? r1 : gridRows; }
    else { if (p[3]) c2 = colNumber(p[3]); if (p[4]) r2 = Number(p[4]); }
  }
  if (r1 > gridRows || c1 > gridCols) return { error: 'Range (' + a1 + ') exceeds grid limits. Max rows: ' + gridRows + ', max columns: ' + gridCols };
  const out = [];
  for (let r = r1; r <= Math.min(r2, values.length); r++) {
    const row = (values[r - 1] || []).slice(c1 - 1, c2).map((v) => (v === null || v === undefined ? '' : v));
    while (row.length && !filled(row[row.length - 1])) row.pop();
    out.push(row);
  }
  while (out.length && !out[out.length - 1].length) out.pop();
  return { values: out };
}

/** The parts of USER_ENTERED the console relies on: an apostrophe marks text, and a date-and-time text becomes a date. */
export function userEntered(v, locale) {
  if (typeof v !== 'string') return v;
  if (v.charAt(0) === "'") return v.slice(1);
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(v);
  if (m) return (Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) / 86400000 + 25569;
  // Day first or month first depends on the Sheet's locale, as in a real Sheet.
  const d = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d):(\d\d)$/.exec(v);
  if (d && locale !== 'ISO_ONLY') {
    const day = locale === 'en_US' ? +d[2] : +d[1], month = locale === 'en_US' ? +d[1] : +d[2];
    if (month >= 1 && month <= 12) return (Date.UTC(+d[3], month - 1, day, +d[4], +d[5], +d[6])) / 86400000 + 25569;
  }
  return v;
}
function cut(row) { const r = row.slice(); while (r.length && !filled(r[r.length - 1])) r.pop(); return r; }

/**
 * sheets: { tabName: rows as the API holds them (dates as serial numbers), header row first }.
 * Returns the pieces a test needs, and `fetch`, to put in place of the real one.
 */
export function makeFakeGoogle(sheets, opts) {
  opts = opts || {};
  const sa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const access = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const clientEmail = 'console-test@tevrix-bd.iam.gserviceaccount.example';
  const team = 'https://tevrix-test.cloudflareaccess.com', aud = 'aud-of-the-console-app', kid = 'key-1';
  const state = { sheets, calls: [], tokens: 0, shared: true, bytes: 0, scopeOf: {}, written: [], reads: 0, failWrites: false,
    locale: opts.locale === undefined ? 'en_GB' : opts.locale, timeZone: opts.timeZone || 'Asia/Calcutta', gridRows: opts.gridRows || {} };
  const serviceAccountJson = JSON.stringify({ type: 'service_account', client_email: clientEmail, private_key: sa.privateKey.export({ type: 'pkcs8', format: 'pem' }) });

  function jwt(claims, key, header) {
    const head = b64url(JSON.stringify(Object.assign({ alg: 'RS256', kid, typ: 'JWT' }, header || {})));
    const body = b64url(JSON.stringify(claims));
    return head + '.' + body + '.' + b64url(crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), key || access.privateKey));
  }
  /** A sign-in token as Cloudflare Access would put on the request. */
  function accessToken(email, over, key, header) {
    const now = Math.floor(Date.now() / 1000);
    return jwt(Object.assign({ aud: [aud], email, iss: team, iat: now, nbf: now, exp: now + 600, sub: 'user-1', type: 'app' }, over || {}), key, header);
  }

  const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
  const apiError = (status, message) => reply(status, { error: { code: status, message, status: status === 403 ? 'PERMISSION_DENIED' : 'INVALID_ARGUMENT' } });

  async function fetchFake(input, init) {
    const url = new URL(typeof input === 'string' ? input : input.url);
    init = init || {};
    state.calls.push(url.origin + url.pathname);
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const assertion = new URLSearchParams(String(init.body)).get('assertion') || '';
      const [h, c, s] = assertion.split('.');
      const good = crypto.verify('RSA-SHA256', Buffer.from(h + '.' + c), sa.publicKey, Buffer.from(s, 'base64url'));
      const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
      if (!good || claims.iss !== clientEmail || claims.aud !== url.href || !/spreadsheets/.test(claims.scope) || claims.exp - claims.iat > 3600) {
        return reply(400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' });
      }
      state.tokens++;
      state.scope = claims.scope;
      state.scopeOf['token-' + state.tokens] = claims.scope;
      return reply(200, { access_token: 'token-' + state.tokens, expires_in: 3599, token_type: 'Bearer' });
    }
    if (url.origin === team && url.pathname === '/cdn-cgi/access/certs') {
      const jwk = access.publicKey.export({ format: 'jwk' });
      return reply(200, { keys: [{ kid, kty: 'RSA', alg: 'RS256', use: 'sig', e: jwk.e, n: jwk.n }], public_cert: { kid, cert: '' }, public_certs: [{ kid, cert: '' }] });
    }
    if (url.origin === 'https://sheets.googleapis.com') {
      const auth = new Headers(init.headers || {}).get('authorization') || '';
      if (!/^Bearer token-\d+$/.test(auth)) return apiError(401, 'Request had invalid authentication credentials.');
      if (!state.shared) return apiError(403, 'The caller does not have permission');
      const m = /^\/v4\/spreadsheets\/([^/]+)(?:\/(values:batchGet|values:batchUpdate|values\/(.+)))?$/.exec(url.pathname);
      if (!m || m[1] !== (opts.sheetId || 'sample-sheet')) return apiError(404, 'Requested entity was not found.');
      if (!m[2] && /properties/.test(url.searchParams.get('fields') || '') && !/sheets/.test(url.searchParams.get('fields'))) {
        return reply(200, { properties: { locale: state.locale, timeZone: state.timeZone } });
      }
      if (!m[2]) return reply(200, { sheets: Object.keys(state.sheets).map((title) => ({ properties: { title } })) });
      if (init.method === 'POST') {
        if (/readonly/.test(state.scopeOf[auth.slice(7)] || 'readonly')) return apiError(403, 'Request had insufficient authentication scopes.');
        if (state.failWrites) return apiError(500, 'Internal error encountered.');
        const body = JSON.parse(String(init.body));
        if (m[2] === 'values:batchUpdate') {
          if (body.valueInputOption !== 'USER_ENTERED') return apiError(400, 'The fake only takes USER_ENTERED.');
          for (const d of body.data) {
            const q = /^'((?:[^']|'')+)'!([A-Z]+)(\d+)(?::[A-Z]+\d+)?$/.exec(d.range);
            const tab = q && state.sheets[q[1].replace(/''/g, "'")];
            if (!tab) return apiError(400, 'Unable to parse range: ' + d.range);
            const c0 = colNumber(q[2]) - 1, r0 = Number(q[3]) - 1, name = q[1].replace(/''/g, "'");
            // A real Sheet refuses a write below its last grid row. gridRows says how tall a tab's grid is.
            if (state.gridRows[name] && r0 + d.values.length > state.gridRows[name]) {
              return apiError(400, 'Invalid data[0]: Range (' + d.range.replace(/'/g, '') + ') exceeds grid limits. Max rows: ' + state.gridRows[name] + ', max columns: 10');
            }
            d.values.forEach((vals, i) => {
              while (tab.length <= r0 + i) tab.push([]);
              const row = tab[r0 + i];
              vals.forEach((v, j) => { while (row.length < c0 + j) row.push(''); row[c0 + j] = userEntered(v, state.locale); });
              tab[r0 + i] = cut(row);
            });
            state.written.push(d.range);
          }
          return reply(200, { totalUpdatedCells: body.data.length });
        }
        const ap = /^values\/(.+):append$/.exec(m[2]);
        if (ap && url.searchParams.get('valueInputOption') === 'USER_ENTERED') {
          const q = /^'((?:[^']|'')+)'!A1$/.exec(decodeURIComponent(ap[1]));
          const tab = q && state.sheets[q[1].replace(/''/g, "'")];
          if (!tab) return apiError(400, 'Unable to parse range: ' + ap[1]);
          while (tab.length && !tab[tab.length - 1].some(filled)) tab.pop();
          body.values.forEach((vals) => tab.push(cut(vals.map((v) => userEntered(v, state.locale)))));
          state.written.push(q[1] + ' +' + body.values.length);
          return reply(200, { updates: { updatedRows: body.values.length } });
        }
        return apiError(404, 'The fake has no such write.');
      }
      if (url.searchParams.get('valueRenderOption') !== 'UNFORMATTED_VALUE' || url.searchParams.get('dateTimeRenderOption') !== 'SERIAL_NUMBER') {
        return apiError(400, 'The fake only serves unformatted values with serial dates.');
      }
      state.reads++;
      const ranges = m[3] ? [decodeURIComponent(m[3])] : url.searchParams.getAll('ranges'), out = [];
      for (const a1 of ranges) {
        const r = readRange(state.sheets, a1, opts.extraRows);
        if (r.error) return apiError(400, r.error);
        if (url.searchParams.get('majorDimension') === 'COLUMNS') {
          // Column by column: each column a list, cut after its last filled cell, as the API does.
          const width = Math.max(0, ...r.values.map((x) => x.length)), cols = [];
          for (let c = 0; c < width; c++) { const col = r.values.map((x) => (x[c] === undefined ? '' : x[c])); while (col.length && !filled(col[col.length - 1])) col.pop(); cols.push(col); }
          while (cols.length && !cols[cols.length - 1].length) cols.pop();
          out.push(cols.length ? { range: a1, majorDimension: 'COLUMNS', values: cols } : { range: a1, majorDimension: 'COLUMNS' });
          continue;
        }
        out.push(r.values.length ? { range: a1, majorDimension: 'ROWS', values: r.values } : { range: a1, majorDimension: 'ROWS' });
      }
      const text = JSON.stringify(m[3] ? out[0] : { spreadsheetId: m[1], valueRanges: out });
      state.bytes = text.length;
      return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return reply(599, { error: 'The fake has nothing at ' + url.href });
  }

  return { fetch: fetchFake, state, serviceAccountJson, clientEmail, team, aud, accessToken, otherKey: sa.privateKey, sheetId: opts.sheetId || 'sample-sheet' };
}
