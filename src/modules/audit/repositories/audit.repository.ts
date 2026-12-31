import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { insertDomainEventOutbox } from '../../../database/unit-of-work.service';
import { TenantContextService } from '../../organizations/services/tenant-context.service';
import type {
  AuditEventRecord,
  AuditOutcome,
  RecordAuditEventInput,
} from '../types/audit.types';

export const GENESIS_AUDIT_HASH = '0'.repeat(64);
const AUDIT_CHAIN_LOCK_NAMESPACE = 1096041556;

interface AuditEventRow extends QueryResultRow {
  id: string;
  seq: string | number;
  org_seq: string | number;
  org_id: string | null;
  actor_account_id: string | null;
  actor_session_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  outcome: AuditOutcome;
  metadata_json: Record<string, unknown>;
  ip_address: string | null;
  request_id: string | null;
  prev_hash: string;
  row_hash: string;
  created_at: Date | string;
}

export function computeAuditRowHash(input: {
  id: string;
  orgSeq?: number;
  prevHash: string;
  orgId: string | null;
  actorAccountId: string | null;
  actorSessionId?: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  outcome: AuditOutcome;
  metadata: Record<string, unknown>;
  ipAddress?: string | null;
  requestId?: string | null;
  createdAtIso: string;
}): string {
  const canonical = JSON.stringify({
    id: input.id,
    orgSeq: input.orgSeq ?? 0,
    prevHash: input.prevHash,
    orgId: input.orgId,
    actorAccountId: input.actorAccountId,
    actorSessionId: input.actorSessionId ?? null,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    outcome: input.outcome,
    metadata: sortKeys(input.metadata),
    ipAddress: input.ipAddress ?? null,
    requestId: input.requestId ?? null,
    createdAt: input.createdAtIso,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  const sorted = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => [k, sortKeys(v)] as const);
  return Object.fromEntries(sorted);
}

@Injectable()
export class AuditRepository {
  constructor(
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
  ) {}

  async append(input: RecordAuditEventInput): Promise<AuditEventRecord> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const eventType =
        `audit.${input.action.replace(/[^a-zA-Z0-9_.-]+/g, '_')}.v1`.slice(
          0,
          128,
        );
      const envelope = await insertDomainEventOutbox(client, {
        eventType,
        aggregateType: input.resourceType.slice(0, 64),
        aggregateId: (
          input.resourceId ??
          input.actorAccountId ??
          input.orgId ??
          'global'
        ).slice(0, 128),
        orgId: input.orgId ?? null,
        actorAccountId: input.actorAccountId ?? null,
        actorSessionId: input.actorSessionId ?? null,
        correlationId: input.requestId ?? undefined,
        payload: {
          action: input.action,
          resourceType: input.resourceType,
          resourceId: input.resourceId ?? null,
          outcome: input.outcome,
          metadata: input.metadata ?? {},
          ipAddress: input.ipAddress ?? null,
          requestId: input.requestId ?? null,
        },
      });
      // Mark delivered for `audit-ledger-projector` in the same TX so background relay
      // fans out to other consumers (notifications, projections) without duplicating audit rows.
      await client.query(
        `INSERT INTO stack_atlas.domain_event_deliveries (event_id, consumer_name)
         VALUES ($1, 'audit-ledger-projector')
         ON CONFLICT (event_id, consumer_name) DO NOTHING`,
        [envelope.eventId],
      );
      return this.appendWithClient(client, input);
    });
  }

  /**
   * Appends a tamper-evident hash-chained audit row using an active TX client
   * (used atomically by both `append` and the `audit-ledger-projector` consumer).
   */
  async appendWithClient(
    client: PoolClient,
    input: RecordAuditEventInput,
  ): Promise<AuditEventRecord> {
    const id = randomUUID();
    const orgId = input.orgId ?? null;
    const actorAccountId = input.actorAccountId ?? null;
    const actorSessionId = input.actorSessionId ?? null;
    const resourceId = input.resourceId ?? null;
    const ipAddress = input.ipAddress ?? null;
    const requestId = input.requestId ?? null;
    const metadata = input.metadata ?? {};
    const createdAt = new Date();
    const createdAtIso = createdAt.toISOString();

    await client.query(
      `SELECT pg_advisory_xact_lock($1::integer, hashtext($2))`,
      [AUDIT_CHAIN_LOCK_NAMESPACE, orgId ?? 'global'],
    );

    const latest = await client.query<{
      row_hash: string;
      org_seq: string | number;
    }>(
      orgId
        ? `SELECT row_hash, org_seq FROM stack_atlas.audit_events
           WHERE org_id = $1
           ORDER BY org_seq DESC, seq DESC
           LIMIT 1`
        : `SELECT row_hash, org_seq FROM stack_atlas.audit_events
           WHERE org_id IS NULL
           ORDER BY org_seq DESC, seq DESC
           LIMIT 1`,
      orgId ? [orgId] : [],
    );
    const prevHash = latest.rows[0]?.row_hash ?? GENESIS_AUDIT_HASH;
    const nextOrgSeq = Number(latest.rows[0]?.org_seq ?? 0) + 1;
    const rowHash = computeAuditRowHash({
      id,
      orgSeq: nextOrgSeq,
      prevHash,
      orgId,
      actorAccountId,
      actorSessionId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId,
      outcome: input.outcome,
      metadata,
      ipAddress,
      requestId,
      createdAtIso,
    });

    const inserted = await client.query<AuditEventRow>(
      `INSERT INTO stack_atlas.audit_events (
         id, org_seq, org_id, actor_account_id, actor_session_id,
         action, resource_type, resource_id, outcome,
         metadata_json, ip_address, request_id, prev_hash, row_hash, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15)
       RETURNING id, seq, org_seq, org_id, actor_account_id, actor_session_id,
                 action, resource_type, resource_id, outcome,
                 metadata_json, ip_address, request_id, prev_hash, row_hash, created_at`,
      [
        id,
        nextOrgSeq,
        orgId,
        actorAccountId,
        actorSessionId,
        input.action,
        input.resourceType,
        resourceId,
        input.outcome,
        JSON.stringify(metadata),
        ipAddress,
        requestId,
        prevHash,
        rowHash,
        createdAt,
      ],
    );

    const row = inserted.rows[0];
    if (!row) {
      throw new Error('Audit event insert did not return a row.');
    }
    return mapAuditRow(row);
  }

  async listPersonalSecurityEvents(
    accountId: string,
    limit = 20,
  ): Promise<AuditEventRecord[]> {
    const safeLimit = Math.min(50, Math.max(1, Math.trunc(limit)));
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<AuditEventRow>(
        `SELECT id, seq, org_seq, org_id, actor_account_id, actor_session_id,
                action, resource_type, resource_id, outcome,
                metadata_json, ip_address, request_id, prev_hash, row_hash, created_at
         FROM stack_atlas.audit_events
         WHERE actor_account_id = $1
         ORDER BY created_at DESC, seq DESC
         LIMIT $2`,
        [accountId, safeLimit],
      );
      return result.rows.map(mapAuditRow);
    });
  }

  async listByOrg(
    orgId: string,
    query: { limit: number; offset: number; action?: string },
  ): Promise<AuditEventRecord[]> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const params: Array<string | number> = [orgId];
      let actionClause = '';
      if (query.action) {
        params.push(query.action);
        actionClause = `AND action = $${params.length}`;
      }
      params.push(query.limit);
      const limitParam = `$${params.length}`;
      params.push(query.offset);
      const offsetParam = `$${params.length}`;

      const result = await client.query<AuditEventRow>(
        `SELECT id, seq, org_seq, org_id, actor_account_id, actor_session_id,
                action, resource_type, resource_id, outcome,
                metadata_json, ip_address, request_id, prev_hash, row_hash, created_at
         FROM stack_atlas.audit_events
         WHERE org_id = $1
           ${actionClause}
         ORDER BY org_seq DESC, seq DESC
         LIMIT ${limitParam}
         OFFSET ${offsetParam}`,
        params,
      );
      return result.rows.map(mapAuditRow);
    });
  }

  async isOrgMemberWithAuditRead(
    orgId: string,
    accountId: string,
  ): Promise<boolean> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<{ allowed: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM stack_atlas.org_memberships
           WHERE org_id = $1 AND user_id = $2
             AND status = 'ACTIVE'
             AND role IN ('ORG_OWNER', 'ORG_ADMIN', 'TEAM_MANAGER')
         ) OR EXISTS (
           SELECT 1 FROM stack_atlas.user_platform_roles
           WHERE user_id = $2 AND role_key = 'platform-admin'
         ) AS allowed`,
        [orgId, accountId],
      );
      return Boolean(result.rows[0]?.allowed);
    });
  }
}

function mapAuditRow(row: AuditEventRow): AuditEventRecord {
  return {
    id: row.id,
    seq: Number(row.seq),
    orgSeq: Number(row.org_seq),
    orgId: row.org_id,
    actorAccountId: row.actor_account_id,
    actorSessionId: row.actor_session_id,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    outcome: row.outcome,
    metadata: row.metadata_json ?? {},
    ipAddress: row.ip_address,
    requestId: row.request_id,
    prevHash: row.prev_hash,
    rowHash: row.row_hash,
    createdAt: new Date(row.created_at),
  };
}
