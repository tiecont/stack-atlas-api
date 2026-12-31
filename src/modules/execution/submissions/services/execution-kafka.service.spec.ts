import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { ApplicationConfig } from '../../../../config/application-config';
import {
  EXECUTION_KAFKA_TOPICS,
  validateExecutionDlqEvent,
  type ExecutionRequestedEventV1,
  type ExecutionResultEventV1,
} from '../../contracts/execution-contract-v1';
import type { SubmissionsRepository } from '../repositories/submissions.repository';
import {
  SUBMISSION_STATUS,
  StaleSubmissionTransitionError,
  type OutboxEventRecord,
} from '../types/submissions.types';
import {
  ExecutionKafkaService,
  type ExecutionKafkaTransportFactory,
  type KafkaConsumerClient,
  type KafkaProducerClient,
} from './execution-kafka.service';
import type { SubmissionResultService } from './submission-result.service';

const requestedFixture = JSON.parse(
  readFileSync(
    resolve(
      process.cwd(),
      'test/fixtures/execution/execution-requested-v1.json',
    ),
    'utf8',
  ),
) as ExecutionRequestedEventV1;

const resultFixture = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'test/fixtures/execution/execution-result-v1.json'),
    'utf8',
  ),
) as ExecutionResultEventV1;

function createConfigService(
  brokers: string[],
  overrides?: { outboxRelayEnabled?: boolean; outboxRelayOnly?: boolean },
): ConfigService {
  const application: ApplicationConfig = {
    environment: 'test',
    port: 3000,
    database: {
      url: 'postgresql://stack_atlas:test@127.0.0.1:5432/stack_atlas_test',
      poolMax: 2,
    },
    http: { apiPrefix: 'api/v1', corsOrigins: [] },
    session: {
      cookieName: 'stack_atlas_session',
      cookiePath: '/api/v1',
      ttlSeconds: 3600,
      secure: false,
    },
    kafka: {
      brokers,
      clientId: 'stack-atlas-api',
      consumerGroupId: 'stack-atlas-api-execution-results',
      outboxPollIntervalMs: 60_000,
      outboxBatchSize: 20,
      outboxRelayEnabled: overrides?.outboxRelayEnabled ?? true,
      outboxRelayOnly: overrides?.outboxRelayOnly ?? false,
    },
  };
  return {
    getOrThrow: vi.fn().mockReturnValue(application),
  } as unknown as ConfigService;
}

function createTransport() {
  const producer: KafkaProducerClient = {
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    send: vi.fn().mockResolvedValue(undefined),
  };
  const consumer: KafkaConsumerClient = {
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue(undefined),
    run: vi.fn().mockResolvedValue(undefined),
  };
  const factory: ExecutionKafkaTransportFactory = {
    create: vi.fn().mockReturnValue({ producer, consumer }),
  };
  return { producer, consumer, factory };
}

describe('ExecutionKafkaService', () => {
  it('stays completely inactive when KAFKA_BROKERS is empty', async () => {
    const repository = {
      processOutboxBatch: vi.fn(),
    } as unknown as SubmissionsRepository;
    const resultService = {
      applyResultEvent: vi.fn(),
    } as unknown as SubmissionResultService;
    const { factory } = createTransport();

    const service = new ExecutionKafkaService(
      createConfigService([]),
      repository,
      resultService,
      factory,
    );

    expect(service.isEnabled()).toBe(false);
    await service.onModuleInit();
    const relayResult = await service.relayOutboxBatch();
    await service.onModuleDestroy();

    expect(relayResult).toEqual({ claimed: 0, published: 0, failed: 0 });
    expect(factory.create).not.toHaveBeenCalled();
    expect(repository.processOutboxBatch).not.toHaveBeenCalled();
  });

  it('relays outbox events to execution.requested.v1 when enabled', async () => {
    const outboxEvent: OutboxEventRecord = {
      id: requestedFixture.event_id,
      eventType: EXECUTION_KAFKA_TOPICS.requested,
      aggregateType: 'submission',
      aggregateId: requestedFixture.data.submission_id,
      partitionKey: requestedFixture.data.submission_id,
      payload: requestedFixture,
      publishedAt: null,
      attempts: 0,
      lastError: null,
      createdAt: new Date('2026-12-12T14:00:00.000Z'),
    };
    const repository = {
      processOutboxBatch: vi
        .fn()
        .mockImplementation(
          async (
            _batchSize: number,
            publish: (event: OutboxEventRecord) => Promise<void>,
          ) => {
            await publish(outboxEvent);
            return { claimed: 1, published: 1, failed: 0 };
          },
        ),
    } as unknown as SubmissionsRepository;
    const resultService = {
      applyResultEvent: vi.fn(),
    } as unknown as SubmissionResultService;
    const { producer, consumer, factory } = createTransport();

    const service = new ExecutionKafkaService(
      createConfigService(['127.0.0.1:9092']),
      repository,
      resultService,
      factory,
    );

    await service.onModuleInit();
    const outcome = await service.relayOutboxBatch();
    await service.onModuleDestroy();

    expect(consumer.subscribe).toHaveBeenCalledWith({
      topic: EXECUTION_KAFKA_TOPICS.result,
      fromBeginning: true,
    });
    expect(outcome).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(producer.send).toHaveBeenCalledWith({
      topic: EXECUTION_KAFKA_TOPICS.requested,
      messages: [
        {
          key: requestedFixture.data.submission_id,
          value: JSON.stringify(requestedFixture),
          headers: {
            event_id: requestedFixture.event_id,
            correlation_id: requestedFixture.correlation_id,
            causation_id: requestedFixture.causation_id,
            traceparent: requestedFixture.traceparent,
          },
        },
      ],
    });
  });

  it('routes invalid or stale result messages to execution.dlq.v1 with canonical 14-field envelope without crashing', async () => {
    const repository = {
      processOutboxBatch: vi.fn(),
    } as unknown as SubmissionsRepository;
    const resultService = {
      applyResultEvent: vi
        .fn()
        .mockRejectedValueOnce(
          new StaleSubmissionTransitionError(
            SUBMISSION_STATUS.PASSED,
            SUBMISSION_STATUS.FAILED,
          ),
        ),
    } as unknown as SubmissionResultService;
    const { producer, factory } = createTransport();

    const service = new ExecutionKafkaService(
      createConfigService(['127.0.0.1:9092']),
      repository,
      resultService,
      factory,
    );
    await service.onModuleInit();

    await service.handleResultMessage(Buffer.from('{not-json'), {
      topic: EXECUTION_KAFKA_TOPICS.result,
      partition: 0,
      offset: '1',
    });
    await service.handleResultMessage(
      Buffer.from(JSON.stringify(resultFixture)),
      {
        topic: EXECUTION_KAFKA_TOPICS.result,
        partition: 0,
        offset: '2',
      },
    );
    await service.onModuleDestroy();

    expect(producer.send).toHaveBeenCalledTimes(2);
    const firstSend = (producer.send as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as { topic: string; messages: Array<{ value: string }> };
    expect(firstSend.topic).toBe(EXECUTION_KAFKA_TOPICS.dlq);
    const parsedDlq = validateExecutionDlqEvent(
      JSON.parse(firstSend.messages[0]!.value),
    );
    expect(parsedDlq.failure_class).toBe('invalid_json');
    expect(parsedDlq.producer).toBe('stack-atlas-api');
    expect(
      Buffer.from(parsedDlq.original_value_base64, 'base64').toString('utf8'),
    ).toBe('{not-json');
  });

  it('starts degraded without crashing when Kafka broker is unreachable on startup', async () => {
    const repository = {
      processOutboxBatch: vi.fn(),
      reapStuckSubmissions: vi.fn().mockResolvedValue(0),
    } as unknown as SubmissionsRepository;
    const resultService = {
      applyResultEvent: vi.fn(),
    } as unknown as SubmissionResultService;
    const { producer, factory } = createTransport();
    (producer.connect as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('ECONNREFUSED'),
    );

    const service = new ExecutionKafkaService(
      createConfigService(['127.0.0.1:19999']),
      repository,
      resultService,
      factory,
    );
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(service.getHealthStatus()).toBe('degraded');
    await service.onModuleDestroy();
  });

  it('honors OUTBOX_RELAY_ENABLED=false and OUTBOX_RELAY_ONLY=true process split flags', async () => {
    const repository = {
      processOutboxBatch: vi
        .fn()
        .mockResolvedValue({ claimed: 0, published: 0, failed: 0 }),
      reapStuckSubmissions: vi.fn().mockResolvedValue(0),
    } as unknown as SubmissionsRepository;
    const resultService = {
      applyResultEvent: vi.fn(),
    } as unknown as SubmissionResultService;

    // 1. OUTBOX_RELAY_ENABLED=false -> consumer subscribes, relayOutboxBatch is a no-op
    const apiTransport = createTransport();
    const apiService = new ExecutionKafkaService(
      createConfigService(['127.0.0.1:9092'], {
        outboxRelayEnabled: false,
        outboxRelayOnly: false,
      }),
      repository,
      resultService,
      apiTransport.factory,
    );
    await apiService.onModuleInit();
    expect(apiTransport.consumer.subscribe).toHaveBeenCalledTimes(1);
    const noRelay = await apiService.relayOutboxBatch();
    expect(noRelay).toEqual({ claimed: 0, published: 0, failed: 0 });
    expect(repository.processOutboxBatch).not.toHaveBeenCalled();
    await apiService.onModuleDestroy();

    // 2. OUTBOX_RELAY_ONLY=true -> consumer is NOT started, relay runs
    const relayTransport = createTransport();
    const relayService = new ExecutionKafkaService(
      createConfigService(['127.0.0.1:9092'], {
        outboxRelayEnabled: true,
        outboxRelayOnly: true,
      }),
      repository,
      resultService,
      relayTransport.factory,
    );
    await relayService.onModuleInit();
    expect(relayTransport.consumer.connect).not.toHaveBeenCalled();
    expect(relayTransport.consumer.subscribe).not.toHaveBeenCalled();
    await relayService.relayOutboxBatch();
    expect(repository.processOutboxBatch).toHaveBeenCalledTimes(1);
    await relayService.onModuleDestroy();
  });
});
