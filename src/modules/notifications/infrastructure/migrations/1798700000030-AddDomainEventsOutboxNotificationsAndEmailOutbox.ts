import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class AddDomainEventsOutboxNotificationsAndEmailOutbox1798700000030 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      CREATE TABLE stack_atlas.domain_events_outbox (
        id uuid PRIMARY KEY,
        seq bigserial UNIQUE NOT NULL,
        event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 128),
        schema_version smallint NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
        aggregate_type text NOT NULL CHECK (char_length(aggregate_type) BETWEEN 1 AND 64),
        aggregate_id text NOT NULL CHECK (char_length(aggregate_id) BETWEEN 1 AND 128),
        org_id uuid REFERENCES stack_atlas.organizations(id) ON DELETE SET NULL,
        actor_account_id uuid,
        actor_session_id uuid,
        correlation_id text NOT NULL CHECK (char_length(correlation_id) BETWEEN 1 AND 128),
        causation_id text,
        traceparent text,
        payload_json jsonb NOT NULL CHECK (jsonb_typeof(payload_json) = 'object'),
        occurred_at timestamptz NOT NULL DEFAULT now(),
        locked_until timestamptz,
        attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        dispatched_at timestamptz,
        dead_lettered_at timestamptz,
        last_error text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX domain_events_outbox_claimable_idx
        ON stack_atlas.domain_events_outbox (next_attempt_at, seq)
        WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL;
      CREATE INDEX domain_events_outbox_aggregate_idx
        ON stack_atlas.domain_events_outbox (aggregate_type, aggregate_id, seq DESC);
      CREATE INDEX domain_events_outbox_dead_letter_idx
        ON stack_atlas.domain_events_outbox (dead_lettered_at DESC)
        WHERE dead_lettered_at IS NOT NULL;

      CREATE TABLE stack_atlas.domain_event_deliveries (
        event_id uuid NOT NULL REFERENCES stack_atlas.domain_events_outbox(id) ON DELETE CASCADE,
        consumer_name text NOT NULL CHECK (char_length(consumer_name) BETWEEN 1 AND 64),
        processed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (event_id, consumer_name)
      );
      CREATE INDEX domain_event_deliveries_processed_idx
        ON stack_atlas.domain_event_deliveries (processed_at);

      CREATE TABLE stack_atlas.notifications (
        id uuid PRIMARY KEY,
        account_id uuid NOT NULL REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        org_id uuid REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        category text NOT NULL CHECK (category IN ('SECURITY', 'LEARNING', 'CREDENTIAL', 'INVITATION', 'BILLING', 'EXECUTION')),
        event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 128),
        title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
        body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
        action_url text CHECK (action_url IS NULL OR (char_length(action_url) <= 512 AND action_url ~ '^/')),
        metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata_json) = 'object'),
        dedupe_key text CHECK (dedupe_key IS NULL OR char_length(dedupe_key) BETWEEN 1 AND 160),
        read_at timestamptz,
        archived_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX notifications_account_dedupe_uidx
        ON stack_atlas.notifications (account_id, dedupe_key)
        WHERE dedupe_key IS NOT NULL;
      CREATE INDEX notifications_account_unread_idx
        ON stack_atlas.notifications (account_id, created_at DESC)
        WHERE read_at IS NULL AND archived_at IS NULL;
      CREATE INDEX notifications_account_created_idx
        ON stack_atlas.notifications (account_id, created_at DESC);

      CREATE TABLE stack_atlas.email_outbox (
        id uuid PRIMARY KEY,
        org_id uuid REFERENCES stack_atlas.organizations(id) ON DELETE SET NULL,
        account_id uuid REFERENCES stack_atlas.users(id) ON DELETE SET NULL,
        recipient_email text NOT NULL CHECK (char_length(recipient_email) BETWEEN 3 AND 254),
        template_key text NOT NULL CHECK (char_length(template_key) BETWEEN 1 AND 64),
        dedupe_key text UNIQUE CHECK (dedupe_key IS NULL OR char_length(dedupe_key) BETWEEN 1 AND 160),
        subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
        payload_encrypted text,
        status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'DEAD_LETTERED', 'SKIPPED_OPT_OUT')),
        provider_message_id text,
        locked_until timestamptz,
        attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        sent_at timestamptz,
        dead_lettered_at timestamptz,
        last_error text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX email_outbox_claimable_idx
        ON stack_atlas.email_outbox (next_attempt_at, created_at)
        WHERE status = 'PENDING';

      ALTER TABLE stack_atlas.domain_events_outbox ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.domain_events_outbox FORCE ROW LEVEL SECURITY;
      CREATE POLICY domain_events_outbox_dual_isolation ON stack_atlas.domain_events_outbox
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR (org_id IS NOT NULL AND org_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
          OR (org_id IS NULL AND actor_account_id = nullif(current_setting('app.current_account_id', true), '')::uuid)
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR (org_id IS NOT NULL AND org_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
          OR (org_id IS NULL AND actor_account_id = nullif(current_setting('app.current_account_id', true), '')::uuid)
        );

      ALTER TABLE stack_atlas.domain_event_deliveries ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.domain_event_deliveries FORCE ROW LEVEL SECURITY;
      CREATE POLICY domain_event_deliveries_relay_only ON stack_atlas.domain_event_deliveries
        USING (current_setting('app.rls_bypass', true) = 'on')
        WITH CHECK (current_setting('app.rls_bypass', true) = 'on');

      ALTER TABLE stack_atlas.notifications ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.notifications FORCE ROW LEVEL SECURITY;
      CREATE POLICY notifications_dual_isolation ON stack_atlas.notifications
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
          OR (org_id IS NOT NULL AND org_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
          OR (org_id IS NOT NULL AND org_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
        );

      ALTER TABLE stack_atlas.email_outbox ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.email_outbox FORCE ROW LEVEL SECURITY;
      CREATE POLICY email_outbox_dual_isolation ON stack_atlas.email_outbox
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR (org_id IS NOT NULL AND org_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
          OR (org_id IS NULL AND account_id = nullif(current_setting('app.current_account_id', true), '')::uuid)
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR (org_id IS NOT NULL AND org_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
          OR (org_id IS NULL AND account_id = nullif(current_setting('app.current_account_id', true), '')::uuid)
        );
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      DROP POLICY IF EXISTS email_outbox_dual_isolation ON stack_atlas.email_outbox;
      ALTER TABLE stack_atlas.email_outbox NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.email_outbox DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.email_outbox;

      DROP POLICY IF EXISTS notifications_dual_isolation ON stack_atlas.notifications;
      ALTER TABLE stack_atlas.notifications NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.notifications DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.notifications;

      DROP POLICY IF EXISTS domain_event_deliveries_relay_only ON stack_atlas.domain_event_deliveries;
      ALTER TABLE stack_atlas.domain_event_deliveries NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.domain_event_deliveries DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.domain_event_deliveries;

      DROP POLICY IF EXISTS domain_events_outbox_dual_isolation ON stack_atlas.domain_events_outbox;
      ALTER TABLE stack_atlas.domain_events_outbox NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.domain_events_outbox DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.domain_events_outbox;
    `);
  }
}
