import { Module } from '@nestjs/common';
import { OutreachModule } from '../outreach/outreach.module';
import { EmailModule } from '../email/email.module';
import { SchedulerService } from './scheduler.service';

@Module({ imports: [OutreachModule, EmailModule], providers: [SchedulerService] })
export class SchedulerModule {}
