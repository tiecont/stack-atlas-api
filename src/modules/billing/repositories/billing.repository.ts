import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { TenantContextService } from '../../organizations/services/tenant-context.service';
import {
  PLAN_DEFAULTS,
  type BillingPlanTier,
  type BillingSubscriptionStatus,
  type EntitlementRecord,
  type SubscriptionRecord,
} from '../types/billing.types';

interface SubscriptionRow extends QueryResultRow {
  id: string;
  org_id: string;
  plan_tier: BillingPlanTier;
  status: BillingSubscriptionStatus;
  seat_limit: number;
  monthly_compute_credits: number;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  current_period_start: Date | string;
  current_period_end: Date | string;
}

interface EntitlementRow extends QueryResultRow {
  feature_key: string;
  enabled: boolean;
  limit_value: number | null;
}

@Injectable()
export class BillingRepository {
  constructor(
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
  ) {}

  async isPlatformAdmin(accountId: string): Promise<boolean> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<{ is_admin: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM stack_atlas.user_platform_roles
           WHERE user_id = $1 AND role_key = 'platform-admin'
         ) AS is_admin`,
        [accountId],
      );
      return Boolean(result.rows[0]?.is_admin);
    });
  }

  async isOrgBillingReader(orgId: string, accountId: string): Promise<boolean> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<{ allowed: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM stack_atlas.org_memberships
           WHERE org_id = $1 AND user_id = $2 AND status = 'ACTIVE'
         ) OR EXISTS (
           SELECT 1 FROM stack_atlas.user_platform_roles
           WHERE user_id = $2 AND role_key = 'platform-admin'
         ) AS allowed`,
        [orgId, accountId],
      );
      return Boolean(result.rows[0]?.allowed);
    });
  }

  async isOrgBillingAdmin(orgId: string, accountId: string): Promise<boolean> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<{ allowed: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM stack_atlas.org_memberships
           WHERE org_id = $1 AND user_id = $2
             AND status = 'ACTIVE'
             AND role IN ('ORG_OWNER', 'ORG_ADMIN')
         ) OR EXISTS (
           SELECT 1 FROM stack_atlas.user_platform_roles
           WHERE user_id = $2 AND role_key = 'platform-admin'
         ) AS allowed`,
        [orgId, accountId],
      );
      return Boolean(result.rows[0]?.allowed);
    });
  }

  async countActiveSeats(orgId: string): Promise<number> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<{ seats_used: number }>(
        `SELECT COUNT(*)::int AS seats_used
         FROM stack_atlas.org_memberships
         WHERE org_id = $1 AND status = 'ACTIVE'`,
        [orgId],
      );
      return result.rows[0]?.seats_used ?? 0;
    });
  }

  async getOrgAiEnabled(orgId: string): Promise<boolean> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<{ ai_enabled: boolean }>(
        `SELECT ai_enabled FROM stack_atlas.organizations WHERE id = $1`,
        [orgId],
      );
      return result.rows[0]?.ai_enabled ?? true;
    });
  }

  async setOrgAiEnabled(orgId: string, aiEnabled: boolean): Promise<void> {
    await this.tenantContext.runInOrgContext(orgId, async (client) => {
      await client.query(
        `UPDATE stack_atlas.organizations
         SET ai_enabled = $2, updated_at = now()
         WHERE id = $1`,
        [orgId, aiEnabled],
      );
      await client.query(
        `INSERT INTO stack_atlas.entitlements (id, org_id, feature_key, enabled)
         VALUES ($1, $2, 'ai_copilot', $3)
         ON CONFLICT (org_id, feature_key) DO UPDATE
           SET enabled = EXCLUDED.enabled,
               updated_at = now()`,
        [randomUUID(), orgId, aiEnabled],
      );
    });
  }

  async ensureSubscription(orgId: string): Promise<SubscriptionRecord> {
    const existing = await this.tenantContext.runInOrgContext(
      orgId,
      async (client) => {
        const res = await client.query<SubscriptionRow>(
          `SELECT id, org_id, plan_tier, status, seat_limit, monthly_compute_credits,
                  stripe_customer_id, stripe_subscription_id, current_period_start, current_period_end
           FROM stack_atlas.subscriptions
           WHERE org_id = $1`,
          [orgId],
        );
        return res.rows[0] ? mapSubscription(res.rows[0]) : null;
      },
    );
    if (existing) {
      return existing;
    }
    return this.upsertSubscription({
      orgId,
      planTier: 'FREE',
      status: 'ACTIVE',
    });
  }

  async findSubscriptionForOrg(
    orgId: string,
  ): Promise<SubscriptionRecord | null> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const res = await client.query<SubscriptionRow>(
        `SELECT id, org_id, plan_tier, status, seat_limit, monthly_compute_credits,
                stripe_customer_id, stripe_subscription_id, current_period_start, current_period_end
         FROM stack_atlas.subscriptions
         WHERE org_id = $1`,
        [orgId],
      );
      return res.rows[0] ? mapSubscription(res.rows[0]) : null;
    });
  }

  async upsertSubscription(input: {
    orgId: string;
    planTier: BillingPlanTier;
    status?: BillingSubscriptionStatus;
    seatLimit?: number;
    monthlyComputeCredits?: number;
    stripeCustomerId?: string | null;
    stripeSubscriptionId?: string | null;
  }): Promise<SubscriptionRecord> {
    const defaults = PLAN_DEFAULTS[input.planTier];
    const seatLimit = input.seatLimit ?? defaults.seatLimit;
    const monthlyComputeCredits =
      input.monthlyComputeCredits ?? defaults.monthlyComputeCredits;
    const status = input.status ?? 'ACTIVE';

    return this.tenantContext.runInOrgContext(input.orgId, async (client) => {
      const subResult = await client.query<SubscriptionRow>(
        `INSERT INTO stack_atlas.subscriptions (
           id, org_id, plan_tier, status, seat_limit, monthly_compute_credits,
           stripe_customer_id, stripe_subscription_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (org_id) DO UPDATE
           SET plan_tier = EXCLUDED.plan_tier,
               status = EXCLUDED.status,
               seat_limit = EXCLUDED.seat_limit,
               monthly_compute_credits = EXCLUDED.monthly_compute_credits,
               stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, stack_atlas.subscriptions.stripe_customer_id),
               stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, stack_atlas.subscriptions.stripe_subscription_id),
               updated_at = now()
         RETURNING id, org_id, plan_tier, status, seat_limit, monthly_compute_credits,
                   stripe_customer_id, stripe_subscription_id, current_period_start, current_period_end`,
        [
          randomUUID(),
          input.orgId,
          input.planTier,
          status,
          seatLimit,
          monthlyComputeCredits,
          input.stripeCustomerId ?? null,
          input.stripeSubscriptionId ?? null,
        ],
      );
      const row = subResult.rows[0];
      if (!row) throw new Error('Subscription upsert did not return a row.');

      for (const [featureKey, ent] of Object.entries(defaults.entitlements)) {
        await client.query(
          `INSERT INTO stack_atlas.entitlements (id, org_id, feature_key, enabled, limit_value)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (org_id, feature_key) DO UPDATE
             SET enabled = EXCLUDED.enabled,
                 limit_value = EXCLUDED.limit_value,
                 updated_at = now()`,
          [
            randomUUID(),
            input.orgId,
            featureKey,
            ent.enabled,
            ent.limitValue ?? null,
          ],
        );
      }

      return mapSubscription(row);
    });
  }

  async listEntitlements(orgId: string): Promise<EntitlementRecord[]> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<EntitlementRow>(
        `SELECT feature_key, enabled, limit_value
         FROM stack_atlas.entitlements
         WHERE org_id = $1
         ORDER BY feature_key ASC`,
        [orgId],
      );
      return result.rows.map((row) => ({
        featureKey: row.feature_key,
        enabled: row.enabled,
        limitValue: row.limit_value,
      }));
    });
  }

  async sumCreditsUsed(orgId: string, since: Date): Promise<number> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<{ used: string | number }>(
        `SELECT COALESCE(SUM(ABS(delta_credits)), 0)::int AS used
         FROM stack_atlas.compute_credit_ledger
         WHERE org_id = $1
           AND delta_credits < 0
           AND created_at >= $2`,
        [orgId, since],
      );
      return Number(result.rows[0]?.used ?? 0);
    });
  }

  async findPrimaryOrgIdForAccount(accountId: string): Promise<string | null> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<{ org_id: string }>(
        `SELECT org_id
         FROM stack_atlas.org_memberships
         WHERE user_id = $1 AND status = 'ACTIVE'
         ORDER BY created_at ASC
         LIMIT 1`,
        [accountId],
      );
      return result.rows[0]?.org_id ?? null;
    });
  }

  /**
   * Atomically checks and reserves `reserveCredits` inside an existing caller-owned
   * PostgreSQL transaction (`PoolClient`), enabling single-transaction submission +
   * credit reservation with zero credit leaks on rollback or crash.
   */
  async reserveCreditsInTransaction(
    client: PoolClient,
    input: {
      orgId: string;
      accountId: string;
      submissionId: string;
      reserveCredits: number;
      runtime: string;
    },
  ): Promise<{ reserved: boolean; remaining: number }> {
    await client.query(
      `SELECT set_config('app.rls_bypass', 'off', true),
              set_config('app.current_org_id', $1, true),
              set_config('app.current_account_id', $2, true)`,
      [input.orgId, input.accountId],
    );

    const freeDefaults = PLAN_DEFAULTS.FREE;
    await client.query(
      `INSERT INTO stack_atlas.subscriptions (
         id, org_id, plan_tier, status, seat_limit, monthly_compute_credits
       )
       VALUES ($1, $2, 'FREE', 'ACTIVE', $3, $4)
       ON CONFLICT (org_id) DO NOTHING`,
      [
        randomUUID(),
        input.orgId,
        freeDefaults.seatLimit,
        freeDefaults.monthlyComputeCredits,
      ],
    );

    const subRes = await client.query<SubscriptionRow>(
      `SELECT id, org_id, plan_tier, status, seat_limit, monthly_compute_credits,
              stripe_customer_id, stripe_subscription_id, current_period_start, current_period_end
       FROM stack_atlas.subscriptions
       WHERE org_id = $1
       FOR UPDATE`,
      [input.orgId],
    );
    const sub = subRes.rows[0];
    if (!sub) {
      throw new Error('Failed to materialize organization subscription.');
    }
    if (sub.status === 'CANCELED') {
      return { reserved: false, remaining: 0 };
    }
    const usedRes = await client.query<{ used: string | number }>(
      `SELECT COALESCE(SUM(ABS(delta_credits)), 0)::int AS used
       FROM stack_atlas.compute_credit_ledger
       WHERE org_id = $1
         AND delta_credits < 0
         AND created_at >= $2`,
      [input.orgId, sub.current_period_start],
    );
    const used = Number(usedRes.rows[0]?.used ?? 0);
    const remaining = sub.monthly_compute_credits - used;
    if (remaining < input.reserveCredits) {
      return { reserved: false, remaining: Math.max(0, remaining) };
    }

    await client.query(
      `INSERT INTO stack_atlas.compute_credit_ledger (
         id, org_id, account_id, submission_id, delta_credits, reason, metadata_json
       )
       VALUES ($1, $2, $3, $4, $5, 'execution_reserved', $6::jsonb)`,
      [
        randomUUID(),
        input.orgId,
        input.accountId,
        input.submissionId,
        -Math.abs(input.reserveCredits),
        JSON.stringify({ runtime: input.runtime }),
      ],
    );
    return {
      reserved: true,
      remaining: Math.max(0, remaining - input.reserveCredits),
    };
  }

  /**
   * Atomically checks and reserves `reserveCredits` against the org's active subscription
   * under a row-level `FOR UPDATE` lock on `subscriptions`, preventing negative balance races.
   * Auto-materializes the default FREE subscription row for cold organizations so the
   * 500-credit monthly quota is enforced from execution #1.
   */
  async reserveCreditsAtomically(input: {
    orgId: string;
    accountId: string;
    submissionId: string;
    reserveCredits: number;
    runtime: string;
  }): Promise<{ reserved: boolean; remaining: number }> {
    return this.tenantContext.runInOrgContext(
      input.orgId,
      (client) => this.reserveCreditsInTransaction(client, input),
      { accountId: input.accountId },
    );
  }

  async getReservedCreditsForSubmission(
    orgId: string,
    submissionId: string,
  ): Promise<number> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const res = await client.query<{ reserved: string | number }>(
        `SELECT COALESCE(SUM(ABS(delta_credits)), 0)::int AS reserved
         FROM stack_atlas.compute_credit_ledger
         WHERE org_id = $1
           AND submission_id = $2
           AND reason = 'execution_reserved'`,
        [orgId, submissionId],
      );
      return Number(res.rows[0]?.reserved ?? 0);
    });
  }

  async deleteReservedCreditsForSubmission(
    orgId: string,
    submissionId: string,
  ): Promise<void> {
    await this.tenantContext.runInOrgContext(orgId, async (client) => {
      await client.query(
        `DELETE FROM stack_atlas.compute_credit_ledger
         WHERE org_id = $1
           AND submission_id = $2
           AND reason = 'execution_reserved'`,
        [orgId, submissionId],
      );
    });
  }

  async appendComputeLedger(input: {
    orgId: string | null;
    accountId: string;
    submissionId?: string | null;
    deltaCredits: number;
    reason: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const insert = async (client: import('pg').PoolClient) => {
      await client.query(
        `INSERT INTO stack_atlas.compute_credit_ledger (
           id, org_id, account_id, submission_id, delta_credits, reason, metadata_json
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          randomUUID(),
          input.orgId,
          input.accountId,
          input.submissionId ?? null,
          input.deltaCredits,
          input.reason,
          JSON.stringify(input.metadata ?? {}),
        ],
      );
    };
    if (input.orgId) {
      await this.tenantContext.runInOrgContext(input.orgId, insert);
    } else {
      await this.tenantContext.runWithSystemBypass(insert);
    }
  }

  async claimStripeEvent(eventId: string, eventType: string): Promise<boolean> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const res = await client.query<{ event_id: string }>(
        `INSERT INTO stack_atlas.processed_stripe_events (event_id, event_type)
         VALUES ($1, $2)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [eventId, eventType],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  async updateStatusByStripeSubscriptionId(
    stripeSubscriptionId: string,
    status: BillingSubscriptionStatus,
    planTier?: BillingPlanTier,
  ): Promise<void> {
    await this.tenantContext.runWithSystemBypass(async (client) => {
      if (planTier) {
        const defaults = PLAN_DEFAULTS[planTier];
        await client.query(
          `UPDATE stack_atlas.subscriptions
           SET status = $2,
               plan_tier = $3,
               seat_limit = $4,
               monthly_compute_credits = $5,
               updated_at = now()
           WHERE stripe_subscription_id = $1`,
          [
            stripeSubscriptionId,
            status,
            planTier,
            defaults.seatLimit,
            defaults.monthlyComputeCredits,
          ],
        );
        return;
      }
      await client.query(
        `UPDATE stack_atlas.subscriptions
         SET status = $2, updated_at = now()
         WHERE stripe_subscription_id = $1`,
        [stripeSubscriptionId, status],
      );
    });
  }
}

function mapSubscription(row: SubscriptionRow): SubscriptionRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    planTier: row.plan_tier,
    status: row.status,
    seatLimit: row.seat_limit,
    monthlyComputeCredits: row.monthly_compute_credits,
    stripeCustomerId: row.stripe_customer_id,
    stripeSubscriptionId: row.stripe_subscription_id,
    currentPeriodStart: new Date(row.current_period_start),
    currentPeriodEnd: new Date(row.current_period_end),
  };
}
