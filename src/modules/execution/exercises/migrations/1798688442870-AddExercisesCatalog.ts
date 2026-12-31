import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class AddExercisesCatalog1798688442870 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE stack_atlas.exercises (
        id text PRIMARY KEY
          CHECK (char_length(id) BETWEEN 1 AND 128),
        version text NOT NULL DEFAULT 'v1'
          CHECK (char_length(version) BETWEEN 1 AND 64),
        title text NOT NULL
          CHECK (char_length(title) BETWEEN 1 AND 200),
        track text NOT NULL
          CHECK (char_length(track) BETWEEN 1 AND 100),
        difficulty text NOT NULL
          CHECK (difficulty IN ('Beginner', 'Intermediate', 'Advanced')),
        estimated_minutes integer NOT NULL DEFAULT 10
          CHECK (estimated_minutes BETWEEN 1 AND 240),
        summary text NOT NULL,
        instructions text NOT NULL,
        hints_json jsonb NOT NULL DEFAULT '[]'::jsonb
          CHECK (jsonb_typeof(hints_json) = 'array'),
        runtime text NOT NULL
          CHECK (runtime IN ('go', 'python', 'javascript', 'sql')),
        grader_mode text NOT NULL
          CHECK (grader_mode IN ('go_test', 'python_unittest', 'node_test', 'sql_assert')),
        entry_package text NOT NULL DEFAULT '.'
          CHECK (char_length(entry_package) BETWEEN 1 AND 255),
        starter_files_json jsonb NOT NULL
          CHECK (jsonb_typeof(starter_files_json) = 'array'),
        visible_tests_json jsonb NOT NULL
          CHECK (jsonb_typeof(visible_tests_json) = 'array'),
        hidden_tests_json jsonb NOT NULL DEFAULT '[]'::jsonb
          CHECK (jsonb_typeof(hidden_tests_json) = 'array'),
        limits_json jsonb NOT NULL
          CHECK (jsonb_typeof(limits_json) = 'object'),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX exercises_runtime_track_idx
        ON stack_atlas.exercises (runtime, track, difficulty);
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS stack_atlas.exercises;
    `);
  }
}
