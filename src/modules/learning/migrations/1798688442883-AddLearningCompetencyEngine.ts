import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../database/migrations/migration.interface';

export class AddLearningCompetencyEngine1798688442883 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE stack_atlas.enrollments (
        id uuid PRIMARY KEY,
        account_id uuid NOT NULL
          REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        path_id text NOT NULL
          CHECK (char_length(path_id) BETWEEN 1 AND 128),
        status text NOT NULL DEFAULT 'ACTIVE'
          CHECK (status IN ('ACTIVE', 'COMPLETED', 'PAUSED')),
        enrolled_at timestamptz NOT NULL DEFAULT now(),
        completed_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (account_id, path_id)
      );

      CREATE TABLE stack_atlas.learning_evidence (
        id uuid PRIMARY KEY,
        account_id uuid NOT NULL
          REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        topic_key text NOT NULL
          CHECK (char_length(topic_key) BETWEEN 1 AND 255),
        tier text NOT NULL
          CHECK (
            tier IN (
              'READ',
              'CHECKPOINT_PASSED',
              'PRACTICED',
              'APPLIED',
              'VERIFIED_LATER'
            )
          ),
        source_type text NOT NULL
          CHECK (char_length(source_type) BETWEEN 1 AND 64),
        source_id text NOT NULL
          CHECK (char_length(source_id) BETWEEN 1 AND 255),
        score numeric(5, 4)
          CHECK (score IS NULL OR (score >= 0 AND score <= 1)),
        metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb
          CHECK (jsonb_typeof(metadata_json) = 'object'),
        recorded_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX learning_evidence_account_topic_idx
        ON stack_atlas.learning_evidence (account_id, topic_key, recorded_at DESC);

      CREATE INDEX learning_evidence_account_tier_idx
        ON stack_atlas.learning_evidence (account_id, tier, recorded_at DESC);

      CREATE TABLE stack_atlas.checkpoints (
        id uuid PRIMARY KEY,
        article_slug text NOT NULL UNIQUE
          CHECK (char_length(article_slug) BETWEEN 1 AND 255),
        title text NOT NULL,
        passing_score integer NOT NULL DEFAULT 70
          CHECK (passing_score BETWEEN 1 AND 100),
        questions_json jsonb NOT NULL
          CHECK (jsonb_typeof(questions_json) = 'array'),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stack_atlas.review_schedules (
        id uuid PRIMARY KEY,
        account_id uuid NOT NULL
          REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        topic_key text NOT NULL
          CHECK (char_length(topic_key) BETWEEN 1 AND 255),
        stability_days double precision NOT NULL DEFAULT 1.0
          CHECK (stability_days > 0),
        difficulty double precision NOT NULL DEFAULT 5.0
          CHECK (difficulty BETWEEN 1.0 AND 10.0),
        reps integer NOT NULL DEFAULT 0
          CHECK (reps >= 0),
        lapses integer NOT NULL DEFAULT 0
          CHECK (lapses >= 0),
        last_reviewed_at timestamptz,
        due_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (account_id, topic_key)
      );

      CREATE INDEX review_schedules_account_due_idx
        ON stack_atlas.review_schedules (account_id, due_at ASC);

      CREATE TABLE stack_atlas.competency_assessments (
        id uuid PRIMARY KEY,
        account_id uuid NOT NULL
          REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        domain text NOT NULL
          CHECK (char_length(domain) BETWEEN 1 AND 128),
        mastery_score numeric(5, 4) NOT NULL DEFAULT 0
          CHECK (mastery_score >= 0 AND mastery_score <= 1),
        highest_tier text NOT NULL DEFAULT 'READ'
          CHECK (
            highest_tier IN (
              'READ',
              'CHECKPOINT_PASSED',
              'PRACTICED',
              'APPLIED',
              'VERIFIED_LATER'
            )
          ),
        evidence_count integer NOT NULL DEFAULT 0
          CHECK (evidence_count >= 0),
        assessed_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (account_id, domain)
      );
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS stack_atlas.competency_assessments;
      DROP TABLE IF EXISTS stack_atlas.review_schedules;
      DROP TABLE IF EXISTS stack_atlas.checkpoints;
      DROP TABLE IF EXISTS stack_atlas.learning_evidence;
      DROP TABLE IF EXISTS stack_atlas.enrollments;
    `);
  }
}
