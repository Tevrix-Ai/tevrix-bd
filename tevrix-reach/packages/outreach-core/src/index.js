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
  if (/\b(unsubscribe|opt[\s-]?out|remove me|take me off|stop emailing|please stop|(do not|don'?t) (contact|email|message))\b/.test(t)) return 'UNSUBSCRIBE';
  if (/\b(out of office|annual leave|on leave|vacation|away until|automatic reply|auto[\s-]?reply)\b/.test(t)) return 'OUT_OF_OFFICE';
  if (/\b(wrong person|not the right person|no longer (with|at)|not my (area|department))\b/.test(t)) return 'WRONG_PERSON';
  // Refusals before interest: "not interested" contains "interested". There is no separate label for a
  // flat no, so it files under NOT_NOW.
  if (/\b(not( \w+)? interested|no,? thanks|no,? thank you|not (right )?now|not at this time|next (quarter|year)|circle back|maybe later|revisit|too busy)\b/.test(t)) return 'NOT_NOW';
  if (/\b(interested|keen|let'?s (talk|chat|connect)|book (a|some) (call|time|slot|meeting|demo)|calendar|demo|call me|sounds good|tell me more|how much|pricing)\b/.test(t)) return 'INTERESTED';
  return 'OTHER';
}

// Decide whether a campaign member is due for their next sequence step. Follow-ups stop the moment
// someone replies, never stack a second pending draft, and wait out the step's delay since the last send.
// The first step (sentCount 0) is generateDrafts' job, not a follow-up.
function planFollowup(input) {
  input = input || {};
  const steps = input.steps || [];
  const sentCount = input.sentCount || 0;
  const now = input.now instanceof Date ? input.now : new Date();
  if (input.replied) return { due: false, reason: 'replied' };
  if (input.hasOpenDraft) return { due: false, reason: 'draft_pending' };
  if (sentCount === 0) return { due: false, reason: 'not_started' };
  if (sentCount >= steps.length) return { due: false, reason: 'sequence_complete' };
  const last = input.lastSentAt ? new Date(input.lastSentAt).getTime() : null;
  if (last === null || Number.isNaN(last)) return { due: false, reason: 'no_last_send' };
  const next = steps[sentCount];
  const dueAt = new Date(last + (Number(next.delayHours) || 0) * 3600 * 1000);
  if (now.getTime() < dueAt.getTime()) return { due: false, reason: 'waiting', dueAt };
  return { due: true, stepIndex: sentCount, dueAt };
}

// Timing-safe HMAC-SHA256 verification for an inbound provider webhook. Accepts "sha256=<hex>" or a
// bare hex digest. No secret, no header, or any mismatch -> false (never throws).
function verifyWebhookSignature(rawBody, header, secret) {
  if (!secret || typeof header !== 'string' || !header) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody == null ? '' : rawBody), 'utf8');
  const expected = crypto.createHmac('sha256', String(secret)).update(body).digest('hex');
  const provided = header.indexOf('sha256=') === 0 ? header.slice(7) : header;
  const a = Buffer.from(provided, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Keep only the new text of a reply: cut everything from the first quoted-history marker onward
// (Gmail "On ... wrote:", Outlook "From:" block, "----- Original Message -----", or a ">" quote).
// Used for classification and inbox snippets so quoted threads don't skew either.
function stripQuotedReply(text) {
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  const onWrote = /^\s*On\b.*\bwrote:\s*$/;
  const origMsg = /^\s*-{2,}\s*original message\s*-{2,}/i;
  const fromHdr = /^\s*from:\s.+/i;
  const sentFrom = /^\s*sent from my /i;
  const out = [];
  for (const line of lines) {
    if (onWrote.test(line) || origMsg.test(line) || fromHdr.test(line) || sentFrom.test(line)) break;
    if (/^\s*>/.test(line)) break;
    out.push(line);
  }
  return out.join('\n').replace(/^\s+|\s+$/g, '');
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
  planFollowup,
  verifyWebhookSignature,
  stripQuotedReply,
};
