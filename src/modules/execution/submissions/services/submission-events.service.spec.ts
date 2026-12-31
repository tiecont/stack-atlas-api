import { describe, expect, it, vi } from 'vitest';
import { RedisPubSubService } from '../../../../common/redis/redis-pubsub.service';
import {
  SUBMISSION_STATUS,
  type SubmissionRecord,
} from '../types/submissions.types';
import {
  SubmissionEventsService,
  submissionRedisChannel,
} from './submission-events.service';

describe('SubmissionEventsService', () => {
  it('delivers full submission status fields to subscribers, caps streams per account, and cleans up on unsubscribe', () => {
    const service = new SubmissionEventsService();
    const listener = vi.fn();
    const unsubscribe = service.subscribe('sub-1', listener);

    const record = {
      id: 'sub-1',
      accountId: 'acc-1',
      executionId: 'exec-1',
      exerciseId: 'go-basics-sum',
      exerciseVersion: 'v1',
      runtime: 'go',
      status: SUBMISSION_STATUS.PASSED,
      exitCode: 0,
      stdout: 'PASS\nok practice 0.01s',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      durationMs: 42,
      testSummary: { total: 2, passed: 2, failed: 0 },
      createdAt: new Date('2026-12-30T09:59:59.000Z'),
      updatedAt: new Date('2026-12-30T10:00:00.000Z'),
      completedAt: new Date('2026-12-30T10:00:00.000Z'),
    } as SubmissionRecord;

    service.publishUpdate(record);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'sub-1',
        submissionId: 'sub-1',
        executionId: 'exec-1',
        exerciseId: 'go-basics-sum',
        runtime: 'go',
        status: 'PASSED',
        exitCode: 0,
        stdout: 'PASS\nok practice 0.01s',
        stderr: '',
        stdoutTruncated: false,
        stderrTruncated: false,
        durationMs: 42,
        testSummary: { total: 2, passed: 2, failed: 0 },
      }),
    );

    unsubscribe();
    service.publishUpdate(record);
    expect(listener).toHaveBeenCalledTimes(1);

    // Enforces max concurrent streams per account (5)
    for (let i = 0; i < 5; i += 1) {
      expect(service.acquireStreamSlot('acc-1')).toBe(true);
    }
    expect(service.acquireStreamSlot('acc-1')).toBe(false);
    service.releaseStreamSlot('acc-1');
    expect(service.acquireStreamSlot('acc-1')).toBe(true);
    for (let i = 0; i < 5; i += 1) {
      service.releaseStreamSlot('acc-1');
    }
  });

  it('bridges submission updates through RedisPubSubService on stack_atlas:rt:submission:<id> with automatic in-memory fallback', async () => {
    const pubSub = new RedisPubSubService();
    const publishSpy = vi.spyOn(pubSub, 'publish');
    const service = new SubmissionEventsService(pubSub);
    const received: unknown[] = [];
    const unsubscribe = service.subscribe('sub-redis-1', (payload) => {
      received.push(payload);
    });

    const record = {
      id: 'sub-redis-1',
      accountId: 'acc-1',
      executionId: 'exec-2',
      executionMode: 'scratchpad',
      exerciseId: 'playground-scratchpad',
      exerciseVersion: 'scratchpad-v1',
      runtime: 'python',
      status: SUBMISSION_STATUS.PASSED,
      exitCode: 0,
      stdout: 'hello',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      durationMs: 15,
      testSummary: { total: 0, passed: 0, failed: 0 },
      createdAt: new Date('2026-12-30T09:59:59.000Z'),
      updatedAt: new Date('2026-12-30T10:00:00.000Z'),
      completedAt: new Date('2026-12-30T10:00:00.000Z'),
    } as SubmissionRecord;

    service.publishUpdate(record, 'evt-redis-99');
    expect(publishSpy).toHaveBeenCalledWith(
      submissionRedisChannel('sub-redis-1'),
      expect.stringContaining('"eventId":"evt-redis-99"'),
    );
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      eventId: 'evt-redis-99',
      submissionId: 'sub-redis-1',
      executionMode: 'scratchpad',
      status: 'PASSED',
    });

    const slot = await service.acquireStreamSlotAsync('acc-redis', 1);
    expect(slot.acquired).toBe(true);
    const blocked = await service.acquireStreamSlotAsync('acc-redis', 1);
    expect(blocked.acquired).toBe(false);
    await service.releaseStreamSlotAsync(
      'acc-redis',
      slot.slotId,
      slot.distributed,
    );
    const reopened = await service.acquireStreamSlotAsync('acc-redis', 1);
    expect(reopened.acquired).toBe(true);
    await service.releaseStreamSlotAsync(
      'acc-redis',
      reopened.slotId,
      reopened.distributed,
    );

    unsubscribe();
    await pubSub.onModuleDestroy();
  });
});
