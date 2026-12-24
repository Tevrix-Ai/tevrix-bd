import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class WorkspacesService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.workspace.findMany({ orderBy: { createdAt: 'desc' } });
  }

  create(name: string) {
    return this.prisma.workspace.create({ data: { name } });
  }
}
