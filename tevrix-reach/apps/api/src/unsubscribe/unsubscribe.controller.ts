import { Controller, Get, Header, Param } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { verifyUnsubscribe } from '@tevrix/outreach-core';

import { Public } from '../auth/public.decorator';
@Public()
@Controller('u')
export class UnsubscribeController {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  // Public, no auth: the link in every email. The token is an HMAC of workspace + address, so a valid
  // token is proof enough to honor the request. Adds the address to suppression and labels the thread.
  @Get(':token')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async unsubscribe(@Param('token') token: string): Promise<string> {
    const secret = this.config.get<string>('UNSUBSCRIBE_SECRET') || 'dev-unsubscribe-secret';
    const parsed = verifyUnsubscribe(token, secret);
    if (!parsed) return page('This unsubscribe link is invalid or expired.');

    const { workspaceId, email } = parsed;
    await this.prisma.suppressionEntry.upsert({
      where: { workspaceId_value: { workspaceId, value: email } },
      update: { reason: 'unsubscribe' },
      create: { workspaceId, value: email, reason: 'unsubscribe' },
    });
    const lead = await this.prisma.lead.findFirst({ where: { workspaceId, email } });
    if (lead) {
      await this.prisma.conversation.updateMany({
        where: { workspaceId, leadId: lead.id },
        data: { replyLabel: 'UNSUBSCRIBE' },
      });
    }
    return page('You have been unsubscribed. You will not receive further emails from us.');
  }
}

function page(message: string): string {
  const safe = message.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1a1a1a"><p>${safe}</p></body></html>`;
}
