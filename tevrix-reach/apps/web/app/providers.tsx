'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState } from 'react';
import { api, getToken, setToken, Workspace } from '../lib/api';

interface WsCtx {
  workspaceId: string | null;
  workspaces: Workspace[];
  setWorkspaceId: (id: string) => void;
  error: string | null;
}
const Ctx = createContext<WsCtx>({ workspaceId: null, workspaces: [], setWorkspaceId: () => {}, error: null });
export const useWorkspace = () => useContext(Ctx);

const NAV = [
  { group: 'Workspace', items: [{ href: '/', label: 'Dashboard' }] },
  { group: 'Outreach', items: [{ href: '/leads', label: 'Leads' }, { href: '/campaigns', label: 'Campaigns' }, { href: '/review', label: 'Review queue' }, { href: '/inbox', label: 'Inbox' }] },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceIdState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const setWorkspaceId = (id: string) => {
    setWorkspaceIdState(id);
    try { localStorage.setItem('tevrix.ws', id); } catch { /* ignore */ }
  };

  useEffect(() => {
    if (pathname === '/login') return;
    if (!getToken()) { router.replace('/login'); return; }
    setAuthed(true);
    api.listWorkspaces()
      .then((ws) => {
        setWorkspaces(ws);
        const saved = (() => { try { return localStorage.getItem('tevrix.ws'); } catch { return null; } })();
        const pick = ws.find((w) => w.id === saved) ?? ws[0];
        if (pick) setWorkspaceId(pick.id);
      })
      .catch((e) => setError(String(e.message || e)));
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [pathname]);

  function logout() {
    setToken(null);
    router.replace('/login');
  }

  async function createWorkspace() {
    const name = prompt('New workspace name');
    if (!name) return;
    try {
      const ws = await api.createWorkspace(name);
      setWorkspaces((prev) => [ws, ...prev]);
      setWorkspaceId(ws.id);
    } catch (e: any) { setError(String(e.message || e)); }
  }

  if (pathname === '/login') return <>{children}</>;
  if (authed === null) return null;

  return (
    <Ctx.Provider value={{ workspaceId, workspaces, setWorkspaceId, error }}>
      <div className="app">
        <aside className="side">
          <div className="brand">
            <div className="logo">T</div>
            <div style={{ fontSize: 14, fontWeight: 650 }}>
              Tevrix <span style={{ color: 'var(--muted2)', fontWeight: 550 }}>Reach</span>
            </div>
          </div>
          {NAV.map((g) => (
            <div key={g.group}>
              <div className="grp">{g.group}</div>
              {g.items.map((it) => {
                const active = it.href === '/' ? pathname === '/' : pathname.startsWith(it.href);
                return (
                  <Link key={it.href} href={it.href} className={'nav' + (active ? ' active' : '')}>
                    {it.label}
                  </Link>
                );
              })}
            </div>
          ))}
          <div className="grp">Current workspace</div>
          <select
            className="ws-select"
            value={workspaceId ?? ''}
            onChange={(e) => setWorkspaceId(e.target.value)}
          >
            {workspaces.length === 0 && <option value="">No workspaces</option>}
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          <button className="btn btn-ghost" style={{ marginTop: 8, width: '100%' }} onClick={createWorkspace}>
            + New workspace
          </button>
          <button className="btn btn-ghost" style={{ marginTop: 'auto', width: '100%' }} onClick={logout}>
            Sign out
          </button>
        </aside>
        <main className="main">
          {error && <div className="banner-error">API error: {error}. Is the API running at {process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'}?</div>}
          {children}
        </main>
      </div>
    </Ctx.Provider>
  );
}
