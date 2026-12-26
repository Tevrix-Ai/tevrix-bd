import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { IsArray, IsEmail, IsOptional, IsString } from 'class-validator';
import { LeadsService } from './leads.service';
import type { LeadInput } from '@tevrix/outreach-core';

class LeadRowDto {
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() fullName?: string;
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() company?: string;
  @IsOptional() @IsString() domain?: string;
  @IsOptional() @IsString() country?: string;
  @IsOptional() @IsString() companySize?: string;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsString() signal?: string;
}

class ImportLeadsDto {
  @IsArray() leads!: LeadRowDto[];
}

@Controller('workspaces/:workspaceId/leads')
export class LeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Get()
  list(@Param('workspaceId') workspaceId: string, @Query('search') search?: string) {
    return this.leads.list(workspaceId, { search });
  }

  @Get(':id')
  get(@Param('workspaceId') workspaceId: string, @Param('id') id: string) {
    return this.leads.get(workspaceId, id);
  }

  @Post('import')
  import(@Param('workspaceId') workspaceId: string, @Body() dto: ImportLeadsDto) {
    return this.leads.import(workspaceId, (dto.leads ?? []) as LeadInput[]);
  }
}
