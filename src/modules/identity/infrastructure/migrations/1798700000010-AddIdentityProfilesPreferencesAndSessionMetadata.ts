import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

const ACCOUNT_RLS_TABLES = [
  'account_profiles',
  'account_preferences',
  'session_metadata',
] as const;

export class AddIdentityProfilesPreferencesAndSessionMetadata1798700000010 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      CREATE TABLE stack_atlas.account_profiles (
        account_id uuid PRIMARY KEY REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        display_name text NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 120),
        username text UNIQUE CHECK (username IS NULL OR username ~ '^[a-z0-9](?:[a-z0-9_-]{1,30}[a-z0-9])?$'),
        job_title text NOT NULL DEFAULT '' CHECK (char_length(job_title) <= 120),
        target_role text NOT NULL DEFAULT '' CHECK (char_length(target_role) <= 80),
        headline text NOT NULL DEFAULT '' CHECK (char_length(headline) <= 160),
        bio text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 1000),
        avatar_url text CHECK (
          avatar_url IS NULL OR (
            char_length(avatar_url) <= 512
            AND avatar_url ~ '^https://(avatars\\.githubusercontent\\.com/|www\\.gravatar\\.com/avatar/)'
          )
        ),
        location text NOT NULL DEFAULT '' CHECK (char_length(location) <= 120),
        github_handle text CHECK (github_handle IS NULL OR github_handle ~ '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$'),
        linkedin_url text CHECK (linkedin_url IS NULL OR (char_length(linkedin_url) <= 255 AND linkedin_url ~ '^https://(www\\.)?linkedin\\.com/')),
        timezone text NOT NULL DEFAULT 'UTC' CHECK (char_length(timezone) BETWEEN 1 AND 64),
        public_profile_enabled boolean NOT NULL DEFAULT false,
        onboarding_completed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stack_atlas.account_preferences (
        account_id uuid PRIMARY KEY REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        theme text NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark')),
        locale text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'vi')),
        weekly_goal_days smallint NOT NULL DEFAULT 5 CHECK (weekly_goal_days BETWEEN 1 AND 7),
        daily_goal_minutes integer NOT NULL DEFAULT 20 CHECK (daily_goal_minutes BETWEEN 5 AND 240),
        preferred_runtime text NOT NULL DEFAULT 'go' CHECK (preferred_runtime IN ('go', 'python', 'javascript', 'sql')),
        editor_font_size integer NOT NULL DEFAULT 14 CHECK (editor_font_size BETWEEN 11 AND 24),
        editor_tab_size integer NOT NULL DEFAULT 2 CHECK (editor_tab_size IN (2, 4)),
        editor_keybindings text NOT NULL DEFAULT 'default' CHECK (editor_keybindings IN ('default', 'vim', 'emacs')),
        email_notifications_enabled boolean NOT NULL DEFAULT true,
        email_digest_frequency text NOT NULL DEFAULT 'weekly' CHECK (email_digest_frequency IN ('never', 'daily', 'weekly')),
        in_app_notifications_enabled boolean NOT NULL DEFAULT true,
        reduced_motion_override text NOT NULL DEFAULT 'system' CHECK (reduced_motion_override IN ('system', 'reduce', 'no-preference')),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stack_atlas.session_metadata (
        session_id uuid PRIMARY KEY REFERENCES stack_atlas.sessions(id) ON DELETE CASCADE,
        account_id uuid NOT NULL REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        device_label text NOT NULL DEFAULT 'Unknown Device' CHECK (char_length(device_label) BETWEEN 1 AND 128),
        user_agent text NOT NULL DEFAULT '' CHECK (char_length(user_agent) <= 512),
        browser_family text NOT NULL DEFAULT 'Unknown' CHECK (char_length(browser_family) <= 64),
        os_family text NOT NULL DEFAULT 'Unknown' CHECK (char_length(os_family) <= 64),
        ip_address inet,
        ip_hash text CHECK (ip_hash IS NULL OR char_length(ip_hash) <= 128),
        country_code char(2) CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX session_metadata_account_last_seen_idx
        ON stack_atlas.session_metadata (account_id, last_seen_at DESC);
    `);

    for (const table of ACCOUNT_RLS_TABLES) {
      await queryRunner.query(`
        ALTER TABLE stack_atlas.${table} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE stack_atlas.${table} FORCE ROW LEVEL SECURITY;
        CREATE POLICY ${table}_account_isolation ON stack_atlas.${table}
          USING (
            current_setting('app.rls_bypass', true) = 'on'
            OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
          )
          WITH CHECK (
            current_setting('app.rls_bypass', true) = 'on'
            OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
          );
      `);
    }
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    for (const table of [...ACCOUNT_RLS_TABLES].reverse()) {
      await queryRunner.query(`
        DROP POLICY IF EXISTS ${table}_account_isolation ON stack_atlas.${table};
        ALTER TABLE stack_atlas.${table} NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE stack_atlas.${table} DISABLE ROW LEVEL SECURITY;
        DROP TABLE IF EXISTS stack_atlas.${table};
      `);
    }
  }
}
