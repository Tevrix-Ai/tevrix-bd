'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, setToken } from '../../lib/api';

export default function Login() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null); setBusy(true);
    try {
      const res = mode === 'login'
        ? await api.login(email, password)
        : await api.register(email, password, name || undefined);
      setToken(res.token);
      router.push('/');
    } catch (e: any) {
      setErr(String(e.message || e));
    } finally { setBusy(false); }
  }

  return (
    <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit}>
        <div className="brand" style={{ padding: '0 0 16px' }}>
          <div className="logo">T</div>
          <div style={{ fontSize: 15, fontWeight: 650 }}>Tevrix <span style={{ color: 'var(--muted2)', fontWeight: 550 }}>Reach</span></div>
        </div>
        <div className="title" style={{ fontSize: 16 }}>{mode === 'login' ? 'Sign in' : 'Create account'}</div>
        {mode === 'register' && (
          <input className="auth-input" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
        )}
        <input className="auth-input" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input className="auth-input" type="password" placeholder="Password (min 8 chars)" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
        {err && <div className="banner-error">{err}</div>}
        <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
        <button type="button" className="btn btn-ghost" style={{ width: '100%' }} onClick={() => { setErr(null); setMode(mode === 'login' ? 'register' : 'login'); }}>
          {mode === 'login' ? 'Need an account? Register' : 'Have an account? Sign in'}
        </button>
      </form>
    </div>
  );
}
