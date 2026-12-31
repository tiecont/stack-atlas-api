import { randomUUID } from 'node:crypto';

export const DOMAIN_EVENT_TYPES = [
  'identity.account_registered.v1',
  'identity.profile_updated.v1',
  'identity.password_changed.v1',
  'identity.mfa_status_changed.v1',
  'identity.session_revoked.v1',
  'identity.account_erased.v1',
  'tenant.organization_invitation_created.v1',
  'tenant.organization_invitation_accepted.v1',
  'tenant.governance_updated.v1',
  'execution.submission_queued.v1',
  'execution.submission_completed.v1',
  'execution.submission_reaped.v1',
  'learning.checkpoint_passed.v1',
  'learning.review_became_due.v1',
  'learning.review_completed.v1',
  'learning.path_completed.v1',
  'credentials.certificate_unlocked.v1',
  'credentials.certificate_issued.v1',
  'credentials.certificate_revoked.v1',
  'workspace.bookmark_toggled.v1',
  'workspace.study_note_saved.v1',
  'commercial.subscription_changed.v1',
] as const;

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

export interface DomainEventEnvelope<
  TType extends DomainEventType | string = DomainEventType,
  TPayload extends Record<string, unknown> = Record<string, unknown>,
> {
  eventId: string;
  eventType: TType;
  schemaVersion: 1;
  occurredAt: string;
  aggregateType: string;
  aggregateId: string;
  orgId: string | null;
  actorAccountId: string | null;
  actorSessionId: string | null;
  correlationId: string;
  causationId: string | null;
  traceparent: string | null;
  payload: TPayload;
}

export interface DomainEventInput<
  TType extends DomainEventType | string = DomainEventType,
  TPayload extends Record<string, unknown> = Record<string, unknown>,
> {
  eventId?: string;
  eventType: TType;
  aggregateType: string;
  aggregateId: string;
  orgId?: string | null;
  actorAccountId?: string | null;
  actorSessionId?: string | null;
  correlationId?: string;
  causationId?: string | null;
  traceparent?: string | null;
  occurredAt?: Date | string;
  payload: TPayload;
}

export function createDomainEventEnvelope<
  TType extends DomainEventType | string,
  TPayload extends Record<string, unknown>,
>(
  input: DomainEventInput<TType, TPayload>,
): DomainEventEnvelope<TType, TPayload> {
  const occurredAt =
    input.occurredAt instanceof Date
      ? input.occurredAt.toISOString()
      : typeof input.occurredAt === 'string'
        ? input.occurredAt
        : new Date().toISOString();
  return {
    eventId: input.eventId ?? randomUUID(),
    eventType: input.eventType,
    schemaVersion: 1,
    occurredAt,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    orgId: input.orgId ?? null,
    actorAccountId: input.actorAccountId ?? null,
    actorSessionId: input.actorSessionId ?? null,
    correlationId: input.correlationId ?? randomUUID(),
    causationId: input.causationId ?? null,
    traceparent: input.traceparent ?? null,
    payload: input.payload,
  };
}

export type Result<T, E = Error> =
  { ok: true; value: T } | { ok: false; error: E };

export abstract class AggregateRoot<TId = string> {
  private readonly pendingEvents: DomainEventEnvelope[] = [];

  constructor(readonly id: TId) {}

  protected recordEvent(event: DomainEventEnvelope): void {
    this.pendingEvents.push(event);
  }

  pullDomainEvents(): DomainEventEnvelope[] {
    return this.pendingEvents.splice(0, this.pendingEvents.length);
  }
}
