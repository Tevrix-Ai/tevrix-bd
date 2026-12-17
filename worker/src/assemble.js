/*
 * Browser side: turns what the Worker passed on from Google into the tabs Web.gs reads, and works
 * out the hints for the next load. Kept free of anything browser-only so the tests can run it too.
 */

const LEADS_SHOWN = 400;   // Web.gs sends the newest 400 leads to the page
const LEADS_MARGIN = 600;  // rows asked for, so blank rows among them do not leave the list short
const LOG_ROWS = 2000;     // Web.gs reads the last 2000 Log rows

export class StaleHints extends Error {}

/**
 * meta.parts: the plan the Worker used (src/plan.js). body: Google's batchGet answer.
 * Returns { tabs } for makeContext. Throws StaleHints when a hinted read does not fit the Sheet any more.
 */
export function tabsFromData(meta, body) {
  const ranges = body.valueRanges || [], by = {};
  meta.parts.forEach((p, k) => {
    const v = (ranges[k] && ranges[k].values) || [];
    (by[p.tab] || (by[p.tab] = {}))[p.kind] = { part: p, values: v };
  });
  const tabs = {};
  Object.keys(by).forEach((tab) => {
    const b = by[tab];
    if (b.all) { tabs[tab] = { header: b.all.values[0] || [], rows: b.all.values.slice(1), firstRow: 2 }; return; }
    const header = (b.head.values[0] || []), firstRow = b.tail.part.firstRow;
    if (!b.col) { tabs[tab] = { header, rows: b.tail.values, firstRow }; return; }
    // Rows above the tail carry one column only: enough to count them, which is all Web.gs does with them.
    const c = b.col.part.col - 1, rows = new Array(firstRow - 2);
    for (let i = 0; i < rows.length; i++) {
      const cell = b.col.values[i], r = [];
      if (cell && cell.length && cell[0] !== '') r[c] = cell[0];
      rows[i] = r;
    }
    tabs[tab] = { header, rows: rows.concat(b.tail.values), firstRow: 2, sparseBefore: firstRow };
  });
  // The hints were made from the last load. If the tab has changed shape since, read it whole instead.
  const leads = tabs.Leads;
  if (leads && leads.sparseBefore) {
    const c = by.Leads.col.part.col - 1;
    if (String(leads.header[c] || '').trim() !== 'company') throw new StaleHints('The Leads columns have moved.');
    let named = 0;
    for (let i = leads.sparseBefore - 2; i < leads.rows.length; i++) if (String(leads.rows[i][c] === undefined ? '' : leads.rows[i][c]).trim()) named++;
    if (named < LEADS_SHOWN) throw new StaleHints('Fewer than ' + LEADS_SHOWN + ' leads in the part that was read.');
  }
  return tabs;
}

/** Hints for the next load, from the tabs of this one. A tab too short to be worth cutting gets none. */
export function hintsFrom(tabs) {
  const h = {};
  const leads = tabs.Leads, log = tabs.Log;
  if (leads) {
    const last = leads.firstRow + leads.rows.length - 1, col = leads.header.map((x) => String(x).trim()).indexOf('company') + 1;
    if (col && last - LEADS_MARGIN > 2) { h.leadsFrom = last - LEADS_MARGIN + 1; h.leadsCol = col; h.leadsWidth = leads.header.length; }
  }
  if (log) {
    const last = log.firstRow + log.rows.length - 1;
    if (last - LOG_ROWS > 2) { h.logFrom = last - LOG_ROWS + 1; h.logWidth = log.header.length; }
  }
  return h;
}

/** Web.gs says this when it reaches for rows a hinted read left out (the Log got shorter, say). */
export function isNotRead(e) { return /was not read for this request/.test(String(e && e.message)); }
