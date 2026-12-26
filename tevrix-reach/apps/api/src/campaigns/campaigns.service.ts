import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { isSuppressed, isValidEmail } from '@tevrix/outreach-core';

export interface StepInput {
  platform?: 'EMAIL' | 'X' | 'WHATSAPP' | 'LINKEDIN' | 'WEBSITE';
  delayHours?: number;
  templateId?: string;
  template?: { name: string; subject?: string; body: string };
}

@Injectable()
export class CampaignsService {
  constructor(private readonly prisma: PrismaService) {}

  list(workspaceId: string) {
    return this.prisma.campaign.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
      include: { steps: { orderBy: { order: 'asc' } }, _count: { select: { memberships: true } } },
    });
  }

  async get(workspaceId: string, id: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id, workspaceId },
      include: { steps: { orderBy: { order: 'asc' }, include: { template: true } } },
    });
    if (!campaign) throw new NotFoundException('campaign not found');
    const groups = await this.prisma.campaignMembership.groupBy({
      by: ['stage'],
      where: { campaignId: id },
      _count: { _all: true },
    });
    return { ...campaign, stages: Object.fromEntries(groups.map((g) => [g.stage, g._count._all])) };
  }

  // Only a RUNNING campaign sends or gets follow-ups, so starting one needs something to send.
  async setStatus(workspaceId: string, id: string, status: 'RUNNING' | 'PAUSED' | 'COMPLETED') {
    const campaign = await this.get(workspaceId, id);
    if (status === 'RUNNING' && !campaign.steps.length) throw new BadRequestException('add an email step first');
    return this.prisma.campaign.update({ where: { id: campaign.id }, data: { status } });
  }

  // Create a campaign and its ordered steps. A step may reuse a template by id or define one inline.
  async create(workspaceId: string, name: string, steps: StepInput[] = []) {
    return this.prisma.$transaction(async (tx) => {
      const campaign = await tx.campaign.create({ data: { workspaceId, name } });
      let order = 0;
      for (const s of steps) {
        let templateId = s.templateId;
        if (templateId && !(await tx.template.findFirst({ where: { id: templateId, workspaceId } }))) {
          throw new BadRequestException('template not found in this workspace');
        }
        if (!templateId && s.template) {
          const tpl = await tx.template.create({
            data: { workspaceId, name: s.template.name, subject: s.template.subject, body: s.template.body },
          });
          templateId = tpl.id;
        }
        await tx.campaignStep.create({
          data: {
            campaignId: campaign.id,
            order: order++,
            platform: (s.platform ?? 'EMAIL') as any,
            delayHours: s.delayHours ?? 0,
            templateId,
          },
        });
      }
      return tx.campaign.findUnique({ where: { id: campaign.id }, include: { steps: { orderBy: { order: 'asc' } } } });
    });
  }

  // Add leads to a campaign as queued memberships. Skips leads already in it, suppressed, or without
  // a valid email. No message is created here — generating drafts is a separate, explicit step.
  async addLeads(workspaceId: string, campaignId: string, leadIds: string[]) {
    const campaign = await this.prisma.campaign.findFirst({ where: { id: campaignId, workspaceId } });
    if (!campaign) throw new NotFoundException('campaign not found');

    const leads = await this.prisma.lead.findMany({ where: { workspaceId, id: { in: leadIds } } });
    const supp = await this.prisma.suppressionEntry.findMany({ where: { workspaceId }, select: { value: true } });
    const suppression = supp.map((s) => s.value);
    const existing = await this.prisma.campaignMembership.findMany({
      where: { campaignId, leadId: { in: leadIds } },
      select: { leadId: true },
    });
    const already = new Set(existing.map((m) => m.leadId));

    const fresh = leads.filter(
      (l) => !already.has(l.id) && isValidEmail(l.email) && !isSuppressed(l.email, suppression),
    );
    const { count: added } = await this.prisma.campaignMembership.createMany({
      data: fresh.map((l) => ({ campaignId, leadId: l.id, stage: 'queued' })),
      skipDuplicates: true,
    });
    return { added, skipped: leadIds.length - added, requested: leadIds.length };
  }
}
