import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class AddCqrsLearnerActivityAndDashboardProjections1798700000040 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      CREATE TABLE stack_atlas.learner_daily_activity (
        account_id uuid NOT NULL REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        activity_date date NOT NULL,
        articles_read_count integer NOT NULL DEFAULT 0 CHECK (articles_read_count >= 0),
        checkpoints_passed_count integer NOT NULL DEFAULT 0 CHECK (checkpoints_passed_count >= 0),
        exercises_passed_count integer NOT NULL DEFAULT 0 CHECK (exercises_passed_count >= 0),
        reviews_completed_count integer NOT NULL DEFAULT 0 CHECK (reviews_completed_count >= 0),
        scratchpad_runs_count integer NOT NULL DEFAULT 0 CHECK (scratchpad_runs_count >= 0),
        active_minutes_estimate integer NOT NULL DEFAULT 0 CHECK (active_minutes_estimate >= 0),
        xp_points integer NOT NULL DEFAULT 0 CHECK (xp_points >= 0),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, activity_date)
      );
      CREATE INDEX learner_daily_activity_account_date_desc_idx
        ON stack_atlas.learner_daily_activity (account_id, activity_date DESC);

      CREATE TABLE stack_atlas.learner_dashboard_projections (
        account_id uuid PRIMARY KEY REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        current_streak_days integer NOT NULL DEFAULT 0 CHECK (current_streak_days >= 0),
        longest_streak_days integer NOT NULL DEFAULT 0 CHECK (longest_streak_days >= 0),
        last_activity_date date,
        total_evidence_count integer NOT NULL DEFAULT 0 CHECK (total_evidence_count >= 0),
        mastered_domains_count integer NOT NULL DEFAULT 0 CHECK (mastered_domains_count >= 0),
        passed_exercises_count integer NOT NULL DEFAULT 0 CHECK (passed_exercises_count >= 0),
        due_reviews_count integer NOT NULL DEFAULT 0 CHECK (due_reviews_count >= 0),
        unread_notifications_count integer NOT NULL DEFAULT 0 CHECK (unread_notifications_count >= 0),
        bookmarks_count integer NOT NULL DEFAULT 0 CHECK (bookmarks_count >= 0),
        notes_count integer NOT NULL DEFAULT 0 CHECK (notes_count >= 0),
        unlocked_certificates_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(unlocked_certificates_json) = 'array'),
        active_enrollments_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(active_enrollments_json) = 'array'),
        last_projected_event_seq bigint NOT NULL DEFAULT 0,
        projected_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stack_atlas.org_cohort_analytics_projections (
        org_id uuid PRIMARY KEY REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        total_members integer NOT NULL DEFAULT 0 CHECK (total_members >= 0),
        active_learners integer NOT NULL DEFAULT 0 CHECK (active_learners >= 0),
        total_submissions integer NOT NULL DEFAULT 0 CHECK (total_submissions >= 0),
        passed_submissions integer NOT NULL DEFAULT 0 CHECK (passed_submissions >= 0),
        due_reviews_count integer NOT NULL DEFAULT 0 CHECK (due_reviews_count >= 0),
        evidence_by_tier_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence_by_tier_json) = 'object'),
        skill_matrix_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(skill_matrix_json) = 'array'),
        team_breakdown_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(team_breakdown_json) = 'array'),
        projected_at timestamptz NOT NULL DEFAULT now()
      );

      ALTER TABLE stack_atlas.learner_daily_activity ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.learner_daily_activity FORCE ROW LEVEL SECURITY;
      CREATE POLICY learner_daily_activity_account_isolation ON stack_atlas.learner_daily_activity
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
        );

      ALTER TABLE stack_atlas.learner_dashboard_projections ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.learner_dashboard_projections FORCE ROW LEVEL SECURITY;
      CREATE POLICY learner_dashboard_projections_account_isolation ON stack_atlas.learner_dashboard_projections
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR account_id = nullif(current_setting('app.current_account_id', true), '')::uuid
        );

      ALTER TABLE stack_atlas.org_cohort_analytics_projections ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.org_cohort_analytics_projections FORCE ROW LEVEL SECURITY;
      CREATE POLICY org_cohort_analytics_projections_tenant_isolation ON stack_atlas.org_cohort_analytics_projections
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
        );
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      DROP POLICY IF EXISTS org_cohort_analytics_projections_tenant_isolation ON stack_atlas.org_cohort_analytics_projections;
      ALTER TABLE stack_atlas.org_cohort_analytics_projections NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.org_cohort_analytics_projections DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.org_cohort_analytics_projections;

      DROP POLICY IF EXISTS learner_dashboard_projections_account_isolation ON stack_atlas.learner_dashboard_projections;
      ALTER TABLE stack_atlas.learner_dashboard_projections NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.learner_dashboard_projections DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.learner_dashboard_projections;

      DROP POLICY IF EXISTS learner_daily_activity_account_isolation ON stack_atlas.learner_daily_activity;
      ALTER TABLE stack_atlas.learner_daily_activity NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.learner_daily_activity DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.learner_daily_activity;
    `);
  }
}
