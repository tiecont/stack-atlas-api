import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../database/migrations/migration.interface';

const ORIGINAL_RLS_TABLES = [
  'workspaces',
  'teams',
  'org_memberships',
  'sso_providers',
  'scim_tokens',
  'api_keys',
] as const;

const NEW_RLS_TABLES = [
  'audit_events',
  'subscriptions',
  'entitlements',
  'compute_credit_ledger',
  'ai_interaction_audit',
] as const;

const ALL_TENANT_RLS_TABLES = [
  ...ORIGINAL_RLS_TABLES,
  ...NEW_RLS_TABLES,
] as const;

export class Wave2SecurityHardeningAndForceRls1798691933206 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS stack_atlas.sso_auth_states (
        state_hash text PRIMARY KEY,
        org_id uuid NOT NULL REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        code_verifier text NOT NULL,
        nonce text NOT NULL,
        redirect_uri text NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS sso_auth_states_expires_at_idx
        ON stack_atlas.sso_auth_states (expires_at);

      ALTER TABLE stack_atlas.sso_providers
        ADD COLUMN IF NOT EXISTS domains text[] NOT NULL DEFAULT ARRAY[]::text[],
        ADD COLUMN IF NOT EXISTS enforced boolean NOT NULL DEFAULT false;

      UPDATE stack_atlas.sso_providers
      SET domains = ARRAY[lower(domain)]
      WHERE array_length(domains, 1) IS NULL;

      CREATE INDEX IF NOT EXISTS sso_providers_domains_gin_idx
        ON stack_atlas.sso_providers USING GIN (domains);

      ALTER TABLE stack_atlas.users
        ADD COLUMN IF NOT EXISTS mfa_last_used_step bigint,
        ADD COLUMN IF NOT EXISTS mfa_pending_secret_encrypted text;

      CREATE TABLE IF NOT EXISTS stack_atlas.processed_stripe_events (
        event_id text PRIMARY KEY,
        event_type text NOT NULL,
        processed_at timestamptz NOT NULL DEFAULT now()
      );

      ALTER TABLE stack_atlas.audit_events
        ADD COLUMN IF NOT EXISTS org_seq bigint NOT NULL DEFAULT 0;

      ALTER TABLE stack_atlas.audit_events DISABLE TRIGGER audit_events_immutable;
      WITH numbered AS (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY org_id ORDER BY seq ASC) AS rn
        FROM stack_atlas.audit_events
        WHERE org_seq = 0
      )
      UPDATE stack_atlas.audit_events AS ae
      SET org_seq = numbered.rn
      FROM numbered
      WHERE ae.id = numbered.id;
      ALTER TABLE stack_atlas.audit_events ENABLE TRIGGER audit_events_immutable;

      CREATE INDEX IF NOT EXISTS audit_events_org_seq_idx
        ON stack_atlas.audit_events (org_id, org_seq DESC);

      DROP TRIGGER IF EXISTS audit_events_no_truncate ON stack_atlas.audit_events;
      CREATE TRIGGER audit_events_no_truncate
        BEFORE TRUNCATE ON stack_atlas.audit_events
        FOR EACH STATEMENT
        EXECUTE FUNCTION stack_atlas.prevent_audit_event_mutation();
    `);

    for (const table of ALL_TENANT_RLS_TABLES) {
      await queryRunner.query(`
        ALTER TABLE stack_atlas.${table} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE stack_atlas.${table} FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS ${table}_tenant_isolation ON stack_atlas.${table};
        CREATE POLICY ${table}_tenant_isolation ON stack_atlas.${table}
          USING (
            current_setting('app.rls_bypass', true) = 'on'
            OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
          )
          WITH CHECK (
            current_setting('app.rls_bypass', true) = 'on'
            OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
          );
      `);
    }
  }

  async down(queryRunner: PoolClient): Promise<void> {
    for (const table of NEW_RLS_TABLES) {
      await queryRunner.query(`
        DROP POLICY IF EXISTS ${table}_tenant_isolation ON stack_atlas.${table};
        ALTER TABLE stack_atlas.${table} NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE stack_atlas.${table} DISABLE ROW LEVEL SECURITY;
      `);
    }

    for (const table of ORIGINAL_RLS_TABLES) {
      await queryRunner.query(`
        DROP POLICY IF EXISTS ${table}_tenant_isolation ON stack_atlas.${table};
        ALTER TABLE stack_atlas.${table} NO FORCE ROW LEVEL SECURITY;
        CREATE POLICY ${table}_tenant_isolation ON stack_atlas.${table}
          USING (
            coalesce(current_setting('app.current_org_id', true), '') = ''
            OR org_id::text = current_setting('app.current_org_id', true)
          );
      `);
    }

    await queryRunner.query(`
      DROP TRIGGER IF EXISTS audit_events_no_truncate ON stack_atlas.audit_events;
      DROP INDEX IF EXISTS stack_atlas.audit_events_org_seq_idx;
      ALTER TABLE stack_atlas.audit_events
        DROP COLUMN IF EXISTS org_seq;

      DROP TABLE IF EXISTS stack_atlas.processed_stripe_events;

      ALTER TABLE stack_atlas.users
        DROP COLUMN IF EXISTS mfa_pending_secret_encrypted,
        DROP COLUMN IF EXISTS mfa_last_used_step;

      DROP INDEX IF EXISTS stack_atlas.sso_providers_domains_gin_idx;
      ALTER TABLE stack_atlas.sso_providers
        DROP COLUMN IF EXISTS enforced,
        DROP COLUMN IF EXISTS domains;

      DROP TABLE IF EXISTS stack_atlas.sso_auth_states;
    `);
  }
}
