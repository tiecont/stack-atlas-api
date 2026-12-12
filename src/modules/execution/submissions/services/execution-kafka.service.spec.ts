import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { ApplicationConfig } from '../../../../config/application-config';
import {
  EXECUTION_KAFKA_TOPICS,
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

function createConfigService(brokers: string[]): ConfigService {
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
      fromBeginning: false,
    });
    expect(outcome).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(producer.send).toHaveBeenCalledWith({
      topic: EXECUTION_KAFKA_TOPICS.requested,
      messages: [
        {
          key: requestedFixture.data.submission_id,
          value: JSON.stringify(requestedFixture),
          headers: {
            'event-id': requestedFixture.event_id,
            'correlation-id': requestedFixture.correlation_id,
            traceparent: requestedFixture.traceparent,
          },
        },
      ],
    });
  });

  it('routes invalid or stale result messages to execution.dlq.v1 without crashing', async () => {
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
    expect(producer.send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        topic: EXECUTION_KAFKA_TOPICS.dlq,
      }),
    );
    expect(producer.send).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        topic: EXECUTION_KAFKA_TOPICS.dlq,
      }),
    );
  });
});
