// Browser API client for the Tevrix Reach API. No auth yet (Phase 4) — every call takes a workspaceId.
export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API_BASE + path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    cache: 'no-store',
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`${res.status} ${res.statusText}${detail ? ` — ${detail}` : ''}`);
  }
  const ct = res.headers.get('content-type') || '';
  return (ct.includes('application/json') ? res.json() : res.text()) as Promise<T>;
}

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
};

export const LABELS: ReplyLabel[] = ['INTERESTED', 'NOT_NOW', 'WRONG_PERSON', 'UNSUBSCRIBE', 'OUT_OF_OFFICE', 'OTHER'];
