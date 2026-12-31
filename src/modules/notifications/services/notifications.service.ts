import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { RedisPubSubService } from '../../../common/redis/redis-pubsub.service';
import {
  NotificationsRepository,
  type NotificationRecord,
} from '../repositories/notifications.repository';

export interface NotificationStreamPayload {
  id: string;
  category: string;
  eventType: string;
  title: string;
  body: string;
  actionUrl: string | null;
  metadata: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export type NotificationStreamListener = (
  payload: NotificationStreamPayload,
) => void;

const USER_NOTIFICATION_CHANNEL_PREFIX = 'stack_atlas:rt:user:';
const NOTIF_SSE_SLOTS_PREFIX = 'stack_atlas:sse:notif_slots:';

@Injectable()
export class NotificationsService {
  private readonly subscriptions = new Map<
    NotificationStreamListener,
    () => void
  >();
  private readonly activeLocalStreamsByAccount = new Map<string, number>();

  constructor(
    @Inject(NotificationsRepository)
    private readonly repository: NotificationsRepository,
    @Optional()
    @Inject(RedisPubSubService)
    private readonly pubSub?: RedisPubSubService,
  ) {}

  async acquireStreamSlotAsync(
    accountId: string,
    maxConcurrent = 5,
  ): Promise<{ acquired: boolean; slotId: string; distributed: boolean }> {
    const slotId = randomUUID();
    if (this.pubSub?.isRedisConfigured()) {
      const distributed = await this.pubSub.acquireDistributedSlot(
        `${NOTIF_SSE_SLOTS_PREFIX}${accountId}`,
        slotId,
        maxConcurrent,
      );
      if (distributed !== null) {
        return { acquired: distributed, slotId, distributed: true };
      }
    }
    const current = this.activeLocalStreamsByAccount.get(accountId) ?? 0;
    if (current >= maxConcurrent) {
      return { acquired: false, slotId, distributed: false };
    }
    this.activeLocalStreamsByAccount.set(accountId, current + 1);
    return { acquired: true, slotId, distributed: false };
  }

  async releaseStreamSlotAsync(
    accountId: string,
    slotId: string,
    distributed: boolean,
  ): Promise<void> {
    if (distributed && this.pubSub?.isRedisConfigured()) {
      await this.pubSub.releaseDistributedSlot(
        `${NOTIF_SSE_SLOTS_PREFIX}${accountId}`,
        slotId,
      );
      return;
    }
    const current = this.activeLocalStreamsByAccount.get(accountId) ?? 0;
    if (current <= 1) {
      this.activeLocalStreamsByAccount.delete(accountId);
    } else {
      this.activeLocalStreamsByAccount.set(accountId, current - 1);
    }
  }

  async listForAccount(
    accountId: string,
    options?: { limit?: number; unreadOnly?: boolean },
  ): Promise<{ items: NotificationStreamPayload[]; unreadCount: number }> {
    const result = await this.repository.listForAccount(accountId, options);
    return {
      items: result.items.map(toNotificationDto),
      unreadCount: result.unreadCount,
    };
  }

  markRead(accountId: string, notificationId: string) {
    return this.repository.markRead(accountId, notificationId);
  }

  markAllRead(accountId: string) {
    return this.repository.markAllRead(accountId);
  }

  publishRealtime(accountId: string, record: NotificationRecord): void {
    if (!this.pubSub) return;
    const channel = `${USER_NOTIFICATION_CHANNEL_PREFIX}${accountId}`;
    const payload = toNotificationDto(record);
    void this.pubSub.publish(channel, JSON.stringify(payload));
  }

  /**
   * Subscribes to the account's Redis Pub/Sub notification channel and awaits the
   * Redis SUBSCRIBE ACK before resolving. Returns an idempotent unsubscribe handle
   * so callers can always tear down even if disconnect occurred while in flight (`R2-P1-1`).
   */
  async subscribeReady(
    accountId: string,
    listener: NotificationStreamListener,
    timeoutMs = 1_500,
  ): Promise<() => void> {
    if (!this.pubSub) {
      return () => undefined;
    }
    const channel = `${USER_NOTIFICATION_CHANNEL_PREFIX}${accountId}`;
    const bridge = (raw: string) => {
      try {
        const parsed = JSON.parse(raw) as NotificationStreamPayload;
        listener(parsed);
      } catch {
        // Ignore malformed messages on channel.
      }
    };
    const rawUnsubscribe = await this.pubSub.subscribeReady(
      channel,
      bridge,
      timeoutMs,
    );
    let released = false;
    const unsubscribe = () => {
      if (released) return;
      released = true;
      this.subscriptions.delete(listener);
      rawUnsubscribe();
    };
    this.subscriptions.set(listener, unsubscribe);
    return unsubscribe;
  }

  unsubscribe(listener: NotificationStreamListener): void {
    const unsubscribe = this.subscriptions.get(listener);
    if (!unsubscribe) return;
    unsubscribe();
  }
}

export function toNotificationDto(
  record: NotificationRecord,
): NotificationStreamPayload {
  return {
    id: record.id,
    category: record.category,
    eventType: record.eventType,
    title: record.title,
    body: record.body,
    actionUrl: record.actionUrl,
    metadata: record.metadata,
    readAt: record.readAt ? record.readAt.toISOString() : null,
    createdAt: record.createdAt.toISOString(),
  };
}
