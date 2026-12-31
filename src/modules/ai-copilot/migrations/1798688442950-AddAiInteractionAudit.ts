import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../database/migrations/migration.interface';

export class AddAiInteractionAudit1798688442950 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE stack_atlas.ai_interaction_audit (
        id uuid PRIMARY KEY,
        org_id uuid REFERENCES stack_atlas.organizations(id) ON DELETE SET NULL,
        account_id uuid NOT NULL REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        exercise_id text NOT NULL
          CHECK (char_length(exercise_id) BETWEEN 1 AND 128),
        submission_id uuid,
        interaction_type text NOT NULL
          CHECK (interaction_type IN ('HINT', 'REVIEW')),
        hint_tier smallint CHECK (hint_tier IS NULL OR hint_tier BETWEEN 1 AND 3),
        provider text NOT NULL DEFAULT 'deterministic-offline',
        zero_data_retention boolean NOT NULL DEFAULT false,
        pii_redacted_count integer NOT NULL DEFAULT 0 CHECK (pii_redacted_count >= 0),
        prompt_summary text,
        response_summary text,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX ai_interaction_audit_account_created_idx
        ON stack_atlas.ai_interaction_audit (account_id, created_at DESC);

      CREATE INDEX ai_interaction_audit_org_created_idx
        ON stack_atlas.ai_interaction_audit (org_id, created_at DESC)
        WHERE org_id IS NOT NULL;
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS stack_atlas.ai_interaction_audit;
    `);
  }
}
