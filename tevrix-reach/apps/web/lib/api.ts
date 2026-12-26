// Browser API client for the Tevrix Reach API. No auth yet (Phase 4) — every call takes a workspaceId.
export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

const TOKEN_KEY = 'tevrix.token';
export function getToken(): string | null { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } }
export function setToken(t: string | null) {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const res = await fetch(API_BASE + path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  });
  if (res.status === 401) {
    setToken(null);
    if (typeof window !== 'undefined' && window.location.pathname !== '/login') window.location.href = '/login';
    throw new Error('401 unauthorized');
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`${res.status} ${res.statusText}${detail ? ` — ${detail}` : ''}`);
  }
  const ct = res.headers.get('content-type') || '';
  return (ct.includes('application/json') ? res.json() : res.text()) as Promise<T>;
}

export interface AuthResult { token: string; user: { id: string; email: string } }

export interface Workspace { id: string; name: string }
export interface LeadLite { id: string; fullName: string | null; email: string | null; company: string | null }
export interface Draft {
  id: string; subject: string | null; body: string; stepOrder: number | null;
  campaignId: string | null; lead: LeadLite | null;
}
export type ReplyLabel = 'INTERESTED' | 'NOT_NOW' | 'WRONG_PERSON' | 'UNSUBSCRIBE' | 'OUT_OF_OFFICE' | 'OTHER';
export interface InboxRow {
  id: string; platform: string; replyLabel: ReplyLabel | null; assignedTo: string | null;
  campaignId: string | null; updatedAt: string; lead: LeadLite | null;
  lastMessage: { direction: 'OUTBOUND' | 'INBOUND'; snippet: string; at: string } | null;
}
export interface ThreadMessage {
  id: string; direction: 'OUTBOUND' | 'INBOUND'; subject: string | null; body: string;
  isDraft: boolean; sentAt: string | null; createdAt: string;
}
export interface Thread {
  id: string; platform: string; replyLabel: ReplyLabel | null; assignedTo: string | null;
  lead: LeadLite | null; messages: ThreadMessage[];
}

export const api = {
  register: (email: string, password: string, name?: string) =>
    req<AuthResult>('/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name }) }),
  login: (email: string, password: string) =>
    req<AuthResult>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  me: () => req<{ id: string; email: string; name: string | null }>('/auth/me'),
  listWorkspaces: () => req<Workspace[]>('/workspaces'),
  createWorkspace: (name: string) => req<Workspace>('/workspaces', { method: 'POST', body: JSON.stringify({ name }) }),
  reviewQueue: (ws: string) => req<Draft[]>(`/workspaces/${ws}/review-queue`),
  approve: (ws: string, id: string) => req(`/workspaces/${ws}/messages/${id}/approve`, { method: 'POST' }),
  reject: (ws: string, id: string) => req(`/workspaces/${ws}/messages/${id}/reject`, { method: 'POST' }),
  inbox: (ws: string, label?: string) =>
    req<InboxRow[]>(`/workspaces/${ws}/inbox${label ? `?label=${encodeURIComponent(label)}` : ''}`),
  thread: (ws: string, id: string) => req<Thread>(`/workspaces/${ws}/conversations/${id}`),
  setLabel: (ws: string, id: string, label: string) =>
    req(`/workspaces/${ws}/conversations/${id}/label`, { method: 'POST', body: JSON.stringify({ label }) }),
  leads: (ws: string, search?: string) =>
    req<Lead[]>(`/workspaces/${ws}/leads${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  importLeads: (ws: string, leads: LeadRow[]) =>
    req<ImportResult>(`/workspaces/${ws}/leads/import`, { method: 'POST', body: JSON.stringify({ leads }) }),
  campaigns: (ws: string) => req<CampaignRow[]>(`/workspaces/${ws}/campaigns`),
  campaign: (ws: string, id: string) => req<CampaignDetail>(`/workspaces/${ws}/campaigns/${id}`),
  createCampaign: (ws: string, name: string, steps: NewStep[]) =>
    req<{ id: string }>(`/workspaces/${ws}/campaigns`, { method: 'POST', body: JSON.stringify({ name, steps }) }),
  setCampaignStatus: (ws: string, id: string, status: CampaignStatus) =>
    req(`/workspaces/${ws}/campaigns/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  addLeads: (ws: string, id: string, leadIds: string[]) =>
    req<{ added: number; skipped: number }>(`/workspaces/${ws}/campaigns/${id}/leads`, { method: 'POST', body: JSON.stringify({ leadIds }) }),
  generateDrafts: (ws: string, id: string) =>
    req<{ created: number; skipped: number; thinDrafts: string[] }>(`/workspaces/${ws}/campaigns/${id}/generate-drafts`, { method: 'POST' }),
  sendApproved: (ws: string) => req<SendResult>(`/workspaces/${ws}/send-approved`, { method: 'POST' }),
  metrics: (ws: string) => req<Metrics>(`/workspaces/${ws}/metrics`),
};

export interface Lead extends LeadLite {
  title: string | null; country: string | null; signal: string | null; emailStatus: string | null; createdAt: string;
}
export type LeadRow = Partial<Record<'email' | 'fullName' | 'title' | 'company' | 'domain' | 'country' | 'companySize' | 'signal', string>>;
export interface ImportResult { created: number; duplicates: number; invalid: number; suppressed: number }
export type CampaignStatus = 'DRAFT' | 'RUNNING' | 'PAUSED' | 'COMPLETED';
export interface CampaignRow { id: string; name: string; status: CampaignStatus; steps: { id: string }[]; _count: { memberships: number } }
export interface CampaignDetail {
  id: string; name: string; status: CampaignStatus; stages: Record<string, number>;
  steps: { id: string; order: number; delayHours: number; template: { subject: string | null; body: string } | null }[];
}
export interface NewStep { delayHours: number; template: { name: string; subject: string; body: string } }
export interface SendResult { transport: string; sent: number; failed: number; held: { id: string; reason: string }[] }

export interface Metrics {
  leads: number; draftsPending: number; sent: number; contacted: number;
  replied: number; suppressed: number; replyRate: number; byLabel: Record<string, number>;
}

export const LABELS: ReplyLabel[] = ['INTERESTED', 'NOT_NOW', 'WRONG_PERSON', 'UNSUBSCRIBE', 'OUT_OF_OFFICE', 'OTHER'];
