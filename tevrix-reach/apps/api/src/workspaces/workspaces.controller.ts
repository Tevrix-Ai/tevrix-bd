import { Body, Controller, Get, Post } from '@nestjs/common';
import { IsString, MinLength } from 'class-validator';
import { WorkspacesService } from './workspaces.service';
import { CurrentUser, AuthUser } from '../auth/current-user.decorator';

class CreateWorkspaceDto {
  @IsString() @MinLength(2) name!: string;
}

@Controller('workspaces')
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.workspaces.list(user.userId);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateWorkspaceDto) {
    return this.workspaces.create(user.userId, dto.name);
  }
}
