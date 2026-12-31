import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, type EachMessagePayload, type SASLOptions } from 'kafkajs';
import { MetricsService } from '../../../../common/observability/metrics.service';
import {
  getApplicationConfig,
  type KafkaExecutionConfig,
} from '../../../../config/application-config';
import {
  EXECUTION_CONTRACT_LIMITS_V1,
  EXECUTION_CONTRACT_SCHEMA_VERSION,
  EXECUTION_KAFKA_TOPICS,
  EXECUTION_PRODUCERS,
  ExecutionContractValidationError,
  validateExecutionDlqEvent,
  type ExecutionDlqEventV1,
  type ExecutionDlqExtractedV1,
  type ExecutionDlqHeaderV1,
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

export type KafkaConnectionStatus =
  'disabled' | 'connecting' | 'connected' | 'degraded';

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
        headers?: Record<
          string,
          string | Buffer | Array<string | Buffer> | undefined
        >;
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
  key?: Buffer | string | null;
  headers?: Record<
    string,
    string | Buffer | Array<string | Buffer> | undefined
  >;
}

let kafkaJsThrottleTimerPatched = false;

/**
 * Guards against upstream kafkajs@2.2.4 RequestQueue.scheduleCheckPendingRequests
 * passing `this.throttledUntil - Date.now()` (< 0 when unthrottled) to `setTimeout`,
 * which triggers Node 22+ `TimeoutNegativeWarning` on startup.
 */
function ensureKafkaJsNonNegativeThrottleTimeout(): void {
  if (kafkaJsThrottleTimerPatched) return;
  kafkaJsThrottleTimerPatched = true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const RequestQueue = require('kafkajs/src/network/requestQueue') as {
      prototype?: {
        scheduleCheckPendingRequests?: (this: {
          throttledUntil: number;
          throttleCheckTimeoutId: ReturnType<typeof setTimeout> | null;
          pending: unknown[];
          checkPendingRequests: () => void;
        }) => void;
      };
    };
    const proto = RequestQueue?.prototype;
    if (proto && typeof proto.scheduleCheckPendingRequests === 'function') {
      proto.scheduleCheckPendingRequests = function clampedSchedule() {
        let scheduleAt = Math.max(0, this.throttledUntil - Date.now());
        if (!this.throttleCheckTimeoutId) {
          if (this.pending.length > 0 && scheduleAt === 0) {
            scheduleAt = 100;
          }
          this.throttleCheckTimeoutId = setTimeout(
            () => {
              this.throttleCheckTimeoutId = null;
              this.checkPendingRequests();
            },
            Math.max(0, scheduleAt),
          );
        }
      };
    }
  } catch {
    // Ignore if kafkajs internal module path changes in a future upgrade.
  }
}

const DEFAULT_TRANSPORT_FACTORY: ExecutionKafkaTransportFactory = {
  create(config: KafkaExecutionConfig) {
    ensureKafkaJsNonNegativeThrottleTimeout();
    const ssl = config.tls?.enabled
      ? {
          rejectUnauthorized: config.tls.rejectUnauthorized,
          ...(config.tls.caFile
            ? { ca: [readFileSync(config.tls.caFile, 'utf8')] }
            : {}),
        }
      : undefined;

    let sasl: SASLOptions | undefined;
    if (config.sasl) {
      sasl = {
        mechanism: config.sasl.mechanism,
        username: config.sasl.username,
        password: config.sasl.password,
      };
    }

    const kafka = new Kafka({
      clientId: config.clientId,
      brokers: config.brokers,
      ...(ssl !== undefined ? { ssl } : {}),
      ...(sasl !== undefined ? { sasl } : {}),
    });
    return {
      producer: kafka.producer(),
      consumer: kafka.consumer({ groupId: config.consumerGroupId }),
    };
  },
};

const REAPER_INTERVAL_MS = 30_000;
const INITIAL_RECONNECT_DELAY_MS = 2_000;
const MAX_RECONNECT_DELAY_MS = 30_000;

/** Optional Kafka outbox relay, result consumer, DLQ quarantine producer, and stuck-job reaper. */
@Injectable()
export class ExecutionKafkaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExecutionKafkaService.name);
  private readonly kafkaConfig: KafkaExecutionConfig;
  private readonly transportFactory: ExecutionKafkaTransportFactory;
  private producer: KafkaProducerClient | null = null;
  private consumer: KafkaConsumerClient | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private reaperTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private isDestroying = false;
  private inFlightRelay: Promise<{
    claimed: number;
    published: number;
    failed: number;
  }> | null = null;
  private connectionStatus: KafkaConnectionStatus = 'disabled';

  constructor(
    configService: ConfigService,
    @Inject(SubmissionsRepository)
    private readonly repository: SubmissionsRepository,
    @Inject(SubmissionResultService)
    private readonly submissionResultService: SubmissionResultService,
    @Optional()
    @Inject(EXECUTION_KAFKA_TRANSPORT_FACTORY)
    transportFactory?: ExecutionKafkaTransportFactory,
    @Optional()
    @Inject(MetricsService)
    private readonly metrics?: MetricsService,
  ) {
    this.kafkaConfig = getApplicationConfig(configService).kafka;
    this.transportFactory = transportFactory ?? DEFAULT_TRANSPORT_FACTORY;
    this.connectionStatus = this.isEnabled() ? 'connecting' : 'disabled';
  }

  isEnabled(): boolean {
    return this.kafkaConfig.brokers.length > 0;
  }

  getHealthStatus(): KafkaConnectionStatus {
    return this.connectionStatus;
  }

  isOutboxRelayEnabled(): boolean {
    return (
      this.kafkaConfig.outboxRelayOnly === true ||
      this.kafkaConfig.outboxRelayEnabled !== false
    );
  }

  isResultConsumerEnabled(): boolean {
    return this.kafkaConfig.outboxRelayOnly !== true;
  }

  async onModuleInit(): Promise<void> {
    if (!this.isEnabled()) {
      this.connectionStatus = 'disabled';
      return;
    }
    if (this.isOutboxRelayEnabled()) {
      this.startReaperTimer();
    }
    try {
      await this.start();
    } catch (error) {
      this.connectionStatus = 'degraded';
      this.logger.warn(
        `Kafka unavailable during API startup (continuing degraded with retry backoff): ${errorMessage(error)}`,
      );
      this.scheduleReconnect();
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.isDestroying = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.inFlightRelay) {
      await this.inFlightRelay.catch(() => undefined);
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

    this.connectionStatus = 'connecting';
    const transport = this.transportFactory.create(this.kafkaConfig);
    const runConsumer = this.isResultConsumerEnabled();
    const runRelay = this.isOutboxRelayEnabled();
    try {
      await transport.producer.connect();
      if (runConsumer) {
        await transport.consumer.connect();
        await transport.consumer.subscribe({
          topic: EXECUTION_KAFKA_TOPICS.result,
          fromBeginning: true,
        });
        await transport.consumer.run({
          eachMessage: async (payload: EachMessagePayload) => {
            await this.handleResultMessage(payload.message.value, {
              topic: payload.topic,
              partition: payload.partition,
              offset: payload.message.offset,
              key: payload.message.key ?? null,
              headers: payload.message.headers,
            });
          },
        });
      }
    } catch (error) {
      if (runConsumer) {
        await transport.consumer.disconnect().catch(() => undefined);
      }
      await transport.producer.disconnect().catch(() => undefined);
      throw error;
    }

    this.producer = transport.producer;
    this.consumer = runConsumer ? transport.consumer : null;
    this.reconnectAttempt = 0;
    this.connectionStatus = 'connected';

    if (runRelay) {
      this.pollTimer = setInterval(
        () => {
          void this.relayOutboxBatch();
        },
        Math.max(1, this.kafkaConfig.outboxPollIntervalMs),
      );
      this.pollTimer.unref?.();
    }
  }

  async relayOutboxBatch(): Promise<{
    claimed: number;
    published: number;
    failed: number;
  }> {
    if (
      !this.isEnabled() ||
      !this.isOutboxRelayEnabled() ||
      !this.producer ||
      this.inFlightRelay
    ) {
      return { claimed: 0, published: 0, failed: 0 };
    }

    const activeProducer = this.producer;
    const run = this.repository
      .processOutboxBatch(this.kafkaConfig.outboxBatchSize, async (event) => {
        try {
          await this.publishOutboxEvent(activeProducer, event);
        } catch (error) {
          this.metrics?.recordOutboxPublishFailure();
          throw error;
        }
      })
      .finally(() => {
        this.inFlightRelay = null;
      });

    this.inFlightRelay = run;
    return run;
  }

  async handleResultMessage(
    rawValue: string | Buffer | null,
    context: KafkaMessageContext = {},
  ): Promise<void> {
    const rawBuffer =
      rawValue === null
        ? Buffer.alloc(0)
        : typeof rawValue === 'string'
          ? Buffer.from(rawValue, 'utf8')
          : rawValue;

    if (rawValue === null) {
      await this.sendToDlq(
        rawBuffer,
        null,
        'empty_message',
        'Message payload is null.',
        context,
      );
      return;
    }

    const rawText = rawBuffer.toString('utf8');

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch {
      await this.sendToDlq(
        rawBuffer,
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
        rawBuffer,
        parsed,
        classification,
        errorMessage(error),
        context,
      );
    }
  }

  private startReaperTimer(): void {
    if (this.reaperTimer) return;
    this.reaperTimer = setInterval(
      () => {
        void this.repository
          .reapStuckSubmissions?.(120)
          .catch((error: unknown) => {
            this.logger.warn(
              `Stuck-submission reaper sweep failed: ${errorMessage(error)}`,
            );
          });
      },
      Math.max(1, REAPER_INTERVAL_MS),
    );
    this.reaperTimer.unref?.();
  }

  private scheduleReconnect(): void {
    if (this.isDestroying || this.reconnectTimer) return;
    const delayMs = Math.max(
      0,
      Math.min(
        MAX_RECONNECT_DELAY_MS,
        INITIAL_RECONNECT_DELAY_MS * 2 ** this.reconnectAttempt,
      ),
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(
      () => {
        this.reconnectTimer = null;
        if (this.isDestroying) return;
        void this.start().catch((error: unknown) => {
          this.connectionStatus = 'degraded';
          this.logger.warn(
            `Kafka reconnect attempt ${this.reconnectAttempt} failed: ${errorMessage(error)}`,
          );
          this.scheduleReconnect();
        });
      },
      Math.max(0, delayMs),
    );
    this.reconnectTimer.unref?.();
  }

  private async publishOutboxEvent(
    producer: KafkaProducerClient,
    event: OutboxEventRecord,
  ): Promise<void> {
    const headers: Record<string, string> = {
      event_id: event.payload.event_id,
      correlation_id: event.payload.correlation_id,
    };
    if (event.payload.causation_id) {
      headers['causation_id'] = event.payload.causation_id;
    }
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
    rawBuffer: Buffer,
    parsedPayload: unknown,
    classification: string,
    reason: string,
    context: KafkaMessageContext,
  ): Promise<void> {
    const extracted = extractMetadata(parsedPayload);
    this.logger.warn(
      JSON.stringify({
        event: 'execution_result_dlq',
        classification,
        eventId: extracted.event_id ?? null,
        submissionId: extracted.submission_id ?? null,
        correlationId: extracted.correlation_id ?? null,
        topic: context.topic ?? EXECUTION_KAFKA_TOPICS.result,
        partition: context.partition ?? 0,
        offset: context.offset ?? '0',
      }),
    );

    if (!this.producer) {
      return;
    }

    const maxBytes = EXECUTION_CONTRACT_LIMITS_V1.maxDlqOriginalValueBytes;
    const truncated = rawBuffer.byteLength > maxBytes;
    const boundedRaw = truncated ? rawBuffer.subarray(0, maxBytes) : rawBuffer;
    const parsedOffset =
      context.offset !== undefined && /^\d+$/.test(context.offset)
        ? Number(context.offset)
        : 0;
    const keyBuffer =
      context.key === undefined || context.key === null
        ? null
        : typeof context.key === 'string'
          ? Buffer.from(context.key, 'utf8')
          : context.key;
    const normalizedHeaders = normalizeHeaders(context.headers);

    const hasExtracted = Object.keys(extracted).length > 0;
    const dlqEnvelope: ExecutionDlqEventV1 = validateExecutionDlqEvent({
      event_id: randomUUID(),
      event_type: EXECUTION_KAFKA_TOPICS.dlq,
      schema_version: EXECUTION_CONTRACT_SCHEMA_VERSION,
      occurred_at: new Date().toISOString(),
      producer: EXECUTION_PRODUCERS.api,
      failure_class: classification,
      failure_reason:
        reason
          .trim()
          .slice(0, EXECUTION_CONTRACT_LIMITS_V1.maxDlqFailureReasonLength) ||
        'Unknown error',
      source: {
        topic: context.topic ?? EXECUTION_KAFKA_TOPICS.result,
        partition: context.partition ?? 0,
        offset: parsedOffset,
      },
      ...(hasExtracted ? { extracted } : {}),
      ...(keyBuffer && keyBuffer.byteLength > 0
        ? { original_key_base64: keyBuffer.toString('base64') }
        : {}),
      original_value_base64: boundedRaw.toString('base64'),
      original_value_bytes: rawBuffer.byteLength,
      ...(truncated ? { original_value_truncated: true } : {}),
      ...(normalizedHeaders && normalizedHeaders.length > 0
        ? { original_headers: normalizedHeaders }
        : {}),
    });

    await this.producer.send({
      topic: EXECUTION_KAFKA_TOPICS.dlq,
      messages: [
        {
          key: extracted.submission_id ?? null,
          value: JSON.stringify(dlqEnvelope),
          headers: {
            event_id: dlqEnvelope.event_id,
            ...(extracted.correlation_id
              ? { correlation_id: extracted.correlation_id }
              : {}),
          },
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

function extractMetadata(value: unknown): ExecutionDlqExtractedV1 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const data =
    typeof record['data'] === 'object' &&
    record['data'] !== null &&
    !Array.isArray(record['data'])
      ? (record['data'] as Record<string, unknown>)
      : null;

  const extracted: ExecutionDlqExtractedV1 = {};
  if (typeof record['event_id'] === 'string' && record['event_id'].trim()) {
    extracted.event_id = record['event_id'].trim();
  }
  if (
    typeof record['correlation_id'] === 'string' &&
    record['correlation_id'].trim()
  ) {
    extracted.correlation_id = record['correlation_id'].trim();
  }
  if (
    typeof record['causation_id'] === 'string' &&
    record['causation_id'].trim()
  ) {
    extracted.causation_id = record['causation_id'].trim();
  }
  if (
    typeof record['traceparent'] === 'string' &&
    record['traceparent'].trim()
  ) {
    extracted.traceparent = record['traceparent'].trim();
  }
  if (
    data &&
    typeof data['submission_id'] === 'string' &&
    data['submission_id'].trim()
  ) {
    extracted.submission_id = data['submission_id'].trim();
  }
  if (
    data &&
    typeof data['execution_id'] === 'string' &&
    data['execution_id'].trim()
  ) {
    extracted.execution_id = data['execution_id'].trim();
  }
  return extracted;
}

function normalizeHeaders(
  headers?: Record<
    string,
    string | Buffer | Array<string | Buffer> | undefined
  >,
): ExecutionDlqHeaderV1[] | undefined {
  if (!headers) return undefined;
  const result: ExecutionDlqHeaderV1[] = [];
  for (const [key, raw] of Object.entries(headers)) {
    if (raw === undefined || key.trim().length === 0) continue;
    const values = Array.isArray(raw) ? raw : [raw];
    for (const single of values) {
      if (result.length >= 64) break;
      const buf = Buffer.isBuffer(single)
        ? single
        : Buffer.from(String(single), 'utf8');
      result.push({
        key: key.trim().slice(0, 128),
        ...(buf.byteLength > 0 ? { value_base64: buf.toString('base64') } : {}),
      });
    }
  }
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}
