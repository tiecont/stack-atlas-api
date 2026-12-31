import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { MetricsService } from '../../../../common/observability/metrics.service';
import { RedisPubSubService } from '../../../../common/redis/redis-pubsub.service';
import type { SubmissionRecord } from '../types/submissions.types';

export interface SubmissionStatusEventPayload {
  eventId?: string;
  id: string;
  submissionId: string;
  executionId: string;
  executionMode?: SubmissionRecord['executionMode'];
  exerciseId: string;
  exerciseVersion: string;
  runtime: SubmissionRecord['runtime'];
  status: SubmissionRecord['status'];
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number | null;
  testSummary: SubmissionRecord['testSummary'];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export function buildSubmissionEventId(
  submissionId: string,
  status: string,
  updatedAtIso: string,
): string {
  return `${submissionId}:${status}:${updatedAtIso}`;
}

export function toSubmissionStatusEventPayload(
  submission: SubmissionRecord,
  eventId?: string,
): SubmissionStatusEventPayload {
  const updatedAtIso = submission.updatedAt.toISOString();
  return {
    eventId:
      eventId ??
      buildSubmissionEventId(submission.id, submission.status, updatedAtIso),
    id: submission.id,
    submissionId: submission.id,
    executionId: submission.executionId,
    executionMode: submission.executionMode ?? 'graded',
    exerciseId: submission.exerciseId,
    exerciseVersion: submission.exerciseVersion,
    runtime: submission.runtime,
    status: submission.status,
    exitCode: submission.exitCode,
    stdout: submission.stdout,
    stderr: submission.stderr,
    stdoutTruncated: submission.stdoutTruncated,
    stderrTruncated: submission.stderrTruncated,
    durationMs: submission.durationMs,
    testSummary: submission.testSummary,
    createdAt: submission.createdAt.toISOString(),
    updatedAt: updatedAtIso,
    completedAt: submission.completedAt?.toISOString() ?? null,
  };
}

/**
 * Broadcasts submission status transitions across API pods via Redis Pub/Sub
 * (`stack_atlas:rt:submission:<id>`) with automatic in-memory fallback when
 * `REDIS_URL` is unset, plus distributed/local per-account SSE stream caps.
 */
@Injectable()
export class SubmissionEventsService {
  private readonly emitter = new EventEmitter();
  private readonly activeStreamsByAccount = new Map<string, number>();

  constructor(
    @Optional()
    @Inject(RedisPubSubService)
    private readonly redisPubSub?: RedisPubSubService,
    @Optional()
    @Inject(MetricsService)
    private readonly metrics?: MetricsService,
  ) {
    this.emitter.setMaxListeners(1_000);
  }

  acquireStreamSlot(accountId: string, maxConcurrent = 5): boolean {
    const current = this.activeStreamsByAccount.get(accountId) ?? 0;
    if (current >= maxConcurrent) {
      return false;
    }
    this.activeStreamsByAccount.set(accountId, current + 1);
    return true;
  }

  releaseStreamSlot(accountId: string): void {
    const current = this.activeStreamsByAccount.get(accountId) ?? 0;
    if (current <= 1) {
      this.activeStreamsByAccount.delete(accountId);
    } else {
      this.activeStreamsByAccount.set(accountId, current - 1);
    }
  }

  async acquireStreamSlotAsync(
    accountId: string,
    maxConcurrent = 5,
  ): Promise<{ acquired: boolean; slotId: string; distributed: boolean }> {
    const slotId = randomUUID();
    if (this.redisPubSub?.isRedisConfigured()) {
      const distributed = await this.redisPubSub.acquireDistributedSlot(
        sseSlotsRedisKey(accountId),
        slotId,
        maxConcurrent,
      );
      if (distributed !== null) {
        return { acquired: distributed, slotId, distributed: true };
      }
    }
    return {
      acquired: this.acquireStreamSlot(accountId, maxConcurrent),
      slotId,
      distributed: false,
    };
  }

  async releaseStreamSlotAsync(
    accountId: string,
    slotId: string,
    distributed: boolean,
  ): Promise<void> {
    if (distributed && this.redisPubSub?.isRedisConfigured()) {
      await this.redisPubSub.releaseDistributedSlot(
        sseSlotsRedisKey(accountId),
        slotId,
      );
      return;
    }
    this.releaseStreamSlot(accountId);
  }

  publishUpdate(submission: SubmissionRecord, eventId?: string): void {
    const payload = toSubmissionStatusEventPayload(submission, eventId);
    this.publishPayload(submission.id, payload);
  }

  publishPayload(
    submissionId: string,
    payload: SubmissionStatusEventPayload,
  ): void {
    if (this.redisPubSub) {
      void this.redisPubSub
        .publish(submissionRedisChannel(submissionId), JSON.stringify(payload))
        .catch(() => {
          this.metrics?.recordSseRedisFanoutFailure();
        });
      return;
    }
    this.emitter.emit(localEventChannel(submissionId), payload);
  }

  subscribe(
    submissionId: string,
    listener: (payload: SubmissionStatusEventPayload) => void,
  ): () => void {
    if (this.redisPubSub) {
      return this.redisPubSub.subscribe(
        submissionRedisChannel(submissionId),
        (rawMessage) => {
          try {
            const parsed = JSON.parse(
              rawMessage,
            ) as SubmissionStatusEventPayload;
            listener(parsed);
          } catch {
            // Ignore malformed pub/sub frames.
          }
        },
      );
    }

    const channel = localEventChannel(submissionId);
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  /** Subscribes and awaits Redis SUBSCRIBE ACK before returning (`P2-2`). */
  async subscribeReady(
    submissionId: string,
    listener: (payload: SubmissionStatusEventPayload) => void,
  ): Promise<() => void> {
    if (this.redisPubSub) {
      return this.redisPubSub.subscribeReady(
        submissionRedisChannel(submissionId),
        (rawMessage) => {
          try {
            const parsed = JSON.parse(
              rawMessage,
            ) as SubmissionStatusEventPayload;
            listener(parsed);
          } catch {
            // Ignore malformed pub/sub frames.
          }
        },
      );
    }
    return this.subscribe(submissionId, listener);
  }
}

export function submissionRedisChannel(submissionId: string): string {
  return `stack_atlas:rt:submission:${submissionId}`;
}

export function sseSlotsRedisKey(accountId: string): string {
  return `stack_atlas:sse:slots:${accountId}`;
}

function localEventChannel(submissionId: string): string {
  return `submission:${submissionId}`;
}
