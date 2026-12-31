import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../database/migrations/migration.interface';

export class AddImmutableAuditLog1798688442923 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE stack_atlas.audit_events (
        id uuid PRIMARY KEY,
        seq bigserial UNIQUE NOT NULL,
        org_id uuid REFERENCES stack_atlas.organizations(id) ON DELETE RESTRICT,
        actor_account_id uuid,
        actor_session_id uuid,
        action text NOT NULL
          CHECK (char_length(action) BETWEEN 1 AND 128),
        resource_type text NOT NULL
          CHECK (char_length(resource_type) BETWEEN 1 AND 64),
        resource_id text,
        outcome text NOT NULL
          CHECK (outcome IN ('succeeded', 'failed')),
        metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb
          CHECK (jsonb_typeof(metadata_json) = 'object'),
        ip_address text,
        request_id text,
        prev_hash char(64) NOT NULL
          CHECK (prev_hash ~ '^[a-f0-9]{64}$'),
        row_hash char(64) NOT NULL UNIQUE
          CHECK (row_hash ~ '^[a-f0-9]{64}$'),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX audit_events_org_created_idx
        ON stack_atlas.audit_events (org_id, seq DESC);

      CREATE INDEX audit_events_action_created_idx
        ON stack_atlas.audit_events (action, created_at DESC);

      CREATE FUNCTION stack_atlas.prevent_audit_event_mutation()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $function$
      BEGIN
        RAISE EXCEPTION 'audit events are immutable' USING ERRCODE = '55000';
      END;
      $function$;

      CREATE TRIGGER audit_events_immutable
        BEFORE UPDATE OR DELETE ON stack_atlas.audit_events
        FOR EACH ROW EXECUTE FUNCTION stack_atlas.prevent_audit_event_mutation();
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS stack_atlas.audit_events;
      DROP FUNCTION IF EXISTS stack_atlas.prevent_audit_event_mutation();
    `);
  }
}
