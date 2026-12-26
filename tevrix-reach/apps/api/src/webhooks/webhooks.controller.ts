import { Body, Controller, Logger, Post, Req, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IsEmail, IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail, verifyWebhookSignature } from '@tevrix/outreach-core';
import { InboxService } from '../inbox/inbox.service';

class BounceDto {
  @IsString() workspaceId!: string;
  @IsEmail() email!: string;
  @IsOptional() @IsString() reason?: string;
}

class InboundDto {
  @IsString() workspaceId!: string;
  @IsEmail() from!: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsString() subject?: string;
  @IsString() text!: string;
  @IsOptional() @IsString() inReplyTo?: string;
}

import { Public } from '../auth/public.decorator';
@Public()
@Controller('webhooks/email')
export class WebhooksController {
  private readonly log = new Logger('WebhooksController');
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly inbox: InboxService,
  ) {}

  // Verify the provider's HMAC over the exact raw bytes. When WEBHOOK_SECRET is unset the check is
  // skipped (dev only). Both webhook routes are attacker-reachable, so both go through this.
  private assertSigned(req: any, fallbackBody: unknown) {
    const secret = this.config.get<string>('WEBHOOK_SECRET');
    if (!secret) {
      if (process.env.NODE_ENV === 'production') throw new UnauthorizedException('WEBHOOK_SECRET is not configured');
      this.log.warn('WEBHOOK_SECRET not set — accepting webhook without signature (dev only)');
      return;
    }
    const sig = req.headers['x-tevrix-signature'];
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(fallbackBody));
    if (!verifyWebhookSignature(raw, sig, secret)) throw new UnauthorizedException('invalid webhook signature');
  }

  @Post('bounce')
  async bounce(@Req() req: any, @Body() dto: BounceDto) {
    this.assertSigned(req, dto);
    const email = normalizeEmail(dto.email);
    await this.prisma.lead.updateMany({ where: { workspaceId: dto.workspaceId, email }, data: { emailStatus: 'bounced' } });
    await this.prisma.suppressionEntry.upsert({
      where: { workspaceId_value: { workspaceId: dto.workspaceId, value: email } },
      update: { reason: dto.reason || 'bounce' },
      create: { workspaceId: dto.workspaceId, value: email, reason: dto.reason || 'bounce' },
    });
    return { ok: true };
  }

  // Inbound reply from the email provider's parse webhook (e.g. SendGrid Inbound Parse, Postmark).
  @Post('inbound')
  async inbound(@Req() req: any, @Body() dto: InboundDto) {
    this.assertSigned(req, dto);
    return this.inbox.ingest({
      workspaceId: dto.workspaceId,
      from: dto.from,
      to: dto.to,
      subject: dto.subject,
      text: dto.text,
      inReplyTo: dto.inReplyTo,
    });
  }
}
