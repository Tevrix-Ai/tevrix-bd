'use client';
import { useEffect, useState } from 'react';
import { api, InboxRow, Thread, ReplyLabel, LABELS } from '../../lib/api';
import { useWorkspace } from '../providers';

function labelClass(l: ReplyLabel | null) {
  return 'badge badge-' + (l ? l.toLowerCase() : 'none');
}

export default function Inbox() {
  const { workspaceId } = useWorkspace();
  const [rows, setRows] = useState<InboxRow[]>([]);
  const [filter, setFilter] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);

  async function load() {
    if (!workspaceId) return;
    setLoading(true); setErr(null);
    try { setRows(await api.inbox(workspaceId, filter || undefined)); }
    catch (e: any) { setErr(String(e.message || e)); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [workspaceId, filter]);

  async function open(id: string) {
    if (!workspaceId) return;
    setOpenId(id); setThread(null);
    try { setThread(await api.thread(workspaceId, id)); }
    catch (e: any) { setErr(String(e.message || e)); }
  }

  async function relabel(id: string, label: string) {
    if (!workspaceId) return;
    try {
      await api.setLabel(workspaceId, id, label);
      setRows((prev) => prev.map((r) => (r.id === id ? { ...r, replyLabel: label as ReplyLabel } : r)));
      if (thread && thread.id === id) setThread({ ...thread, replyLabel: label as ReplyLabel });
    } catch (e: any) { setErr(String(e.message || e)); }
  }

  return (
    <>
      <div className="row-between">
        <div>
          <div className="title">Inbox</div>
          <div className="sub">Replies classified automatically. Filter by intent, open a thread, re-label as needed.</div>
        </div>
        <button className="btn btn-ghost" onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>

      <div className="filters">
        <button className={'chip' + (filter === '' ? ' on' : '')} onClick={() => setFilter('')}>All</button>
        {LABELS.map((l) => (
          <button key={l} className={'chip' + (filter === l ? ' on' : '')} onClick={() => setFilter(l)}>{l.replace(/_/g, ' ')}</button>
        ))}
      </div>

      {err && <div className="banner-error" style={{ marginTop: 14 }}>{err}</div>}

      <div className="inbox-grid">
        <div className="list">
          {!loading && rows.length === 0 && <div className="empty">No conversations{filter ? ` labelled ${filter}` : ''} yet.</div>}
          {rows.map((r) => (
            <div key={r.id} className={'convo' + (openId === r.id ? ' active' : '')} onClick={() => open(r.id)}>
              <div className="row-between">
                <div className="convo-who">{r.lead?.fullName || r.lead?.email || 'Unknown'}</div>
                <span className={labelClass(r.replyLabel)}>{r.replyLabel ? r.replyLabel.replace(/_/g, ' ') : '—'}</span>
              </div>
              <div className="convo-snip">
                {r.lastMessage ? <><span className="dir">{r.lastMessage.direction === 'INBOUND' ? '↓' : '↑'}</span> {r.lastMessage.snippet}</> : 'No messages'}
              </div>
              {r.lead?.company && <div className="convo-co">{r.lead.company}</div>}
            </div>
          ))}
        </div>

        <div className="thread">
          {!openId && <div className="empty">Select a conversation to read the thread.</div>}
          {openId && !thread && <div className="empty">Loading thread…</div>}
          {thread && (
            <>
              <div className="row-between" style={{ marginBottom: 12 }}>
                <div>
                  <div style={{ fontWeight: 600 }}>{thread.lead?.fullName || thread.lead?.email}</div>
                  <div className="sub">{thread.lead?.email}{thread.lead?.company ? ` · ${thread.lead.company}` : ''}</div>
                </div>
                <select className="ws-select" value={thread.replyLabel ?? ''} onChange={(e) => relabel(thread.id, e.target.value)}>
                  <option value="" disabled>Set label…</option>
                  {LABELS.map((l) => <option key={l} value={l}>{l.replace(/_/g, ' ')}</option>)}
                </select>
              </div>
              <div className="msgs">
                {thread.messages.map((m) => (
                  <div key={m.id} className={'msg ' + (m.direction === 'INBOUND' ? 'in' : 'out')}>
                    <div className="msg-meta">
                      {m.direction === 'INBOUND' ? 'Reply' : m.isDraft ? 'Draft' : m.sentAt ? 'Sent' : 'Approved'}
                      {' · '}{new Date(m.createdAt).toLocaleString()}
                    </div>
                    {m.subject && <div className="msg-subject">{m.subject}</div>}
                    <pre className="msg-body">{m.body}</pre>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
