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
  const state = { sheets, calls: [], tokens: 0, shared: true, bytes: 0 };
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
      const m = /^\/v4\/spreadsheets\/([^/]+)(?:\/(values:batchGet|values\/(.+)))?$/.exec(url.pathname);
      if (!m || m[1] !== (opts.sheetId || 'sample-sheet')) return apiError(404, 'Requested entity was not found.');
      if (!m[2]) return reply(200, { sheets: Object.keys(state.sheets).map((title) => ({ properties: { title } })) });
      if (url.searchParams.get('valueRenderOption') !== 'UNFORMATTED_VALUE' || url.searchParams.get('dateTimeRenderOption') !== 'SERIAL_NUMBER') {
        return apiError(400, 'The fake only serves unformatted values with serial dates.');
      }
      const ranges = m[3] ? [decodeURIComponent(m[3])] : url.searchParams.getAll('ranges'), out = [];
      for (const a1 of ranges) {
        const r = readRange(state.sheets, a1, opts.extraRows);
        if (r.error) return apiError(400, r.error);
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
