import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PoolClient, QueryResultRow } from 'pg';
import {
  decryptJsonPayload,
  encryptJsonPayload,
} from '../../../common/crypto/envelope-encryption';
import { getApplicationConfig } from '../../../config/application-config';
import { DatabaseService } from '../../../database/database.service';
import { TenantContextService } from '../../organizations/services/tenant-context.service';
import type {
  DomainOutboxRowRecord,
  EmailOutboxRecord,
  EmailOutboxStatus,
  EmailPayload,
  EnqueueEmailInput,
} from '../types/notifications.types';

interface DomainOutboxRow extends QueryResultRow {
  id: string;
  seq: string;
  event_type: string;
  schema_version: number;
  aggregate_type: string;
  aggregate_id: string;
  org_id: string | null;
  actor_account_id: string | null;
  actor_session_id: string | null;
  correlation_id: string;
  causation_id: string | null;
  traceparent: string | null;
  payload_json: Record<string, unknown>;
  occurred_at: Date;
  attempt_count: number;
  created_at: Date;
}

interface EmailOutboxRow extends QueryResultRow {
  id: string;
  org_id: string | null;
  account_id: string | null;
  recipient_email: string;
  template_key: string;
  dedupe_key: string | null;
  subject: string;
  payload_encrypted: string | null;
  status: EmailOutboxStatus;
  attempt_count: number;
  created_at: Date;
}

/**
 * Owns PostgreSQL persistence for `domain_events_outbox`, `domain_event_deliveries`,
 * and encrypted `email_outbox` with `FOR UPDATE SKIP LOCKED` leases and
 * `pg_advisory_xact_lock(hashtext(account_id))` multi-pod serialization.
 */
@Injectable()
export class OutboxRelayRepository {
  private readonly encryptionSecret?: string;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
    @Optional()
    @Inject(ConfigService)
    configService?: ConfigService,
  ) {
    let secret: string | undefined;
    if (configService) {
      try {
        secret =
          getApplicationConfig(configService).enterprise?.ssoEncryptionKey;
      } catch {
        secret = undefined;
      }
    }
    // Never pass a hardcoded fallback secret: delegate missing-key handling directly to
    // `envelope-encryption.ts`, which fails closed when `NODE_ENV === 'production'`.
    this.encryptionSecret =
      secret?.trim() || process.env['SSO_ENCRYPTION_KEY']?.trim() || undefined;
  }

  /** Phase 1: Claims up to `batchSize` domain events using `FOR UPDATE SKIP LOCKED` and commits lease immediately. */
  async claimDomainEventBatch(
    batchSize = 100,
    leaseMs = 30_000,
  ): Promise<DomainOutboxRowRecord[]> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<DomainOutboxRow>(
        `WITH candidate AS (
           SELECT id
           FROM stack_atlas.domain_events_outbox
           WHERE dispatched_at IS NULL
             AND dead_lettered_at IS NULL
             AND next_attempt_at <= now()
             AND (locked_until IS NULL OR locked_until <= now())
           ORDER BY seq ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE stack_atlas.domain_events_outbox AS target
         SET locked_until = now() + ($2 * interval '1 millisecond')
         FROM candidate
         WHERE target.id = candidate.id
         RETURNING target.id, target.seq, target.event_type, target.schema_version,
                   target.aggregate_type, target.aggregate_id,
                   target.org_id, target.actor_account_id, target.actor_session_id,
                   target.correlation_id, target.causation_id, target.traceparent,
                   target.payload_json, target.occurred_at, target.attempt_count,
                   target.created_at`,
        [batchSize, leaseMs],
      );
      return result.rows
        .sort((a, b) => Number(BigInt(a.seq) - BigInt(b.seq)))
        .map(mapDomainOutboxRow);
    });
  }

  /**
   * Executes a single consumer idempotently inside a PostgreSQL transaction using
   * `domain_event_deliveries (event_id, consumer_name)` deduplication and optional
   * per-account `pg_advisory_xact_lock(hashtext($1))` serialization (`CRIT-07`).
   */
  async executeConsumerIdempotently(
    eventId: string,
    consumerName: string,
    lockAccountId: string | null,
    handler: (client: PoolClient) => Promise<void>,
  ): Promise<{ executed: boolean }> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      if (lockAccountId) {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          lockAccountId,
        ]);
      }

      const claimed = await client.query<{ event_id: string }>(
        `INSERT INTO stack_atlas.domain_event_deliveries (event_id, consumer_name)
         VALUES ($1, $2)
         ON CONFLICT (event_id, consumer_name) DO NOTHING
         RETURNING event_id`,
        [eventId, consumerName],
      );
      if (claimed.rowCount === 0) {
        return { executed: false };
      }

      await handler(client);
      return { executed: true };
    });
  }

  async markDomainEventDispatched(eventId: string): Promise<void> {
    await this.tenantContext.runWithSystemBypass(async (client) => {
      await client.query(
        `UPDATE stack_atlas.domain_events_outbox
         SET dispatched_at = now(),
             attempt_count = attempt_count + 1,
             locked_until = NULL,
             last_error = NULL
         WHERE id = $1`,
        [eventId],
      );
    });
  }

  async recordDomainEventFailure(
    eventId: string,
    previousAttemptCount: number,
    errorMessage: string,
    options: { maxAttempts?: number; backoffBaseMs?: number } = {},
  ): Promise<{ deadLettered: boolean }> {
    const maxAttempts = options.maxAttempts ?? 10;
    const backoffBaseMs =
      options.backoffBaseMs ?? (process.env['NODE_ENV'] === 'test' ? 0 : 1_000);
    const nextAttemptNumber = previousAttemptCount + 1;
    const deadLettered = nextAttemptNumber >= maxAttempts;
    const backoffMs = deadLettered
      ? 0
      : Math.min(
          60_000,
          backoffBaseMs * 2 ** Math.max(0, nextAttemptNumber - 1),
        );

    await this.tenantContext.runWithSystemBypass(async (client) => {
      await client.query(
        `UPDATE stack_atlas.domain_events_outbox
         SET attempt_count = attempt_count + 1,
             locked_until = NULL,
             last_error = $2,
             next_attempt_at = now() + ($3 * interval '1 millisecond'),
             dead_lettered_at = CASE WHEN $4 THEN now() ELSE dead_lettered_at END
         WHERE id = $1`,
        [eventId, errorMessage.slice(0, 500), backoffMs, deadLettered],
      );
    });
    return { deadLettered };
  }

  /**
   * Enqueues an encrypted transactional email job (`AES-256-GCM` + HKDF purpose
   * `'email-outbox-payload-v1'`, AAD = job ID). Can participate in a caller TX.
   */
  async enqueueEmail(
    input: EnqueueEmailInput,
    existingClient?: PoolClient,
  ): Promise<{ id: string; enqueued: boolean }> {
    const id = input.id ?? randomUUID();
    const encrypted = encryptJsonPayload(input.payload, {
      masterKey: this.encryptionSecret,
      purpose: 'email-outbox-payload-v1',
      aad: id,
    });

    const runInsert = async (client: PoolClient) => {
      const result = await client.query<{ id: string }>(
        `INSERT INTO stack_atlas.email_outbox (
           id, org_id, account_id, recipient_email, template_key,
           dedupe_key, subject, payload_encrypted, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING')
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id`,
        [
          id,
          input.orgId ?? null,
          input.accountId ?? null,
          input.recipientEmail.trim().toLowerCase(),
          input.templateKey,
          input.dedupeKey ?? null,
          input.subject.slice(0, 200),
          encrypted,
        ],
      );
      return {
        id: result.rows[0]?.id ?? id,
        enqueued: (result.rowCount ?? 0) > 0,
      };
    };

    if (existingClient) {
      return runInsert(existingClient);
    }

    return this.tenantContext.runWithSystemBypass(runInsert);
  }

  /** Phase 1: Claims up to `batchSize` pending email jobs using `FOR UPDATE SKIP LOCKED`. */
  async claimEmailBatch(
    batchSize = 50,
    leaseMs = 30_000,
  ): Promise<EmailOutboxRecord[]> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<EmailOutboxRow>(
        `WITH candidate AS (
           SELECT id
           FROM stack_atlas.email_outbox
           WHERE status = 'PENDING'
             AND next_attempt_at <= now()
             AND (locked_until IS NULL OR locked_until <= now())
           ORDER BY created_at ASC, id ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE stack_atlas.email_outbox AS target
         SET locked_until = now() + ($2 * interval '1 millisecond')
         FROM candidate
         WHERE target.id = candidate.id
         RETURNING target.id, target.org_id, target.account_id,
                   target.recipient_email, target.template_key, target.dedupe_key,
                   target.subject, target.payload_encrypted, target.status,
                   target.attempt_count, target.created_at`,
        [batchSize, leaseMs],
      );
      return result.rows.map(mapEmailOutboxRow);
    });
  }

  decryptEmailPayload(emailId: string, payloadEncrypted: string): EmailPayload {
    return decryptJsonPayload<EmailPayload>(payloadEncrypted, {
      masterKey: this.encryptionSecret,
      purpose: 'email-outbox-payload-v1',
      aad: emailId,
    });
  }

  /** Marks email SENT and permanently scrubs `payload_encrypted = NULL` so tokens never linger at rest. */
  async markEmailSentAndScrub(
    emailId: string,
    providerMessageId: string,
  ): Promise<void> {
    await this.tenantContext.runWithSystemBypass(async (client) => {
      await client.query(
        `UPDATE stack_atlas.email_outbox
         SET status = 'SENT',
             payload_encrypted = NULL,
             provider_message_id = $2,
             sent_at = now(),
             attempt_count = attempt_count + 1,
             locked_until = NULL,
             last_error = NULL
         WHERE id = $1`,
        [emailId, providerMessageId.slice(0, 255)],
      );
    });
  }

  async recordEmailFailure(
    emailId: string,
    previousAttemptCount: number,
    errorMessage: string,
    options: { maxAttempts?: number; backoffBaseMs?: number } = {},
  ): Promise<{ deadLettered: boolean }> {
    const maxAttempts = options.maxAttempts ?? 10;
    const backoffBaseMs =
      options.backoffBaseMs ?? (process.env['NODE_ENV'] === 'test' ? 0 : 1_000);
    const nextAttemptNumber = previousAttemptCount + 1;
    const deadLettered = nextAttemptNumber >= maxAttempts;
    const backoffMs = deadLettered
      ? 0
      : Math.min(
          60_000,
          backoffBaseMs * 2 ** Math.max(0, nextAttemptNumber - 1),
        );

    await this.tenantContext.runWithSystemBypass(async (client) => {
      await client.query(
        `UPDATE stack_atlas.email_outbox
         SET attempt_count = attempt_count + 1,
             locked_until = NULL,
             last_error = $2,
             next_attempt_at = now() + ($3 * interval '1 millisecond'),
             status = CASE WHEN $4 THEN 'DEAD_LETTERED' ELSE status END,
             dead_lettered_at = CASE WHEN $4 THEN now() ELSE dead_lettered_at END,
             payload_encrypted = CASE WHEN $4 THEN NULL ELSE payload_encrypted END
         WHERE id = $1`,
        [emailId, errorMessage.slice(0, 500), backoffMs, deadLettered],
      );
    });
    return { deadLettered };
  }

  /** Exposed strictly for health/diagnostic probes. */
  async countPendingDomainEvents(): Promise<number> {
    const result = await this.database.transaction(async (client) => {
      await client.query(`SELECT set_config('app.rls_bypass', 'on', true)`);
      return client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
         FROM stack_atlas.domain_events_outbox
         WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL`,
      );
    });
    return result.rows[0]?.count ?? 0;
  }
}

function mapDomainOutboxRow(row: DomainOutboxRow): DomainOutboxRowRecord {
  return {
    id: row.id,
    seq: String(row.seq),
    eventType: row.event_type,
    schemaVersion: row.schema_version,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    orgId: row.org_id,
    actorAccountId: row.actor_account_id,
    actorSessionId: row.actor_session_id,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    traceparent: row.traceparent,
    payload: row.payload_json,
    occurredAt: new Date(row.occurred_at),
    attemptCount: row.attempt_count,
    createdAt: new Date(row.created_at),
  };
}

function mapEmailOutboxRow(row: EmailOutboxRow): EmailOutboxRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    accountId: row.account_id,
    recipientEmail: row.recipient_email,
    templateKey: row.template_key,
    dedupeKey: row.dedupe_key,
    subject: row.subject,
    payloadEncrypted: row.payload_encrypted,
    status: row.status,
    attemptCount: row.attempt_count,
    createdAt: new Date(row.created_at),
  };
}
