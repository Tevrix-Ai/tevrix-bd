import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail } from '@tevrix/outreach-core';

@Injectable()
export class SuppressionService {
  constructor(private readonly prisma: PrismaService) {}

  list(workspaceId: string) {
    return this.prisma.suppressionEntry.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' } });
  }

  // Store an exact address (normalized) or a whole domain ("@example.com"). Idempotent per workspace.
  async add(workspaceId: string, value: string, reason?: string) {
    const v = value.startsWith('@') ? value.trim().toLowerCase() : normalizeEmail(value);
    return this.prisma.suppressionEntry.upsert({
      where: { workspaceId_value: { workspaceId, value: v } },
      update: { reason },
      create: { workspaceId, value: v, reason },
    });
  }

  async values(workspaceId: string): Promise<string[]> {
    const rows = await this.prisma.suppressionEntry.findMany({ where: { workspaceId }, select: { value: true } });
    return rows.map((r) => r.value);
  }
}
