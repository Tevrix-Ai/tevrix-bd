/*
 * What each console action has to read from the Sheet before Web.gs can run it in the Worker.
 *
 * Reading a whole tab costs computing time in proportion to its size, and the free plan allows 10 ms a
 * request. So the two tabs that grow, Outreach and Leads, are read in part: a few columns top to bottom
 * (to find the row, and for checks that look at every row) and the one row the action works on, in full.
 * The small tabs are read whole. The Log is never read: new Log rows are appended.
 *
 * This list is a cost saving, not a safety rule. If an action reads a cell outside what is listed here,
 * src/gas.js throws NotRead, and the Worker reads the whole tabs and runs the action again.
 */
import { NotRead } from './gas.js';
import { quoteTab, colLetters } from './plan.js';

const OUTREACH_ROW = { Outreach: { keys: ['lead_id', 'stage', 'mailbox'], rowArg: 0, idColumn: 'lead_id' } };
const byLead = (extra) => ({ sparse: OUTREACH_ROW, all: ['Settings', 'Do not contact'].concat(extra || []) });

export const NEEDS = {
  uiDecide: byLead(),            // mailbox and stage of every row: the least busy mailbox is picked
  uiUndo: byLead(),
  uiSaveDraft: byLead(),
  uiToLinkedIn: byLead(['LinkedIn']),
  uiReply: byLead(),
  uiSetLabel: byLead(),
  uiSetStage: byLead(),
  uiAddLead: {                   // looks for the same domain or company in Leads, and the same company in Outreach
    sparse: { Leads: { keys: ['lead_id', 'domain', 'company'] }, Outreach: { keys: ['company'] } },
    all: ['Settings', 'Do not contact']
  },
  uiSetLeadStatus: { sparse: { Leads: { keys: ['lead_id'], rowArg: 0, idColumn: 'lead_id' } }, all: ['Settings'] },
  uiDncAdd: { sparse: { Outreach: { keys: ['stage', 'email'] } }, all: ['Settings', 'Do not contact'] },
  uiLinkedIn: { all: ['Settings', 'LinkedIn'] },
  uiWaitlistAdd: { all: ['Settings', 'Waitlist'] },
  uiWaitlistUpdate: { all: ['Settings', 'Waitlist'] },
  uiPlaybookDecide: { all: ['Settings', 'Playbook'] },
  uiPlaybookAdd: { all: ['Settings', 'Playbook'] },
  uiSetSetting: { all: ['Settings'] }
};
export const APPEND_ONLY = ['Log'];

const norm = (h) => String(h === null || h === undefined ? '' : h).trim();
const first = (values) => (values && values[0]) || [];

/**
 * Reads what `fn` needs. `read(ranges, byColumn)` returns the values of each range, in order.
 * `headers` is what this Worker instance last saw in each tab's row 1 (or the schema): a guess at where the
 * columns are, checked against the real header row in the same read. `hint` may name the row
 * ({ Outreach: 57 }), which saves a second read; it is checked too.
 * Returns { tabs } for makeContext. mode 'full' reads every listed tab whole.
 */
export async function readFor(fn, args, opts) {
  const need = NEEDS[fn], read = opts.read, headers = opts.headers, hint = opts.hint || {};
  const sparseTabs = opts.mode === 'full' ? [] : Object.keys(need.sparse || {});
  const wholeTabs = (need.all || []).concat(opts.mode === 'full' ? Object.keys(need.sparse || {}) : []);

  // ---- first read: whole tabs, and for each partly read tab its header, its columns and the hinted row
  const ranges = [], slots = [], colRanges = [], colSlots = [];
  const ask = (range, slot) => { ranges.push(range); slots.push(slot); };
  wholeTabs.forEach((tab) => ask(quoteTab(tab), { tab, kind: 'all' }));
  const plans = {};
  sparseTabs.forEach((tab) => {
    const spec = need.sparse[tab], guess = (headers[tab] || []).map(norm);
    const keys = spec.keys.map((name) => guess.indexOf(name));
    if (keys.indexOf(-1) !== -1) { ask(quoteTab(tab), { tab, kind: 'all' }); return; } // no idea where the columns are
    const plan = plans[tab] = { spec, keys, guess, row: 0 };
    ask(quoteTab(tab) + '!1:1', { tab, kind: 'head' });
    keys.forEach((c, k) => { colRanges.push(quoteTab(tab) + '!' + colLetters(c + 1) + '2:' + colLetters(c + 1)); colSlots.push({ tab, k }); });
    const row = Number(hint[tab]);
    if (spec.idColumn && Number.isInteger(row) && row >= 2 && row < 5e6) { plan.row = row; ask(quoteTab(tab) + '!' + row + ':' + row, { tab, kind: 'row' }); }
  });
  // Two requests side by side: rows as rows, and the single columns as columns.
  const both = await Promise.all([read(ranges, false), read(colRanges, true)]);
  const got = both[0], gotCols = both[1];
  const tabs = {}, parts = {};
  colSlots.forEach((slot, i) => { (parts[slot.tab] || (parts[slot.tab] = { cols: [] })).cols[slot.k] = first(gotCols[i]); });
  slots.forEach((slot, i) => {
    if (slot.kind === 'all') { tabs[slot.tab] = { header: first(got[i]), rows: got[i].slice(1), firstRow: 2 }; headers[slot.tab] = first(got[i]); return; }
    const p = parts[slot.tab] || (parts[slot.tab] = { cols: [] });
    if (slot.kind === 'head') p.head = first(got[i]);
    else p.row = first(got[i]);
  });

  // ---- check the guesses, and find the row
  const again = [], againSlots = [];
  Object.keys(plans).forEach((tab) => {
    const plan = plans[tab], p = parts[tab], head = p.head.map(norm);
    headers[tab] = p.head;
    const moved = plan.spec.keys.some((name, k) => head[plan.keys[k]] !== name);
    if (moved) { again.push(quoteTab(tab)); againSlots.push({ tab, kind: 'all' }); delete plans[tab]; return; } // the columns were elsewhere
    plan.full = {};
    if (!plan.spec.idColumn) return;
    const id = String(args[plan.spec.rowArg]), idCol = p.cols[plan.spec.keys.indexOf(plan.spec.idColumn)];
    let at = -1;
    for (let i = 0; i < idCol.length; i++) { if (String(idCol[i]) === id) { at = i; break; } }
    if (at === -1) return; // Web.gs will say the lead is not there
    const row = at + 2;
    if (plan.row === row) plan.full[row] = p.row;
    else { plan.want = row; again.push(quoteTab(tab) + '!' + row + ':' + row); againSlots.push({ tab, kind: 'row' }); }
  });
  if (again.length) {
    const more = await read(again, false);
    againSlots.forEach((slot, i) => {
      if (slot.kind === 'all') { tabs[slot.tab] = { header: first(more[i]), rows: more[i].slice(1), firstRow: 2 }; headers[slot.tab] = first(more[i]); }
      else plans[slot.tab].full[plans[slot.tab].want] = first(more[i]);
    });
  }
  Object.keys(plans).forEach((tab) => {
    const plan = plans[tab];
    tabs[tab] = { header: parts[tab].head, sparse: { keys: plan.keys, cols: parts[tab].cols, full: plan.full } };
  });
  return { tabs, reads: again.length ? 2 : 1, partial: Object.keys(plans) };
}

export { NotRead };
