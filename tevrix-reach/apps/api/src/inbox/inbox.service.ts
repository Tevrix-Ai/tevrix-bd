import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail, stripQuotedReply, classifyReply } from '@tevrix/outreach-core';

const LABELS = ['INTERESTED', 'NOT_NOW', 'WRONG_PERSON', 'UNSUBSCRIBE', 'OUT_OF_OFFICE', 'OTHER'];

export interface InboundInput {
  workspaceId: string;
  from: string;
  to?: string;
  subject?: string;
  text: string;
  inReplyTo?: string; // provider message id of the outbound we sent, if the provider threads it
}

@Injectable()
export class InboxService {
  constructor(private readonly prisma: PrismaService) {}

  // Take one inbound reply: attach it to the right conversation, classify it, stop the sequence, and
  // honor an unsubscribe. Matching prefers In-Reply-To threading, then the lead's latest email thread.
  async ingest(input: InboundInput) {
    const email = normalizeEmail(input.from);
    if (!email) throw new BadRequestException('missing sender');

    let lead = await this.prisma.lead.findFirst({ where: { workspaceId: input.workspaceId, email } });
    if (!lead) {
      lead = await this.prisma.lead.create({
        data: { workspaceId: input.workspaceId, email, emailStatus: 'unknown', source: 'inbound' },
      });
    }

    let conversation = null as any;
    if (input.inReplyTo) {
      const outbound = await this.prisma.message.findFirst({
        where: { providerMessageId: input.inReplyTo, conversation: { workspaceId: input.workspaceId } },
        include: { conversation: true },
      });
      conversation = outbound?.conversation ?? null;
    }
    if (!conversation) {
      conversation = await this.prisma.conversation.findFirst({
        where: { workspaceId: input.workspaceId, leadId: lead.id, platform: 'EMAIL' },
        orderBy: { updatedAt: 'desc' },
      });
    }
    if (!conversation) {
      conversation = await this.prisma.conversation.create({
        data: { workspaceId: input.workspaceId, leadId: lead.id, platform: 'EMAIL' },
      });
    }

    const clean = stripQuotedReply(input.text);
    const label = classifyReply(clean);

    await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'INBOUND',
        subject: input.subject ?? undefined,
        body: input.text,
        isDraft: false,
      },
    });

    await this.prisma.conversation.update({ where: { id: conversation.id }, data: { replyLabel: label as any } });

    // A reply ends the sequence: stop this campaign's membership (or all of the lead's if untracked).
    if (conversation.campaignId) {
      await this.prisma.campaignMembership.updateMany({
        where: { campaignId: conversation.campaignId, leadId: lead.id, stage: { notIn: ['done'] } },
        data: { stage: 'replied' },
      });
    } else {
      await this.prisma.campaignMembership.updateMany({
        where: { leadId: lead.id, stage: { notIn: ['done'] } },
        data: { stage: 'replied' },
      });
    }

    if (label === 'UNSUBSCRIBE') {
      await this.prisma.suppressionEntry.upsert({
        where: { workspaceId_value: { workspaceId: input.workspaceId, value: email } },
        update: { reason: 'unsubscribe' },
        create: { workspaceId: input.workspaceId, value: email, reason: 'unsubscribe' },
      });
    }

    return { conversationId: conversation.id, leadId: lead.id, label };
  }

  // Unified inbox: one row per conversation, newest activity first, with a clean last-message snippet.
  async list(workspaceId: string, opts: { label?: string } = {}) {
    const where: any = { workspaceId };
    if (opts.label) {
      if (!LABELS.includes(opts.label)) throw new BadRequestException('unknown label');
      where.replyLabel = opts.label;
    }
    const convos = await this.prisma.conversation.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: 200,
      include: {
        lead: true,
        messages: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    return convos.map((c) => {
      const last = c.messages[0];
      return {
        id: c.id,
        platform: c.platform,
        replyLabel: c.replyLabel,
        assignedTo: c.assignedTo,
        campaignId: c.campaignId,
        updatedAt: c.updatedAt,
        lead: c.lead ? { id: c.lead.id, fullName: c.lead.fullName, email: c.lead.email, company: c.lead.company } : null,
        lastMessage: last
          ? { direction: last.direction, snippet: stripQuotedReply(last.body).slice(0, 280), at: last.createdAt }
          : null,
      };
    });
  }

  async thread(workspaceId: string, conversationId: string) {
    const convo = await this.prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      include: { lead: true, messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!convo) throw new NotFoundException('conversation not found');
    return convo;
  }

  private async own(workspaceId: string, conversationId: string) {
    const convo = await this.prisma.conversation.findFirst({ where: { id: conversationId, workspaceId } });
    if (!convo) throw new NotFoundException('conversation not found');
    return convo;
  }

  async setLabel(workspaceId: string, conversationId: string, label: string) {
    if (!LABELS.includes(label)) throw new BadRequestException('unknown label');
    await this.own(workspaceId, conversationId);
    return this.prisma.conversation.update({ where: { id: conversationId }, data: { replyLabel: label as any } });
  }

  async assign(workspaceId: string, conversationId: string, assignedTo: string | null) {
    await this.own(workspaceId, conversationId);
    return this.prisma.conversation.update({ where: { id: conversationId }, data: { assignedTo } });
  }
}
