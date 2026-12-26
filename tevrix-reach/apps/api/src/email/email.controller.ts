import { Controller, Param, Post, Query } from '@nestjs/common';
import { SendService } from './send.service';

@Controller('workspaces/:workspaceId')
export class EmailController {
  constructor(private readonly send: SendService) {}

  // Send approved, unsent emails. Intended to be called by a scheduled worker; also callable manually.
  @Post('send-approved')
  sendApproved(@Param('workspaceId') workspaceId: string, @Query('limit') limit?: string) {
    return this.send.sendApproved(workspaceId, limit ? Number(limit) : 50);
  }
}
