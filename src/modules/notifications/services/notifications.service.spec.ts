import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { RedisPubSubService } from '../../../common/redis/redis-pubsub.service';
import type { AuthenticatedRequest } from '../../identity/authentication/guards/session-auth.guard';
import { NotificationsController } from '../controllers/notifications.controller';
import type {
  NotificationRecord,
  NotificationsRepository,
} from '../repositories/notifications.repository';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  it('lists, marks read, and streams realtime notifications via RedisPubSubService', async () => {
    const sample: NotificationRecord = {
      id: 'notif-1',
      accountId: 'acc-1',
      orgId: null,
      category: 'SECURITY',
      eventType: 'identity.password_changed.v1',
      title: 'Password updated',
      body: 'Your account password was changed.',
      actionUrl: '/settings',
      metadata: {},
      readAt: null,
      archivedAt: null,
      createdAt: new Date('2026-12-31T10:00:00.000Z'),
    };
    const repo = {
      listForAccount: vi
        .fn()
        .mockResolvedValue({ items: [sample], unreadCount: 1 }),
      markRead: vi.fn().mockResolvedValue({ updated: true, unreadCount: 0 }),
      markAllRead: vi
        .fn()
        .mockResolvedValue({ updatedCount: 1, unreadCount: 0 }),
    } as unknown as NotificationsRepository;

    const pubSub = new RedisPubSubService();
    const service = new NotificationsService(repo, pubSub);

    const listed = await service.listForAccount('acc-1');
    expect(listed.unreadCount).toBe(1);
    expect(listed.items[0]?.id).toBe('notif-1');

    const received: string[] = [];
    const listener = (payload: { id: string }) => received.push(payload.id);
    const unsub = await service.subscribeReady('acc-1', listener);
    service.publishRealtime('acc-1', sample);
    expect(received).toEqual(['notif-1']);

    unsub();
    service.publishRealtime('acc-1', sample);
    expect(received).toEqual(['notif-1']);

    await expect(service.markRead('acc-1', 'notif-1')).resolves.toEqual({
      updated: true,
      unreadCount: 0,
    });
    await expect(service.markAllRead('acc-1')).resolves.toEqual({
      updatedCount: 1,
      unreadCount: 0,
    });
  });

  it('unsubscribes and releases SSE slot if client disconnects while subscribeReady is in flight (R2-P1-1 + R2-P2-2)', async () => {
    const repo = {
      listForAccount: vi.fn().mockResolvedValue({ items: [], unreadCount: 0 }),
    } as unknown as NotificationsRepository;

    let resolveSubscribe!: (unsub: () => void) => void;
    const rawUnsub = vi.fn();
    const fakePubSub = {
      isRedisConfigured: vi.fn().mockReturnValue(true),
      acquireDistributedSlot: vi.fn().mockResolvedValue(true),
      releaseDistributedSlot: vi.fn().mockResolvedValue(undefined),
      subscribeReady: vi.fn().mockImplementation(
        () =>
          new Promise<() => void>((resolve) => {
            resolveSubscribe = resolve;
          }),
      ),
    } as unknown as RedisPubSubService;

    const service = new NotificationsService(repo, fakePubSub);
    const controller = new NotificationsController(service);

    const req = Object.assign(new EventEmitter(), {
      headers: {},
      destroyed: false,
      principal: { accountId: 'acc-race', sessionId: 'sess-1', email: 'a@b.c' },
    }) as unknown as Request & AuthenticatedRequest;
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
      setHeader: vi.fn(),
      flushHeaders: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    }) as unknown as Response;

    const streamPromise = controller.stream(req, res);

    // Wait a microtask so acquireStreamSlotAsync resolves and subscribeReady is in flight
    await Promise.resolve();
    await Promise.resolve();

    // Client disconnects BEFORE subscribeReady resolves!
    req.emit('close');

    // Now subscribeReady finishes — controller must immediately invoke rawUnsub!
    resolveSubscribe(rawUnsub);
    await streamPromise;

    expect(rawUnsub).toHaveBeenCalledTimes(1);
    expect(fakePubSub.acquireDistributedSlot).toHaveBeenCalledTimes(1);
    expect(fakePubSub.releaseDistributedSlot).toHaveBeenCalledTimes(1);
    expect(repo.listForAccount).not.toHaveBeenCalled();
  });

  it('enforces local SSE slot caps when Redis is unconfigured (R2-P2-2)', async () => {
    const repo = {} as NotificationsRepository;
    const service = new NotificationsService(repo, new RedisPubSubService());

    const s1 = await service.acquireStreamSlotAsync('acc-cap', 2);
    const s2 = await service.acquireStreamSlotAsync('acc-cap', 2);
    const s3 = await service.acquireStreamSlotAsync('acc-cap', 2);
    expect(s1.acquired).toBe(true);
    expect(s2.acquired).toBe(true);
    expect(s3.acquired).toBe(false);

    await service.releaseStreamSlotAsync('acc-cap', s1.slotId, s1.distributed);
    const s4 = await service.acquireStreamSlotAsync('acc-cap', 2);
    expect(s4.acquired).toBe(true);
  });
});
