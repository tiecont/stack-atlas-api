import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { MetricsAuthGuard } from './metrics-auth.guard';
import { MetricsService } from './metrics.service';

/** Exposes Prometheus text metrics for operational scraping. */
@ApiTags('observability')
@Controller('metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get()
  @UseGuards(MetricsAuthGuard)
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Expose Prometheus text metrics' })
  @ApiOkResponse({
    description: 'Prometheus text exposition metrics',
    schema: { type: 'string' },
  })
  getMetrics(): Promise<string> {
    return this.metrics.renderPrometheus();
  }
}
