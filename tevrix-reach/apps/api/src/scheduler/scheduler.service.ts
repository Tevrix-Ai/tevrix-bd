import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { OutreachService } from '../outreach/outreach.service';
import { SendService } from '../email/send.service';

@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('SchedulerService');
  private queue: any;
  private worker: any;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly outreach: OutreachService,
    private readonly send: SendService,
  ) {}

  async onModuleInit() {
    const redisUrl = this.config.get<string>('REDIS_URL');
    if (!redisUrl || this.config.get<string>('SCHEDULER_ENABLED') === 'false') {
      this.log.log('Scheduler off (no REDIS_URL or SCHEDULER_ENABLED=false) — use the manual endpoints.');
      return;
    }
    try {
      // Required lazily so the API runs without BullMQ/Redis when the scheduler is not used.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { Queue, Worker } = require('bullmq');
      const connection = { url: redisUrl };
      const everyMin = Number(this.config.get<string>('SCHEDULER_INTERVAL_MINUTES')) || 10;
      this.queue = new Queue('reach-pipeline', { connection });
      this.worker = new Worker('reach-pipeline', async () => this.runPipeline(), { connection });
      this.worker.on('error', (e: any) => this.log.error('scheduler worker error: ' + (e?.message || e)));
      await this.queue.add('tick', {}, {
        repeat: { every: everyMin * 60 * 1000 },
        removeOnComplete: true,
        removeOnFail: true,
      });
      this.log.log(`Scheduler running every ${everyMin} min.`);
    } catch (e: any) {
      this.log.error('Scheduler failed to start (continuing without it): ' + (e?.message || e));
    }
  }

  async onModuleDestroy() {
    try { await this.worker?.close(); } catch { /* ignore */ }
    try { await this.queue?.close(); } catch { /* ignore */ }
  }

  // One pass: for each workspace, generate any due follow-ups for its RUNNING campaigns, then send
  // approved, unsent mail. Everything stays draft-first — the scheduler never approves on its own.
  async runPipeline() {
    const workspaces = await this.prisma.workspace.findMany({ select: { id: true } });
    for (const ws of workspaces) {
      const running = await this.prisma.campaign.findMany({
        where: { workspaceId: ws.id, status: 'RUNNING' },
        select: { id: true },
      });
      for (const c of running) {
        try { await this.outreach.generateFollowups(ws.id, c.id); }
        catch (e: any) { this.log.error(`followups ${c.id}: ${e?.message || e}`); }
      }
      try { await this.send.sendApproved(ws.id); }
      catch (e: any) { this.log.error(`send ${ws.id}: ${e?.message || e}`); }
    }
  }
}
