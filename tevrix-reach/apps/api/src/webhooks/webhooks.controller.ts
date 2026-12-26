import { Body, Controller, Logger, Post, Req, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IsEmail, IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail, verifyWebhookSignature } from '@tevrix/outreach-core';

class BounceDto {
  @IsString() workspaceId!: string;
  @IsEmail() email!: string;
  @IsOptional() @IsString() reason?: string;
}

@Controller('webhooks/email')
export class WebhooksController {
  private readonly log = new Logger('WebhooksController');
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  // An email provider's bounce/complaint callback. The payload is attacker-reachable (it suppresses
  // addresses), so when WEBHOOK_SECRET is set every request must carry a valid HMAC of the raw body in
  // X-Tevrix-Signature. With no secret configured (dev only) the check is skipped, with a warning.
  @Post('bounce')
  async bounce(@Req() req: any, @Body() dto: BounceDto) {
    const secret = this.config.get<string>('WEBHOOK_SECRET');
    if (secret) {
      const sig = req.headers['x-tevrix-signature'];
      const raw = req.rawBody ?? Buffer.from(JSON.stringify(dto));
      if (!verifyWebhookSignature(raw, sig, secret)) {
        throw new UnauthorizedException('invalid webhook signature');
      }
    } else {
      this.log.warn('WEBHOOK_SECRET not set — accepting bounce webhook without signature (dev only)');
    }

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
