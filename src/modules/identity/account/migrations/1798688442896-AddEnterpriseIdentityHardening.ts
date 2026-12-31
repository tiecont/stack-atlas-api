import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class AddEnterpriseIdentityHardening1798688442896 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE stack_atlas.users
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE',
        ADD COLUMN IF NOT EXISTS failed_login_count integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS locked_until timestamptz,
        ADD COLUMN IF NOT EXISTS mfa_enabled boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS mfa_secret_encrypted text,
        ADD COLUMN IF NOT EXISTS mfa_recovery_codes_json jsonb,
        ADD COLUMN IF NOT EXISTS erased_at timestamptz,
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

      ALTER TABLE stack_atlas.users
        DROP CONSTRAINT IF EXISTS users_status_check;
      ALTER TABLE stack_atlas.users
        ADD CONSTRAINT users_status_check
        CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED'));

      ALTER TABLE stack_atlas.users
        DROP CONSTRAINT IF EXISTS users_failed_login_count_check;
      ALTER TABLE stack_atlas.users
        ADD CONSTRAINT users_failed_login_count_check
        CHECK (failed_login_count >= 0);

      CREATE TABLE stack_atlas.password_reset_tokens (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL
          REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        token_hash char(64) NOT NULL UNIQUE
          CHECK (token_hash ~ '^[a-f0-9]{64}$'),
        expires_at timestamptz NOT NULL,
        used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX password_reset_tokens_user_idx
        ON stack_atlas.password_reset_tokens (user_id, expires_at DESC);
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS stack_atlas.password_reset_tokens;
      ALTER TABLE stack_atlas.users
        DROP CONSTRAINT IF EXISTS users_failed_login_count_check,
        DROP CONSTRAINT IF EXISTS users_status_check;
      ALTER TABLE stack_atlas.users
        DROP COLUMN IF EXISTS updated_at,
        DROP COLUMN IF EXISTS erased_at,
        DROP COLUMN IF EXISTS mfa_recovery_codes_json,
        DROP COLUMN IF EXISTS mfa_secret_encrypted,
        DROP COLUMN IF EXISTS mfa_enabled,
        DROP COLUMN IF EXISTS locked_until,
        DROP COLUMN IF EXISTS failed_login_count,
        DROP COLUMN IF EXISTS status;
    `);
  }
}
