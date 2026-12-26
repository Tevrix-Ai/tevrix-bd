import { Injectable, NotFoundException } from '@nestjs/common';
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
    return campaign;
  }

  // Create a campaign and its ordered steps. A step may reuse a template by id or define one inline.
  async create(workspaceId: string, name: string, steps: StepInput[] = []) {
    return this.prisma.$transaction(async (tx) => {
      const campaign = await tx.campaign.create({ data: { workspaceId, name } });
      let order = 0;
      for (const s of steps) {
        let templateId = s.templateId;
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

    let added = 0;
    let skipped = 0;
    for (const lead of leads) {
      if (already.has(lead.id) || !isValidEmail(lead.email) || isSuppressed(lead.email, suppression)) {
        skipped++;
        continue;
      }
      await this.prisma.campaignMembership.create({ data: { campaignId, leadId: lead.id, stage: 'queued' } });
      added++;
    }
    return { added, skipped, requested: leadIds.length };
  }
}
