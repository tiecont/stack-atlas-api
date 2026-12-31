import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MetricsService } from '../../../common/observability/metrics.service';
import { getApplicationConfig } from '../../../config/application-config';
import { AuditRepository } from '../../audit/repositories/audit.repository';
import {
  SubmissionEventsService,
  type SubmissionStatusEventPayload,
} from '../../execution/submissions/services/submission-events.service';
import {
  createActivityHeatmapProjectorConsumer,
  createAuditLedgerProjectorConsumer,
  createDashboardProjectorConsumer,
  createNotificationInboxProjectorConsumer,
  createOrgAnalyticsProjectorConsumer,
} from '../helpers/cqrs-projectors';
import { NotificationsRepository } from '../repositories/notifications.repository';
import { OutboxRelayRepository } from '../repositories/outbox-relay.repository';
import { NotificationsService } from './notifications.service';
import type {
  DomainEventConsumer,
  DomainOutboxRowRecord,
} from '../types/notifications.types';

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_BATCH_SIZE = 100;

/**
 * Multi-pod safe domain event outbox relay (`CRIT-07`).
 * - Honors `OUTBOX_RELAY_ENABLED` / `OUTBOX_RELAY_ONLY` parity with `ExecutionKafkaService`.
 * - Claims batches via `FOR UPDATE SKIP LOCKED` with a 30s lease (no long DB locks).
 * - Executes each registered consumer idempotently via `domain_event_deliveries` and
 *   per-account `pg_advisory_xact_lock(hashtext(account_id))`.
 * - Exponentially backs off failures up to 60s and dead-letters after 10 attempts.
 */
@Injectable()
export class DomainEventRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DomainEventRelayService.name);
  private readonly consumers = new Map<string, DomainEventConsumer>();
  private readonly relayEnabled: boolean;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly isTestEnvironment: boolean;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private inFlightRelay: Promise<{
    claimed: number;
    dispatched: number;
    failed: number;
    deadLettered: number;
  }> | null = null;

  constructor(
    @Inject(OutboxRelayRepository)
    private readonly repository: OutboxRelayRepository,
    @Optional()
    @Inject(ConfigService)
    configService?: ConfigService,
    @Optional()
    @Inject(SubmissionEventsService)
    private readonly submissionEvents?: SubmissionEventsService,
    @Optional()
    @Inject(MetricsService)
    private readonly metrics?: MetricsService,
    @Optional()
    @Inject(NotificationsRepository)
    private readonly notificationsRepo?: NotificationsRepository,
    @Optional()
    @Inject(NotificationsService)
    private readonly notificationsService?: NotificationsService,
    @Optional()
    @Inject(AuditRepository)
    private readonly auditRepository?: AuditRepository,
  ) {
    let relayEnabled = true;
    let pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
    let batchSize = DEFAULT_BATCH_SIZE;
    let isTestEnv = process.env['NODE_ENV'] === 'test';

    if (configService) {
      try {
        const appConfig = getApplicationConfig(configService);
        relayEnabled =
          appConfig.kafka.outboxRelayOnly === true ||
          appConfig.kafka.outboxRelayEnabled !== false;
        pollIntervalMs = appConfig.kafka.outboxPollIntervalMs;
        batchSize = Math.min(100, Math.max(1, appConfig.kafka.outboxBatchSize));
        isTestEnv = appConfig.environment === 'test';
      } catch {
        // Fallback to defaults in standalone unit tests.
      }
    }

    this.relayEnabled = relayEnabled;
    this.pollIntervalMs = Math.max(100, pollIntervalMs);
    this.batchSize = batchSize;
    this.isTestEnvironment = isTestEnv;

    if (this.submissionEvents) {
      this.registerConsumer(
        createRedisSseBroadcasterConsumer(this.submissionEvents),
      );
    }
    this.registerConsumer(createActivityHeatmapProjectorConsumer());
    this.registerConsumer(createDashboardProjectorConsumer());
    this.registerConsumer(createOrgAnalyticsProjectorConsumer());
    if (this.notificationsRepo) {
      this.registerConsumer(
        createNotificationInboxProjectorConsumer(
          this.notificationsRepo,
          this.notificationsService,
        ),
      );
    }
    if (this.auditRepository) {
      this.registerConsumer(
        createAuditLedgerProjectorConsumer(this.auditRepository),
      );
    }
  }

  isRelayEnabled(): boolean {
    return this.relayEnabled;
  }

  registerConsumer(consumer: DomainEventConsumer): void {
    this.consumers.set(consumer.name, consumer);
  }

  listConsumerNames(): string[] {
    return [...this.consumers.keys()];
  }

  onModuleInit(): void {
    if (!this.relayEnabled || this.isTestEnvironment) {
      return;
    }
    this.startPolling();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.inFlightRelay) {
      await this.inFlightRelay.catch(() => undefined);
    }
  }

  startPolling(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.relayBatch().catch((error: unknown) => {
        this.logger.warn(
          `Domain outbox relay cycle failed: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      });
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  async relayBatch(batchSize = this.batchSize): Promise<{
    claimed: number;
    dispatched: number;
    failed: number;
    deadLettered: number;
  }> {
    if (!this.relayEnabled || this.inFlightRelay) {
      return { claimed: 0, dispatched: 0, failed: 0, deadLettered: 0 };
    }

    const run = this.executeBatch(batchSize).finally(() => {
      this.inFlightRelay = null;
    });
    this.inFlightRelay = run;
    return run;
  }

  private async executeBatch(batchSize: number): Promise<{
    claimed: number;
    dispatched: number;
    failed: number;
    deadLettered: number;
  }> {
    const claimed = await this.repository.claimDomainEventBatch(batchSize);
    let dispatched = 0;
    let failed = 0;
    let deadLettered = 0;

    for (const event of claimed) {
      try {
        const matchingConsumers = [...this.consumers.values()].filter(
          (consumer) =>
            consumer.eventTypes === '*' ||
            consumer.eventTypes.includes(event.eventType),
        );

        for (const consumer of matchingConsumers) {
          const lockAccountId = consumer.lockByAccount
            ? event.actorAccountId
            : null;
          await this.repository.executeConsumerIdempotently(
            event.id,
            consumer.name,
            lockAccountId,
            (txClient) => consumer.handle(event, txClient),
          );
        }

        await this.repository.markDomainEventDispatched(event.id);
        dispatched += 1;
      } catch (error) {
        const message =
          error instanceof Error && error.message.trim().length > 0
            ? error.message.trim()
            : 'Domain event consumer failed.';
        const failure = await this.repository.recordDomainEventFailure(
          event.id,
          event.attemptCount,
          message,
        );
        failed += 1;
        if (failure.deadLettered) {
          deadLettered += 1;
          this.metrics?.recordDomainOutboxDeadLetter();
          this.logger.error(
            JSON.stringify({
              event: 'domain_outbox_dead_lettered',
              eventId: event.id,
              eventType: event.eventType,
              aggregateId: event.aggregateId,
              error: message,
            }),
          );
        }
      }
    }

    return {
      claimed: claimed.length,
      dispatched,
      failed,
      deadLettered,
    };
  }
}

function createRedisSseBroadcasterConsumer(
  submissionEvents: SubmissionEventsService,
): DomainEventConsumer {
  return {
    name: 'redis-sse-broadcaster',
    eventTypes: [
      'execution.submission_completed.v1',
      'execution.submission_reaped.v1',
    ],
    lockByAccount: false,
    async handle(event: DomainOutboxRowRecord): Promise<void> {
      const p = event.payload;
      const submissionId =
        typeof p['submissionId'] === 'string'
          ? p['submissionId']
          : event.aggregateId;
      const status =
        event.eventType === 'execution.submission_reaped.v1'
          ? 'SYSTEM_ERROR'
          : typeof p['status'] === 'string'
            ? p['status']
            : 'SYSTEM_ERROR';

      const ssePayload: SubmissionStatusEventPayload = {
        eventId: event.id,
        id: submissionId,
        submissionId,
        executionId:
          typeof p['executionId'] === 'string' ? p['executionId'] : '',
        executionMode:
          p['executionMode'] === 'scratchpad' ? 'scratchpad' : 'graded',
        exerciseId: typeof p['exerciseId'] === 'string' ? p['exerciseId'] : '',
        exerciseVersion:
          typeof p['exerciseVersion'] === 'string' ? p['exerciseVersion'] : '',
        runtime:
          typeof p['runtime'] === 'string'
            ? (p['runtime'] as SubmissionStatusEventPayload['runtime'])
            : 'go',
        status: status as SubmissionStatusEventPayload['status'],
        exitCode: typeof p['exitCode'] === 'number' ? p['exitCode'] : -1,
        stdout: typeof p['stdout'] === 'string' ? p['stdout'] : '',
        stderr:
          typeof p['stderr'] === 'string'
            ? p['stderr']
            : typeof p['reason'] === 'string'
              ? p['reason']
              : '',
        stdoutTruncated: Boolean(p['stdoutTruncated']),
        stderrTruncated: Boolean(p['stderrTruncated']),
        durationMs:
          typeof p['durationMs'] === 'number' ? p['durationMs'] : null,
        testSummary:
          typeof p['testSummary'] === 'object' && p['testSummary'] !== null
            ? (p['testSummary'] as SubmissionStatusEventPayload['testSummary'])
            : null,
        createdAt:
          typeof p['createdAt'] === 'string'
            ? p['createdAt']
            : event.occurredAt.toISOString(),
        updatedAt:
          typeof p['updatedAt'] === 'string'
            ? p['updatedAt']
            : event.occurredAt.toISOString(),
        completedAt:
          typeof p['completedAt'] === 'string'
            ? p['completedAt']
            : event.occurredAt.toISOString(),
      };

      submissionEvents.publishPayload(submissionId, ssePayload);
    },
  };
}
