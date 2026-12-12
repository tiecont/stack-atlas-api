import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { DatabaseService } from '../../../../database/database.service';
import type {
  ExecutionGraderSpecV1,
  ExecutionLimitsV1,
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
  execution_id: string;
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
  executionId: string;
  idempotencyKey: string | null;
  exerciseId: string;
  exerciseVersion: string;
  runtime: ExecutionRuntimeV1;
  sourceFiles: ExecutionSourceFileV1[];
  graderSpec: ExecutionGraderSpecV1;
  limits: ExecutionLimitsV1;
  outboxEvent: ExecutionRequestedEventV1;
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
    return this.database.transaction(async (client) => {
      const inserted = await client.query<SubmissionTableRow>(
        `INSERT INTO stack_atlas.submissions (
           id,
           account_id,
           idempotency_key,
           exercise_id,
           exercise_version,
           runtime,
           source_files_json,
           grader_spec_json,
           limits_json,
           status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10)
         ON CONFLICT (account_id, idempotency_key)
           WHERE idempotency_key IS NOT NULL
         DO NOTHING
         RETURNING id, account_id, idempotency_key, exercise_id, exercise_version,
                   runtime, source_files_json, grader_spec_json, limits_json,
                   status, exit_code, stdout, stderr, stdout_truncated,
                   stderr_truncated, duration_ms, test_summary_json,
                   created_at, updated_at, completed_at`,
        [
          params.submissionId,
          params.accountId,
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
    let statusClause = '';
    if (query.status !== undefined) {
      parameters.push(query.status);
      statusClause = `AND s.status = $${parameters.length}`;
    }
    parameters.push(query.limit);
    const limitParam = `$${parameters.length}`;
    parameters.push(query.offset);
    const offsetParam = `$${parameters.length}`;

    const result = await this.database.query<SubmissionSummaryRow>(
      `SELECT s.id,
              j.id AS execution_id,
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
         ${statusClause}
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
              j.id AS execution_id,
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
        `SELECT id, account_id, idempotency_key, exercise_id, exercise_version,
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
         RETURNING id, account_id, idempotency_key, exercise_id, exercise_version,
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

      return {
        applied: true,
        submission: toSubmissionRecord(updatedRow, jobRow.id),
        eventId: event.event_id,
        executionId: jobRow.id,
      };
    });
  }

  async processOutboxBatch(
    batchSize: number,
    publish: (event: OutboxEventRecord) => Promise<void>,
  ): Promise<{ claimed: number; published: number; failed: number }> {
    return this.database.transaction(async (client) => {
      const claimedRows = await client.query<OutboxEventRow>(
        `SELECT id, event_type, aggregate_type, aggregate_id, partition_key,
                payload_json, published_at, attempts, last_error, created_at
         FROM stack_atlas.outbox_events
         WHERE published_at IS NULL
         ORDER BY created_at ASC, id ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      let published = 0;
      let failed = 0;

      for (const row of claimedRows.rows) {
        const record = toOutboxEventRecord(row);
        try {
          await publish(record);
          await client.query(
            `UPDATE stack_atlas.outbox_events
             SET published_at = now(),
                 attempts = attempts + 1,
                 last_error = NULL
             WHERE id = $1`,
            [record.id],
          );
          published += 1;
        } catch (error) {
          const message = sanitizeOutboxError(error);
          await client.query(
            `UPDATE stack_atlas.outbox_events
             SET attempts = attempts + 1,
                 last_error = $2
             WHERE id = $1`,
            [record.id, message],
          );
          failed += 1;
        }
      }

      return {
        claimed: claimedRows.rows.length,
        published,
        failed,
      };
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
              j.id AS execution_id,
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
    executionId,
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

function isEquivalentSubmissionPayload(
  existing: SubmissionRecord,
  incoming: CreateSubmissionWithOutboxParams,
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
