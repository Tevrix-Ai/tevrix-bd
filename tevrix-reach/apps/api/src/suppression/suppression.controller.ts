import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { IsOptional, IsString, MinLength } from 'class-validator';
import { SuppressionService } from './suppression.service';

class AddSuppressionDto {
  @IsString() @MinLength(3) value!: string;
  @IsOptional() @IsString() reason?: string;
}

@Controller('workspaces/:workspaceId/suppression')
export class SuppressionController {
  constructor(private readonly suppression: SuppressionService) {}

  @Get()
  list(@Param('workspaceId') workspaceId: string) {
    return this.suppression.list(workspaceId);
  }

  @Post()
  add(@Param('workspaceId') workspaceId: string, @Body() dto: AddSuppressionDto) {
    return this.suppression.add(workspaceId, dto.value, dto.reason);
  }
}
