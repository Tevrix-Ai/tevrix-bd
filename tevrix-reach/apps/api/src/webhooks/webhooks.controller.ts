import { Body, Controller, Post } from '@nestjs/common';
import { IsEmail, IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail } from '@tevrix/outreach-core';

class BounceDto {
  @IsString() workspaceId!: string;
  @IsEmail() email!: string;
  @IsOptional() @IsString() reason?: string;
}

@Controller('webhooks/email')
export class WebhooksController {
  constructor(private readonly prisma: PrismaService) {}

  // Stub for an email provider's bounce/complaint callback. A hard bounce marks the lead and
  // suppresses the address so the pipeline never retries it. Real providers also need signature
  // verification before this is exposed publicly — tracked as a follow-up.
  @Post('bounce')
  async bounce(@Body() dto: BounceDto) {
    const email = normalizeEmail(dto.email);
    await this.prisma.lead.updateMany({ where: { workspaceId: dto.workspaceId, email }, data: { emailStatus: 'bounced' } });
    await this.prisma.suppressionEntry.upsert({
      where: { workspaceId_value: { workspaceId: dto.workspaceId, value: email } },
      update: { reason: dto.reason || 'bounce' },
      create: { workspaceId: dto.workspaceId, value: email, reason: dto.reason || 'bounce' },
    });
    return { ok: true };
  }
}
