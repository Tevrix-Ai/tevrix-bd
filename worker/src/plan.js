/*
 * Which ranges of the Sheet one load asks Google for.
 *
 * The Worker does not read what Google sends back (that would cost computing time), so it cannot
 * cut a long tab down itself. Instead the browser says, from its last load, where the part it needs
 * starts: the newest Leads rows and the newest Log rows. Without those hints whole tabs are read.
 * A hint that no longer fits the Sheet makes Google answer with an error, and the Worker then reads
 * the whole tabs instead.
 */

export const TABS = ['Settings', 'Outreach', 'Leads', 'LinkedIn', 'Do not contact', 'Log', 'Waitlist', 'Playbook'];
export const OPTIONAL_TABS = ['Waitlist', 'Playbook'];

export function quoteTab(name) { return "'" + String(name).replace(/'/g, "''") + "'"; }

export function colLetters(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; }
  return s;
}

function int(v, min, max) {
  if (!/^\d{1,7}$/.test(String(v === null || v === undefined ? '' : v))) return 0;
  const n = Number(v);
  return n >= min && n <= max ? n : 0;
}

/**
 * q: what the browser asked for (strings from the address).
 *   only=outreach                       just Settings and Outreach, for opening one row
 *   only=log                            just the Log (with logFrom, its newest rows), to see how a run went
 *   leadsFrom, leadsCol, leadsWidth     read Leads from this row; before it, only the company column
 *   logFrom, logWidth                   read the Log from this row
 * tabs: the tabs to read. Returns [{ tab, kind, range, ... }], one per range, in order.
 */
export function planData(q, tabs) {
  q = q || {};
  const parts = [];
  const use = (q.only === 'outreach' ? ['Settings', 'Outreach'] : q.only === 'log' ? ['Log'] : tabs || TABS);
  const leadsFrom = int(q.leadsFrom, 3, 5e6), leadsCol = int(q.leadsCol, 1, 200), leadsWidth = int(q.leadsWidth, 1, 200);
  const logFrom = int(q.logFrom, 3, 5e6), logWidth = int(q.logWidth, 1, 200);
  use.forEach((tab) => {
    const t = quoteTab(tab);
    if (tab === 'Leads' && leadsFrom && leadsCol && leadsWidth >= leadsCol) {
      const c = colLetters(leadsCol);
      parts.push({ tab, kind: 'head', range: t + '!1:1' });
      parts.push({ tab, kind: 'col', range: t + '!' + c + '2:' + c + (leadsFrom - 1), col: leadsCol });
      parts.push({ tab, kind: 'tail', range: t + '!A' + leadsFrom + ':' + colLetters(leadsWidth), firstRow: leadsFrom });
    } else if (tab === 'Log' && logFrom && logWidth) {
      parts.push({ tab, kind: 'head', range: t + '!1:1' });
      parts.push({ tab, kind: 'tail', range: t + '!A' + logFrom + ':' + colLetters(logWidth), firstRow: logFrom });
    } else {
      parts.push({ tab, kind: 'all', range: t });
    }
  });
  return parts;
}

export function hasHints(parts) { return parts.some((p) => p.kind !== 'all'); }
