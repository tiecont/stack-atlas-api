import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class EvolveCheckpointsAndAddOrganizationInvitations1798700000050 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      ALTER TABLE stack_atlas.checkpoints
        ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
        ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'git' CHECK (source IN ('git', 'cms')),
        ADD COLUMN IF NOT EXISTS author_account_id uuid REFERENCES stack_atlas.users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS published_by uuid REFERENCES stack_atlas.users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS published_at timestamptz;

      ALTER TABLE stack_atlas.checkpoints
        DROP CONSTRAINT IF EXISTS checkpoints_article_slug_key;
      ALTER TABLE stack_atlas.checkpoints
        ADD CONSTRAINT checkpoints_org_slug_version_uidx UNIQUE NULLS NOT DISTINCT (org_id, article_slug, version);

      CREATE UNIQUE INDEX checkpoints_global_published_uidx
        ON stack_atlas.checkpoints (article_slug)
        WHERE status = 'PUBLISHED' AND org_id IS NULL;
      CREATE UNIQUE INDEX checkpoints_org_published_uidx
        ON stack_atlas.checkpoints (org_id, article_slug)
        WHERE status = 'PUBLISHED' AND org_id IS NOT NULL;

      ALTER TABLE stack_atlas.checkpoints ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.checkpoints FORCE ROW LEVEL SECURITY;
      CREATE POLICY checkpoints_tenant_and_public_isolation ON stack_atlas.checkpoints
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR (org_id IS NULL AND status = 'PUBLISHED')
          OR (org_id IS NOT NULL AND org_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR (org_id IS NOT NULL AND org_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
        );

      CREATE TABLE stack_atlas.organization_invitations (
        id uuid PRIMARY KEY,
        org_id uuid NOT NULL REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        inviter_account_id uuid REFERENCES stack_atlas.users(id) ON DELETE SET NULL,
        invitee_email text NOT NULL CHECK (invitee_email = lower(invitee_email) AND char_length(invitee_email) BETWEEN 3 AND 254),
        invitee_account_id uuid REFERENCES stack_atlas.users(id) ON DELETE SET NULL,
        team_id uuid REFERENCES stack_atlas.teams(id) ON DELETE SET NULL,
        role text NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('ORG_OWNER', 'ORG_ADMIN', 'TEAM_MANAGER', 'MEMBER')),
        token_hash char(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
        status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED', 'EXPIRED')),
        expires_at timestamptz NOT NULL,
        responded_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX org_invitations_pending_email_uidx
        ON stack_atlas.organization_invitations (org_id, invitee_email)
        WHERE status = 'PENDING';
      CREATE INDEX org_invitations_invitee_email_pending_idx
        ON stack_atlas.organization_invitations (invitee_email, created_at DESC)
        WHERE status = 'PENDING';
      CREATE INDEX org_invitations_org_status_idx
        ON stack_atlas.organization_invitations (org_id, status, created_at DESC);

      ALTER TABLE stack_atlas.organization_invitations ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.organization_invitations FORCE ROW LEVEL SECURITY;
      CREATE POLICY organization_invitations_dual_isolation ON stack_atlas.organization_invitations
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
          OR invitee_account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
          OR (
            invitee_account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
            AND status IN ('ACCEPTED', 'DECLINED')
          )
        );
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      DROP POLICY IF EXISTS organization_invitations_dual_isolation ON stack_atlas.organization_invitations;
      ALTER TABLE stack_atlas.organization_invitations NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.organization_invitations DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.organization_invitations;

      DROP POLICY IF EXISTS checkpoints_tenant_and_public_isolation ON stack_atlas.checkpoints;
      ALTER TABLE stack_atlas.checkpoints NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.checkpoints DISABLE ROW LEVEL SECURITY;
      DROP INDEX IF EXISTS stack_atlas.checkpoints_org_published_uidx;
      DROP INDEX IF EXISTS stack_atlas.checkpoints_global_published_uidx;
      ALTER TABLE stack_atlas.checkpoints DROP CONSTRAINT IF EXISTS checkpoints_org_slug_version_uidx;
      ALTER TABLE stack_atlas.checkpoints
        DROP COLUMN IF EXISTS published_at,
        DROP COLUMN IF EXISTS published_by,
        DROP COLUMN IF EXISTS author_account_id,
        DROP COLUMN IF EXISTS source,
        DROP COLUMN IF EXISTS status,
        DROP COLUMN IF EXISTS version,
        DROP COLUMN IF EXISTS org_id;
      ALTER TABLE stack_atlas.checkpoints
        ADD CONSTRAINT checkpoints_article_slug_key UNIQUE (article_slug);
    `);
  }
}
