import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class V3SecurityHardeningSamlSigningKeyIndexAndExecutionMode1798700000060 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      WITH ranked AS (
        SELECT key_id, ROW_NUMBER() OVER (ORDER BY created_at DESC) AS rn
        FROM stack_atlas.issuer_signing_keys
        WHERE active = true
      )
      UPDATE stack_atlas.issuer_signing_keys AS k
      SET active = false
      FROM ranked
      WHERE k.key_id = ranked.key_id AND ranked.rn > 1;

      CREATE UNIQUE INDEX issuer_signing_keys_single_active_uidx
        ON stack_atlas.issuer_signing_keys ((true))
        WHERE active = true;

      ALTER TABLE stack_atlas.sso_providers
        ADD COLUMN IF NOT EXISTS idp_entity_id text,
        ADD COLUMN IF NOT EXISTS idp_sso_url text,
        ADD COLUMN IF NOT EXISTS idp_x509_cert_pem text,
        ADD COLUMN IF NOT EXISTS sp_entity_id text,
        ADD COLUMN IF NOT EXISTS saml_name_id_format text DEFAULT 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress';

      CREATE TABLE stack_atlas.saml_consumed_assertions (
        assertion_id_hash char(64) PRIMARY KEY CHECK (assertion_id_hash ~ '^[a-f0-9]{64}$'),
        org_id uuid NOT NULL REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX saml_consumed_assertions_expires_idx
        ON stack_atlas.saml_consumed_assertions (expires_at);

      ALTER TABLE stack_atlas.saml_consumed_assertions ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.saml_consumed_assertions FORCE ROW LEVEL SECURITY;
      CREATE POLICY saml_consumed_assertions_tenant_isolation ON stack_atlas.saml_consumed_assertions
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
        );

      ALTER TABLE stack_atlas.submissions
        ADD COLUMN IF NOT EXISTS execution_mode text NOT NULL DEFAULT 'graded',
        ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES stack_atlas.organizations(id) ON DELETE SET NULL;
      ALTER TABLE stack_atlas.submissions
        DROP CONSTRAINT IF EXISTS submissions_execution_mode_check;
      ALTER TABLE stack_atlas.submissions
        ADD CONSTRAINT submissions_execution_mode_check
        CHECK (execution_mode IN ('graded', 'scratchpad'));
      CREATE INDEX submissions_org_created_idx
        ON stack_atlas.submissions (org_id, created_at DESC)
        WHERE org_id IS NOT NULL;

      ALTER TABLE stack_atlas.platform_role_permissions
        DROP CONSTRAINT IF EXISTS platform_role_permissions_permission_check;
      ALTER TABLE stack_atlas.platform_role_permissions
        ADD CONSTRAINT platform_role_permissions_permission_check
        CHECK (permission IN (
          'admin:dashboard', 'content:read', 'content:create', 'content:update', 'content:publish', 'content:archive',
          'users:read', 'users:manage_roles', 'exercises:write', 'paths:write', 'checkpoints:write',
          'execution:ops_read', 'execution:ops_replay', 'orgs:manage_plans'
        ));

      INSERT INTO stack_atlas.platform_role_permissions (role_key, permission) VALUES
        ('platform-admin', 'users:read'),
        ('platform-admin', 'users:manage_roles'),
        ('platform-admin', 'exercises:write'),
        ('platform-admin', 'paths:write'),
        ('platform-admin', 'checkpoints:write'),
        ('platform-admin', 'execution:ops_read'),
        ('platform-admin', 'execution:ops_replay'),
        ('platform-admin', 'orgs:manage_plans'),
        ('content-editor', 'checkpoints:write'),
        ('content-editor', 'exercises:write'),
        ('content-publisher', 'paths:write')
      ON CONFLICT (role_key, permission) DO NOTHING;
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      DELETE FROM stack_atlas.platform_role_permissions
      WHERE permission IN (
        'users:read', 'users:manage_roles', 'exercises:write', 'paths:write',
        'checkpoints:write', 'execution:ops_read', 'execution:ops_replay', 'orgs:manage_plans'
      );

      ALTER TABLE stack_atlas.platform_role_permissions
        DROP CONSTRAINT IF EXISTS platform_role_permissions_permission_check;
      ALTER TABLE stack_atlas.platform_role_permissions
        ADD CONSTRAINT platform_role_permissions_permission_check
        CHECK (permission IN (
          'admin:dashboard', 'content:read', 'content:create',
          'content:update', 'content:publish', 'content:archive'
        ));

      DROP INDEX IF EXISTS stack_atlas.submissions_org_created_idx;
      ALTER TABLE stack_atlas.submissions
        DROP CONSTRAINT IF EXISTS submissions_execution_mode_check;
      ALTER TABLE stack_atlas.submissions
        DROP COLUMN IF EXISTS org_id,
        DROP COLUMN IF EXISTS execution_mode;

      DROP POLICY IF EXISTS saml_consumed_assertions_tenant_isolation ON stack_atlas.saml_consumed_assertions;
      ALTER TABLE stack_atlas.saml_consumed_assertions NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.saml_consumed_assertions DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.saml_consumed_assertions;

      ALTER TABLE stack_atlas.sso_providers
        DROP COLUMN IF EXISTS saml_name_id_format,
        DROP COLUMN IF EXISTS sp_entity_id,
        DROP COLUMN IF EXISTS idp_x509_cert_pem,
        DROP COLUMN IF EXISTS idp_sso_url,
        DROP COLUMN IF EXISTS idp_entity_id;

      DROP INDEX IF EXISTS stack_atlas.issuer_signing_keys_single_active_uidx;
    `);
  }
}
