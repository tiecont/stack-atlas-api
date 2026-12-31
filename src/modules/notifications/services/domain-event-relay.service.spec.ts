import { ConfigService } from '@nestjs/config';
import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { SubmissionEventsService } from '../../execution/submissions/services/submission-events.service';
import type { OutboxRelayRepository } from '../repositories/outbox-relay.repository';
import type { DomainOutboxRowRecord } from '../types/notifications.types';
import { DomainEventRelayService } from './domain-event-relay.service';

function makeEvent(
  overrides: Partial<DomainOutboxRowRecord> = {},
): DomainOutboxRowRecord {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    seq: '42',
    eventType: 'execution.submission_completed.v1',
    schemaVersion: 1,
    aggregateType: 'submission',
    aggregateId: '22222222-2222-4222-8222-222222222222',
    orgId: null,
    actorAccountId: '33333333-3333-4333-8333-333333333333',
    actorSessionId: null,
    correlationId: 'corr-1',
    causationId: null,
    traceparent: null,
    payload: {
      submissionId: '22222222-2222-4222-8222-222222222222',
      executionId: '44444444-4444-4444-8444-444444444444',
      exerciseId: 'go-two-sum',
      exerciseVersion: '1.0.0',
      runtime: 'go',
      executionMode: 'graded',
      status: 'PASSED',
      exitCode: 0,
      stdout: 'PASS',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      durationMs: 120,
      testSummary: { total: 2, passed: 2, failed: 0 },
    },
    occurredAt: new Date('2026-06-01T00:00:00.000Z'),
    attemptCount: 0,
    createdAt: new Date('2026-06-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('DomainEventRelayService', () => {
  it('honors OUTBOX_RELAY_ENABLED=false and OUTBOX_RELAY_ONLY=true parity', () => {
    const repo = {} as OutboxRelayRepository;

    const disabledCfg = new ConfigService({
      application: {
        environment: 'test',
        kafka: {
          brokers: [],
          clientId: 'api',
          consumerGroupId: 'api',
          outboxPollIntervalMs: 1000,
          outboxBatchSize: 50,
          outboxRelayEnabled: false,
          outboxRelayOnly: false,
        },
      },
    });
    const disabledRelay = new DomainEventRelayService(repo, disabledCfg);
    expect(disabledRelay.isRelayEnabled()).toBe(false);

    const onlyCfg = new ConfigService({
      application: {
        environment: 'test',
        kafka: {
          brokers: [],
          clientId: 'api',
          consumerGroupId: 'api',
          outboxPollIntervalMs: 1000,
          outboxBatchSize: 50,
          outboxRelayEnabled: false,
          outboxRelayOnly: true,
        },
      },
    });
    const onlyRelay = new DomainEventRelayService(repo, onlyCfg);
    expect(onlyRelay.isRelayEnabled()).toBe(true);
  });

  it('fans out claimed events idempotently with per-account advisory lock and broadcasts SSE updates', async () => {
    const event = makeEvent();
    const submissionEvents = new SubmissionEventsService();
    const receivedSse: unknown[] = [];
    submissionEvents.subscribe(event.aggregateId, (payload) =>
      receivedSse.push(payload),
    );

    const executedConsumers: Array<{
      name: string;
      lockAccountId: string | null;
    }> = [];
    const fakeTxClient = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
    } as unknown as PoolClient;
    const repo = {
      claimDomainEventBatch: vi.fn().mockResolvedValue([event]),
      executeConsumerIdempotently: vi
        .fn()
        .mockImplementation(
          async (
            _eventId: string,
            consumerName: string,
            lockAccountId: string | null,
            handler: (c: PoolClient) => Promise<void>,
          ) => {
            executedConsumers.push({ name: consumerName, lockAccountId });
            await handler(fakeTxClient);
            return { executed: true };
          },
        ),
      markDomainEventDispatched: vi.fn().mockResolvedValue(undefined),
      recordDomainEventFailure: vi
        .fn()
        .mockResolvedValue({ deadLettered: false }),
    } as unknown as OutboxRelayRepository;

    const service = new DomainEventRelayService(
      repo,
      undefined,
      submissionEvents,
    );
    service.registerConsumer({
      name: 'dashboard-projector',
      eventTypes: ['execution.submission_completed.v1'],
      lockByAccount: true,
      handle: vi.fn().mockResolvedValue(undefined),
    });

    const summary = await service.relayBatch(25);
    expect(summary).toEqual({
      claimed: 1,
      dispatched: 1,
      failed: 0,
      deadLettered: 0,
    });
    expect(executedConsumers).toEqual([
      { name: 'redis-sse-broadcaster', lockAccountId: null },
      {
        name: 'activity-heatmap-projector',
        lockAccountId: event.actorAccountId,
      },
      { name: 'dashboard-projector', lockAccountId: event.actorAccountId },
      { name: 'org-analytics-projector', lockAccountId: null },
    ]);
    expect(receivedSse).toHaveLength(1);
    expect(repo.markDomainEventDispatched).toHaveBeenCalledWith(event.id);
  });

  it('records failures and increments dead-letter metric when consumer exhausts attempts', async () => {
    const event = makeEvent({ attemptCount: 9 });
    const recordDomainOutboxDeadLetter = vi.fn();
    const repo = {
      claimDomainEventBatch: vi.fn().mockResolvedValue([event]),
      executeConsumerIdempotently: vi
        .fn()
        .mockRejectedValue(new Error('projection table error')),
      markDomainEventDispatched: vi.fn(),
      recordDomainEventFailure: vi
        .fn()
        .mockResolvedValue({ deadLettered: true }),
    } as unknown as OutboxRelayRepository;

    const service = new DomainEventRelayService(repo, undefined, undefined, {
      recordDomainOutboxDeadLetter,
    } as never);
    service.registerConsumer({
      name: 'failing-consumer',
      eventTypes: '*',
      handle: vi.fn(),
    });

    const summary = await service.relayBatch(10);
    expect(summary).toEqual({
      claimed: 1,
      dispatched: 0,
      failed: 1,
      deadLettered: 1,
    });
    expect(recordDomainOutboxDeadLetter).toHaveBeenCalledTimes(1);
  });
});
