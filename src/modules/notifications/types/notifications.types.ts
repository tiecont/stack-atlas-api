import type { PoolClient } from 'pg';
import type { EmailProvider } from '../../../config/application-config';

export interface DomainOutboxRowRecord {
  id: string;
  seq: string;
  eventType: string;
  schemaVersion: number;
  aggregateType: string;
  aggregateId: string;
  orgId: string | null;
  actorAccountId: string | null;
  actorSessionId: string | null;
  correlationId: string;
  causationId: string | null;
  traceparent: string | null;
  payload: Record<string, unknown>;
  occurredAt: Date;
  attemptCount: number;
  createdAt: Date;
}

export interface DomainEventConsumer {
  readonly name: string;
  readonly eventTypes: readonly string[] | '*';
  /** When true, acquires `pg_advisory_xact_lock(hashtext(actorAccountId))` inside the consumer TX. */
  readonly lockByAccount?: boolean;
  handle(event: DomainOutboxRowRecord, txClient: PoolClient): Promise<void>;
}

export type EmailOutboxStatus =
  'PENDING' | 'SENT' | 'DEAD_LETTERED' | 'SKIPPED_OPT_OUT';

export interface EmailPayload {
  textBody: string;
  htmlBody?: string;
  variables?: Record<string, string>;
}

export interface EmailOutboxRecord {
  id: string;
  orgId: string | null;
  accountId: string | null;
  recipientEmail: string;
  templateKey: string;
  dedupeKey: string | null;
  subject: string;
  payloadEncrypted: string | null;
  status: EmailOutboxStatus;
  attemptCount: number;
  createdAt: Date;
}

export interface EnqueueEmailInput {
  id?: string;
  orgId?: string | null;
  accountId?: string | null;
  recipientEmail: string;
  templateKey: string;
  dedupeKey?: string | null;
  subject: string;
  payload: EmailPayload;
}

export interface EmailSendRequest {
  id: string;
  from: string;
  to: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
  templateKey: string;
}

export interface EmailSendResult {
  provider: EmailProvider;
  messageId: string;
}

export interface IEmailTransportPort {
  readonly provider: EmailProvider;
  send(request: EmailSendRequest): Promise<EmailSendResult>;
}

export const EMAIL_TRANSPORT_PORT = Symbol('EMAIL_TRANSPORT_PORT');
