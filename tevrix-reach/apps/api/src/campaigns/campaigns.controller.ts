import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, Max, Min, MinLength, ValidateNested } from 'class-validator';
import { CampaignsService } from './campaigns.service';

class TemplateDto {
  @IsString() @MinLength(1) name!: string;
  @IsOptional() @IsString() subject?: string;
  @IsString() @MinLength(1) body!: string;
}
class StepDto {
  @IsOptional() @IsIn(['EMAIL']) platform?: 'EMAIL';
  @IsOptional() @IsInt() @Min(0) @Max(2160) delayHours?: number;
  @IsOptional() @IsString() templateId?: string;
  @IsOptional() @ValidateNested() @Type(() => TemplateDto) template?: TemplateDto;
}
class StatusDto {
  @IsIn(['RUNNING', 'PAUSED', 'COMPLETED']) status!: 'RUNNING' | 'PAUSED' | 'COMPLETED';
}

class CreateCampaignDto {
  @IsString() @MinLength(2) name!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => StepDto) steps?: StepDto[];
}

class AddLeadsDto {
  @IsArray() @IsString({ each: true }) leadIds!: string[];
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

  @Post(':id/status')
  setStatus(@Param('workspaceId') workspaceId: string, @Param('id') id: string, @Body() dto: StatusDto) {
    return this.campaigns.setStatus(workspaceId, id, dto.status);
  }

  @Post(':id/leads')
  addLeads(@Param('workspaceId') workspaceId: string, @Param('id') id: string, @Body() dto: AddLeadsDto) {
    return this.campaigns.addLeads(workspaceId, id, dto.leadIds ?? []);
  }
}
