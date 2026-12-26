import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import {
  renderTemplate,
  withUnsubscribeFooter,
  unsubscribeUrl,
  isSuppressed,
  isValidEmail,
  planFollowup,
} from '@tevrix/outreach-core';

@Injectable()
export class OutreachService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  private leadVars(lead: any): Record<string, unknown> {
    const first = lead.fullName ? String(lead.fullName).trim().split(/\s+/)[0] : '';
    return {
      fullName: lead.fullName ?? '',
      firstName: first,
      title: lead.title ?? '',
      company: lead.company ?? '',
      domain: lead.domain ?? '',
      country: lead.country ?? '',
      signal: lead.signal ?? '',
    };
  }

  // Build first-step email drafts for every queued member with a valid, un-suppressed address.
  // Drafts are created isDraft=true — they sit in the review queue until a human approves them.
  //
  // Batched: existing conversations are loaded in one query, missing ones created in one
  // createManyAndReturn, existing step-0 drafts checked in one query, and new drafts written in one
  // createMany — so the work is a handful of round-trips regardless of batch size (no per-lead loop
  // of queries).
  async generateDrafts(workspaceId: string, campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, workspaceId },
      include: { steps: { orderBy: { order: 'asc' }, include: { template: true } } },
    });
    if (!campaign) throw new NotFoundException('campaign not found');

    const step = campaign.steps[0];
    if (!step) throw new BadRequestException('campaign has no steps');
    if (step.platform !== 'EMAIL') throw new BadRequestException('first step is not an email step');
    if (!step.template) throw new BadRequestException('first step has no template');

    const base = this.config.get<string>('APP_BASE_URL') || 'http://localhost:3000';
    const secret = this.config.get<string>('UNSUBSCRIBE_SECRET') || 'dev-unsubscribe-secret';

    const memberships = await this.prisma.campaignMembership.findMany({
      where: { campaignId, stage: 'queued' },
      include: { lead: true },
    });
    const suppression = (
      await this.prisma.suppressionEntry.findMany({ where: { workspaceId }, select: { value: true } })
    ).map((s) => s.value);

    const eligible = memberships
      .map((m) => m.lead)
      .filter((lead) => isValidEmail(lead.email) && !isSuppressed(lead.email, suppression));
    if (!eligible.length) return { created: 0, skipped: memberships.length, thinDrafts: [] as string[] };

    const leadIds = eligible.map((l) => l.id);

    // One query for existing threads; create the missing ones in one call that returns their ids.
    const convoByLead = new Map<string, any>();
    const existing = await this.prisma.conversation.findMany({
      where: { workspaceId, campaignId, platform: 'EMAIL', leadId: { in: leadIds } },
    });
    for (const c of existing) if (c.leadId) convoByLead.set(c.leadId, c);
    const missing = eligible.filter((l) => !convoByLead.has(l.id));
    if (missing.length) {
      const made = await this.prisma.conversation.createManyAndReturn({
        data: missing.map((l) => ({ workspaceId, leadId: l.id, platform: 'EMAIL' as const, campaignId })),
      });
      for (const c of made) if (c.leadId) convoByLead.set(c.leadId, c);
    }

    // One query to find which threads already hold this step's draft (idempotent re-runs).
    const convoIds = Array.from(convoByLead.values()).map((c) => c.id);
    const alreadyDrafted = new Set(
      (
        await this.prisma.message.findMany({
          where: { conversationId: { in: convoIds }, stepOrder: step.order, direction: 'OUTBOUND' },
          select: { conversationId: true },
        })
      ).map((m) => m.conversationId),
    );

    const thin: string[] = [];
    const payloads: any[] = [];
    for (const lead of eligible) {
      const convo = convoByLead.get(lead.id);
      if (!convo || alreadyDrafted.has(convo.id)) continue;
      const vars = this.leadVars(lead);
      const subject = renderTemplate(step.template.subject || '', vars).text;
      const rendered = renderTemplate(step.template.body, vars);
      if (rendered.missing.length) thin.push(`${lead.email}: missing ${rendered.missing.join(', ')}`);
      const url = unsubscribeUrl(base, workspaceId, lead.email as string, secret);
      const body = withUnsubscribeFooter(rendered.text, url);
      payloads.push({
        conversationId: convo.id,
        direction: 'OUTBOUND',
        subject,
        body,
        isDraft: true,
        stepOrder: step.order,
      });
    }
    if (payloads.length) await this.prisma.message.createMany({ data: payloads });

    return { created: payloads.length, skipped: memberships.length - payloads.length, thinDrafts: thin };
  }

  // Advance members to their next sequence step when it is due. Same draft-first rule: this only
  // creates the next draft (isDraft=true) — a human still approves before anything is sent. Follow-ups
  // stop on reply/unsubscribe, never stack a second pending draft, and respect each step's delay.
  //
  // Batched: all of the members' threads (with their messages) load in one query, and the new
  // follow-up drafts write in one createMany.
  async generateFollowups(workspaceId: string, campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, workspaceId },
      include: { steps: { orderBy: { order: 'asc' }, include: { template: true } } },
    });
    if (!campaign) throw new NotFoundException('campaign not found');
    if (campaign.steps.length < 2) return { created: 0, skipped: 0, note: 'no follow-up steps' };

    const base = this.config.get<string>('APP_BASE_URL') || 'http://localhost:3000';
    const secret = this.config.get<string>('UNSUBSCRIBE_SECRET') || 'dev-unsubscribe-secret';
    const now = new Date();
    const stepDelays = campaign.steps.map((s) => ({ delayHours: s.delayHours }));

    const memberships = await this.prisma.campaignMembership.findMany({
      where: { campaignId, stage: { notIn: ['replied', 'done'] } },
      include: { lead: true },
    });
    const suppression = (
      await this.prisma.suppressionEntry.findMany({ where: { workspaceId }, select: { value: true } })
    ).map((s) => s.value);

    const eligible = memberships.filter(
      (m) => isValidEmail(m.lead.email) && !isSuppressed(m.lead.email, suppression),
    );
    let skipped = memberships.length - eligible.length;
    if (!eligible.length) return { created: 0, skipped };

    const leadIds = eligible.map((m) => m.lead.id);
    const convos = await this.prisma.conversation.findMany({
      where: { workspaceId, campaignId, platform: 'EMAIL', leadId: { in: leadIds } },
      include: { messages: true },
    });
    const convoByLead = new Map<string, any>();
    for (const c of convos) if (c.leadId) convoByLead.set(c.leadId, c);

    const payloads: any[] = [];
    for (const m of eligible) {
      const lead = m.lead;
      const conversation = convoByLead.get(lead.id);
      if (!conversation) { skipped++; continue; }

      const outbound = conversation.messages.filter((x: any) => x.direction === 'OUTBOUND');
      const sent = outbound.filter((x: any) => x.sentAt);
      const lastSentAt = sent.length
        ? sent.reduce((a: any, b: any) => (a.sentAt > b.sentAt ? a : b)).sentAt
        : null;
      const hasOpenDraft = outbound.some((x: any) => x.isDraft);
      const replied = conversation.replyLabel != null;

      const plan = planFollowup({ steps: stepDelays, sentCount: sent.length, lastSentAt, now, replied, hasOpenDraft });
      if (!plan.due || plan.stepIndex == null) { skipped++; continue; }

      const step = campaign.steps[plan.stepIndex];
      if (!step || step.platform !== 'EMAIL' || !step.template) { skipped++; continue; }

      const vars = this.leadVars(lead);
      const subject = renderTemplate(step.template.subject || '', vars).text;
      const rendered = renderTemplate(step.template.body, vars);
      const url = unsubscribeUrl(base, workspaceId, lead.email as string, secret);
      const body = withUnsubscribeFooter(rendered.text, url);
      payloads.push({
        conversationId: conversation.id,
        direction: 'OUTBOUND',
        subject,
        body,
        isDraft: true,
        stepOrder: step.order,
      });
    }
    if (payloads.length) await this.prisma.message.createMany({ data: payloads });

    return { created: payloads.length, skipped };
  }

  // The review queue: outbound drafts awaiting a human decision, newest first.
  async reviewQueue(workspaceId: string) {
    const drafts = await this.prisma.message.findMany({
      where: { isDraft: true, direction: 'OUTBOUND', conversation: { workspaceId } },
      orderBy: { createdAt: 'desc' },
      include: { conversation: { include: { lead: true } } },
      take: 500,
    });
    return drafts.map((d) => ({
      id: d.id,
      subject: d.subject,
      body: d.body,
      stepOrder: d.stepOrder,
      campaignId: d.conversation.campaignId,
      lead: d.conversation.lead
        ? { id: d.conversation.lead.id, fullName: d.conversation.lead.fullName, email: d.conversation.lead.email, company: d.conversation.lead.company }
        : null,
    }));
  }

  private async ownDraft(workspaceId: string, messageId: string) {
    const msg = await this.prisma.message.findFirst({
      where: { id: messageId, conversation: { workspaceId } },
    });
    if (!msg) throw new NotFoundException('message not found');
    return msg;
  }

  // Approve a draft: it leaves the review queue and becomes eligible for the send pipeline.
  async approve(workspaceId: string, messageId: string) {
    const msg = await this.ownDraft(workspaceId, messageId);
    if (!msg.isDraft) throw new BadRequestException('message is not a draft');
    return this.prisma.message.update({
      where: { id: msg.id },
      data: { isDraft: false, approvedAt: new Date() },
    });
  }

  // Reject a draft: removed from the queue. Nothing was ever sent.
  async reject(workspaceId: string, messageId: string) {
    const msg = await this.ownDraft(workspaceId, messageId);
    if (!msg.isDraft) throw new BadRequestException('only drafts can be rejected');
    await this.prisma.message.delete({ where: { id: msg.id } });
    return { deleted: true };
  }
}
