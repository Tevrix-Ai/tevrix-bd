import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { IsArray, IsOptional, IsString, MinLength } from 'class-validator';
import { CampaignsService, StepInput } from './campaigns.service';

class CreateCampaignDto {
  @IsString() @MinLength(2) name!: string;
  @IsOptional() @IsArray() steps?: StepInput[];
}

class AddLeadsDto {
  @IsArray() leadIds!: string[];
}

@Controller('workspaces/:workspaceId/campaigns')
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  list(@Param('workspaceId') workspaceId: string) {
    return this.campaigns.list(workspaceId);
  }

  @Get(':id')
  get(@Param('workspaceId') workspaceId: string, @Param('id') id: string) {
    return this.campaigns.get(workspaceId, id);
  }

  @Post()
  create(@Param('workspaceId') workspaceId: string, @Body() dto: CreateCampaignDto) {
    return this.campaigns.create(workspaceId, dto.name, dto.steps ?? []);
  }

  @Post(':id/leads')
  addLeads(@Param('workspaceId') workspaceId: string, @Param('id') id: string, @Body() dto: AddLeadsDto) {
    return this.campaigns.addLeads(workspaceId, id, dto.leadIds ?? []);
  }
}
