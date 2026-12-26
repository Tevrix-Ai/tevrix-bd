'use client';
import { useEffect, useRef, useState } from 'react';
import { api, CampaignRow, ImportResult, Lead } from '../../lib/api';
import { csvToLeads } from '../../lib/csv';
import { useWorkspace } from '../providers';

const BATCH = 200; // keeps each request well under the API's body limit

export default function Leads() {
  const { workspaceId } = useWorkspace();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignRow[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  async function load() {
    if (!workspaceId) return;
    try { setLeads(await api.leads(workspaceId, search.trim() || undefined)); }
    catch (e: any) { setErr(String(e.message || e)); }
  }
  useEffect(() => {
    setPicked(new Set());
    const t = setTimeout(load, search ? 250 : 0);
    return () => clearTimeout(t);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [workspaceId, search]);
  useEffect(() => {
    setTarget('');
    if (workspaceId) api.campaigns(workspaceId).then(setCampaigns).catch((e) => setErr(String(e.message || e)));
  }, [workspaceId]);

  async function importFile(f: File) {
    if (!workspaceId) return;
    setErr(null); setNote(null);
    const { leads: rows, error } = csvToLeads(await f.text());
    if (error) { setErr(error); return; }
    const total: ImportResult = { created: 0, duplicates: 0, invalid: 0, suppressed: 0 };
    try {
      for (let i = 0; i < rows.length; i += BATCH) {
        setBusy(`Importing ${Math.min(i + BATCH, rows.length)} of ${rows.length}…`);
        const r = await api.importLeads(workspaceId, rows.slice(i, i + BATCH));
        (Object.keys(total) as (keyof ImportResult)[]).forEach((k) => { total[k] += r[k]; });
      }
      setNote(`${total.created} added. Skipped: ${total.duplicates} already here, ${total.invalid} without a valid email, ${total.suppressed} on the do-not-contact list.`);
    } catch (e: any) { setErr(`Stopped after adding ${total.created}: ${e.message || e}`); }
    finally { setBusy(null); load(); }
  }

  async function addToCampaign() {
    if (!workspaceId || !target) return;
    setErr(null); setNote(null); setBusy('Adding…');
    try {
      const r = await api.addLeads(workspaceId, target, Array.from(picked));
      setNote(`${r.added} added to the campaign${r.skipped ? `, ${r.skipped} skipped (already in it, or cannot be emailed)` : ''}.`);
      setPicked(new Set());
    } catch (e: any) { setErr(String(e.message || e)); }
    finally { setBusy(null); }
  }

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const all = leads.length > 0 && leads.every((l) => picked.has(l.id));

  return (
    <>
      <div className="row-between">
        <div>
          <div className="title">Leads</div>
          <div className="sub">Import a CSV with an email column. Name, company, title, country and notes are picked up too.</div>
        </div>
        <button className="btn btn-primary" disabled={!workspaceId || !!busy} onClick={() => file.current?.click()}>{busy ?? 'Import CSV'}</button>
        <input ref={file} type="file" accept=".csv,text/csv" hidden aria-label="CSV file"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importFile(f); }} />
      </div>
      {err && <div className="banner-error" style={{ marginTop: 14 }}>{err}</div>}
      {note && <div className="banner-ok">{note}</div>}

      <div className="toolbar">
        <input className="auth-input" type="search" aria-label="Search leads" placeholder="Search name, company or email" value={search} onChange={(e) => setSearch(e.target.value)} />
        {picked.size > 0 && (
          <div className="draft-actions">
            <select className="ws-select" aria-label="Campaign" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">{campaigns.length ? 'Choose a campaign' : 'No campaigns yet'}</option>
              {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button className="btn btn-primary" style={{ whiteSpace: 'nowrap' }} disabled={!target || !!busy} onClick={addToCampaign}>Add {picked.size}</button>
          </div>
        )}
      </div>

      {leads.length === 0 ? <div className="empty">{!workspaceId ? 'Create a workspace first, using the button on the left.' : search ? 'No leads match that search.' : 'No leads yet. Import a CSV to start.'}</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr>
              <th><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setPicked(all ? new Set() : new Set(leads.map((l) => l.id)))} /></th>
              <th>Name</th><th>Company</th><th>Email</th><th>Notes</th>
            </tr></thead>
            <tbody>
              {leads.map((l) => (
                <tr key={l.id}>
                  <td><input type="checkbox" aria-label={`Select ${l.fullName || l.email}`} checked={picked.has(l.id)} onChange={() => toggle(l.id)} /></td>
                  <td><strong>{l.fullName || '—'}</strong>{l.title && <div className="convo-co">{l.title}</div>}</td>
                  <td>{l.company || '—'}</td>
                  <td>{l.email}{l.emailStatus === 'bounced' && <span className="badge badge-unsubscribe" style={{ marginLeft: 8 }}>Bounced</span>}</td>
                  <td className="cell-note">{l.signal}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {leads.length === 500 && <div className="sub" style={{ marginTop: 10 }}>Showing the newest 500. Search to find older leads.</div>}
    </>
  );
}
