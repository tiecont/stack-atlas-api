import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class AddLearnerWorkspaceBookmarksAndStudyNotes1798700000020 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      CREATE TABLE stack_atlas.bookmarks (
        id uuid PRIMARY KEY,
        account_id uuid NOT NULL REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        target_type text NOT NULL CHECK (target_type IN ('ARTICLE', 'PATH', 'EXERCISE', 'LAB', 'EXAMPLE')),
        target_slug text NOT NULL CHECK (char_length(target_slug) BETWEEN 1 AND 255),
        title_snapshot text NOT NULL CHECK (char_length(title_snapshot) BETWEEN 1 AND 200),
        folder_tag text NOT NULL DEFAULT 'saved' CHECK (char_length(folder_tag) BETWEEN 1 AND 64),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (account_id, target_type, target_slug)
      );
      CREATE INDEX bookmarks_account_created_idx
        ON stack_atlas.bookmarks (account_id, created_at DESC);
      CREATE INDEX bookmarks_account_folder_idx
        ON stack_atlas.bookmarks (account_id, folder_tag, created_at DESC);

      CREATE TABLE stack_atlas.study_notes (
        id uuid PRIMARY KEY,
        account_id uuid NOT NULL REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        target_type text NOT NULL CHECK (target_type IN ('ARTICLE', 'PATH', 'EXERCISE', 'LAB', 'EXAMPLE')),
        target_slug text NOT NULL CHECK (char_length(target_slug) BETWEEN 1 AND 255),
        markdown_body text NOT NULL DEFAULT '' CHECK (octet_length(markdown_body) <= 65536),
        pinned boolean NOT NULL DEFAULT false,
        version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (account_id, target_type, target_slug)
      );
      CREATE INDEX study_notes_account_updated_idx
        ON stack_atlas.study_notes (account_id, pinned DESC, updated_at DESC);

      ALTER TABLE stack_atlas.bookmarks ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.bookmarks FORCE ROW LEVEL SECURITY;
      CREATE POLICY bookmarks_account_isolation ON stack_atlas.bookmarks
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
        );

      ALTER TABLE stack_atlas.study_notes ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.study_notes FORCE ROW LEVEL SECURITY;
      CREATE POLICY study_notes_account_isolation ON stack_atlas.study_notes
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

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      DROP POLICY IF EXISTS study_notes_account_isolation ON stack_atlas.study_notes;
      ALTER TABLE stack_atlas.study_notes NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.study_notes DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.study_notes;

      DROP POLICY IF EXISTS bookmarks_account_isolation ON stack_atlas.bookmarks;
      ALTER TABLE stack_atlas.bookmarks NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.bookmarks DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.bookmarks;
    `);
  }
}
