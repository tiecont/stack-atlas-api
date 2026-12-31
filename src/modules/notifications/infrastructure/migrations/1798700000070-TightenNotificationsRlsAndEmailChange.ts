import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class TightenNotificationsRlsAndEmailChange1798700000070 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      DROP POLICY IF EXISTS notifications_dual_isolation ON stack_atlas.notifications;
      CREATE POLICY notifications_account_isolation ON stack_atlas.notifications
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
        );

      ALTER TABLE stack_atlas.users
        ADD COLUMN IF NOT EXISTS pending_email text,
        ADD COLUMN IF NOT EXISTS pending_email_otp_hash char(64),
        ADD COLUMN IF NOT EXISTS pending_email_expires_at timestamptz;
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      ALTER TABLE stack_atlas.users
        DROP COLUMN IF EXISTS pending_email_expires_at,
        DROP COLUMN IF EXISTS pending_email_otp_hash,
        DROP COLUMN IF EXISTS pending_email;

      DROP POLICY IF EXISTS notifications_account_isolation ON stack_atlas.notifications;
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
    `);
  }
}
