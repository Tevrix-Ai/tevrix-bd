'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, CampaignDetail, CampaignStatus } from '../../../lib/api';
import { useWorkspace } from '../../providers';

const STAGES = [['queued', 'Waiting'], ['contacted', 'Contacted'], ['replied', 'Replied']] as const;

export default function Campaign({ params }: { params: { id: string } }) {
  const { workspaceId } = useWorkspace();
  const [c, setC] = useState<CampaignDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function run(fn: (ws: string) => Promise<string | null>) {
    if (!workspaceId) return;
    setBusy(true); setErr(null); setNote(null);
    try { setNote(await fn(workspaceId)); setC(await api.campaign(workspaceId, params.id)); }
    catch (e: any) { setErr(String(e.message || e)); }
    finally { setBusy(false); }
  }
  useEffect(() => { setC(null); run(async () => null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [workspaceId, params.id]);

  const status = (s: CampaignStatus, msg: string) => run(async (ws) => { await api.setCampaignStatus(ws, params.id, s); return msg; });
  const drafts = () => run(async (ws) => {
    const r = await api.generateDrafts(ws, params.id);
    if (!r.created) return 'No new drafts. Everyone waiting already has one.';
    return `Drafts added to the review queue: ${r.created}.${r.thinDrafts.length ? ` Drafts with a blank where a lead's details are missing: ${r.thinDrafts.length}. Read those closely.` : ''}`;
  });

  return (
    <>
      <Link href="/campaigns" className="sub">← Campaigns</Link>
      {err && <div className="banner-error" style={{ marginTop: 14 }}>{err}</div>}
      {c && (
        <>
          <div className="row-between" style={{ marginTop: 10 }}>
            <div>
              <div className="title">{c.name} <span className={`badge status-${c.status.toLowerCase()}`}>{c.status}</span></div>
              <div className="sub">{c.status === 'RUNNING' ? 'Approved emails are being sent, and follow-ups are drafted when due.' : 'Nothing is sent until this campaign is running.'}</div>
            </div>
            <div className="draft-actions">
              <button className="btn" disabled={busy || !c.stages.queued} onClick={drafts}>Create drafts</button>
              {c.status === 'RUNNING'
                ? <button className="btn btn-danger" disabled={busy} onClick={() => status('PAUSED', 'Paused. Nothing more will be sent.')}>Pause</button>
                : <button className="btn btn-primary" disabled={busy} onClick={() => status('RUNNING', 'Running. Emails go out once you approve them.')}>{c.status === 'PAUSED' ? 'Resume' : 'Start'}</button>}
            </div>
          </div>
          {note && <div className="banner-ok">{note} <Link href="/review" style={{ color: 'var(--accent)' }}>Open review queue</Link></div>}
          <div className="kpis" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
            {STAGES.map(([k, l]) => <div className="card" key={k}><div className="lbl">{l}</div><div className="val">{c.stages[k] ?? 0}</div></div>)}
          </div>
          {Object.keys(c.stages).length === 0 && <div className="empty" style={{ marginTop: 14 }}>No leads in this campaign yet. <Link href="/leads" style={{ color: 'var(--accent)' }}>Choose some from Leads</Link>.</div>}
          <div className="list" style={{ marginTop: 16 }}>
            {c.steps.map((s) => (
              <div className="draft" key={s.id}>
                <div className="draft-meta">{s.order === 0 ? 'First email' : `Follow-up ${s.order}, ${Math.round(s.delayHours / 24)} days after the previous email`}</div>
                <div className="draft-subject">{s.template?.subject}</div>
                <pre className="draft-body">{s.template?.body}</pre>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
