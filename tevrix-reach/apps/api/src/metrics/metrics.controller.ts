import { Controller, Get, Param } from '@nestjs/common';
import { MetricsService } from './metrics.service';

@Controller('workspaces/:workspaceId/metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get()
  summary(@Param('workspaceId') workspaceId: string) {
    return this.metrics.summary(workspaceId);
  }
}
