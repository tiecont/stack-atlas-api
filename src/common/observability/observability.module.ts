import {
  Global,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { MetricsAuthGuard } from './metrics-auth.guard';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';
import {
  type HttpRequestTelemetry,
  type ObservabilitySink,
  registerObservabilitySink,
  unregisterObservabilitySink,
} from './observability-sink';
import {
  DEFAULT_LOG_WRITER,
  LOG_WRITER,
  StructuredLoggerService,
} from './structured-logger.service';

@Global()
@Module({
  imports: [DatabaseModule],
  controllers: [MetricsController],
  providers: [
    MetricsService,
    MetricsAuthGuard,
    { provide: LOG_WRITER, useValue: DEFAULT_LOG_WRITER },
    StructuredLoggerService,
  ],
  exports: [MetricsService, StructuredLoggerService],
})
export class ObservabilityModule
  implements OnModuleInit, OnModuleDestroy, ObservabilitySink
{
  constructor(
    private readonly metrics: MetricsService,
    private readonly logger: StructuredLoggerService,
  ) {}

  onModuleInit(): void {
    registerObservabilitySink(this);
  }

  onModuleDestroy(): void {
    unregisterObservabilitySink(this);
  }

  recordHttpCompletion(telemetry: HttpRequestTelemetry): void {
    this.metrics.recordHttpRequest(
      telemetry.method,
      telemetry.route,
      telemetry.statusCode,
      telemetry.durationMs,
    );

    if (!telemetry.authFailureAlreadyRecorded) {
      if (telemetry.statusCode === 401) {
        this.metrics.recordAuthFailure('unauthenticated');
      } else if (telemetry.statusCode === 403) {
        this.metrics.recordAuthFailure('forbidden');
      }
    }

    this.logger.logAccess({
      requestId: telemetry.requestId,
      correlationId: telemetry.correlationId,
      ...(telemetry.traceparent !== undefined
        ? { traceparent: telemetry.traceparent }
        : {}),
      method: telemetry.method,
      path: telemetry.path,
      statusCode: telemetry.statusCode,
      durationMs: telemetry.durationMs,
      ...(telemetry.accountId !== undefined
        ? { accountId: telemetry.accountId }
        : {}),
    });
  }
}
