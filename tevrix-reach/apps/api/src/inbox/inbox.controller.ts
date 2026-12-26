import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import { InboxService } from './inbox.service';

class LabelDto {
  @IsString() label!: string;
}
class AssignDto {
  @IsOptional() @IsString() assignedTo?: string;
}

@Controller('workspaces/:workspaceId')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get('inbox')
  list(@Param('workspaceId') workspaceId: string, @Query('label') label?: string) {
    return this.inbox.list(workspaceId, { label });
  }

  @Get('conversations/:id')
  thread(@Param('workspaceId') workspaceId: string, @Param('id') id: string) {
    return this.inbox.thread(workspaceId, id);
  }

  @Post('conversations/:id/label')
  setLabel(@Param('workspaceId') workspaceId: string, @Param('id') id: string, @Body() dto: LabelDto) {
    return this.inbox.setLabel(workspaceId, id, dto.label);
  }

  @Post('conversations/:id/assign')
  assign(@Param('workspaceId') workspaceId: string, @Param('id') id: string, @Body() dto: AssignDto) {
    return this.inbox.assign(workspaceId, id, dto.assignedTo ?? null);
  }
}
