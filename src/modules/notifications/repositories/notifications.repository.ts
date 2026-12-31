import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { TenantContextService } from '../../organizations/services/tenant-context.service';

export type NotificationCategory =
  | 'SECURITY'
  | 'LEARNING'
  | 'CREDENTIAL'
  | 'INVITATION'
  | 'BILLING'
  | 'EXECUTION';

export interface NotificationRecord {
  id: string;
  accountId: string;
  orgId: string | null;
  category: NotificationCategory;
  eventType: string;
  title: string;
  body: string;
  actionUrl: string | null;
  metadata: Record<string, unknown>;
  readAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
}

export interface CreateNotificationInput {
  id?: string;
  accountId: string;
  orgId?: string | null;
  category: NotificationCategory;
  eventType: string;
  title: string;
  body: string;
  actionUrl?: string | null;
  metadata?: Record<string, unknown>;
  dedupeKey?: string | null;
}

interface NotificationRow extends QueryResultRow {
  id: string;
  account_id: string;
  org_id: string | null;
  category: NotificationCategory;
  event_type: string;
  title: string;
  body: string;
  action_url: string | null;
  metadata_json: Record<string, unknown>;
  read_at: Date | string | null;
  archived_at: Date | string | null;
  created_at: Date | string;
}

@Injectable()
export class NotificationsRepository {
  constructor(
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
  ) {}

  async listForAccount(
    accountId: string,
    options: { limit?: number; unreadOnly?: boolean } = {},
  ): Promise<{ items: NotificationRecord[]; unreadCount: number }> {
    const safeLimit = Math.min(
      100,
      Math.max(1, Math.trunc(options.limit ?? 30)),
    );
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const [listResult, countResult] = await Promise.all([
        client.query<NotificationRow>(
          `SELECT id, account_id, org_id, category, event_type, title, body,
                  action_url, metadata_json, read_at, archived_at, created_at
           FROM stack_atlas.notifications
           WHERE account_id = $1
             AND archived_at IS NULL
             ${options.unreadOnly ? 'AND read_at IS NULL' : ''}
           ORDER BY created_at DESC, id DESC
           LIMIT $2`,
          [accountId, safeLimit],
        ),
        client.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count
           FROM stack_atlas.notifications
           WHERE account_id = $1
             AND read_at IS NULL
             AND archived_at IS NULL`,
          [accountId],
        ),
      ]);
      return {
        items: listResult.rows.map(mapNotificationRow),
        unreadCount: countResult.rows[0]?.count ?? 0,
      };
    });
  }

  async markRead(
    accountId: string,
    notificationId: string,
  ): Promise<{ updated: boolean; unreadCount: number }> {
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const updateResult = await client.query(
        `UPDATE stack_atlas.notifications
         SET read_at = COALESCE(read_at, now())
         WHERE id = $1 AND account_id = $2`,
        [notificationId, accountId],
      );
      const countResult = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
         FROM stack_atlas.notifications
         WHERE account_id = $1
           AND read_at IS NULL
           AND archived_at IS NULL`,
        [accountId],
      );
      return {
        updated: (updateResult.rowCount ?? 0) > 0,
        unreadCount: countResult.rows[0]?.count ?? 0,
      };
    });
  }

  async markAllRead(
    accountId: string,
  ): Promise<{ updatedCount: number; unreadCount: number }> {
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const result = await client.query(
        `UPDATE stack_atlas.notifications
         SET read_at = now()
         WHERE account_id = $1
           AND read_at IS NULL
           AND archived_at IS NULL`,
        [accountId],
      );
      return {
        updatedCount: result.rowCount ?? 0,
        unreadCount: 0,
      };
    });
  }

  async insertWithClient(
    client: PoolClient,
    input: CreateNotificationInput,
  ): Promise<NotificationRecord | null> {
    const id = input.id ?? randomUUID();
    const safeActionUrl =
      input.actionUrl && input.actionUrl.startsWith('/')
        ? input.actionUrl.slice(0, 512)
        : null;
    const result = await client.query<NotificationRow>(
      `INSERT INTO stack_atlas.notifications (
         id, account_id, org_id, category, event_type,
         title, body, action_url, metadata_json, dedupe_key
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
       ON CONFLICT (account_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       RETURNING id, account_id, org_id, category, event_type, title, body,
                 action_url, metadata_json, read_at, archived_at, created_at`,
      [
        id,
        input.accountId,
        input.orgId ?? null,
        input.category,
        input.eventType.slice(0, 128),
        input.title.slice(0, 160),
        input.body.slice(0, 1000),
        safeActionUrl,
        JSON.stringify(input.metadata ?? {}),
        input.dedupeKey ? input.dedupeKey.slice(0, 160) : null,
      ],
    );
    const row = result.rows[0];
    return row ? mapNotificationRow(row) : null;
  }
}

function mapNotificationRow(row: NotificationRow): NotificationRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    orgId: row.org_id,
    category: row.category,
    eventType: row.event_type,
    title: row.title,
    body: row.body,
    actionUrl: row.action_url,
    metadata: row.metadata_json ?? {},
    readAt: row.read_at ? new Date(row.read_at) : null,
    archivedAt: row.archived_at ? new Date(row.archived_at) : null,
    createdAt: new Date(row.created_at),
  };
}
