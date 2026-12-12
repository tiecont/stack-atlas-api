import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, type EachMessagePayload } from 'kafkajs';
import {
  getApplicationConfig,
  type KafkaExecutionConfig,
} from '../../../../config/application-config';
import {
  EXECUTION_KAFKA_TOPICS,
  ExecutionContractValidationError,
} from '../../contracts/execution-contract-v1';
import { SubmissionsRepository } from '../repositories/submissions.repository';
import {
  ExecutionJobMismatchError,
  StaleSubmissionTransitionError,
  SubmissionNotFoundError,
  type OutboxEventRecord,
} from '../types/submissions.types';
import { SubmissionResultService } from './submission-result.service';

export const EXECUTION_KAFKA_TRANSPORT_FACTORY = Symbol(
  'EXECUTION_KAFKA_TRANSPORT_FACTORY',
);

export interface KafkaProducerClient {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  send(record: {
    topic: string;
    messages: Array<{
      key?: string | null;
      value: string | Buffer | null;
      headers?: Record<string, string>;
    }>;
  }): Promise<unknown>;
}

export interface KafkaConsumerClient {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  subscribe(subscription: {
    topic: string;
    fromBeginning?: boolean;
  }): Promise<void>;
  run(config: {
    eachMessage: (payload: {
      topic: string;
      partition: number;
      message: {
        key?: Buffer | null;
        value: Buffer | null;
        offset: string;
      };
    }) => Promise<void>;
  }): Promise<void>;
}

export interface ExecutionKafkaTransportFactory {
  create(config: KafkaExecutionConfig): {
    producer: KafkaProducerClient;
    consumer: KafkaConsumerClient;
  };
}

export interface KafkaMessageContext {
  topic?: string;
  partition?: number;
  offset?: string;
}

const DEFAULT_TRANSPORT_FACTORY: ExecutionKafkaTransportFactory = {
  create(config: KafkaExecutionConfig) {
    const kafka = new Kafka({
      clientId: config.clientId,
      brokers: config.brokers,
    });
    return {
      producer: kafka.producer(),
      consumer: kafka.consumer({ groupId: config.consumerGroupId }),
    };
  },
};

/** Optional Kafka outbox relay and result consumer, active only when `KAFKA_BROKERS` is set. */
@Injectable()
export class ExecutionKafkaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExecutionKafkaService.name);
  private readonly kafkaConfig: KafkaExecutionConfig;
  private readonly transportFactory: ExecutionKafkaTransportFactory;
  private producer: KafkaProducerClient | null = null;
  private consumer: KafkaConsumerClient | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private isRelaying = false;

  constructor(
    configService: ConfigService,
    @Inject(SubmissionsRepository)
    private readonly repository: SubmissionsRepository,
    @Inject(SubmissionResultService)
    private readonly submissionResultService: SubmissionResultService,
    @Optional()
    @Inject(EXECUTION_KAFKA_TRANSPORT_FACTORY)
    transportFactory?: ExecutionKafkaTransportFactory,
  ) {
    this.kafkaConfig = getApplicationConfig(configService).kafka;
    this.transportFactory = transportFactory ?? DEFAULT_TRANSPORT_FACTORY;
  }

  isEnabled(): boolean {
    return this.kafkaConfig.brokers.length > 0;
  }

  async onModuleInit(): Promise<void> {
    if (!this.isEnabled()) {
      return;
    }
    await this.start();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    await this.consumer?.disconnect().catch((error: unknown) => {
      this.logger.warn(
        `Failed to disconnect Kafka consumer cleanly: ${errorMessage(error)}`,
      );
    });
    await this.producer?.disconnect().catch((error: unknown) => {
      this.logger.warn(
        `Failed to disconnect Kafka producer cleanly: ${errorMessage(error)}`,
      );
    });
    this.consumer = null;
    this.producer = null;
  }

  async start(): Promise<void> {
    if (!this.isEnabled() || this.producer || this.consumer) {
      return;
    }

    const transport = this.transportFactory.create(this.kafkaConfig);
    this.producer = transport.producer;
    this.consumer = transport.consumer;

    await this.producer.connect();
    await this.consumer.connect();
    await this.consumer.subscribe({
      topic: EXECUTION_KAFKA_TOPICS.result,
      fromBeginning: false,
    });
    await this.consumer.run({
      eachMessage: async (payload: EachMessagePayload) => {
        await this.handleResultMessage(payload.message.value, {
          topic: payload.topic,
          partition: payload.partition,
          offset: payload.message.offset,
        });
      },
    });

    this.pollTimer = setInterval(() => {
      void this.relayOutboxBatch();
    }, this.kafkaConfig.outboxPollIntervalMs);
    this.pollTimer.unref?.();
  }

  async relayOutboxBatch(): Promise<{
    claimed: number;
    published: number;
    failed: number;
  }> {
    if (!this.isEnabled() || !this.producer || this.isRelaying) {
      return { claimed: 0, published: 0, failed: 0 };
    }

    const activeProducer = this.producer;
    this.isRelaying = true;
    try {
      return await this.repository.processOutboxBatch(
        this.kafkaConfig.outboxBatchSize,
        async (event) => {
          await this.publishOutboxEvent(activeProducer, event);
        },
      );
    } finally {
      this.isRelaying = false;
    }
  }

  async handleResultMessage(
    rawValue: string | Buffer | null,
    context: KafkaMessageContext = {},
  ): Promise<void> {
    if (rawValue === null) {
      await this.sendToDlq(
        null,
        'empty_message',
        'Message payload is null.',
        context,
      );
      return;
    }

    const rawText =
      typeof rawValue === 'string' ? rawValue : rawValue.toString('utf8');

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch {
      await this.sendToDlq(
        null,
        'invalid_json',
        'Payload is not valid JSON.',
        context,
      );
      return;
    }

    try {
      await this.submissionResultService.applyResultEvent(parsed);
    } catch (error) {
      const classification = classifyDlqFailure(error);
      if (!classification) {
        throw error;
      }
      await this.sendToDlq(
        parsed,
        classification,
        errorMessage(error),
        context,
      );
    }
  }

  private async publishOutboxEvent(
    producer: KafkaProducerClient,
    event: OutboxEventRecord,
  ): Promise<void> {
    const headers: Record<string, string> = {
      'event-id': event.payload.event_id,
      'correlation-id': event.payload.correlation_id,
    };
    if (event.payload.traceparent) {
      headers['traceparent'] = event.payload.traceparent;
    }

    await producer.send({
      topic: EXECUTION_KAFKA_TOPICS.requested,
      messages: [
        {
          key: event.partitionKey,
          value: JSON.stringify(event.payload),
          headers,
        },
      ],
    });
  }

  private async sendToDlq(
    rawPayload: unknown,
    classification: string,
    reason: string,
    context: KafkaMessageContext,
  ): Promise<void> {
    const metadata = extractMetadata(rawPayload);
    this.logger.warn(
      JSON.stringify({
        event: 'execution_result_dlq',
        classification,
        eventId: metadata.eventId,
        submissionId: metadata.submissionId,
        correlationId: metadata.correlationId,
        topic: context.topic ?? EXECUTION_KAFKA_TOPICS.result,
        partition: context.partition,
        offset: context.offset,
      }),
    );

    if (!this.producer) {
      return;
    }

    await this.producer.send({
      topic: EXECUTION_KAFKA_TOPICS.dlq,
      messages: [
        {
          key: metadata.submissionId ?? null,
          value: JSON.stringify({
            classification,
            reason: reason.slice(0, 500),
            source_topic: context.topic ?? EXECUTION_KAFKA_TOPICS.result,
            source_partition: context.partition ?? null,
            source_offset: context.offset ?? null,
            event_id: metadata.eventId,
            submission_id: metadata.submissionId,
            correlation_id: metadata.correlationId,
            occurred_at: new Date().toISOString(),
          }),
        },
      ],
    });
  }
}

function classifyDlqFailure(error: unknown): string | null {
  if (error instanceof ExecutionContractValidationError) {
    return 'invalid_contract';
  }
  if (error instanceof StaleSubmissionTransitionError) {
    return 'stale_transition';
  }
  if (error instanceof SubmissionNotFoundError) {
    return 'submission_not_found';
  }
  if (error instanceof ExecutionJobMismatchError) {
    return 'execution_job_mismatch';
  }
  return null;
}

function extractMetadata(value: unknown): {
  eventId: string | null;
  submissionId: string | null;
  correlationId: string | null;
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { eventId: null, submissionId: null, correlationId: null };
  }
  const record = value as Record<string, unknown>;
  const data =
    typeof record['data'] === 'object' &&
    record['data'] !== null &&
    !Array.isArray(record['data'])
      ? (record['data'] as Record<string, unknown>)
      : null;

  return {
    eventId: typeof record['event_id'] === 'string' ? record['event_id'] : null,
    submissionId:
      data && typeof data['submission_id'] === 'string'
        ? data['submission_id']
        : null,
    correlationId:
      typeof record['correlation_id'] === 'string'
        ? record['correlation_id']
        : null,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}
