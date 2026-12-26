import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { dedupeLeads, isSuppressed, type LeadInput } from '@tevrix/outreach-core';

export interface ImportSummary {
  created: number;
  duplicates: number;
  invalid: number;
  suppressed: number;
}

@Injectable()
export class LeadsService {
  constructor(private readonly prisma: PrismaService) {}

  list(workspaceId: string, opts: { search?: string } = {}) {
    const where: any = { workspaceId };
    if (opts.search) {
      where.OR = [
        { fullName: { contains: opts.search, mode: 'insensitive' } },
        { company: { contains: opts.search, mode: 'insensitive' } },
        { email: { contains: opts.search, mode: 'insensitive' } },
      ];
    }
    return this.prisma.lead.findMany({ where, orderBy: { createdAt: 'desc' }, take: 500 });
  }

  async get(workspaceId: string, id: string) {
    const lead = await this.prisma.lead.findFirst({ where: { id, workspaceId } });
    if (!lead) throw new NotFoundException('lead not found');
    return lead;
  }

  // Import a batch: drop invalid/missing emails, dedupe against the workspace and within the batch,
  // then skip anyone on the suppression list. Nothing here contacts anyone; it only stores leads.
  async import(workspaceId: string, rows: LeadInput[]): Promise<ImportSummary & { leads: any[] }> {
    const existing = await this.prisma.lead.findMany({
      where: { workspaceId, NOT: { email: null } },
      select: { email: true },
    });
    const { unique, duplicates, invalid } = dedupeLeads(rows, existing.map((e) => e.email as string));

    const supp = await this.prisma.suppressionEntry.findMany({ where: { workspaceId }, select: { value: true } });
    const suppression = supp.map((s) => s.value);
    const allowed = unique.filter((l) => !isSuppressed(l.email as string, suppression));
    const suppressed = unique.length - allowed.length;

    const leads = allowed.length
      ? await this.prisma.$transaction(
          allowed.map((l) =>
            this.prisma.lead.create({
              data: {
                workspaceId,
                email: l.email as string,
                emailStatus: 'unknown',
                fullName: l.fullName ?? undefined,
                title: l.title ?? undefined,
                company: l.company ?? undefined,
                domain: l.domain ?? undefined,
                country: l.country ?? undefined,
                companySize: l.companySize ?? undefined,
                source: (l.source as string) ?? 'import',
                signal: l.signal ?? undefined,
                score: typeof l.score === 'number' ? l.score : undefined,
              },
            }),
          ),
        )
      : [];

    return { created: leads.length, duplicates: duplicates.length, invalid: invalid.length, suppressed, leads };
  }
}
