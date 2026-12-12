import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class AddExecutionSubmissionsAndOutbox1797084975723 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE stack_atlas.submissions (
        id uuid PRIMARY KEY,
        account_id uuid NOT NULL
          REFERENCES stack_atlas.users(id) ON DELETE RESTRICT,
        idempotency_key text
          CHECK (
            idempotency_key IS NULL
            OR char_length(idempotency_key) BETWEEN 1 AND 128
          ),
        exercise_id text NOT NULL
          CHECK (char_length(exercise_id) BETWEEN 1 AND 128),
        exercise_version text NOT NULL
          CHECK (char_length(exercise_version) BETWEEN 1 AND 64),
        runtime text NOT NULL
          CHECK (runtime = 'go'),
        source_files_json jsonb NOT NULL
          CHECK (jsonb_typeof(source_files_json) = 'array'),
        grader_spec_json jsonb NOT NULL
          CHECK (jsonb_typeof(grader_spec_json) = 'object'),
        limits_json jsonb NOT NULL
          CHECK (jsonb_typeof(limits_json) = 'object'),
        status text NOT NULL
          CHECK (
            status IN (
              'DRAFT',
              'QUEUED',
              'RUNNING',
              'PASSED',
              'FAILED',
              'COMPILE_ERROR',
              'RUNTIME_ERROR',
              'TIMEOUT',
              'SYSTEM_ERROR'
            )
          ),
        exit_code integer,
        stdout text NOT NULL DEFAULT '',
        stderr text NOT NULL DEFAULT '',
        stdout_truncated boolean NOT NULL DEFAULT false,
        stderr_truncated boolean NOT NULL DEFAULT false,
        duration_ms integer
          CHECK (duration_ms IS NULL OR duration_ms >= 0),
        test_summary_json jsonb
          CHECK (
            test_summary_json IS NULL
            OR jsonb_typeof(test_summary_json) = 'object'
          ),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        completed_at timestamptz
      );

      CREATE UNIQUE INDEX submissions_account_idempotency_key_uidx
        ON stack_atlas.submissions (account_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE INDEX submissions_account_created_id_desc_idx
        ON stack_atlas.submissions (account_id, created_at DESC, id DESC);

      CREATE TABLE stack_atlas.execution_jobs (
        id uuid PRIMARY KEY,
        submission_id uuid NOT NULL UNIQUE
          REFERENCES stack_atlas.submissions(id) ON DELETE RESTRICT,
        status text NOT NULL
          CHECK (
            status IN (
              'DRAFT',
              'QUEUED',
              'RUNNING',
              'PASSED',
              'FAILED',
              'COMPILE_ERROR',
              'RUNTIME_ERROR',
              'TIMEOUT',
              'SYSTEM_ERROR'
            )
          ),
        attempt_count integer NOT NULL DEFAULT 0
          CHECK (attempt_count >= 0),
        last_event_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stack_atlas.outbox_events (
        id uuid PRIMARY KEY,
        event_type text NOT NULL
          CHECK (char_length(event_type) BETWEEN 1 AND 128),
        aggregate_type text NOT NULL
          CHECK (char_length(aggregate_type) BETWEEN 1 AND 64),
        aggregate_id uuid NOT NULL,
        partition_key text NOT NULL
          CHECK (char_length(partition_key) BETWEEN 1 AND 128),
        payload_json jsonb NOT NULL
          CHECK (jsonb_typeof(payload_json) = 'object'),
        published_at timestamptz,
        attempts integer NOT NULL DEFAULT 0
          CHECK (attempts >= 0),
        last_error text,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX outbox_events_unpublished_idx
        ON stack_atlas.outbox_events (published_at, created_at)
        WHERE published_at IS NULL;

      CREATE TABLE stack_atlas.processed_execution_events (
        event_id uuid PRIMARY KEY,
        submission_id uuid NOT NULL,
        execution_id uuid NOT NULL,
        processed_at timestamptz NOT NULL DEFAULT now()
      );
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      DROP TABLE stack_atlas.processed_execution_events;
      DROP TABLE stack_atlas.outbox_events;
      DROP TABLE stack_atlas.execution_jobs;
      DROP TABLE stack_atlas.submissions;
    `);
  }
}
