import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { HealthController } from './health/health.controller';
import { AuthModule } from './auth/auth.module';
import { WorkspacesModule } from './workspaces/workspaces.module';
import { LeadsModule } from './leads/leads.module';
import { SuppressionModule } from './suppression/suppression.module';
import { CampaignsModule } from './campaigns/campaigns.module';
import { OutreachModule } from './outreach/outreach.module';
import { EmailModule } from './email/email.module';
import { UnsubscribeModule } from './unsubscribe/unsubscribe.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { InboxModule } from './inbox/inbox.module';
import { MetricsModule } from './metrics/metrics.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuthModule,
    WorkspacesModule,
    LeadsModule,
    SuppressionModule,
    CampaignsModule,
    OutreachModule,
    EmailModule,
    UnsubscribeModule,
    WebhooksModule,
    InboxModule,
    MetricsModule,
    SchedulerModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
