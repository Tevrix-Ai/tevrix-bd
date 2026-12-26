'use strict';
// Tevrix Reach — outreach core.
// Pure, dependency-free logic shared by the API and the send worker. No I/O, no DB, no network.
// Everything here is unit-tested in ../test so the compliance-critical paths (who may be emailed,
// what gets sent, how someone opts out) never depend on framework wiring.

const crypto = require('crypto');

function normalizeEmail(email) {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

function domainOf(email) {
  const e = normalizeEmail(email);
  const at = e.lastIndexOf('@');
  return at === -1 ? '' : e.slice(at + 1);
}

function isValidEmail(email) {
  const e = normalizeEmail(email);
  // Deliberately simple: one @, no spaces, a dot in the domain. Good enough to reject junk.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

// Suppression entries are plain strings: an exact address ("a@b.com") or a whole domain ("@b.com").
// A blank or unparseable address is treated as suppressed — we never email where we can't aim.
function isSuppressed(email, entries) {
  const e = normalizeEmail(email);
  if (!e || !isValidEmail(e)) return true;
  const dom = domainOf(e);
  for (const raw of entries || []) {
    const v = normalizeEmail(raw);
    if (!v) continue;
    if (v[0] === '@') { if ('@' + dom === v) return true; }
    else if (v === e) return true;
  }
  return false;
}

// Dedupe incoming leads against addresses already stored, and against each other within the batch.
// Returns unique (normalized email), duplicates, and invalid (missing/!valid email).
function dedupeLeads(incoming, existingEmails) {
  const seen = new Set((existingEmails || []).map(normalizeEmail).filter(Boolean));
  const unique = [];
  const duplicates = [];
  const invalid = [];
  for (const lead of incoming || []) {
    const e = normalizeEmail(lead && lead.email);
    if (!isValidEmail(e)) { invalid.push(lead); continue; }
    if (seen.has(e)) { duplicates.push(lead); continue; }
    seen.add(e);
    unique.push(Object.assign({}, lead, { email: e }));
  }
  return { unique, duplicates, invalid };
}

// Render {{field}} placeholders from a vars map. Empty/missing values use opts.fallback[field] if
// present, else become '' and are reported in `missing` so the caller can flag a thin draft.
function renderTemplate(tpl, vars, opts) {
  const fallback = (opts && opts.fallback) || {};
  const missing = [];
  const text = String(tpl == null ? '' : tpl).replace(/\{\{\s*([\w.]+)\s*\}\}/g, function (_, key) {
    const val = vars ? vars[key] : undefined;
    if (val === undefined || val === null || val === '') {
      if (Object.prototype.hasOwnProperty.call(fallback, key)) return String(fallback[key]);
      missing.push(key);
      return '';
    }
    return String(val);
  });
  return { text, missing };
}

// The single send decision. A message may be sent only when it is an approved, unsent outbound
// draft with a valid, un-suppressed recipient. Order matters: cheapest/safest checks first.
function canSend(msg, ctx) {
  ctx = ctx || {};
  if (!msg) return { ok: false, reason: 'no_message' };
  if (msg.sentAt) return { ok: false, reason: 'already_sent' };
  if (msg.isDraft) return { ok: false, reason: 'still_draft' };
  if (!msg.approvedAt) return { ok: false, reason: 'not_approved' };
  const to = normalizeEmail(msg.to);
  if (!isValidEmail(to)) return { ok: false, reason: 'invalid_recipient' };
  if (isSuppressed(to, ctx.suppression || [])) return { ok: false, reason: 'suppressed' };
  return { ok: true };
}

// Split a batch into what may be sent and what must be skipped (with a reason each).
function selectSendable(messages, ctx) {
  const sendable = [];
  const skipped = [];
  for (const m of messages || []) {
    const d = canSend(m, ctx);
    if (d.ok) sendable.push(m);
    else skipped.push({ message: m, reason: d.reason });
  }
  return { sendable, skipped };
}

// Stateless one-click unsubscribe: HMAC over "workspaceId:email". No token table to keep.
function unsubscribeToken(workspaceId, email, secret) {
  const payload = String(workspaceId) + ':' + normalizeEmail(email);
  const sig = crypto.createHmac('sha256', String(secret || '')).update(payload).digest('base64url');
  return Buffer.from(payload).toString('base64url') + '.' + sig;
}

function verifyUnsubscribe(token, secret) {
  if (typeof token !== 'string' || token.indexOf('.') === -1) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  let payload;
  try { payload = Buffer.from(parts[0], 'base64url').toString('utf8'); } catch (e) { return null; }
  const expect = crypto.createHmac('sha256', String(secret || '')).update(payload).digest('base64url');
  const got = parts[1];
  if (got.length !== expect.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expect))) return null;
  const idx = payload.indexOf(':');
  if (idx === -1) return null;
  return { workspaceId: payload.slice(0, idx), email: payload.slice(idx + 1) };
}

function unsubscribeUrl(baseUrl, workspaceId, email, secret) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return base + '/u/' + unsubscribeToken(workspaceId, email, secret);
}

// Every outbound email must carry a working opt-out. Appends one if the body doesn't already link it.
function withUnsubscribeFooter(body, url) {
  const b = String(body == null ? '' : body);
  if (url && b.indexOf(url) !== -1) return b;
  return b.replace(/\s+$/, '') + '\n\n—\nTo stop receiving these emails, unsubscribe: ' + url;
}

// Lightweight inbound triage. Highest-priority intent wins; unsubscribe always takes precedence.
function classifyReply(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(unsubscribe|opt[\s-]?out|remove me|take me off|stop emailing|do not (contact|email))\b/.test(t)) return 'UNSUBSCRIBE';
  if (/\b(out of office|annual leave|on leave|vacation|away until|automatic reply|auto[\s-]?reply)\b/.test(t)) return 'OUT_OF_OFFICE';
  if (/\b(wrong person|not the right person|no longer (with|at)|not my (area|department)|you want|reach out to)\b/.test(t)) return 'WRONG_PERSON';
  if (/\b(not (right )?now|not at this time|next (quarter|year)|circle back|maybe later|revisit|too busy)\b/.test(t)) return 'NOT_NOW';
  if (/\b(interested|keen|let'?s (talk|chat|connect)|book|calendar|demo|call me|sounds good|tell me more|how much|pricing)\b/.test(t)) return 'INTERESTED';
  return 'OTHER';
}

module.exports = {
  normalizeEmail,
  domainOf,
  isValidEmail,
  isSuppressed,
  dedupeLeads,
  renderTemplate,
  canSend,
  selectSendable,
  unsubscribeToken,
  verifyUnsubscribe,
  unsubscribeUrl,
  withUnsubscribeFooter,
  classifyReply,
};
