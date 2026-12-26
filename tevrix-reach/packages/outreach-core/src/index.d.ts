export interface LeadInput {
  email?: string | null;
  fullName?: string | null;
  title?: string | null;
  company?: string | null;
  domain?: string | null;
  country?: string | null;
  companySize?: string | null;
  source?: string | null;
  signal?: string | null;
  score?: number | null;
  [k: string]: unknown;
}

export interface DedupeResult<T = LeadInput> {
  unique: T[];
  duplicates: T[];
  invalid: T[];
}

export interface SendableMessage {
  to?: string | null;
  isDraft?: boolean;
  approvedAt?: Date | string | null;
  sentAt?: Date | string | null;
  [k: string]: unknown;
}

export interface SendContext {
  suppression?: string[];
  now?: Date;
}

export interface SendDecision {
  ok: boolean;
  reason?: string;
}

export type ReplyLabel =
  | 'UNSUBSCRIBE' | 'OUT_OF_OFFICE' | 'WRONG_PERSON' | 'NOT_NOW' | 'INTERESTED' | 'OTHER';

export function normalizeEmail(email: unknown): string;
export function domainOf(email: unknown): string;
export function isValidEmail(email: unknown): boolean;
export function isSuppressed(email: unknown, entries: string[]): boolean;
export function dedupeLeads<T extends LeadInput>(incoming: T[], existingEmails: string[]): DedupeResult<T>;
export function renderTemplate(
  tpl: string,
  vars: Record<string, unknown>,
  opts?: { fallback?: Record<string, unknown> },
): { text: string; missing: string[] };
export function canSend(msg: SendableMessage, ctx?: SendContext): SendDecision;
export function selectSendable<T extends SendableMessage>(
  messages: T[],
  ctx?: SendContext,
): { sendable: T[]; skipped: { message: T; reason: string }[] };
export function unsubscribeToken(workspaceId: string, email: string, secret: string): string;
export function verifyUnsubscribe(token: string, secret: string): { workspaceId: string; email: string } | null;
export function unsubscribeUrl(baseUrl: string, workspaceId: string, email: string, secret: string): string;
export function withUnsubscribeFooter(body: string, url: string): string;
export function classifyReply(text: string): ReplyLabel;

export interface FollowupStep { order?: number; delayHours?: number; platform?: string; }
export interface FollowupInput {
  steps: FollowupStep[];
  sentCount: number;
  lastSentAt?: Date | string | null;
  now?: Date;
  replied?: boolean;
  hasOpenDraft?: boolean;
}
export interface FollowupPlan { due: boolean; reason?: string; stepIndex?: number; dueAt?: Date; }
export function planFollowup(input: FollowupInput): FollowupPlan;
export function verifyWebhookSignature(rawBody: Buffer | string, header: string, secret: string): boolean;
export function stripQuotedReply(text: string): string;
