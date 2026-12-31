import { createHmac } from 'node:crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { BillingRepository } from '../repositories/billing.repository';
import {
  BillingService,
  verifyStripeWebhookSignature,
} from './billing.service';

describe('BillingService', () => {
  it('verifies HMAC-SHA256 Stripe signatures and rejects forged or stale timestamps', () => {
    const secret = 'whsec_test_secret_key';
    const payload = JSON.stringify({
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_123', status: 'active' } },
    });
    const now = 1_798_000_000;
    const sig = createHmac('sha256', secret)
      .update(`${now}.${payload}`)
      .digest('hex');

    expect(
      verifyStripeWebhookSignature(payload, `t=${now},v1=${sig}`, secret, now),
    ).toBe(true);
    expect(
      verifyStripeWebhookSignature(
        payload,
        `t=${now - 600},v1=${sig}`,
        secret,
        now,
      ),
    ).toBe(false);
    expect(
      verifyStripeWebhookSignature(
        payload,
        `t=${now},v1=${'0'.repeat(64)}`,
        secret,
        now,
      ),
    ).toBe(false);
  });

  it('enforces org admin checks on plan updates and meters compute credits on execution completion', async () => {
    const repo = {
      isOrgBillingAdmin: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(true),
      isPlatformAdmin: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
      isOrgBillingReader: vi.fn().mockResolvedValue(true),
      countActiveSeats: vi.fn().mockResolvedValue(4),
      getOrgAiEnabled: vi.fn().mockResolvedValue(true),
      setOrgAiEnabled: vi.fn().mockResolvedValue(undefined),
      upsertSubscription: vi.fn().mockResolvedValue({}),
      ensureSubscription: vi.fn().mockResolvedValue({
        id: 'sub-1',
        orgId: 'org-1',
        planTier: 'ENTERPRISE',
        status: 'ACTIVE',
        seatLimit: 10000,
        monthlyComputeCredits: 250000,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(),
      }),
      listEntitlements: vi.fn().mockResolvedValue([]),
      sumCreditsUsed: vi.fn().mockResolvedValue(12),
      findPrimaryOrgIdForAccount: vi.fn().mockResolvedValue('org-1'),
      appendComputeLedger: vi.fn().mockResolvedValue(undefined),
    } as unknown as BillingRepository;

    const service = new BillingService(repo);
    // Non-admin rejected
    await expect(
      service.updateOrgBilling('org-1', 'user-1', { planTier: 'ENTERPRISE' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Tenant org-admin cannot self-upgrade plan without platform-admin
    await expect(
      service.updateOrgBilling('org-1', 'org-admin-1', {
        planTier: 'ENTERPRISE',
      }),
    ).rejects.toMatchObject({ code: 'billing_plan_change_requires_checkout' });

    // Platform-admin succeeds
    const overview = await service.updateOrgBilling(
      'org-1',
      'platform-admin-1',
      {
        planTier: 'ENTERPRISE',
      },
    );
    expect(overview.creditsRemaining).toBe(250000 - 12);
    expect(overview.seatsUsed).toBe(4);

    await service.recordExecutionComputeUsage({
      accountId: 'user-1',
      submissionId: 'sub-1',
      durationMs: 12_000,
      runtime: 'go',
    });
    expect(repo.appendComputeLedger).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: 'org-1',
        deltaCredits: -3,
        reason: 'execution_completed',
      }),
    );

    await expect(
      service.handleStripeWebhook('{}', undefined),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('reconciles pre-submission credit reservations so <5s runs debit exactly 1 credit total and enforces cold-org exhaustion', async () => {
    const repo = {
      findPrimaryOrgIdForAccount: vi.fn().mockResolvedValue('org-cold'),
      reserveCreditsAtomically: vi
        .fn()
        .mockResolvedValueOnce({ reserved: true, remaining: 499 })
        .mockResolvedValueOnce({ reserved: false, remaining: 0 }),
      getReservedCreditsForSubmission: vi
        .fn()
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(1),
      deleteReservedCreditsForSubmission: vi.fn().mockResolvedValue(undefined),
      appendComputeLedger: vi.fn().mockResolvedValue(undefined),
    } as unknown as BillingRepository;

    const service = new BillingService(repo);

    // 1. Pre-submission reserves 1 credit on a cold FREE org
    await service.checkAndReserveExecutionCredit({
      accountId: 'user-cold',
      submissionId: 'sub-fast',
      runtime: 'go',
    });
    expect(repo.reserveCreditsAtomically).toHaveBeenCalledWith({
      orgId: 'org-cold',
      accountId: 'user-cold',
      submissionId: 'sub-fast',
      reserveCredits: 1,
      runtime: 'go',
    });

    // 2. Completing a <5s run does NOT double-debit (additionalCost = 0 -> no ledger insert)
    await service.recordExecutionComputeUsage({
      accountId: 'user-cold',
      submissionId: 'sub-fast',
      durationMs: 420,
      runtime: 'go',
    });
    expect(repo.appendComputeLedger).not.toHaveBeenCalled();

    // 3. Completing a 12s run (3 credits total) with 1 reserved appends only the -2 delta
    await service.recordExecutionComputeUsage({
      accountId: 'user-cold',
      submissionId: 'sub-long',
      durationMs: 12_000,
      runtime: 'go',
    });
    expect(repo.appendComputeLedger).toHaveBeenCalledTimes(1);
    expect(repo.appendComputeLedger).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: 'org-cold',
        submissionId: 'sub-long',
        deltaCredits: -2,
        reason: 'execution_completed',
      }),
    );

    // 4. Exhausted quota fails with 402 compute_credits_exhausted
    await expect(
      service.checkAndReserveExecutionCredit({
        accountId: 'user-cold',
        submissionId: 'sub-over-cap',
        runtime: 'go',
      }),
    ).rejects.toMatchObject({
      status: 402,
      code: 'compute_credits_exhausted',
    });

    // 5. Releasing an unused reservation removes the execution_reserved row
    await service.releaseReservedExecutionCredit({
      accountId: 'user-cold',
      submissionId: 'sub-replay-race',
    });
    expect(repo.deleteReservedCreditsForSubmission).toHaveBeenCalledWith(
      'org-cold',
      'sub-replay-race',
    );
  });
});
