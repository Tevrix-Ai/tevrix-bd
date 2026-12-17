/*
 * Who is asking. Cloudflare Access signs every request it lets through with a token
 * (the Cf-Access-Jwt-Assertion header). The Worker checks that token itself, so a request that
 * reaches the Worker some other way gets nothing.
 *
 * Checks, as Cloudflare's "Validate JWTs" page lists them: RS256 signature against the team's
 * public keys, issuer, audience (this application's AUD tag), expiry and not-before.
 */

const KEYS_MAX_AGE = 3600e3;
let keys = null; // { team, at, byKid: { kid: CryptoKey } }

export class AccessError extends Error {}

/** ACCESS_TEAM may be "tevrix", "tevrix.cloudflareaccess.com" or the full https address. */
export function teamDomain(team) {
  const t = String(team || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  if (!/^[a-z0-9-]+(\.cloudflareaccess\.com)?$/.test(t)) throw new AccessError('ACCESS_TEAM is not a Cloudflare Access team name.');
  return 'https://' + (t.indexOf('.') === -1 ? t + '.cloudflareaccess.com' : t);
}

function b64urlBytes(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
function b64urlJson(s) { return JSON.parse(new TextDecoder().decode(b64urlBytes(s))); }

async function loadKeys(domain) {
  const res = await fetch(domain + '/cdn-cgi/access/certs');
  if (!res.ok) throw new AccessError('Could not fetch the Access signing keys (' + res.status + ').');
  const byKid = {};
  for (const k of ((await res.json()).keys || [])) {
    if (k.kty !== 'RSA' || !k.kid) continue;
    byKid[k.kid] = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  }
  keys = { team: domain, at: Date.now(), byKid };
  return keys;
}

/** The signed-in person's email, lower case. Throws AccessError when the token is missing or wrong. */
export async function accessEmail(request, env) {
  const domain = teamDomain(env.ACCESS_TEAM), aud = String(env.ACCESS_AUD || '').trim();
  if (!aud) throw new AccessError('ACCESS_AUD is not set.');
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) throw new AccessError('No sign-in token on the request.');
  const parts = token.split('.');
  if (parts.length !== 3) throw new AccessError('The sign-in token is malformed.');
  let head, claims;
  try { head = b64urlJson(parts[0]); claims = b64urlJson(parts[1]); } catch (e) { throw new AccessError('The sign-in token is malformed.'); }
  if (head.alg !== 'RS256' || !head.kid) throw new AccessError('The sign-in token uses the wrong algorithm.');

  let set = keys && keys.team === domain && Date.now() - keys.at < KEYS_MAX_AGE ? keys : await loadKeys(domain);
  // Access rotates its key every six weeks: a token signed with a key this instance has not seen is worth one fresh look.
  if (!set.byKid[head.kid] && Date.now() - set.at > 30e3) set = await loadKeys(domain);
  const key = set.byKid[head.kid];
  if (!key) throw new AccessError('The sign-in token was signed with an unknown key.');
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new AccessError('The sign-in token has a bad signature.');

  const now = Date.now() / 1000;
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== domain) throw new AccessError('The sign-in token is from another team.');
  if (auds.indexOf(aud) === -1) throw new AccessError('The sign-in token is for another application.');
  if (typeof claims.exp !== 'number' || claims.exp <= now) throw new AccessError('The sign-in has expired.');
  if (typeof claims.nbf === 'number' && claims.nbf > now + 60) throw new AccessError('The sign-in token is not valid yet.');
  const email = String(claims.email || '').trim().toLowerCase();
  if (!email) throw new AccessError('The sign-in token has no email address.');
  return email;
}

export function forgetForTests() { keys = null; }
