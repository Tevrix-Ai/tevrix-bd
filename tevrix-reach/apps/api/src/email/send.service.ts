import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { selectSendable } from '@tevrix/outreach-core';
import { EmailTransport, makeTransport } from './transports';

interface CandidateMessage {
  id: string;
  subject: string | null;
  body: string;
  isDraft: boolean;
  approvedAt: Date | null;
  sentAt: Date | null;
  conversation: {
    workspaceId: string;
    leadId: string | null;
    campaignId: string | null;
    lead: { email: string | null } | null;
  };
}

@Injectable()
export class SendService {
  private readonly log = new Logger('SendService');
  private readonly transport: EmailTransport;

  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {
    this.transport = makeTransport(this.config.get<string>('SMTP_URL'));
  }

  // The only path that puts email on the wire. Every candidate is re-checked through the core
  // send-gate (approved, unsent, valid, not suppressed) immediately before sending — nothing is
  // trusted from when the draft was approved.
  // Shape of the message rows we load (with the lead reachable via its conversation).
  // Typed explicitly so the send path is readable and checkable independent of generated client types.
  async sendApproved(workspaceId: string, limit = 50) {
    const from = this.config.get<string>('MAIL_FROM') || 'Tevrix Reach <hello@tevrixai.com>';

    const running = await this.prisma.campaign.findMany({
      where: { workspaceId, status: 'RUNNING' },
      select: { id: true },
    });

    // Only RUNNING campaigns send, and a thread that has had any reply never gets another automated email,
    // even if one was approved before the reply arrived.
    const candidates = (await this.prisma.message.findMany({
      where: { isDraft: false, approvedAt: { not: null }, sentAt: null, sendingAt: null, conversation: { workspaceId, replyLabel: null, campaignId: { in: running.map((c) => c.id) } } },
      orderBy: { approvedAt: 'asc' },
      take: limit,
      include: { conversation: { include: { lead: true } } },
    })) as unknown as CandidateMessage[];

    const supp = await this.prisma.suppressionEntry.findMany({ where: { workspaceId }, select: { value: true } });
    const suppression = supp.map((s) => s.value);

    const asGate = candidates.map((m) => ({
      id: m.id,
      to: m.conversation.lead?.email ?? '',
      isDraft: m.isDraft,
      approvedAt: m.approvedAt,
      sentAt: m.sentAt,
    }));
    const { sendable, skipped } = selectSendable(asGate, { suppression });
    const byId = new Map(candidates.map((m) => [m.id, m]));

    let sent = 0;
    const failures: { id: string; error: string }[] = [];

    for (const s of sendable) {
      const msg = byId.get(s.id)!;
      // Claim it first: the scheduler and a manual send can overlap, and only one may mail it.
      const claim = await this.prisma.message.updateMany({
        where: { id: msg.id, sentAt: null, sendingAt: null },
        data: { sendingAt: new Date() },
      });
      if (claim.count !== 1) continue;
      try {
        const result = await this.transport.send({
          from,
          to: s.to || '',
          subject: msg.subject || '(no subject)',
          text: msg.body,
        });
        await this.prisma.message.update({
          where: { id: msg.id },
          data: { sentAt: new Date(), providerMessageId: result.providerMessageId, error: null, failedAt: null },
        });
        if (msg.conversation.leadId && msg.conversation.campaignId) {
          await this.prisma.campaignMembership.updateMany({
            where: { campaignId: msg.conversation.campaignId, leadId: msg.conversation.leadId },
            data: { stage: 'contacted' },
          });
        }
        sent++;
      } catch (e: any) {
        const error = e?.message ? String(e.message) : 'send failed';
        await this.prisma.message.update({ where: { id: msg.id }, data: { failedAt: new Date(), error, sendingAt: null } });
        failures.push({ id: msg.id, error });
        this.log.error(`send failed for ${s.to}: ${error}`);
      }
    }

    // Anything the gate rejected at send time (e.g. suppressed since approval) is held, not sent.
    const held = skipped.map((sk) => ({ id: (sk.message as any).id, reason: sk.reason }));
    return { transport: this.transport.name, sent, failed: failures.length, held, failures };
  }
}
