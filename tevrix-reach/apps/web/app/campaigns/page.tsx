'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, CampaignRow } from '../../lib/api';
import { useWorkspace } from '../providers';

interface StepForm { days: number; subject: string; body: string }
const blank = (days: number): StepForm => ({ days, subject: '', body: '' });

export default function Campaigns() {
  const { workspaceId } = useWorkspace();
  const router = useRouter();
  const [rows, setRows] = useState<CampaignRow[] | null>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [steps, setSteps] = useState<StepForm[]>([blank(0)]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setRows(null);
    if (workspaceId) api.campaigns(workspaceId).then(setRows).catch((e) => setErr(String(e.message || e)));
  }, [workspaceId]);

  const edit = (i: number, patch: Partial<StepForm>) => setSteps((p) => p.map((s, n) => (n === i ? { ...s, ...patch } : s)));

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!workspaceId) return;
    setBusy(true); setErr(null);
    try {
      const c = await api.createCampaign(workspaceId, name.trim(), steps.map((s, i) => ({
        delayHours: i === 0 ? 0 : Math.round(s.days * 24),
        template: { name: `${name.trim()} · email ${i + 1}`, subject: s.subject, body: s.body },
      })));
      router.push(`/campaigns/${c.id}`);
    } catch (e: any) { setErr(String(e.message || e)); setBusy(false); }
  }

  return (
    <>
      <div className="row-between">
        <div>
          <div className="title">Campaigns</div>
          <div className="sub">A first email and any follow-ups. Every email waits for your approval.</div>
        </div>
        {!open && <button className="btn btn-primary" disabled={!workspaceId} onClick={() => setOpen(true)}>New campaign</button>}
      </div>
      {err && <div className="banner-error" style={{ marginTop: 14 }}>{err}</div>}

      {open && (
        <form className="card form" onSubmit={create}>
          <label>Campaign name<input className="auth-input" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <div className="sub">Use {'{{firstName}}'}, {'{{company}}'}, {'{{title}}'}, {'{{country}}'} or {'{{signal}}'} (your notes) and each lead&apos;s details are filled in. An unsubscribe link is added for you.</div>
          {steps.map((s, i) => (
            <fieldset key={i}>
              <legend>{i === 0 ? 'First email' : `Follow-up ${i}`}</legend>
              {i > 0 && <label>Days after the previous email, if there is no reply<input className="auth-input" type="number" required min={1} max={90} value={s.days} onChange={(e) => edit(i, { days: Number(e.target.value) })} /></label>}
              <label>Subject<input className="auth-input" required value={s.subject} onChange={(e) => edit(i, { subject: e.target.value })} /></label>
              <label>Message<textarea className="auth-input" required rows={6} value={s.body} onChange={(e) => edit(i, { body: e.target.value })} /></label>
              {i > 0 && <button type="button" className="btn btn-ghost" onClick={() => setSteps((p) => p.filter((_, n) => n !== i))}>Remove follow-up</button>}
            </fieldset>
          ))}
          <div className="draft-actions">
            <button className="btn btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create campaign'}</button>
            {steps.length < 10 && <button type="button" className="btn" onClick={() => setSteps((p) => [...p, blank(3)])}>Add follow-up</button>}
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}

      <div className="list" style={{ marginTop: 16 }}>
        {(rows?.length === 0 || !workspaceId) && !open && <div className="empty">{workspaceId ? 'No campaigns yet. Create one to start writing emails.' : 'Create a workspace first, using the button on the left.'}</div>}
        {rows?.map((c) => (
          <Link key={c.id} href={`/campaigns/${c.id}`} className="convo row-between">
            <div>
              <div className="convo-who">{c.name}</div>
              <div className="convo-snip">{c._count.memberships} leads · {c.steps.length} {c.steps.length === 1 ? 'email' : 'emails'}</div>
            </div>
            <span className={`badge status-${c.status.toLowerCase()}`}>{c.status}</span>
          </Link>
        ))}
      </div>
    </>
  );
}
