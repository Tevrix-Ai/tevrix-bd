const nav = [
  { group: 'Workspace', items: ['Dashboard', 'Search', 'Messages'] },
  { group: 'Sales', items: ['Pipeline', 'Leads', 'Campaigns', 'Templates'] },
  { group: 'AI', items: ['Agents', 'Connected accounts'] },
];

const kpis = [
  { lbl: 'Messages sent', val: '1,284', delta: '+12.4%' },
  { lbl: 'Contacted', val: '946', delta: '+8.1%' },
  { lbl: 'Replies', val: '213', delta: '+23.0%' },
  { lbl: 'Reply rate', val: '22.5%', delta: '+3.2 pts' },
];

export default function Dashboard() {
  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <div className="logo">T</div>
          <div style={{ fontSize: 14, fontWeight: 650 }}>
            Tevrix <span style={{ color: 'var(--muted2)', fontWeight: 550 }}>Reach</span>
          </div>
        </div>
        {nav.map((g) => (
          <div key={g.group}>
            <div className="grp">{g.group}</div>
            {g.items.map((it) => (
              <div key={it} className={'nav' + (it === 'Dashboard' ? ' active' : '')}>
                {it}
              </div>
            ))}
          </div>
        ))}
      </aside>
      <main className="main">
        <div className="title">Dashboard</div>
        <div className="sub">Outreach performance across your connected accounts.</div>
        <div className="kpis">
          {kpis.map((k) => (
            <div className="card" key={k.lbl}>
              <div className="lbl">{k.lbl}</div>
              <div className="val">{k.val}</div>
              <div className="delta">{k.delta} vs prev 30d</div>
            </div>
          ))}
        </div>
        <div className="note">
          Phase 0 shell. The full Dashboard and Search/Leads screens are in the approved Design
          mockups — port those components here next. API runs at{' '}
          <code>{process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'}</code>.
        </div>
      </main>
    </div>
  );
}
