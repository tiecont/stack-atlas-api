import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { DatabaseService } from '../../../../database/database.service';
import { insertDomainEventOutbox } from '../../../../database/unit-of-work.service';
import type {
  ExecutionGraderSpecV1,
  ExecutionLimitsV1,
  ExecutionModeV1,
  ExecutionRequestedEventV1,
  ExecutionResultEventV1,
  ExecutionRuntimeV1,
  ExecutionSourceFileV1,
  ExecutionTestSummaryV1,
} from '../../contracts/execution-contract-v1';
import { assertCanApplyResult } from '../helpers/submission-lifecycle';
import {
  ExecutionJobMismatchError,
  SUBMISSION_STATUS,
  SubmissionIdempotencyConflictError,
  SubmissionNotFoundError,
  type ApplyExecutionResultOutcome,
  type CreateSubmissionResult,
  type ListSubmissionsQuery,
  type OutboxEventRecord,
  type SubmissionRecord,
  type SubmissionStatus,
  type SubmissionSummaryRecord,
} from '../types/submissions.types';

interface SubmissionRow extends QueryResultRow {
  id: string;
  account_id: string;
  org_id?: string | null;
  execution_id: string;
  execution_mode?: ExecutionModeV1;
  idempotency_key: string | null;
  exercise_id: string;
  exercise_version: string;
  runtime: ExecutionRuntimeV1;
  source_files_json: ExecutionSourceFileV1[];
  grader_spec_json: ExecutionGraderSpecV1;
  limits_json: ExecutionLimitsV1;
  status: SubmissionStatus;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  duration_ms: number | null;
  test_summary_json: ExecutionTestSummaryV1 | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

interface SubmissionTableRow extends QueryResultRow {
  id: string;
  account_id: string;
  org_id?: string | null;
  execution_mode?: ExecutionModeV1;
  idempotency_key: string | null;
  exercise_id: string;
  exercise_version: string;
  runtime: ExecutionRuntimeV1;
  source_files_json: ExecutionSourceFileV1[];
  grader_spec_json: ExecutionGraderSpecV1;
  limits_json: ExecutionLimitsV1;
  status: SubmissionStatus;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  duration_ms: number | null;
  test_summary_json: ExecutionTestSummaryV1 | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

interface SubmissionSummaryRow extends QueryResultRow {
  id: string;
  execution_id: string;
  execution_mode?: ExecutionModeV1;
  exercise_id: string;
  exercise_version: string;
  runtime: ExecutionRuntimeV1;
  status: SubmissionStatus;
  exit_code: number | null;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  duration_ms: number | null;
  test_summary_json: ExecutionTestSummaryV1 | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

interface ExecutionJobRow extends QueryResultRow {
  id: string;
  submission_id: string;
  status: SubmissionStatus;
  attempt_count: number;
  last_event_id: string | null;
}

interface OutboxEventRow extends QueryResultRow {
  id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  partition_key: string;
  payload_json: ExecutionRequestedEventV1;
  published_at: Date | null;
  attempts: number;
  last_error: string | null;
  created_at: Date;
}

export interface CreateSubmissionWithOutboxParams {
  submissionId: string;
  accountId: string;
  orgId?: string | null;
  actorSessionId?: string | null;
  executionId: string;
  executionMode?: ExecutionModeV1;
  idempotencyKey: string | null;
  exerciseId: string;
  exerciseVersion: string;
  runtime: ExecutionRuntimeV1;
  sourceFiles: ExecutionSourceFileV1[];
  graderSpec: ExecutionGraderSpecV1;
  limits: ExecutionLimitsV1;
  outboxEvent: ExecutionRequestedEventV1;
  onCreatedInTransaction?: (client: PoolClient) => Promise<void>;
}

/** Owns PostgreSQL persistence for submissions, execution jobs, outbox events, and result dedupe. */
@Injectable()
export class SubmissionsRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  async createSubmissionWithOutbox(
    params: CreateSubmissionWithOutboxParams,
  ): Promise<CreateSubmissionResult> {
    const executionMode: ExecutionModeV1 = params.executionMode ?? 'graded';
    const orgId = params.orgId ?? null;
    return this.database.transaction(async (client) => {
      await client.query(
        `SELECT set_config('app.rls_bypass', 'off', true),
                set_config('app.current_account_id', $1, true),
                set_config('app.current_org_id', $2, true)`,
        [params.accountId, orgId ?? ''],
      );

      const inserted = await client.query<SubmissionTableRow>(
        `INSERT INTO stack_atlas.submissions (
           id,
           account_id,
           org_id,
           execution_mode,
           idempotency_key,
           exercise_id,
           exercise_version,
           runtime,
           source_files_json,
           grader_spec_json,
           limits_json,
           status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12)
         ON CONFLICT (account_id, idempotency_key)
           WHERE idempotency_key IS NOT NULL
         DO NOTHING
         RETURNING id, account_id, org_id, execution_mode, idempotency_key,
                   exercise_id, exercise_version,
                   runtime, source_files_json, grader_spec_json, limits_json,
                   status, exit_code, stdout, stderr, stdout_truncated,
                   stderr_truncated, duration_ms, test_summary_json,
                   created_at, updated_at, completed_at`,
        [
          params.submissionId,
          params.accountId,
          orgId,
          executionMode,
          params.idempotencyKey,
          params.exerciseId,
          params.exerciseVersion,
          params.runtime,
          JSON.stringify(params.sourceFiles),
          JSON.stringify(params.graderSpec),
          JSON.stringify(params.limits),
          SUBMISSION_STATUS.QUEUED,
        ],
      );

      const insertedRow = inserted.rows[0];
      if (!insertedRow) {
        if (!params.idempotencyKey) {
          throw new Error('Submission insert unexpectedly returned no row.');
        }
        const existing = await this.findByAccountAndIdempotencyKey(
          client,
          params.accountId,
          params.idempotencyKey,
        );
        if (!existing) {
          throw new Error(
            'Idempotent submission conflict occurred but existing row was not found.',
          );
        }
        if (!isEquivalentSubmissionPayload(existing, params)) {
          throw new SubmissionIdempotencyConflictError();
        }
        return { submission: existing, created: false };
      }

      if (params.onCreatedInTransaction) {
        await params.onCreatedInTransaction(client);
      }

      await client.query(
        `INSERT INTO stack_atlas.execution_jobs (
           id, submission_id, status, attempt_count
         )
         VALUES ($1, $2, $3, 0)`,
        [params.executionId, params.submissionId, SUBMISSION_STATUS.QUEUED],
      );

      await client.query(
        `INSERT INTO stack_atlas.outbox_events (
           id, event_type, aggregate_type, aggregate_id, partition_key, payload_json
         )
         VALUES ($1, $2, 'submission', $3, $4, $5::jsonb)`,
        [
          params.outboxEvent.event_id,
          params.outboxEvent.event_type,
          params.submissionId,
          params.submissionId,
          JSON.stringify(params.outboxEvent),
        ],
      );

      await insertDomainEventOutbox(client, {
        eventType: 'execution.submission_queued.v1',
        aggregateType: 'submission',
        aggregateId: params.submissionId,
        orgId,
        actorAccountId: params.accountId,
        actorSessionId: params.actorSessionId ?? null,
        correlationId: params.outboxEvent.correlation_id,
        traceparent: params.outboxEvent.traceparent ?? null,
        payload: {
          submissionId: params.submissionId,
          executionId: params.executionId,
          accountId: params.accountId,
          orgId,
          exerciseId: params.exerciseId,
          runtime: params.runtime,
          executionMode,
        },
      });

      return {
        submission: toSubmissionRecord(insertedRow, params.executionId),
        created: true,
      };
    });
  }

  async listByAccount(
    accountId: string,
    query: ListSubmissionsQuery,
  ): Promise<SubmissionSummaryRecord[]> {
    const parameters: Array<string | number> = [accountId];
    const extraClauses: string[] = [];
    if (query.status !== undefined) {
      parameters.push(query.status);
      extraClauses.push(`AND s.status = $${parameters.length}`);
    }
    if (query.exerciseId !== undefined && query.exerciseId.trim().length > 0) {
      parameters.push(query.exerciseId.trim());
      extraClauses.push(`AND s.exercise_id = $${parameters.length}`);
    }
    const decodedCursor = decodeSubmissionCursor(query.cursor);
    if (decodedCursor) {
      parameters.push(decodedCursor.createdAt);
      const createdAtParam = `$${parameters.length}`;
      parameters.push(decodedCursor.id);
      const idParam = `$${parameters.length}`;
      extraClauses.push(
        `AND (s.created_at, s.id) < (${createdAtParam}::timestamptz, ${idParam}::uuid)`,
      );
    }
    parameters.push(query.limit);
    const limitParam = `$${parameters.length}`;
    parameters.push(decodedCursor ? 0 : query.offset);
    const offsetParam = `$${parameters.length}`;

    const result = await this.database.query<SubmissionSummaryRow>(
      `SELECT s.id,
              j.id AS execution_id,
              s.execution_mode,
              s.exercise_id,
              s.exercise_version,
              s.runtime,
              s.status,
              s.exit_code,
              s.stdout_truncated,
              s.stderr_truncated,
              s.duration_ms,
              s.test_summary_json,
              s.created_at,
              s.updated_at,
              s.completed_at
       FROM stack_atlas.submissions AS s
       JOIN stack_atlas.execution_jobs AS j
         ON j.submission_id = s.id
       WHERE s.account_id = $1
         ${extraClauses.join('\n         ')}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT ${limitParam}
       OFFSET ${offsetParam}`,
      parameters,
    );

    return result.rows.map(toSubmissionSummaryRecord);
  }

  async findOwnedById(
    submissionId: string,
    accountId: string,
  ): Promise<SubmissionRecord | null> {
    const result = await this.database.query<SubmissionRow>(
      `SELECT s.id,
              s.account_id,
              s.org_id,
              j.id AS execution_id,
              s.execution_mode,
              s.idempotency_key,
              s.exercise_id,
              s.exercise_version,
              s.runtime,
              s.source_files_json,
              s.grader_spec_json,
              s.limits_json,
              s.status,
              s.exit_code,
              s.stdout,
              s.stderr,
              s.stdout_truncated,
              s.stderr_truncated,
              s.duration_ms,
              s.test_summary_json,
              s.created_at,
              s.updated_at,
              s.completed_at
       FROM stack_atlas.submissions AS s
       JOIN stack_atlas.execution_jobs AS j
         ON j.submission_id = s.id
       WHERE s.id = $1
         AND s.account_id = $2`,
      [submissionId, accountId],
    );

    const row = result.rows[0];
    return row ? toSubmissionRecord(row, row.execution_id) : null;
  }

  async findOwnedByIdempotencyKey(
    accountId: string,
    idempotencyKey: string,
  ): Promise<SubmissionRecord | null> {
    const result = await this.database.query<SubmissionRow>(
      `SELECT s.id,
              s.account_id,
              s.org_id,
              j.id AS execution_id,
              s.execution_mode,
              s.idempotency_key,
              s.exercise_id,
              s.exercise_version,
              s.runtime,
              s.source_files_json,
              s.grader_spec_json,
              s.limits_json,
              s.status,
              s.exit_code,
              s.stdout,
              s.stderr,
              s.stdout_truncated,
              s.stderr_truncated,
              s.duration_ms,
              s.test_summary_json,
              s.created_at,
              s.updated_at,
              s.completed_at
       FROM stack_atlas.submissions AS s
       JOIN stack_atlas.execution_jobs AS j
         ON j.submission_id = s.id
       WHERE s.account_id = $1
         AND s.idempotency_key = $2`,
      [accountId, idempotencyKey],
    );

    const row = result.rows[0];
    return row ? toSubmissionRecord(row, row.execution_id) : null;
  }

  async applyExecutionResult(
    event: ExecutionResultEventV1,
  ): Promise<ApplyExecutionResultOutcome> {
    return this.database.transaction(async (client) => {
      const dedupe = await client.query<{ event_id: string }>(
        `INSERT INTO stack_atlas.processed_execution_events (
           event_id, submission_id, execution_id
         )
         VALUES ($1, $2, $3)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [event.event_id, event.data.submission_id, event.data.execution_id],
      );

      if (dedupe.rowCount === 0) {
        return {
          applied: false,
          reason: 'duplicate_event',
          eventId: event.event_id,
          submissionId: event.data.submission_id,
          executionId: event.data.execution_id,
        };
      }

      const lockedSubmission = await client.query<SubmissionTableRow>(
        `SELECT id, account_id, org_id, execution_mode, idempotency_key, exercise_id, exercise_version,
                runtime, source_files_json, grader_spec_json, limits_json,
                status, exit_code, stdout, stderr, stdout_truncated,
                stderr_truncated, duration_ms, test_summary_json,
                created_at, updated_at, completed_at
         FROM stack_atlas.submissions
         WHERE id = $1
         FOR UPDATE`,
        [event.data.submission_id],
      );

      const submissionRow = lockedSubmission.rows[0];
      if (!submissionRow) {
        throw new SubmissionNotFoundError();
      }

      const lockedJob = await client.query<ExecutionJobRow>(
        `SELECT id, submission_id, status, attempt_count, last_event_id
         FROM stack_atlas.execution_jobs
         WHERE submission_id = $1
         FOR UPDATE`,
        [event.data.submission_id],
      );

      const jobRow = lockedJob.rows[0];
      if (!jobRow || jobRow.id !== event.data.execution_id) {
        throw new ExecutionJobMismatchError();
      }

      assertCanApplyResult(submissionRow.status, event.data.status);

      const updatedSubmission = await client.query<SubmissionTableRow>(
        `UPDATE stack_atlas.submissions
         SET status = $2,
             exit_code = $3,
             stdout = $4,
             stderr = $5,
             stdout_truncated = $6,
             stderr_truncated = $7,
             duration_ms = $8,
             test_summary_json = $9::jsonb,
             updated_at = now(),
             completed_at = now()
         WHERE id = $1
         RETURNING id, account_id, org_id, execution_mode, idempotency_key, exercise_id, exercise_version,
                   runtime, source_files_json, grader_spec_json, limits_json,
                   status, exit_code, stdout, stderr, stdout_truncated,
                   stderr_truncated, duration_ms, test_summary_json,
                   created_at, updated_at, completed_at`,
        [
          event.data.submission_id,
          event.data.status,
          event.data.exit_code,
          event.data.stdout,
          event.data.stderr,
          event.data.stdout_truncated,
          event.data.stderr_truncated,
          event.data.duration_ms,
          JSON.stringify(event.data.test_summary),
        ],
      );

      const updatedRow = updatedSubmission.rows[0];
      if (!updatedRow) {
        throw new Error('Submission update did not return a row.');
      }

      await client.query(
        `UPDATE stack_atlas.execution_jobs
         SET status = $2,
             last_event_id = $3,
             attempt_count = GREATEST(attempt_count, 1),
             updated_at = now()
         WHERE id = $1`,
        [jobRow.id, event.data.status, event.event_id],
      );

      const mapped = toSubmissionRecord(updatedRow, jobRow.id);

      await client.query(`SELECT set_config('app.rls_bypass', 'on', true)`);
      await insertDomainEventOutbox(client, {
        eventType: 'execution.submission_completed.v1',
        aggregateType: 'submission',
        aggregateId: mapped.id,
        orgId: mapped.orgId ?? null,
        actorAccountId: mapped.accountId,
        correlationId: event.correlation_id,
        causationId: event.event_id,
        traceparent: event.traceparent ?? null,
        payload: {
          submissionId: mapped.id,
          executionId: mapped.executionId,
          accountId: mapped.accountId,
          orgId: mapped.orgId ?? null,
          exerciseId: mapped.exerciseId,
          exerciseVersion: mapped.exerciseVersion,
          runtime: mapped.runtime,
          executionMode: mapped.executionMode ?? 'graded',
          status: mapped.status,
          exitCode: mapped.exitCode,
          stdout: mapped.stdout,
          stderr: mapped.stderr,
          stdoutTruncated: mapped.stdoutTruncated,
          stderrTruncated: mapped.stderrTruncated,
          durationMs: mapped.durationMs,
          testSummary: mapped.testSummary,
          createdAt: mapped.createdAt.toISOString(),
          updatedAt: mapped.updatedAt.toISOString(),
          completedAt: mapped.completedAt?.toISOString() ?? null,
        },
      });

      return {
        applied: true,
        submission: mapped,
        eventId: event.event_id,
        executionId: jobRow.id,
      };
    });
  }

  /** Non-blocking lease-based outbox relay: commits lease BEFORE Kafka network I/O. */
  async processOutboxBatch(
    batchSize: number,
    publish: (event: OutboxEventRecord) => Promise<void>,
    options: {
      leaseMs?: number;
      maxAttempts?: number;
      backoffBaseMs?: number;
    } = {},
  ): Promise<{ claimed: number; published: number; failed: number }> {
    const leaseMs = options.leaseMs ?? 30_000;
    const maxAttempts = options.maxAttempts ?? 10;
    const backoffBaseMs =
      options.backoffBaseMs ?? (process.env['NODE_ENV'] === 'test' ? 0 : 1_000);

    // Phase 1: Short transaction claiming rows with lease and committing BEFORE network I/O.
    const claimedRecords = await this.database.transaction(async (client) => {
      const claimed = await client.query<OutboxEventRow>(
        `WITH candidate AS (
           SELECT id
           FROM stack_atlas.outbox_events
           WHERE published_at IS NULL
             AND dead_lettered_at IS NULL
             AND next_attempt_at <= now()
             AND (locked_until IS NULL OR locked_until <= now())
           ORDER BY created_at ASC, id ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE stack_atlas.outbox_events AS target
         SET locked_until = now() + ($2 * interval '1 millisecond')
         FROM candidate
         WHERE target.id = candidate.id
         RETURNING target.id, target.event_type, target.aggregate_type, target.aggregate_id,
                   target.partition_key, target.payload_json, target.published_at,
                   target.attempts, target.last_error, target.created_at`,
        [batchSize, leaseMs],
      );
      return claimed.rows.map(toOutboxEventRecord);
    });

    let published = 0;
    let failed = 0;

    // Phase 2: Perform Kafka publish completely outside any PostgreSQL transaction.
    for (const record of claimedRecords) {
      try {
        await publish(record);
        await this.database.query(
          `UPDATE stack_atlas.outbox_events
           SET published_at = now(),
               attempts = attempts + 1,
               attempt_count = attempt_count + 1,
               locked_until = NULL,
               last_error = NULL
           WHERE id = $1`,
          [record.id],
        );
        published += 1;
      } catch (error) {
        const message = sanitizeOutboxError(error);
        const nextAttemptNumber = record.attempts + 1;
        const isDeadLetter = nextAttemptNumber >= maxAttempts;
        const backoffMs = isDeadLetter
          ? 0
          : Math.min(
              60_000,
              backoffBaseMs * 2 ** Math.max(0, nextAttemptNumber - 1),
            );
        await this.database.query(
          `UPDATE stack_atlas.outbox_events
           SET attempts = attempts + 1,
               attempt_count = attempt_count + 1,
               locked_until = NULL,
               last_error = $2,
               next_attempt_at = now() + ($3 * interval '1 millisecond'),
               dead_lettered_at = CASE WHEN $4 THEN now() ELSE dead_lettered_at END
           WHERE id = $1`,
          [record.id, message, backoffMs, isDeadLetter],
        );
        failed += 1;
      }
    }

    return {
      claimed: claimedRecords.length,
      published,
      failed,
    };
  }

  /** Transitions stuck QUEUED/RUNNING submissions older than `limits.timeout_ms + graceSeconds` to SYSTEM_ERROR. */
  async reapStuckSubmissions(graceSeconds = 120): Promise<number> {
    return this.database.transaction(async (client) => {
      const reaped = await client.query<{
        id: string;
        account_id: string;
        org_id: string | null;
        exercise_id: string;
        runtime: ExecutionRuntimeV1;
        execution_mode: ExecutionModeV1;
      }>(
        `UPDATE stack_atlas.submissions
         SET status = 'SYSTEM_ERROR',
             exit_code = -1,
             stderr = CASE
               WHEN stderr = '' THEN 'Execution timed out waiting for sandbox worker.'
               ELSE stderr
             END,
             updated_at = now(),
             completed_at = now()
         WHERE status IN ('QUEUED', 'RUNNING')
           AND created_at < now() - (
             (COALESCE((limits_json->>'timeout_ms')::integer, 30000) / 1000.0 + $1)
             * interval '1 second'
           )
         RETURNING id, account_id, org_id, exercise_id, runtime, execution_mode`,
        [graceSeconds],
      );
      if (reaped.rows.length > 0) {
        const ids = reaped.rows.map((row) => row.id);
        const updatedJobs = await client.query<{
          id: string;
          submission_id: string;
        }>(
          `UPDATE stack_atlas.execution_jobs
           SET status = 'SYSTEM_ERROR', updated_at = now()
           WHERE submission_id = ANY($1::uuid[])
             AND status IN ('QUEUED', 'RUNNING')
           RETURNING id, submission_id`,
          [ids],
        );
        const jobBySub = new Map(
          updatedJobs.rows.map((job) => [job.submission_id, job.id]),
        );

        await client.query(`SELECT set_config('app.rls_bypass', 'on', true)`);
        for (const row of reaped.rows) {
          await insertDomainEventOutbox(client, {
            eventType: 'execution.submission_reaped.v1',
            aggregateType: 'submission',
            aggregateId: row.id,
            orgId: row.org_id,
            actorAccountId: row.account_id,
            payload: {
              submissionId: row.id,
              executionId: jobBySub.get(row.id) ?? null,
              accountId: row.account_id,
              orgId: row.org_id,
              exerciseId: row.exercise_id,
              runtime: row.runtime,
              executionMode: row.execution_mode ?? 'graded',
              reason: 'Execution timed out waiting for sandbox worker.',
            },
          });
        }
      }
      return reaped.rows.length;
    });
  }

  private async findByAccountAndIdempotencyKey(
    client: PoolClient,
    accountId: string,
    idempotencyKey: string,
  ): Promise<SubmissionRecord | null> {
    const result = await client.query<SubmissionRow>(
      `SELECT s.id,
              s.account_id,
              s.org_id,
              j.id AS execution_id,
              s.execution_mode,
              s.idempotency_key,
              s.exercise_id,
              s.exercise_version,
              s.runtime,
              s.source_files_json,
              s.grader_spec_json,
              s.limits_json,
              s.status,
              s.exit_code,
              s.stdout,
              s.stderr,
              s.stdout_truncated,
              s.stderr_truncated,
              s.duration_ms,
              s.test_summary_json,
              s.created_at,
              s.updated_at,
              s.completed_at
       FROM stack_atlas.submissions AS s
       JOIN stack_atlas.execution_jobs AS j
         ON j.submission_id = s.id
       WHERE s.account_id = $1
         AND s.idempotency_key = $2`,
      [accountId, idempotencyKey],
    );

    const row = result.rows[0];
    return row ? toSubmissionRecord(row, row.execution_id) : null;
  }
}

function toSubmissionRecord(
  row: SubmissionTableRow,
  executionId: string,
): SubmissionRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    ...(row.org_id !== undefined ? { orgId: row.org_id } : {}),
    executionId,
    executionMode: row.execution_mode ?? 'graded',
    idempotencyKey: row.idempotency_key,
    exerciseId: row.exercise_id,
    exerciseVersion: row.exercise_version,
    runtime: row.runtime,
    sourceFiles: row.source_files_json,
    graderSpec: row.grader_spec_json,
    limits: row.limits_json,
    status: row.status,
    exitCode: row.exit_code,
    stdout: row.stdout,
    stderr: row.stderr,
    stdoutTruncated: row.stdout_truncated,
    stderrTruncated: row.stderr_truncated,
    durationMs: row.duration_ms,
    testSummary: row.test_summary_json,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    completedAt: row.completed_at ? new Date(row.completed_at) : null,
  };
}

function toSubmissionSummaryRecord(
  row: SubmissionSummaryRow,
): SubmissionSummaryRecord {
  return {
    id: row.id,
    executionId: row.execution_id,
    executionMode: row.execution_mode ?? 'graded',
    exerciseId: row.exercise_id,
    exerciseVersion: row.exercise_version,
    runtime: row.runtime,
    status: row.status,
    exitCode: row.exit_code,
    stdoutTruncated: row.stdout_truncated,
    stderrTruncated: row.stderr_truncated,
    durationMs: row.duration_ms,
    testSummary: row.test_summary_json,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    completedAt: row.completed_at ? new Date(row.completed_at) : null,
  };
}

function toOutboxEventRecord(row: OutboxEventRow): OutboxEventRecord {
  return {
    id: row.id,
    eventType: row.event_type,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    partitionKey: row.partition_key,
    payload: row.payload_json,
    publishedAt: row.published_at ? new Date(row.published_at) : null,
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: new Date(row.created_at),
  };
}

function areFileListsEqual(
  left: readonly ExecutionSourceFileV1[],
  right: readonly ExecutionSourceFileV1[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((leftFile, index) => {
    const rightFile = right[index];
    return (
      rightFile !== undefined &&
      leftFile.path === rightFile.path &&
      leftFile.content === rightFile.content
    );
  });
}

export function isEquivalentSubmissionPayload(
  existing: SubmissionRecord,
  incoming: Pick<
    CreateSubmissionWithOutboxParams,
    | 'exerciseId'
    | 'exerciseVersion'
    | 'runtime'
    | 'sourceFiles'
    | 'graderSpec'
    | 'limits'
  >,
): boolean {
  return (
    existing.exerciseId === incoming.exerciseId &&
    existing.exerciseVersion === incoming.exerciseVersion &&
    existing.runtime === incoming.runtime &&
    areFileListsEqual(existing.sourceFiles, incoming.sourceFiles) &&
    existing.graderSpec.mode === incoming.graderSpec.mode &&
    existing.graderSpec.entry_package === incoming.graderSpec.entry_package &&
    areFileListsEqual(
      existing.graderSpec.test_files,
      incoming.graderSpec.test_files,
    ) &&
    existing.limits.timeout_ms === incoming.limits.timeout_ms &&
    existing.limits.memory_mb === incoming.limits.memory_mb &&
    existing.limits.cpu_millicores === incoming.limits.cpu_millicores &&
    existing.limits.pids_limit === incoming.limits.pids_limit &&
    existing.limits.max_output_bytes === incoming.limits.max_output_bytes
  );
}

function sanitizeOutboxError(error: unknown): string {
  const message =
    error instanceof Error && error.message.trim().length > 0
      ? error.message.trim()
      : 'Kafka outbox publish failed.';
  return message.slice(0, 500);
}

export function encodeSubmissionCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString(
    'base64url',
  );
}

export function decodeSubmissionCursor(
  cursor?: string,
): { createdAt: string; id: string } | null {
  if (!cursor) return null;
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    const [createdAt, id] = decoded.split('|');
    if (
      !createdAt ||
      !id ||
      Number.isNaN(Date.parse(createdAt)) ||
      !/^[0-9a-f-]{36}$/i.test(id)
    ) {
      return null;
    }
    return { createdAt, id };
  } catch {
    return null;
  }
}
