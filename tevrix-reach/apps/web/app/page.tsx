'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, Metrics, LABELS } from '../lib/api';
import { useWorkspace } from './providers';

export default function Dashboard() {
  const { workspaceId } = useWorkspace();
  const [m, setM] = useState<Metrics | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!workspaceId) return;
    setLoading(true); setErr(null);
    api.metrics(workspaceId)
      .then(setM)
      .catch((e) => setErr(String(e.message || e)))
      .finally(() => setLoading(false));
  }, [workspaceId]);

  const kpis = [
    { lbl: 'Messages sent', val: m ? m.sent.toLocaleString() : '—' },
    { lbl: 'Contacted', val: m ? m.contacted.toLocaleString() : '—' },
    { lbl: 'Replies', val: m ? m.replied.toLocaleString() : '—' },
    { lbl: 'Reply rate', val: m ? `${m.replyRate}%` : '—' },
  ];

  return (
    <>
      <div className="title">Dashboard</div>
      <div className="sub">Outreach performance for this workspace.{loading ? ' Loading…' : ''}</div>
      {err && <div className="banner-error" style={{ marginTop: 14 }}>{err}</div>}

      <div className="kpis">
        {kpis.map((k) => (
          <div className="card" key={k.lbl}>
            <div className="lbl">{k.lbl}</div>
            <div className="val">{k.val}</div>
          </div>
        ))}
      </div>

      <div className="kpis" style={{ gridTemplateColumns: 'repeat(3,1fr)', marginTop: 14 }}>
        <Link href="/review" className="card" style={{ cursor: 'pointer' }}>
          <div className="lbl">Drafts awaiting review</div>
          <div className="val">{m ? m.draftsPending.toLocaleString() : '—'}</div>
          <div className="delta" style={{ color: 'var(--accent)' }}>Open review queue →</div>
        </Link>
        <div className="card">
          <div className="lbl">Leads</div>
          <div className="val">{m ? m.leads.toLocaleString() : '—'}</div>
        </div>
        <div className="card">
          <div className="lbl">Suppressed</div>
          <div className="val">{m ? m.suppressed.toLocaleString() : '—'}</div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <div className="lbl" style={{ marginBottom: 10 }}>Replies by intent</div>
        <div className="filters" style={{ marginTop: 0 }}>
          {LABELS.map((l) => (
            <Link key={l} href={`/inbox`} className="chip">
              {l.replace(/_/g, ' ')} <strong style={{ marginLeft: 6 }}>{m ? (m.byLabel[l] ?? 0) : '—'}</strong>
            </Link>
          ))}
        </div>
      </div>
    </>
  );
}
