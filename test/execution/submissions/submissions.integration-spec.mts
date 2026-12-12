import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../scripts/migrations/runner.mjs';
import { DatabaseService } from '../../../src/database/database.service.js';
import {
  EXECUTION_CONTRACT_SCHEMA_VERSION,
  EXECUTION_KAFKA_TOPICS,
  EXECUTION_PRODUCERS,
  validateExecutionRequestedEvent,
  type ExecutionRequestedEventV1,
  type ExecutionResultEventV1,
} from '../../../src/modules/execution/contracts/execution-contract-v1.js';
import { SubmissionsRepository } from '../../../src/modules/execution/submissions/repositories/submissions.repository.js';
import { SubmissionResultService } from '../../../src/modules/execution/submissions/services/submission-result.service.js';
import { SubmissionsService } from '../../../src/modules/execution/submissions/services/submissions.service.js';
import {
  ExecutionJobMismatchError,
  SUBMISSION_STATUS,
  StaleSubmissionTransitionError,
  SubmissionIdempotencyConflictError,
  SubmissionNotFoundError,
  type CreateSubmissionInput,
} from '../../../src/modules/execution/submissions/types/submissions.types.js';
import type { AuthenticatedPrincipal } from '../../../src/modules/identity/authentication/types/authenticated-principal.js';
import { requirePostgresTestDatabaseUrl } from '../../postgres-test-safety.js';

const databaseUrl = requirePostgresTestDatabaseUrl();

const requestedFixture = JSON.parse(
  readFileSync(
    resolve(
      process.cwd(),
      'test/fixtures/execution/execution-requested-v1.json',
    ),
    'utf8',
  ),
) as ExecutionRequestedEventV1;

const resultFixture = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'test/fixtures/execution/execution-result-v1.json'),
    'utf8',
  ),
) as ExecutionResultEventV1;

function makeSubmissionInput(): CreateSubmissionInput {
  return {
    exerciseId: requestedFixture.data.exercise_id,
    exerciseVersion: requestedFixture.data.exercise_version,
    runtime: requestedFixture.data.runtime,
    sourceFiles: requestedFixture.data.source_files.map((file) => ({
      ...file,
    })),
    graderSpec: {
      mode: requestedFixture.data.grader_spec.mode,
      entryPackage: requestedFixture.data.grader_spec.entry_package,
      testFiles: requestedFixture.data.grader_spec.test_files.map((file) => ({
        ...file,
      })),
    },
    limits: {
      timeoutMs: requestedFixture.data.limits.timeout_ms,
      memoryMb: requestedFixture.data.limits.memory_mb,
      cpuMillicores: requestedFixture.data.limits.cpu_millicores,
      pidsLimit: requestedFixture.data.limits.pids_limit,
      maxOutputBytes: requestedFixture.data.limits.max_output_bytes,
    },
  };
}

async function createPrincipal(
  pool: Pool,
  label: string,
): Promise<AuthenticatedPrincipal> {
  const accountId = randomUUID();
  const email = `${label}-${accountId}@example.test`;
  await pool.query(
    `INSERT INTO stack_atlas.users (id, email, password_hash)
     VALUES ($1, $2, 'integration-test-hash')`,
    [accountId, email],
  );
  return {
    accountId,
    sessionId: randomUUID(),
    email,
  };
}

function makeResultEvent(
  submissionId: string,
  executionId: string,
  overrides: Partial<ExecutionResultEventV1['data']> = {},
  eventId: string = randomUUID(),
): ExecutionResultEventV1 {
  return {
    event_id: eventId,
    event_type: EXECUTION_KAFKA_TOPICS.result,
    schema_version: EXECUTION_CONTRACT_SCHEMA_VERSION,
    occurred_at: '2026-12-12T14:00:01.250Z',
    correlation_id: requestedFixture.correlation_id,
    causation_id: requestedFixture.event_id,
    traceparent: resultFixture.traceparent,
    producer: EXECUTION_PRODUCERS.engine,
    data: {
      ...structuredClone(resultFixture.data),
      submission_id: submissionId,
      execution_id: executionId,
      ...overrides,
    },
  };
}

describe('PostgreSQL submissions, outbox, and result application', () => {
  let pool: Pool;
  let database: DatabaseService;
  let repository: SubmissionsRepository;
  let submissionsService: SubmissionsService;
  let resultService: SubmissionResultService;

  beforeAll(async () => {
    await migrate('up', databaseUrl);
    pool = new Pool({ connectionString: databaseUrl });
    database = new DatabaseService(pool);
    repository = new SubmissionsRepository(database);
    submissionsService = new SubmissionsService(repository);
    resultService = new SubmissionResultService(repository);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('creates submission, execution job, and validated outbox event in one PostgreSQL transaction', async () => {
    const owner = await createPrincipal(pool, 'exec-atomic');
    const created = await submissionsService.createSubmission(
      makeSubmissionInput(),
      owner,
      {
        correlationId: requestedFixture.correlation_id,
        traceparent: requestedFixture.traceparent,
      },
    );

    expect(created.created).toBe(true);
    expect(created.submission.status).toBe(SUBMISSION_STATUS.QUEUED);
    expect(created.submission.accountId).toBe(owner.accountId);

    const jobRow = await pool.query<{
      id: string;
      submission_id: string;
      status: string;
      attempt_count: number;
    }>(
      `SELECT id, submission_id, status, attempt_count
       FROM stack_atlas.execution_jobs
       WHERE submission_id = $1`,
      [created.submission.id],
    );
    expect(jobRow.rows).toEqual([
      {
        id: created.submission.executionId,
        submission_id: created.submission.id,
        status: 'QUEUED',
        attempt_count: 0,
      },
    ]);

    const outboxRows = await pool.query<{
      event_type: string;
      aggregate_type: string;
      aggregate_id: string;
      partition_key: string;
      published_at: Date | null;
      payload_json: unknown;
    }>(
      `SELECT event_type, aggregate_type, aggregate_id, partition_key,
              published_at, payload_json
       FROM stack_atlas.outbox_events
       WHERE aggregate_id = $1`,
      [created.submission.id],
    );
    expect(outboxRows.rowCount).toBe(1);
    const outbox = outboxRows.rows[0]!;
    expect(outbox).toMatchObject({
      event_type: 'execution.requested.v1',
      aggregate_type: 'submission',
      aggregate_id: created.submission.id,
      partition_key: created.submission.id,
      published_at: null,
    });
    const validatedPayload = validateExecutionRequestedEvent(
      outbox.payload_json,
    );
    expect(validatedPayload.data.submission_id).toBe(created.submission.id);
    expect(validatedPayload.data.execution_id).toBe(
      created.submission.executionId,
    );
  });

  it('enforces idempotent replay, concurrency safety, and payload conflict detection', async () => {
    const owner = await createPrincipal(pool, 'exec-idem-owner');
    const otherOwner = await createPrincipal(pool, 'exec-idem-other');
    const idempotencyKey = `idem-${randomUUID()}`;
    const input = makeSubmissionInput();

    const concurrent = await Promise.all([
      submissionsService.createSubmission(input, owner, { idempotencyKey }),
      submissionsService.createSubmission(input, owner, { idempotencyKey }),
    ]);

    expect(concurrent.map((item) => item.created).sort()).toEqual([
      false,
      true,
    ]);
    expect(concurrent[0]!.submission.id).toBe(concurrent[1]!.submission.id);
    expect(concurrent[0]!.submission.executionId).toBe(
      concurrent[1]!.submission.executionId,
    );

    const replay = await submissionsService.createSubmission(input, owner, {
      idempotencyKey,
    });
    expect(replay.created).toBe(false);
    expect(replay.submission.id).toBe(concurrent[0]!.submission.id);

    const dbCounts = await pool.query<{
      submissions_count: string;
      jobs_count: string;
      outbox_count: string;
    }>(
      `SELECT
         (SELECT count(*)::text FROM stack_atlas.submissions WHERE account_id = $1 AND idempotency_key = $2) AS submissions_count,
         (SELECT count(*)::text FROM stack_atlas.execution_jobs WHERE submission_id = $3) AS jobs_count,
         (SELECT count(*)::text FROM stack_atlas.outbox_events WHERE aggregate_id = $3) AS outbox_count`,
      [owner.accountId, idempotencyKey, replay.submission.id],
    );
    expect(dbCounts.rows[0]).toEqual({
      submissions_count: '1',
      jobs_count: '1',
      outbox_count: '1',
    });

    const modifiedInput = makeSubmissionInput();
    modifiedInput.exerciseVersion = '2.0.0';
    await expect(
      submissionsService.createSubmission(modifiedInput, owner, {
        idempotencyKey,
      }),
    ).rejects.toBeInstanceOf(SubmissionIdempotencyConflictError);

    const otherAccountSameKey = await submissionsService.createSubmission(
      input,
      otherOwner,
      { idempotencyKey },
    );
    expect(otherAccountSameKey.created).toBe(true);
    expect(otherAccountSameKey.submission.id).not.toBe(replay.submission.id);
  });

  it('rolls back all submission, job, and outbox writes when the transaction fails', async () => {
    const owner = await createPrincipal(pool, 'exec-rollback');
    const submissionId = randomUUID();
    const executionId = randomUUID();
    const outboxId = randomUUID();

    await expect(
      database.transaction(async (client) => {
        await client.query(
          `INSERT INTO stack_atlas.submissions (
             id, account_id, exercise_id, exercise_version, runtime,
             source_files_json, grader_spec_json, limits_json, status
           )
           VALUES ($1, $2, 'go-two-sum', '1.0.0', 'go', '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 'QUEUED')`,
          [submissionId, owner.accountId],
        );
        await client.query(
          `INSERT INTO stack_atlas.execution_jobs (id, submission_id, status)
           VALUES ($1, $2, 'QUEUED')`,
          [executionId, submissionId],
        );
        // Violates outbox_events_event_type_check (empty string) to force rollback
        await client.query(
          `INSERT INTO stack_atlas.outbox_events (
             id, event_type, aggregate_type, aggregate_id, partition_key, payload_json
           )
           VALUES ($1, '', 'submission', $2, $2, '{}'::jsonb)`,
          [outboxId, submissionId],
        );
      }),
    ).rejects.toThrow();

    const remaining = await pool.query<{
      submissions_count: string;
      jobs_count: string;
      outbox_count: string;
    }>(
      `SELECT
         (SELECT count(*)::text FROM stack_atlas.submissions WHERE id = $1) AS submissions_count,
         (SELECT count(*)::text FROM stack_atlas.execution_jobs WHERE id = $2) AS jobs_count,
         (SELECT count(*)::text FROM stack_atlas.outbox_events WHERE id = $3) AS outbox_count`,
      [submissionId, executionId, outboxId],
    );
    expect(remaining.rows[0]).toEqual({
      submissions_count: '0',
      jobs_count: '0',
      outbox_count: '0',
    });
  });

  it('applies execution results atomically, deduplicates by event_id, and rejects stale terminal updates', async () => {
    const owner = await createPrincipal(pool, 'exec-result');
    const otherOwner = await createPrincipal(pool, 'exec-result-other');
    const created = await submissionsService.createSubmission(
      makeSubmissionInput(),
      owner,
    );

    const firstEventId = randomUUID();
    const passedEvent = makeResultEvent(
      created.submission.id,
      created.submission.executionId,
      { status: 'PASSED', exit_code: 0 },
      firstEventId,
    );

    const applied = await resultService.applyResultEvent(passedEvent);
    expect(applied.applied).toBe(true);
    if (!applied.applied) throw new Error('Expected result to be applied.');
    expect(applied.submission.status).toBe('PASSED');
    expect(applied.submission.exitCode).toBe(0);
    expect(applied.submission.completedAt).toBeInstanceOf(Date);
    expect(applied.submission.testSummary).toEqual({
      total: 1,
      passed: 1,
      failed: 0,
    });

    const jobAfterPass = await pool.query<{
      status: string;
      last_event_id: string;
      attempt_count: number;
    }>(
      `SELECT status, last_event_id, attempt_count
       FROM stack_atlas.execution_jobs
       WHERE id = $1`,
      [created.submission.executionId],
    );
    expect(jobAfterPass.rows[0]).toEqual({
      status: 'PASSED',
      last_event_id: firstEventId,
      attempt_count: 1,
    });

    // Duplicate event_id is idempotent no-op
    const duplicateOutcome = await resultService.applyResultEvent(passedEvent);
    expect(duplicateOutcome).toEqual({
      applied: false,
      reason: 'duplicate_event',
      eventId: firstEventId,
      submissionId: created.submission.id,
      executionId: created.submission.executionId,
    });

    // New event_id attempting stale terminal transition is rejected and rolled back
    const staleEventId = randomUUID();
    const staleFailedEvent = makeResultEvent(
      created.submission.id,
      created.submission.executionId,
      { status: 'FAILED', exit_code: 1 },
      staleEventId,
    );
    await expect(
      resultService.applyResultEvent(staleFailedEvent),
    ).rejects.toBeInstanceOf(StaleSubmissionTransitionError);

    const staleDedupeCheck = await pool.query(
      'SELECT event_id FROM stack_atlas.processed_execution_events WHERE event_id = $1',
      [staleEventId],
    );
    expect(staleDedupeCheck.rowCount).toBe(0);

    const currentSubmission = await submissionsService.getSubmission(
      created.submission.id,
      owner,
    );
    expect(currentSubmission.status).toBe('PASSED');

    await expect(
      submissionsService.getSubmission(created.submission.id, otherOwner),
    ).rejects.toBeInstanceOf(SubmissionNotFoundError);

    // Mismatched execution_id is rejected without mutating a queued submission
    const second = await submissionsService.createSubmission(
      makeSubmissionInput(),
      owner,
    );
    const mismatchedEvent = makeResultEvent(
      second.submission.id,
      randomUUID(),
      { status: 'PASSED', exit_code: 0 },
    );
    await expect(
      resultService.applyResultEvent(mismatchedEvent),
    ).rejects.toBeInstanceOf(ExecutionJobMismatchError);

    const secondAfterMismatch = await submissionsService.getSubmission(
      second.submission.id,
      owner,
    );
    expect(secondAfterMismatch.status).toBe('QUEUED');
  });

  it('claims unpublished outbox rows and tracks success and retry errors', async () => {
    const owner = await createPrincipal(pool, 'exec-outbox-relay');
    const created = await submissionsService.createSubmission(
      makeSubmissionInput(),
      owner,
    );

    const failingBatch = await repository.processOutboxBatch(100, async () => {
      throw new Error('broker unavailable');
    });
    expect(failingBatch.failed).toBeGreaterThanOrEqual(1);

    const afterFailure = await pool.query<{
      published_at: Date | null;
      attempts: number;
      last_error: string | null;
    }>(
      `SELECT published_at, attempts, last_error
       FROM stack_atlas.outbox_events
       WHERE aggregate_id = $1`,
      [created.submission.id],
    );
    expect(afterFailure.rows[0]).toEqual({
      published_at: null,
      attempts: 1,
      last_error: 'broker unavailable',
    });

    const publishedIds: string[] = [];
    const successBatch = await repository.processOutboxBatch(
      100,
      async (event) => {
        publishedIds.push(event.aggregateId);
      },
    );
    expect(successBatch.published).toBeGreaterThanOrEqual(1);
    expect(publishedIds).toContain(created.submission.id);

    const afterSuccess = await pool.query<{
      published_at: Date | null;
      attempts: number;
      last_error: string | null;
    }>(
      `SELECT published_at, attempts, last_error
       FROM stack_atlas.outbox_events
       WHERE aggregate_id = $1`,
      [created.submission.id],
    );
    expect(afterSuccess.rows[0]?.published_at).toBeInstanceOf(Date);
    expect(afterSuccess.rows[0]?.attempts).toBe(2);
    expect(afterSuccess.rows[0]?.last_error).toBeNull();
  });
});
