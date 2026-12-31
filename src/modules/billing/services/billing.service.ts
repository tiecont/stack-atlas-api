import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import { getApplicationConfig } from '../../../config/application-config';
import { AuditService } from '../../audit/services/audit.service';
import { BillingRepository } from '../repositories/billing.repository';
import {
  BILLING_PLAN_TIERS,
  type BillingOverview,
  type BillingPlanTier,
  type BillingSubscriptionStatus,
} from '../types/billing.types';

const STRIPE_TOLERANCE_SECONDS = 300;
const ALLOWED_STRIPE_EVENT_TYPES = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.payment_failed',
  'checkout.session.completed',
]);

export function verifyStripeWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  secret: string,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!signatureHeader || !secret) return false;
  const parts = signatureHeader.split(',').map((item) => item.trim());
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of parts) {
    const [key, value] = part.split('=', 2);
    if (key === 't' && value && /^\d+$/.test(value)) {
      timestamp = Number(value);
    } else if (key === 'v1' && value && /^[a-f0-9]{64}$/i.test(value)) {
      signatures.push(value.toLowerCase());
    }
  }
  if (timestamp === null || signatures.length === 0) {
    return false;
  }
  if (Math.abs(nowEpochSeconds - timestamp) > STRIPE_TOLERANCE_SECONDS) {
    return false;
  }

  const payload =
    typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`)
    .digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');

  return signatures.some((sig) => {
    const sigBuf = Buffer.from(sig, 'hex');
    return (
      sigBuf.length === expectedBuf.length &&
      timingSafeEqual(sigBuf, expectedBuf)
    );
  });
}

/** Owns organization subscriptions, entitlements, atomic compute credit metering, and Stripe webhooks. */
@Injectable()
export class BillingService {
  private readonly stripeWebhookSecret?: string;

  constructor(
    @Inject(BillingRepository) private readonly repository: BillingRepository,
    @Optional() configService?: ConfigService,
    @Optional() private readonly audit?: AuditService,
  ) {
    if (configService) {
      try {
        this.stripeWebhookSecret =
          getApplicationConfig(configService).enterprise?.stripeWebhookSecret;
      } catch {
        this.stripeWebhookSecret = undefined;
      }
    }
  }

  async getOrgBilling(
    orgId: string,
    actorAccountId: string,
  ): Promise<BillingOverview> {
    const allowed = await this.repository.isOrgBillingReader(
      orgId,
      actorAccountId,
    );
    if (!allowed) {
      throw new ForbiddenException('Organization membership required.');
    }
    const subscription = await this.repository.ensureSubscription(orgId);
    const [entitlements, creditsUsedThisPeriod, seatsUsed, orgAiEnabled] =
      await Promise.all([
        this.repository.listEntitlements(orgId),
        this.repository.sumCreditsUsed(orgId, subscription.currentPeriodStart),
        this.repository.countActiveSeats?.(orgId) ?? Promise.resolve(1),
        this.repository.getOrgAiEnabled?.(orgId) ?? Promise.resolve(true),
      ]);
    return {
      subscription,
      entitlements,
      seatsUsed,
      orgAiEnabled,
      creditsUsedThisPeriod,
      creditsRemaining: Math.max(
        0,
        subscription.monthlyComputeCredits - creditsUsedThisPeriod,
      ),
    };
  }

  async updateOrgBilling(
    orgId: string,
    actorAccountId: string,
    input: {
      planTier?: BillingPlanTier;
      plan?: BillingPlanTier;
      status?: BillingSubscriptionStatus;
      seatLimit?: number;
      monthlyComputeCredits?: number;
      aiEnabled?: boolean;
    },
  ): Promise<BillingOverview> {
    const isAdmin = await this.repository.isOrgBillingAdmin(
      orgId,
      actorAccountId,
    );
    if (!isAdmin) {
      throw new ForbiddenException(
        'Organization admin role required to update billing.',
      );
    }

    const requestsCommercialChange =
      input.planTier !== undefined ||
      input.plan !== undefined ||
      input.status !== undefined ||
      input.seatLimit !== undefined ||
      input.monthlyComputeCredits !== undefined;

    if (requestsCommercialChange) {
      const isPlatformAdmin =
        (await this.repository.isPlatformAdmin?.(actorAccountId)) ?? false;
      if (!isPlatformAdmin) {
        throw new StructuredProblemException(
          403,
          'billing_plan_change_requires_checkout',
          'Commercial plan, seat limit, and compute credit changes require Stripe checkout or platform-admin provisioning.',
        );
      }

      const existing = await this.repository.ensureSubscription(orgId);
      const resolvedTier = input.planTier ?? input.plan ?? existing.planTier;

      await this.repository.upsertSubscription({
        orgId,
        planTier: resolvedTier,
        ...(input.status ? { status: input.status } : {}),
        ...(input.seatLimit !== undefined
          ? { seatLimit: input.seatLimit }
          : {}),
        ...(input.monthlyComputeCredits !== undefined
          ? { monthlyComputeCredits: input.monthlyComputeCredits }
          : {}),
      });
    }

    if (input.aiEnabled !== undefined) {
      await this.repository.setOrgAiEnabled?.(orgId, input.aiEnabled);
    }

    await this.audit?.record({
      orgId,
      actorAccountId,
      action: 'billing.subscription_updated',
      resourceType: 'subscription',
      resourceId: orgId,
      outcome: 'succeeded',
      metadata: {
        ...(input.planTier || input.plan
          ? { planTier: input.planTier ?? input.plan }
          : {}),
        ...(input.aiEnabled !== undefined
          ? { aiEnabled: input.aiEnabled }
          : {}),
      },
    });

    return this.getOrgBilling(orgId, actorAccountId);
  }

  async resolvePrimaryOrgIdForAccount(
    accountId: string,
  ): Promise<string | null> {
    if (!this.repository.findPrimaryOrgIdForAccount) {
      return null;
    }
    return this.repository.findPrimaryOrgIdForAccount(accountId);
  }

  /**
   * Single-transaction execution credit reservation running inside the caller's
   * submission `PoolClient` transaction. Throwing `402` rolls back the entire TX
   * so zero credits can leak on failure or crash.
   */
  async reserveExecutionCreditInTransaction(
    client: PoolClient,
    params: {
      orgId: string | null;
      accountId: string;
      submissionId: string;
      runtime: string;
    },
  ): Promise<void> {
    if (!params.orgId || !this.repository.reserveCreditsInTransaction) {
      return;
    }
    const result = await this.repository.reserveCreditsInTransaction(client, {
      orgId: params.orgId,
      accountId: params.accountId,
      submissionId: params.submissionId,
      reserveCredits: 1,
      runtime: params.runtime,
    });
    if (!result.reserved) {
      throw new StructuredProblemException(
        402,
        'compute_credits_exhausted',
        'Organization monthly compute credit allowance has been exhausted.',
      );
    }
  }

  /** Pre-submission atomic credit reservation preventing negative balance races. */
  async checkAndReserveExecutionCredit(params: {
    accountId: string;
    submissionId: string;
    runtime: string;
  }): Promise<void> {
    const orgId = await this.repository.findPrimaryOrgIdForAccount(
      params.accountId,
    );
    if (!orgId || !this.repository.reserveCreditsAtomically) {
      return;
    }
    const result = await this.repository.reserveCreditsAtomically({
      orgId,
      accountId: params.accountId,
      submissionId: params.submissionId,
      reserveCredits: 1,
      runtime: params.runtime,
    });
    if (!result.reserved) {
      throw new StructuredProblemException(
        402,
        'compute_credits_exhausted',
        'Organization monthly compute credit allowance has been exhausted.',
      );
    }
  }

  /** Releases an unused pre-submission credit reservation (e.g. concurrent idempotent replay or insert failure). */
  async releaseReservedExecutionCredit(params: {
    accountId: string;
    submissionId: string;
  }): Promise<void> {
    const orgId = await this.repository.findPrimaryOrgIdForAccount(
      params.accountId,
    );
    if (!orgId || !this.repository.deleteReservedCreditsForSubmission) {
      return;
    }
    await this.repository.deleteReservedCreditsForSubmission(
      orgId,
      params.submissionId,
    );
  }

  async recordExecutionComputeUsage(params: {
    accountId: string;
    submissionId: string;
    durationMs: number;
    runtime: string;
    orgId?: string | null;
  }): Promise<void> {
    const creditsCost = Math.max(
      1,
      Math.ceil(Math.max(0, params.durationMs) / 5_000),
    );
    const orgId =
      params.orgId !== undefined
        ? params.orgId
        : await this.repository.findPrimaryOrgIdForAccount(params.accountId);
    const alreadyReserved =
      orgId && this.repository.getReservedCreditsForSubmission
        ? await this.repository.getReservedCreditsForSubmission(
            orgId,
            params.submissionId,
          )
        : 0;
    const additionalCost = Math.max(0, creditsCost - alreadyReserved);
    if (additionalCost === 0) {
      return;
    }
    await this.repository.appendComputeLedger({
      orgId,
      accountId: params.accountId,
      submissionId: params.submissionId,
      deltaCredits: -additionalCost,
      reason: 'execution_completed',
      metadata: {
        durationMs: params.durationMs,
        runtime: params.runtime,
        totalCreditsCost: creditsCost,
        alreadyReservedCredits: alreadyReserved,
      },
    });
  }

  async handleStripeWebhook(
    rawBody: Buffer | string,
    signatureHeader: string | undefined,
  ): Promise<{ received: true; eventType: string; duplicate?: boolean }> {
    const secret =
      this.stripeWebhookSecret ?? process.env['STRIPE_WEBHOOK_SECRET'];
    if (!secret) {
      throw new UnauthorizedException(
        'Stripe webhook secret is not configured.',
      );
    }
    if (!verifyStripeWebhookSignature(rawBody, signatureHeader, secret)) {
      throw new UnauthorizedException('Invalid Stripe webhook signature.');
    }

    let event: {
      id?: string;
      type?: string;
      data?: {
        object?: {
          id?: string;
          status?: string;
          customer?: string;
          metadata?: Record<string, string>;
        };
      };
    };
    try {
      const text =
        typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
      event = JSON.parse(text) as typeof event;
    } catch {
      throw new BadRequestException('Invalid webhook JSON payload.');
    }

    const eventType = event.type ?? 'unknown';
    if (!ALLOWED_STRIPE_EVENT_TYPES.has(eventType)) {
      return { received: true, eventType };
    }

    if (event.id && this.repository.claimStripeEvent) {
      const claimed = await this.repository.claimStripeEvent(
        event.id,
        eventType,
      );
      if (!claimed) {
        return { received: true, eventType, duplicate: true };
      }
    }

    const obj = event.data?.object;
    if (obj) {
      const orgId = obj.metadata?.['orgId'];
      const rawTier = obj.metadata?.['planTier']?.toUpperCase();
      const planTier = BILLING_PLAN_TIERS.includes(rawTier as BillingPlanTier)
        ? (rawTier as BillingPlanTier)
        : undefined;
      const mappedStatus = mapStripeStatus(
        eventType === 'customer.subscription.deleted'
          ? 'canceled'
          : eventType === 'invoice.payment_failed'
            ? 'past_due'
            : obj.status,
      );

      if (orgId && planTier) {
        const existing = await this.repository.findSubscriptionForOrg?.(orgId);
        if (
          existing?.stripeCustomerId &&
          obj.customer &&
          existing.stripeCustomerId !== obj.customer
        ) {
          throw new UnauthorizedException(
            'Stripe customer ID does not match organization billing record.',
          );
        }
        await this.repository.upsertSubscription({
          orgId,
          planTier,
          status: mappedStatus,
          stripeCustomerId: obj.customer ?? null,
          stripeSubscriptionId: obj.id ?? null,
        });
        await this.audit?.record({
          orgId,
          action: `billing.stripe.${eventType}`,
          resourceType: 'subscription',
          resourceId: obj.id ?? orgId,
          outcome: 'succeeded',
          metadata: { planTier, status: mappedStatus, stripeEventId: event.id },
        });
      } else if (obj.id) {
        await this.repository.updateStatusByStripeSubscriptionId(
          obj.id,
          mappedStatus,
          planTier,
        );
      }
    }

    return { received: true, eventType };
  }
}

function mapStripeStatus(raw?: string): BillingSubscriptionStatus {
  switch (raw) {
    case 'trialing':
      return 'TRIALING';
    case 'past_due':
    case 'unpaid':
      return 'PAST_DUE';
    case 'canceled':
      return 'CANCELED';
    default:
      return 'ACTIVE';
  }
}
