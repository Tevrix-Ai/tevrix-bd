import { Controller, Param, Post, Get } from '@nestjs/common';
import { OutreachService } from './outreach.service';

@Controller('workspaces/:workspaceId')
export class OutreachController {
  constructor(private readonly outreach: OutreachService) {}

  @Post('campaigns/:id/generate-drafts')
  generate(@Param('workspaceId') workspaceId: string, @Param('id') id: string) {
    return this.outreach.generateDrafts(workspaceId, id);
  }

  @Post('campaigns/:id/generate-followups')
  followups(@Param('workspaceId') workspaceId: string, @Param('id') id: string) {
    return this.outreach.generateFollowups(workspaceId, id);
  }

  @Get('review-queue')
  queue(@Param('workspaceId') workspaceId: string) {
    return this.outreach.reviewQueue(workspaceId);
  }

  @Post('messages/:messageId/approve')
  approve(@Param('workspaceId') workspaceId: string, @Param('messageId') messageId: string) {
    return this.outreach.approve(workspaceId, messageId);
  }

  @Post('messages/:messageId/reject')
  reject(@Param('workspaceId') workspaceId: string, @Param('messageId') messageId: string) {
    return this.outreach.reject(workspaceId, messageId);
  }
}
