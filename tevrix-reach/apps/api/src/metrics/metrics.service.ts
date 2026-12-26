import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const LABELS = ['INTERESTED', 'NOT_NOW', 'WRONG_PERSON', 'UNSUBSCRIBE', 'OUT_OF_OFFICE', 'OTHER'];

@Injectable()
export class MetricsService {
  constructor(private readonly prisma: PrismaService) {}

  // Workspace headline numbers for the dashboard. All scoped to the workspace; counted in the DB.
  async summary(workspaceId: string) {
    const [leads, draftsPending, sent, contacted, replied, suppressed, labelGroups] = await Promise.all([
      this.prisma.lead.count({ where: { workspaceId } }),
      this.prisma.message.count({ where: { isDraft: true, direction: 'OUTBOUND', conversation: { workspaceId } } }),
      this.prisma.message.count({ where: { direction: 'OUTBOUND', sentAt: { not: null }, conversation: { workspaceId } } }),
      // distinct threads that have had at least one email go out
      this.prisma.conversation.count({
        where: { workspaceId, messages: { some: { direction: 'OUTBOUND', sentAt: { not: null } } } },
      }),
      // someone actually wrote back; clicking unsubscribe also sets a label, but is not a reply
      this.prisma.conversation.count({ where: { workspaceId, messages: { some: { direction: 'INBOUND' } } } }),
      this.prisma.suppressionEntry.count({ where: { workspaceId } }),
      this.prisma.conversation.groupBy({
        by: ['replyLabel'],
        where: { workspaceId, replyLabel: { not: null } },
        _count: { _all: true },
      }),
    ]);

    const byLabel: Record<string, number> = Object.fromEntries(LABELS.map((l) => [l, 0]));
    for (const g of labelGroups as Array<{ replyLabel: string | null; _count: { _all: number } }>) {
      if (g.replyLabel) byLabel[g.replyLabel] = g._count._all;
    }

    return {
      leads,
      draftsPending,
      sent,
      contacted,
      replied,
      suppressed,
      replyRate: contacted ? Math.round((replied / contacted) * 1000) / 10 : 0, // one decimal %
      byLabel,
    };
  }
}
