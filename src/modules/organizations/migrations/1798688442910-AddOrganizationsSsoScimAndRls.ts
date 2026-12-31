import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../database/migrations/migration.interface';

export class AddOrganizationsSsoScimAndRls1798688442910 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE stack_atlas.organizations (
        id uuid PRIMARY KEY,
        slug text NOT NULL UNIQUE
          CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
        name text NOT NULL
          CHECK (char_length(name) BETWEEN 1 AND 160),
        primary_domain text UNIQUE,
        ai_enabled boolean NOT NULL DEFAULT true,
        zero_data_retention boolean NOT NULL DEFAULT false,
        byo_llm_endpoint text,
        created_by uuid REFERENCES stack_atlas.users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stack_atlas.workspaces (
        id uuid PRIMARY KEY,
        org_id uuid NOT NULL
          REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        slug text NOT NULL
          CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]?$'),
        name text NOT NULL
          CHECK (char_length(name) BETWEEN 1 AND 160),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (org_id, slug)
      );

      CREATE TABLE stack_atlas.teams (
        id uuid PRIMARY KEY,
        org_id uuid NOT NULL
          REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        workspace_id uuid
          REFERENCES stack_atlas.workspaces(id) ON DELETE SET NULL,
        name text NOT NULL
          CHECK (char_length(name) BETWEEN 1 AND 160),
        external_id text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (org_id, name)
      );

      CREATE TABLE stack_atlas.org_memberships (
        id uuid PRIMARY KEY,
        org_id uuid NOT NULL
          REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        user_id uuid NOT NULL
          REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        team_id uuid
          REFERENCES stack_atlas.teams(id) ON DELETE SET NULL,
        role text NOT NULL DEFAULT 'MEMBER'
          CHECK (role IN ('ORG_OWNER', 'ORG_ADMIN', 'TEAM_MANAGER', 'MEMBER')),
        status text NOT NULL DEFAULT 'ACTIVE'
          CHECK (status IN ('ACTIVE', 'INVITED', 'SUSPENDED')),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (org_id, user_id)
      );

      CREATE INDEX org_memberships_user_idx
        ON stack_atlas.org_memberships (user_id, status);

      CREATE TABLE stack_atlas.sso_providers (
        id uuid PRIMARY KEY,
        org_id uuid NOT NULL UNIQUE
          REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        protocol text NOT NULL DEFAULT 'OIDC'
          CHECK (protocol IN ('OIDC', 'SAML')),
        domain text NOT NULL UNIQUE,
        issuer_url text NOT NULL,
        client_id text NOT NULL,
        client_secret_encrypted text,
        authorization_endpoint text,
        token_endpoint text,
        enabled boolean NOT NULL DEFAULT true,
        jit_provisioning boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stack_atlas.scim_tokens (
        id uuid PRIMARY KEY,
        org_id uuid NOT NULL
          REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        name text NOT NULL
          CHECK (char_length(name) BETWEEN 1 AND 128),
        token_prefix text NOT NULL,
        token_hash char(64) NOT NULL UNIQUE
          CHECK (token_hash ~ '^[a-f0-9]{64}$'),
        revoked_at timestamptz,
        last_used_at timestamptz,
        created_by uuid REFERENCES stack_atlas.users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stack_atlas.api_keys (
        id uuid PRIMARY KEY,
        org_id uuid NOT NULL
          REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        name text NOT NULL
          CHECK (char_length(name) BETWEEN 1 AND 128),
        key_prefix text NOT NULL,
        key_hash char(64) NOT NULL UNIQUE
          CHECK (key_hash ~ '^[a-f0-9]{64}$'),
        scopes jsonb NOT NULL DEFAULT '[]'::jsonb
          CHECK (jsonb_typeof(scopes) = 'array'),
        expires_at timestamptz,
        revoked_at timestamptz,
        last_used_at timestamptz,
        created_by uuid REFERENCES stack_atlas.users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      ALTER TABLE stack_atlas.workspaces ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.teams ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.org_memberships ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.sso_providers ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.scim_tokens ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.api_keys ENABLE ROW LEVEL SECURITY;

      CREATE POLICY workspaces_tenant_isolation ON stack_atlas.workspaces
        USING (
          coalesce(current_setting('app.current_org_id', true), '') = ''
          OR org_id::text = current_setting('app.current_org_id', true)
        );
      CREATE POLICY teams_tenant_isolation ON stack_atlas.teams
        USING (
          coalesce(current_setting('app.current_org_id', true), '') = ''
          OR org_id::text = current_setting('app.current_org_id', true)
        );
      CREATE POLICY org_memberships_tenant_isolation ON stack_atlas.org_memberships
        USING (
          coalesce(current_setting('app.current_org_id', true), '') = ''
          OR org_id::text = current_setting('app.current_org_id', true)
        );
      CREATE POLICY sso_providers_tenant_isolation ON stack_atlas.sso_providers
        USING (
          coalesce(current_setting('app.current_org_id', true), '') = ''
          OR org_id::text = current_setting('app.current_org_id', true)
        );
      CREATE POLICY scim_tokens_tenant_isolation ON stack_atlas.scim_tokens
        USING (
          coalesce(current_setting('app.current_org_id', true), '') = ''
          OR org_id::text = current_setting('app.current_org_id', true)
        );
      CREATE POLICY api_keys_tenant_isolation ON stack_atlas.api_keys
        USING (
          coalesce(current_setting('app.current_org_id', true), '') = ''
          OR org_id::text = current_setting('app.current_org_id', true)
        );
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS stack_atlas.api_keys;
      DROP TABLE IF EXISTS stack_atlas.scim_tokens;
      DROP TABLE IF EXISTS stack_atlas.sso_providers;
      DROP TABLE IF EXISTS stack_atlas.org_memberships;
      DROP TABLE IF EXISTS stack_atlas.teams;
      DROP TABLE IF EXISTS stack_atlas.workspaces;
      DROP TABLE IF EXISTS stack_atlas.organizations;
    `);
  }
}
