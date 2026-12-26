import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class WorkspacesService {
  constructor(private readonly prisma: PrismaService) {}

  // Only the workspaces this user belongs to.
  list(userId: string) {
    return this.prisma.workspace.findMany({
      where: { members: { some: { userId } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  // Create a workspace and make the creator its owner, atomically.
  async create(userId: string, name: string) {
    return this.prisma.workspace.create({
      data: { name, members: { create: { userId, role: 'owner' } } },
    });
  }
}
