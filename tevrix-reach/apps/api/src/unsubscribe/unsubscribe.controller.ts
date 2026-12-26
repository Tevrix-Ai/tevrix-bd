import { Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { verifyUnsubscribe } from '@tevrix/outreach-core';
import { Public } from '../auth/public.decorator';
import { secretFrom } from '../config/secrets';

// Public: the link in every email. Opening it only shows a button, because mail scanners open links
// on their own and would otherwise unsubscribe people who never asked. The button does the work.
@Public()
@Controller('u')
export class UnsubscribeController {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  private parse(token: string) {
    return verifyUnsubscribe(token, secretFrom(this.config, 'UNSUBSCRIBE_SECRET'));
  }

  @Get(':token')
  @Header('Content-Type', 'text/html; charset=utf-8')
  confirm(@Param('token') token: string): string {
    if (!this.parse(token)) return page('This unsubscribe link is not valid.');
    return page('Stop receiving emails from us?', '<form method="post"><button style="font:inherit;padding:.6rem 1.2rem;cursor:pointer">Unsubscribe</button></form>');
  }

  @Post(':token')
  @HttpCode(200)
  @Header('Content-Type', 'text/html; charset=utf-8')
  async unsubscribe(@Param('token') token: string): Promise<string> {
    const parsed = this.parse(token);
    if (!parsed) return page('This unsubscribe link is not valid.');
    const { workspaceId, email } = parsed;
    await this.prisma.suppressionEntry.upsert({
      where: { workspaceId_value: { workspaceId, value: email } },
      update: { reason: 'unsubscribe' },
      create: { workspaceId, value: email, reason: 'unsubscribe' },
    });
    await this.prisma.conversation.updateMany({
      where: { workspaceId, lead: { email } },
      data: { replyLabel: 'UNSUBSCRIBE' },
    });
    return page('You have been unsubscribed. You will not receive further emails from us.');
  }
}

function page(message: string, extra = ''): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1a1a1a"><p>${message}</p>${extra}</body></html>`;
}
