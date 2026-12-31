import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../../../scripts/migrations/runner.mjs';
import { DatabaseService } from '../../../src/database/database.service.js';
import { UnitOfWorkService } from '../../../src/database/unit-of-work.service.js';
import { SubmissionEventsService } from '../../../src/modules/execution/submissions/services/submission-events.service.js';
import { OutboxRelayRepository } from '../../../src/modules/notifications/repositories/outbox-relay.repository.js';
import { DomainEventRelayService } from '../../../src/modules/notifications/services/domain-event-relay.service.js';
import { EmailOutboxRelayService } from '../../../src/modules/notifications/services/email-outbox-relay.service.js';
import type { IEmailTransportPort } from '../../../src/modules/notifications/types/notifications.types.js';
import { TenantContextService } from '../../../src/modules/organizations/services/tenant-context.service.js';
import { requirePostgresTestDatabaseUrl } from '../../postgres-test-safety.js';

const databaseUrl = requirePostgresTestDatabaseUrl();

describe('PostgreSQL DomainEventRelayService & encrypted EmailOutboxRelayService', () => {
  let pool: Pool;
  let database: DatabaseService;
  let tenantContext: TenantContextService;
  let uow: UnitOfWorkService;
  let outboxRepo: OutboxRelayRepository;

  beforeAll(async () => {
    await migrate('up', databaseUrl);
    await migrate('data-up', databaseUrl);
    pool = new Pool({ connectionString: databaseUrl });
    database = new DatabaseService(pool);
    tenantContext = new TenantContextService(database);
    uow = new UnitOfWorkService(tenantContext);
    outboxRepo = new OutboxRelayRepository(database, tenantContext);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('commits domain events via UnitOfWork, dispatches with pg_advisory_xact_lock & domain_event_deliveries dedupe, and scrubs encrypted email_outbox payloads on send', async () => {
    const accountId = randomUUID();
    const submissionId = randomUUID();
    await pool.query(
      `INSERT INTO stack_atlas.users (id, email, password_hash, status)
       VALUES ($1, $2, 'scrypt$test$hash', 'ACTIVE')`,
      [accountId, `relay-${accountId.slice(0, 8)}@example.test`],
    );

    const published = await uow.runInTransaction(
      { accountId },
      async (tx) => {
        return tx.publishDomainEvent({
          eventType: 'execution.submission_completed.v1',
          aggregateType: 'submission',
          aggregateId: submissionId,
          payload: {
            submissionId,
            executionId: randomUUID(),
            exerciseId: 'go-basics-sum',
            exerciseVersion: '1.0.0',
            runtime: 'go',
            executionMode: 'graded',
            status: 'PASSED',
            exitCode: 0,
            stdout: 'PASS',
            stderr: '',
            stdoutTruncated: false,
            stderrTruncated: false,
            durationMs: 90,
            testSummary: { total: 2, passed: 2, failed: 0 },
          },
        });
      },
    );

    const sseEvents = new SubmissionEventsService();
    const receivedSse: unknown[] = [];
    const unsubscribe = sseEvents.subscribe(submissionId, (p) =>
      receivedSse.push(p),
    );

    let projectorCalls = 0;
    const domainRelay = new DomainEventRelayService(
      outboxRepo,
      undefined,
      sseEvents,
    );
    domainRelay.registerConsumer({
      name: 'integration-dashboard-projector',
      eventTypes: ['execution.submission_completed.v1'],
      lockByAccount: true,
      async handle(event, txClient) {
        if (event.id === published.eventId) {
          projectorCalls += 1;
        }
        // Verify we hold the advisory lock inside the consumer TX cleanly
        const lockCheck = await txClient.query<{ locked: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_locks
             WHERE locktype = 'advisory' AND pid = pg_backend_pid()
           ) AS locked`,
        );
        expect(lockCheck.rows[0]?.locked).toBe(true);
      },
    });

    const batch = await domainRelay.relayBatch(100);
    expect(batch.dispatched).toBeGreaterThanOrEqual(1);
    expect(projectorCalls).toBe(1);
    expect(receivedSse).toHaveLength(1);

    // Re-running consumer idempotently for the same event_id skips duplicate execution
    const duplicateAttempt = await outboxRepo.executeConsumerIdempotently(
      published.eventId,
      'integration-dashboard-projector',
      accountId,
      async () => {
        projectorCalls += 1;
      },
    );
    expect(duplicateAttempt.executed).toBe(false);
    expect(projectorCalls).toBe(1);

    unsubscribe();

    // Encrypted email_outbox: stored encrypted (never plaintext), decrypted on dispatch, scrubbed to NULL after SENT
    const sentPayloads: Array<{ to: string; textBody: string }> = [];
    const mockTransport: IEmailTransportPort = {
      provider: 'console',
      send: vi.fn(async (req) => {
        sentPayloads.push({ to: req.to, textBody: req.textBody });
        return { provider: 'console' as const, messageId: `mock:${req.id}` };
      }),
    };
    const emailRelay = new EmailOutboxRelayService(
      outboxRepo,
      undefined,
      mockTransport,
    );

    const secretToken = `reset-secret-${randomUUID()}`;
    const enqueued = await emailRelay.enqueueEmail({
      accountId,
      recipientEmail: `relay-${accountId.slice(0, 8)}@example.test`,
      templateKey: 'password-reset',
      dedupeKey: `reset:${accountId}`,
      subject: 'Password reset link',
      payload: { textBody: `Reset token: ${secretToken}` },
    });
    expect(enqueued.enqueued).toBe(true);

    // Verify ciphertext at rest does NOT contain plaintext secret token
    const storedBefore = await tenantContext.runWithSystemBypass((client) =>
      client.query<{ payload_encrypted: string | null; status: string }>(
        `SELECT payload_encrypted, status FROM stack_atlas.email_outbox WHERE id = $1`,
        [enqueued.id],
      ),
    );
    expect(storedBefore.rows[0]?.status).toBe('PENDING');
    expect(storedBefore.rows[0]?.payload_encrypted).toMatch(/^v2:/);
    expect(storedBefore.rows[0]?.payload_encrypted).not.toContain(secretToken);

    const emailBatch = await emailRelay.relayBatch(25);
    expect(emailBatch.sent).toBeGreaterThanOrEqual(1);
    expect(sentPayloads.some((p) => p.textBody.includes(secretToken))).toBe(true);

    // Verify payload_encrypted was permanently scrubbed to NULL after SENT
    const storedAfter = await tenantContext.runWithSystemBypass((client) =>
      client.query<{
        payload_encrypted: string | null;
        status: string;
        sent_at: Date | null;
      }>(
        `SELECT payload_encrypted, status, sent_at FROM stack_atlas.email_outbox WHERE id = $1`,
        [enqueued.id],
      ),
    );
    expect(storedAfter.rows[0]?.status).toBe('SENT');
    expect(storedAfter.rows[0]?.payload_encrypted).toBeNull();
    expect(storedAfter.rows[0]?.sent_at).not.toBeNull();
  });
});
