import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  createDomainEventEnvelope,
  type DomainEventEnvelope,
  type DomainEventInput,
} from '../common/kernel/domain-event';
import {
  TenantContextService,
  type PrincipalRlsScope,
} from '../modules/organizations/services/tenant-context.service';

export interface UnitOfWorkTx {
  readonly client: PoolClient;
  publishDomainEvent(
    event: DomainEventInput<string>,
  ): Promise<DomainEventEnvelope<string>>;
}

/**
 * Inserts a typed domain event into `stack_atlas.domain_events_outbox` inside
 * an active PostgreSQL transaction client (atomic with aggregate mutation).
 */
export async function insertDomainEventOutbox<TType extends string = string>(
  client: PoolClient,
  input: DomainEventInput<TType>,
): Promise<DomainEventEnvelope<TType>> {
  const envelope = createDomainEventEnvelope(input);
  await client.query(
    `INSERT INTO stack_atlas.domain_events_outbox (
       id, event_type, schema_version, aggregate_type, aggregate_id,
       org_id, actor_account_id, actor_session_id,
       correlation_id, causation_id, traceparent,
       payload_json, occurred_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)`,
    [
      envelope.eventId,
      envelope.eventType,
      envelope.schemaVersion,
      envelope.aggregateType,
      envelope.aggregateId,
      envelope.orgId,
      envelope.actorAccountId,
      envelope.actorSessionId,
      envelope.correlationId,
      envelope.causationId,
      envelope.traceparent,
      JSON.stringify(envelope.payload),
      envelope.occurredAt,
    ],
  );
  return envelope;
}

/**
 * Shared Unit-of-Work transaction coordinator pairing Dual-Principal PostgreSQL
 * `FORCE RLS` scoping (`app.current_account_id` + `app.current_org_id`) with
 * atomic `stack_atlas.domain_events_outbox` publication.
 */
@Injectable()
export class UnitOfWorkService {
  constructor(
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
  ) {}

  runInTransaction<T>(
    scope: PrincipalRlsScope,
    operation: (tx: UnitOfWorkTx) => Promise<T>,
  ): Promise<T> {
    return this.tenantContext.runInPrincipalContext(scope, async (client) => {
      const tx: UnitOfWorkTx = {
        client,
        publishDomainEvent: (event: DomainEventInput<string>) =>
          insertDomainEventOutbox(client, {
            ...event,
            orgId:
              event.orgId !== undefined ? event.orgId : (scope.orgId ?? null),
            actorAccountId:
              event.actorAccountId !== undefined
                ? event.actorAccountId
                : (scope.accountId ?? null),
          }),
      };
      return operation(tx);
    });
  }
}
