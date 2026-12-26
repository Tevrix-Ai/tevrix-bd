'use client';
import Link from 'next/link';

const kpis = [
  { lbl: 'Messages sent', val: '—' },
  { lbl: 'Contacted', val: '—' },
  { lbl: 'Replies', val: '—' },
  { lbl: 'Reply rate', val: '—' },
];

export default function Dashboard() {
  return (
    <>
      <div className="title">Dashboard</div>
      <div className="sub">Outreach performance across your connected accounts.</div>
      <div className="kpis">
        {kpis.map((k) => (
          <div className="card" key={k.lbl}>
            <div className="lbl">{k.lbl}</div>
            <div className="val">{k.val}</div>
            <div className="delta" style={{ color: 'var(--muted)' }}>awaiting metrics endpoint</div>
          </div>
        ))}
      </div>
      <div className="note">
        The <Link href="/review" style={{ color: 'var(--accent)' }}>Review queue</Link> and{' '}
        <Link href="/inbox" style={{ color: 'var(--accent)' }}>Inbox</Link> are live against the API.
        KPI aggregates get their own endpoint next.
      </div>
    </>
  );
}
