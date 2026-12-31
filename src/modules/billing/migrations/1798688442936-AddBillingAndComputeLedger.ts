import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../database/migrations/migration.interface';

export class AddBillingAndComputeLedger1798688442936 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE stack_atlas.subscriptions (
        id uuid PRIMARY KEY,
        org_id uuid NOT NULL UNIQUE
          REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        plan_tier text NOT NULL DEFAULT 'FREE'
          CHECK (plan_tier IN ('FREE', 'PRO', 'TEAM', 'ENTERPRISE')),
        status text NOT NULL DEFAULT 'ACTIVE'
          CHECK (status IN ('ACTIVE', 'TRIALING', 'PAST_DUE', 'CANCELED')),
        seat_limit integer NOT NULL DEFAULT 5
          CHECK (seat_limit >= 1),
        monthly_compute_credits integer NOT NULL DEFAULT 500
          CHECK (monthly_compute_credits >= 0),
        stripe_customer_id text,
        stripe_subscription_id text UNIQUE,
        current_period_start timestamptz NOT NULL DEFAULT now(),
        current_period_end timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE stack_atlas.entitlements (
        id uuid PRIMARY KEY,
        org_id uuid NOT NULL
          REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        feature_key text NOT NULL
          CHECK (char_length(feature_key) BETWEEN 1 AND 64),
        enabled boolean NOT NULL DEFAULT false,
        limit_value integer,
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (org_id, feature_key)
      );

      CREATE TABLE stack_atlas.compute_credit_ledger (
        id uuid PRIMARY KEY,
        org_id uuid REFERENCES stack_atlas.organizations(id) ON DELETE CASCADE,
        account_id uuid NOT NULL REFERENCES stack_atlas.users(id) ON DELETE CASCADE,
        submission_id uuid,
        delta_credits integer NOT NULL,
        reason text NOT NULL
          CHECK (char_length(reason) BETWEEN 1 AND 128),
        metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb
          CHECK (jsonb_typeof(metadata_json) = 'object'),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX compute_credit_ledger_org_created_idx
        ON stack_atlas.compute_credit_ledger (org_id, created_at DESC);

      CREATE INDEX compute_credit_ledger_account_created_idx
        ON stack_atlas.compute_credit_ledger (account_id, created_at DESC);
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS stack_atlas.compute_credit_ledger;
      DROP TABLE IF EXISTS stack_atlas.entitlements;
      DROP TABLE IF EXISTS stack_atlas.subscriptions;
    `);
  }
}
