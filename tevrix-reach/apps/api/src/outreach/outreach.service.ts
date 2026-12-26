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
    const supp = await this.prisma.suppressionEntry.findMany({ where: { workspaceId }, select: { value: true } });
    const suppression = supp.map((s) => s.value);

    let created = 0;
    let skipped = 0;
    const thin: string[] = [];

    for (const m of memberships) {
      const lead = m.lead;
      if (!isValidEmail(lead.email) || isSuppressed(lead.email, suppression)) {
        skipped++;
        continue;
      }

      let conversation = await this.prisma.conversation.findFirst({
        where: { workspaceId, leadId: lead.id, platform: 'EMAIL', campaignId },
      });
      if (!conversation) {
        conversation = await this.prisma.conversation.create({
          data: { workspaceId, leadId: lead.id, platform: 'EMAIL', campaignId },
        });
      }

      const dup = await this.prisma.message.findFirst({
        where: { conversationId: conversation.id, stepOrder: step.order, direction: 'OUTBOUND' },
      });
      if (dup) {
        skipped++;
        continue;
      }

      const vars = this.leadVars(lead);
      const subject = renderTemplate(step.template.subject || '', vars).text;
      const rendered = renderTemplate(step.template.body, vars);
      if (rendered.missing.length) thin.push(`${lead.email}: missing ${rendered.missing.join(', ')}`);

      const url = unsubscribeUrl(base, workspaceId, lead.email as string, secret);
      const body = withUnsubscribeFooter(rendered.text, url);

      await this.prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: 'OUTBOUND',
          subject,
          body,
          isDraft: true,
          stepOrder: step.order,
        },
      });
      created++;
    }

    return { created, skipped, thinDrafts: thin };
  }

  // Advance members to their next sequence step when it is due. Same draft-first rule: this only
  // creates the next draft (isDraft=true) — a human still approves before anything is sent. Follow-ups
  // stop on reply/unsubscribe, never stack a second pending draft, and respect each step's delay.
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

    const memberships = await this.prisma.campaignMembership.findMany({
      where: { campaignId, stage: { notIn: ['replied', 'done'] } },
      include: { lead: true },
    });
    const supp = await this.prisma.suppressionEntry.findMany({ where: { workspaceId }, select: { value: true } });
    const suppression = supp.map((s) => s.value);

    let created = 0;
    let skipped = 0;

    for (const m of memberships) {
      const lead = m.lead;
      if (!isValidEmail(lead.email) || isSuppressed(lead.email, suppression)) { skipped++; continue; }

      const conversation = await this.prisma.conversation.findFirst({
        where: { workspaceId, leadId: lead.id, platform: 'EMAIL', campaignId },
        include: { messages: true },
      });
      if (!conversation) { skipped++; continue; }

      const outbound = conversation.messages.filter((x) => x.direction === 'OUTBOUND');
      const sent = outbound.filter((x) => x.sentAt);
      const lastSentAt = sent.length ? sent.reduce((a, b) => (a.sentAt! > b.sentAt! ? a : b)).sentAt : null;
      const hasOpenDraft = outbound.some((x) => x.isDraft);
      const replied = conversation.replyLabel != null;

      const plan = planFollowup({
        steps: campaign.steps.map((s) => ({ delayHours: s.delayHours })),
        sentCount: sent.length,
        lastSentAt,
        now,
        replied,
        hasOpenDraft,
      });
      if (!plan.due || plan.stepIndex == null) { skipped++; continue; }

      const step = campaign.steps[plan.stepIndex];
      if (!step || step.platform !== 'EMAIL' || !step.template) { skipped++; continue; }

      const vars = this.leadVars(lead);
      const subject = renderTemplate(step.template.subject || '', vars).text;
      const rendered = renderTemplate(step.template.body, vars);
      const url = unsubscribeUrl(base, workspaceId, lead.email as string, secret);
      const body = withUnsubscribeFooter(rendered.text, url);

      await this.prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: 'OUTBOUND',
          subject,
          body,
          isDraft: true,
          stepOrder: step.order,
        },
      });
      created++;
    }

    return { created, skipped };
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
