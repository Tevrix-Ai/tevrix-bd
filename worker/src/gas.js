/*
 * A stand-in for the Apps Script services Web.gs uses, backed by values read from the
 * Google Sheets API, so the same Web.gs runs in a Cloudflare Worker.
 *
 * How a request uses it:
 *   1. The Worker reads the tabs it needs from the Sheets API (async).
 *   2. gas.run(ctx, fn) runs one Web.gs function in memory (sync). Web.gs sees SpreadsheetApp,
 *      Session and the rest as usual.
 *   3. Every write Web.gs made is in ctx.writes, for the Worker to send back in one call.
 *
 * Values are expected as the API gives them with valueRenderOption=UNFORMATTED_VALUE and
 * dateTimeRenderOption=SERIAL_NUMBER: rows cut short after their last filled cell, dates as numbers.
 * Started from console/preview/fakegas.js, which does the same job on sample data.
 *
 * A tab can also be read in part ("sparse"): a few columns top to bottom, plus some rows in full.
 * Reading any other cell of such a tab throws NotRead, so Web.gs can never act on a cell it only
 * appears to have: the Worker then reads the whole tab and runs the function again.
 */

const DAY_MS = 86400000;
const SERIAL_UNIX_EPOCH = 25569; // the Sheets serial number of 1 Jan 1970

/** A Sheets serial number is wall-clock time in the Sheet's time zone. */
export function serialToDate(n, offsetMin) {
  return new Date(Math.round((n - SERIAL_UNIX_EPOCH) * DAY_MS) - offsetMin * 60000);
}
export function dateToSerial(d, offsetMin) {
  return (d.getTime() + offsetMin * 60000) / DAY_MS + SERIAL_UNIX_EPOCH;
}

/** Columns Apps Script would hand back as Date objects: time, date and everything ending in _at. */
export function isDateHeader(h) {
  return /(_at|^date|^time)$/.test(String(h).trim());
}

function filled(v) { return v !== '' && v !== null && v !== undefined; }
function pad2(n) { return (n < 10 ? '0' : '') + n; }

/** Thrown when Web.gs reads a cell that was left out of a partial read. */
export class NotRead extends Error {
  constructor(tab, what) { super(what + ' of "' + tab + '" was not read for this request.'); this.tab = tab; }
}

/**
 * What a partly read row is made from: every column answers with NotRead unless the row holds its own
 * value there. Rows are array-like (numbered cells and a length), which is all Web.gs asks of a row.
 */
function sparseProto(tab, width, keys) {
  const proto = {};
  for (let j = 0; j < width; j++) {
    if (keys.indexOf(j) !== -1) continue; // read columns are plain cells on each row
    Object.defineProperty(proto, j, {
      get() { throw new NotRead(tab, 'Column ' + (j + 1)); },
      set(v) { Object.defineProperty(this, j, { value: v, writable: true, enumerable: true, configurable: true }); },
      enumerable: false, configurable: false
    });
  }
  Object.defineProperty(proto, 'length', { value: width, enumerable: false });
  Object.defineProperty(proto, 'sparse', { value: true, enumerable: false });
  return proto;
}
/** A row maker for one partly read tab. Thousands of rows are made per request, so this is kept plain and quick. */
function sparseRows(tab, width, keys, cols) {
  function Row(i) {
    for (let k = 0; k < keys.length; k++) { const v = cols[k][i]; this[keys[k]] = v === undefined || v === null ? '' : v; }
  }
  Row.prototype = sparseProto(tab, width, keys);
  return Row;
}

/**
 * One tab. `header` is row 1; `rows` start at Sheet row `firstRow` (2 for a whole tab, higher when
 * only the tail was read). A tab made with loaded = false can only be appended to.
 *
 * A sparse spec is { header, sparse: { keys: [column numbers from 0], cols: [each of those columns as a list
 * of values, from row 2 down], full: { rowNumber: [cells] } } }.
 */
class Sheet {
  constructor(ctx, name, spec) {
    this.ctx = ctx;
    this.name = name;
    this.loaded = !!spec;
    this.header = spec ? spec.header.slice() : [];
    this.firstRow = spec && spec.firstRow ? spec.firstRow : 2;
    this.sparse = !!(spec && spec.sparse);
    if (this.sparse) {
      const sp = spec.sparse, Row = sparseRows(name, this.header.length, sp.keys, sp.cols);
      let n = 0;
      sp.cols.forEach((c) => { if (c.length > n) n = c.length; });
      const rows = new Array(n);
      for (let i = 0; i < n; i++) rows[i] = new Row(i);
      // Rows read in full are ordinary arrays, as wide as the header, like the rows of a whole tab after getValues.
      Object.keys(sp.full || {}).forEach((r) => {
        const i = Number(r) - 2;
        if (i < 0) return;
        const row = (sp.full[r] || []).map((v) => (v === null || v === undefined ? '' : v));
        while (row.length < this.header.length) row.push('');
        while (rows.length < i) rows.push(new Row(-1));
        rows[i] = row;
      });
      this.rows = rows;
      // Rows below what was read may hold data in other columns, so a new row is handed to the Sheets API to place.
      this.knownLast = rows.length + 1;
    } else {
      this.rows = spec ? spec.rows : [];
    }
    if (spec) this.datesIn_(ctx.offsetMin);
  }
  // Only numbers in date columns are turned into dates. Text dates (the Python intake writes those) stay text.
  datesIn_(offsetMin) {
    const cols = [], head = this.header.map((h) => String(h).trim());
    head.forEach((h, j) => { if (isDateHeader(h)) cols.push(j); });
    for (let i = 0; cols.length && i < this.rows.length; i++) {
      const r = this.rows[i];
      if (r.sparse) continue; // date columns are never among the few columns of a partly read row
      for (let k = 0; k < cols.length; k++) {
        const j = cols[k];
        if (typeof r[j] === 'number') r[j] = serialToDate(r[j], offsetMin);
      }
    }
    // Settings keeps one date in its value column: when the bounce count was last reset.
    const key = head.indexOf('key'), value = head.indexOf('value');
    if (key !== -1 && value !== -1 && !this.sparse) {
      for (const r of this.rows) {
        if (typeof r[value] === 'number' && /_(FROM|AT|UNTIL|SINCE)$/.test(String(r[key]))) r[value] = serialToDate(r[value], offsetMin);
      }
    }
  }
  need_() {
    if (!this.loaded) throw new NotRead(this.name, 'The tab');
  }
  row_(r) { // Sheet row number -> its array, or undefined
    if (r === 1) return this.header;
    if (r < this.firstRow) throw new NotRead(this.name, 'Row ' + r);
    return this.rows[r - this.firstRow];
  }
  getName() { return this.name; }
  getLastRow() {
    this.need_();
    if (this.sparse) return this.rows.length ? this.rows.length + 1 : (this.header.some(filled) ? 1 : 0);
    for (let i = this.rows.length - 1; i >= 0; i--) {
      if (this.rows[i] && this.rows[i].some(filled)) return i + this.firstRow;
    }
    return this.header.some(filled) ? 1 : 0;
  }
  getLastColumn() {
    this.need_();
    let max = 0;
    for (let j = this.header.length - 1; j >= 0; j--) { if (filled(this.header[j])) { max = j + 1; break; } }
    if (this.sparse) return max; // a partly read tab is as wide as its header row
    for (let i = 0; i < this.rows.length; i++) {
      const r = this.rows[i];
      if (!r || r.length <= max) continue;
      for (let j = r.length - 1; j >= max; j--) { if (filled(r[j])) { max = j + 1; break; } }
    }
    return max;
  }
  getRange(r, c, nr, nc) { return new Range(this, r, c, nr || 1, nc || 1); }
  getDataRange() {
    return new Range(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1));
  }
  appendRow(row) {
    if (!this.loaded) { // the Sheets API finds the last row itself (values:append)
      this.ctx.writes.push({ tab: this.name, append: true, values: [row.slice()] });
      return this;
    }
    const at = this.getLastRow() + 1;
    new Range(this, at, 1, 1, row.length).setValues([row]);
    return this;
  }
}

class Range {
  constructor(sheet, r, c, nr, nc) { this.sheet = sheet; this.r = r; this.c = c; this.nr = nr; this.nc = nc; }
  getValues() {
    const sh = this.sheet;
    sh.need_();
    if (sh.sparse && this.c === 1 && this.nc >= sh.header.length) {
      // The rows themselves, not copies: copying would read every cell, and most were not read.
      const rows = new Array(this.nr);
      for (let i = 0; i < this.nr; i++) rows[i] = this.r + i === 1 ? sh.header.slice() : (sh.rows[this.r + i - 2] || []);
      return rows;
    }
    const out = new Array(this.nr), c0 = this.c - 1, nc = this.nc;
    for (let i = 0; i < this.nr; i++) {
      const src = sh.row_(this.r + i) || [], row = new Array(nc);
      for (let j = 0; j < nc; j++) { const v = src[c0 + j]; row[j] = v === undefined || v === null ? '' : v; }
      out[i] = row;
    }
    return out;
  }
  getValue() { return this.getValues()[0][0]; }
  setValue(v) { return this.setValues([[v]]); }
  setValues(vals) {
    const sh = this.sheet;
    sh.need_();
    // Where the tab ended before this write. A new row straight after it is handed to the Sheets API to append:
    // the tab may be full to its last grid row (the LinkedIn tab is), and a write below the grid is refused.
    const lastBefore = sh.sparse ? sh.knownLast : sh.getLastRow();
    for (let i = 0; i < vals.length; i++) {
      const r = this.r + i;
      if (r === 1) throw new Error('The header row of "' + sh.name + '" is not written from the console.');
      while (sh.rows.length <= r - sh.firstRow) sh.rows.push([]);
      const row = sh.row_(r);
      for (let j = 0; j < vals[i].length; j++) {
        const c = this.c - 1 + j, v = vals[i][j];
        if (!row.sparse) while (row.length < c) row.push('');
        // Like Sheets: a leading apostrophe only marks the cell as text.
        row[c] = (typeof v === 'string' && v.charAt(0) === "'") ? v.slice(1) : v;
      }
    }
    if (sh.sparse && this.r > lastBefore) {
      // A new row on a partly read tab: where the tab really ends is for the Sheets API to say.
      if (this.c !== 1) throw new NotRead(sh.name, 'The end');
      sh.ctx.writes.push({ tab: sh.name, append: true, values: vals.map((r) => r.slice()) });
      return this;
    }
    if (!sh.sparse && sh.firstRow === 2 && this.c === 1 && this.r === lastBefore + 1) {
      sh.ctx.writes.push({ tab: sh.name, append: true, values: vals.map((r) => r.slice()) });
      return this;
    }
    sh.ctx.writes.push({ tab: sh.name, row: this.r, col: this.c, values: vals.map((r) => r.slice()) });
    return this;
  }
}

class User {
  constructor(email) { this.email = email; }
  getEmail() { return this.email; }
}

// SHA-1 as signed bytes, like Utilities.computeDigest. Web Crypto's is async, and Web.gs runs sync.
function sha1Bytes(str) {
  const bytes = Array.from(new TextEncoder().encode(str));
  const ml = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i > 3 ? 0 : (ml >>> (i * 8)) & 0xff);
  let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
  const w = new Array(80);
  for (let off = 0; off < bytes.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = (bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3];
    for (let i = 16; i < 80; i++) { const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; w[i] = (x << 1) | (x >>> 31); }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
      else { f = b ^ c ^ d; k = 0xCA62C1D6; }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  const out = [];
  [h0, h1, h2, h3, h4].forEach((h) => {
    for (let s = 24; s >= 0; s -= 8) { const byte = (h >>> s) & 0xff; out.push(byte > 127 ? byte - 256 : byte); }
  });
  return out;
}

/**
 * Formats in the Sheet's time zone by shifting the clock, which is far cheaper than Intl and is called
 * for every Outreach row. Right for zones with no daylight saving, such as Asia/Kolkata.
 */
function formatDate(d, offsetMin, fmt) {
  const t = new Date(d.getTime() + offsetMin * 60000);
  const p = {
    yyyy: String(t.getUTCFullYear()), yy: String(t.getUTCFullYear()).slice(-2), MM: pad2(t.getUTCMonth() + 1),
    dd: pad2(t.getUTCDate()), HH: pad2(t.getUTCHours()), mm: pad2(t.getUTCMinutes()), ss: pad2(t.getUTCSeconds())
  };
  return fmt.replace(/yyyy|yy|MM|dd|HH|mm|ss/g, (k) => p[k]);
}

/**
 * Makes the request context one Web.gs call runs in.
 *   tabs: { 'Outreach': { header: [...], rows: [[...]], firstRow: 2 }, ... }  only the tabs that were read
 *   appendOnly: tab names that exist but were not read (the Log, on a click)
 *   user: who is signed in. serviceEmail: the account the Worker reads the Sheet as.
 */
export function makeContext(opts) {
  const ctx = {
    user: opts.user || '', serviceEmail: opts.serviceEmail || '', editors: opts.editors || [], owner: opts.owner || '',
    url: opts.url || '', tz: opts.tz || 'Asia/Kolkata', offsetMin: opts.offsetMin === undefined ? 330 : opts.offsetMin,
    locale: opts.locale || '', writes: [], sheets: {}
  };
  Object.keys(opts.tabs || {}).forEach((name) => { ctx.sheets[name] = new Sheet(ctx, name, opts.tabs[name]); });
  (opts.appendOnly || []).forEach((name) => { if (!ctx.sheets[name]) ctx.sheets[name] = new Sheet(ctx, name, null); });
  return ctx;
}

/** Splits the API's values (row 1 first) into the shape makeContext takes. */
export function tabFromValues(values, firstRow) {
  const v = values || [];
  return { header: v[0] || [], rows: v.slice(1), firstRow: firstRow || 2 };
}

/** The Apps Script globals, made once. Each call to run() points them at one request. */
export function createGas(opts) {
  let cur = null;
  // Lives as long as the instance does. The Worker turns it off (keepCache: false): there, who may use the
  // console is read from the Settings tab on every call, so a removed name stops working at once.
  const cache = new Map(), keepCache = !opts || opts.keepCache !== false;
  function ctx() {
    if (!cur) throw new Error('Web.gs was called outside gas.run().');
    return cur;
  }
  const ss = {
    getSheetByName: (n) => ctx().sheets[n] || null,
    getEditors: () => ctx().editors.map((e) => new User(e)),
    getOwner: () => (ctx().owner ? new User(ctx().owner) : null),
    getUrl: () => ctx().url
  };
  const globals = {
    SpreadsheetApp: { getActive: () => ss, getActiveSpreadsheet: () => ss },
    Session: {
      getActiveUser: () => new User(ctx().user),
      getEffectiveUser: () => new User(ctx().serviceEmail),
      getScriptTimeZone: () => ctx().tz
    },
    CacheService: { getScriptCache: () => ({
      get(k) {
        const hit = cache.get(k);
        if (!hit) return null;
        if (hit.until < Date.now()) { cache.delete(k); return null; }
        return hit.value;
      },
      put(k, v, seconds) { if (keepCache) cache.set(k, { value: String(v), until: Date.now() + (seconds || 600) * 1000 }); },
      remove(k) { cache.delete(k); }
    }) },
    // One Web.gs call runs start to finish without a pause, so nothing else in this Worker can cut in.
    // It does not hold Apps Script's own lock: the Worker checks the row again just before it writes.
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      DigestAlgorithm: { SHA_1: 'SHA_1' }, Charset: { UTF_8: 'UTF_8' },
      computeDigest: (alg, s) => sha1Bytes(String(s)),
      formatDate: (d, zone, fmt) => formatDate(d, ctx().offsetMin, fmt)
    },
    HtmlService: {
      createHtmlOutput: (h) => htmlOut(h),
      createHtmlOutputFromFile: (n) => htmlOut('FILE:' + n)
    }
  };
  function htmlOut(content) {
    const o = { content, title: '', setTitle(t) { o.title = t; return o; }, addMetaTag() { return o; }, getContent() { return o.content; } };
    return o;
  }
  function run(context, fn) {
    if (cur) throw new Error('gas.run() calls cannot be nested.');
    cur = context;
    try { return fn(); } finally { cur = null; }
  }
  return { globals, run, cache };
}

// How a date and time is typed in each Sheet locale, so the cell looks like the ones Apps Script writes
// (17/12/2026 14:57:39 in a UK-locale Sheet). A locale not listed here gets the year-first form, which every
// locale reads the same way.
const DAY_FIRST = ['en_GB', 'en_IN', 'en_AU', 'en_NZ', 'en_IE', 'en_ZA', 'en_SG'];

/** A date as text the Sheet reads back as a date and time (written with USER_ENTERED). */
export function dateToCellText(d, offsetMin, locale) {
  const fmt = DAY_FIRST.indexOf(locale) !== -1 ? 'dd/MM/yyyy HH:mm:ss' : locale === 'en_US' ? 'MM/dd/yyyy HH:mm:ss' : 'yyyy-MM-dd HH:mm:ss';
  return formatDate(d, offsetMin, fmt);
}

/** Minutes a time zone is ahead of UTC at one moment ("Asia/Kolkata" -> 330). */
export function zoneOffsetMin(zone, at) {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(at).forEach((x) => { p[x.type] = Number(x.value); });
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

function colLetters(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; }
  return s;
}

/**
 * Turns the writes of one request into Sheets API bodies: `data` for values:batchUpdate and
 * `appends` for values:append, one per tab that was not read.
 */
export function writesToApi(context) {
  const enc = (v) => (Object.prototype.toString.call(v) === '[object Date]' ? dateToCellText(v, context.offsetMin, context.locale)
    : v === null || v === undefined ? '' : v);
  const quote = (tab) => "'" + tab.replace(/'/g, "''") + "'";
  const data = [], appends = [];
  context.writes.forEach((w) => {
    const values = w.values.map((r) => r.map(enc));
    if (w.append) { appends.push({ range: quote(w.tab) + '!A1', values }); return; }
    const width = Math.max.apply(null, w.values.map((r) => r.length));
    const a1 = colLetters(w.col) + w.row + ':' + colLetters(w.col + width - 1) + (w.row + w.values.length - 1);
    data.push({ range: quote(w.tab) + '!' + a1, values });
  });
  return { data, appends };
}
