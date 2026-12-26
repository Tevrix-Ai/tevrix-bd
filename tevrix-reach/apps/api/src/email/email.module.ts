import { Module } from '@nestjs/common';
import { EmailController } from './email.controller';
import { SendService } from './send.service';

@Module({ controllers: [EmailController], providers: [SendService], exports: [SendService] })
export class EmailModule {}
