import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class AddHotIndexesAndOutboxLeasing1798688442842 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS content_publications_item_published_desc_idx
        ON stack_atlas.content_publications (content_item_id, published_at DESC);

      CREATE INDEX IF NOT EXISTS content_publications_revision_idx
        ON stack_atlas.content_publications (revision_id);

      CREATE INDEX IF NOT EXISTS submissions_account_status_created_id_desc_idx
        ON stack_atlas.submissions (account_id, status, created_at DESC, id DESC);

      CREATE INDEX IF NOT EXISTS submissions_status_created_idx
        ON stack_atlas.submissions (status, created_at);

      CREATE INDEX IF NOT EXISTS outbox_events_unpublished_created_id_idx
        ON stack_atlas.outbox_events (created_at, id)
        WHERE published_at IS NULL;

      CREATE INDEX IF NOT EXISTS sessions_expires_at_idx
        ON stack_atlas.sessions (expires_at);

      CREATE INDEX IF NOT EXISTS processed_execution_events_processed_at_idx
        ON stack_atlas.processed_execution_events (processed_at);

      ALTER TABLE stack_atlas.outbox_events
        ADD COLUMN IF NOT EXISTS locked_until timestamptz,
        ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN IF NOT EXISTS last_error text,
        ADD COLUMN IF NOT EXISTS dead_lettered_at timestamptz;

      ALTER TABLE stack_atlas.outbox_events
        DROP CONSTRAINT IF EXISTS outbox_events_attempt_count_check;
      ALTER TABLE stack_atlas.outbox_events
        ADD CONSTRAINT outbox_events_attempt_count_check CHECK (attempt_count >= 0);

      UPDATE stack_atlas.outbox_events
        SET attempt_count = attempts
        WHERE attempt_count = 0 AND attempts > 0;

      CREATE INDEX IF NOT EXISTS outbox_events_claimable_idx
        ON stack_atlas.outbox_events (next_attempt_at, created_at, id)
        WHERE published_at IS NULL AND dead_lettered_at IS NULL;

      ALTER TABLE stack_atlas.submissions
        DROP CONSTRAINT IF EXISTS submissions_runtime_check;
      ALTER TABLE stack_atlas.submissions
        ADD CONSTRAINT submissions_runtime_check
        CHECK (runtime IN ('go', 'python', 'javascript', 'sql'));
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE stack_atlas.submissions
        DROP CONSTRAINT IF EXISTS submissions_runtime_check;
      ALTER TABLE stack_atlas.submissions
        ADD CONSTRAINT submissions_runtime_check CHECK (runtime = 'go');

      DROP INDEX IF EXISTS stack_atlas.outbox_events_claimable_idx;
      ALTER TABLE stack_atlas.outbox_events
        DROP CONSTRAINT IF EXISTS outbox_events_attempt_count_check;
      ALTER TABLE stack_atlas.outbox_events
        DROP COLUMN IF EXISTS dead_lettered_at,
        DROP COLUMN IF EXISTS next_attempt_at,
        DROP COLUMN IF EXISTS attempt_count,
        DROP COLUMN IF EXISTS locked_until;

      DROP INDEX IF EXISTS stack_atlas.processed_execution_events_processed_at_idx;
      DROP INDEX IF EXISTS stack_atlas.sessions_expires_at_idx;
      DROP INDEX IF EXISTS stack_atlas.outbox_events_unpublished_created_id_idx;
      DROP INDEX IF EXISTS stack_atlas.submissions_status_created_idx;
      DROP INDEX IF EXISTS stack_atlas.submissions_account_status_created_id_desc_idx;
      DROP INDEX IF EXISTS stack_atlas.content_publications_revision_idx;
      DROP INDEX IF EXISTS stack_atlas.content_publications_item_published_desc_idx;
    `);
  }
}
