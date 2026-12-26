'use client';
import { useEffect, useState } from 'react';
import { api, Draft } from '../../lib/api';
import { useWorkspace } from '../providers';

export default function ReviewQueue() {
  const { workspaceId } = useWorkspace();
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    if (!workspaceId) return;
    setLoading(true); setErr(null);
    try { setDrafts(await api.reviewQueue(workspaceId)); }
    catch (e: any) { setErr(String(e.message || e)); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [workspaceId]);

  async function act(id: string, kind: 'approve' | 'reject') {
    if (!workspaceId) return;
    setBusy(id); setErr(null);
    try {
      await (kind === 'approve' ? api.approve(workspaceId, id) : api.reject(workspaceId, id));
      setDrafts((prev) => prev.filter((d) => d.id !== id));
    } catch (e: any) { setErr(String(e.message || e)); }
    finally { setBusy(null); }
  }

  async function sendNow() {
    if (!workspaceId || !confirm('Send every approved email in running campaigns now?')) return;
    setErr(null); setNote(null);
    try {
      const r = await api.sendApproved(workspaceId);
      setNote(r.sent + r.failed === 0
        ? 'Nothing to send. Approve a draft first, and check its campaign is running.'
        : r.transport === 'dev'
        ? `Test mode: ${r.sent} marked as sent, but no email left. Set SMTP_URL on the API to send for real.`
        : `${r.sent} sent${r.failed ? `, ${r.failed} failed` : ''}.`);
    } catch (e: any) { setErr(String(e.message || e)); }
  }

  return (
    <>
      <div className="row-between">
        <div>
          <div className="title">Review queue</div>
          <div className="sub">Approve a draft to make it eligible for sending. Only approved emails in running campaigns go out.</div>
        </div>
        <div className="draft-actions">
          <button className="btn btn-ghost" onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
          <button className="btn" onClick={sendNow}>Send approved now</button>
        </div>
      </div>
      {note && <div className="banner-ok">{note}</div>}
      {err && <div className="banner-error" style={{ marginTop: 14 }}>{err}</div>}
      {!loading && drafts.length === 0 && <div className="empty">No drafts waiting. Generate drafts on a campaign to fill the queue.</div>}
      <div className="list" style={{ marginTop: 16 }}>
        {drafts.map((d) => (
          <div className="draft" key={d.id}>
            <div className="draft-head">
              <div>
                <div className="draft-to">{d.lead?.fullName || d.lead?.email || 'Unknown recipient'}</div>
                <div className="draft-meta">
                  {d.lead?.email}{d.lead?.company ? ` · ${d.lead.company}` : ''}
                  {d.stepOrder != null ? ` · step ${d.stepOrder + 1}` : ''}
                </div>
              </div>
              <div className="draft-actions">
                <button className="btn btn-primary" disabled={busy === d.id} onClick={() => act(d.id, 'approve')}>Approve</button>
                <button className="btn btn-danger" disabled={busy === d.id} onClick={() => act(d.id, 'reject')}>Reject</button>
              </div>
            </div>
            {d.subject && <div className="draft-subject">{d.subject}</div>}
            <pre className="draft-body">{d.body}</pre>
          </div>
        ))}
      </div>
    </>
  );
}
