export const BILLING_PLAN_TIERS = [
  'FREE',
  'PRO',
  'TEAM',
  'ENTERPRISE',
] as const;
export type BillingPlanTier = (typeof BILLING_PLAN_TIERS)[number];

export const SUBSCRIPTION_STATUSES = [
  'ACTIVE',
  'TRIALING',
  'PAST_DUE',
  'CANCELED',
] as const;
export type BillingSubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface PlanDefaults {
  seatLimit: number;
  monthlyComputeCredits: number;
  entitlements: Record<
    string,
    { enabled: boolean; limitValue?: number | null }
  >;
}

export const PLAN_DEFAULTS: Readonly<Record<BillingPlanTier, PlanDefaults>> = {
  FREE: {
    seatLimit: 5,
    monthlyComputeCredits: 500,
    entitlements: {
      sso: { enabled: false },
      scim: { enabled: false },
      ai_copilot: { enabled: true, limitValue: 20 },
      audit_export: { enabled: false },
      zero_data_retention: { enabled: false },
    },
  },
  PRO: {
    seatLimit: 15,
    monthlyComputeCredits: 5_000,
    entitlements: {
      sso: { enabled: false },
      scim: { enabled: false },
      ai_copilot: { enabled: true, limitValue: 250 },
      audit_export: { enabled: true },
      zero_data_retention: { enabled: false },
    },
  },
  TEAM: {
    seatLimit: 100,
    monthlyComputeCredits: 25_000,
    entitlements: {
      sso: { enabled: true },
      scim: { enabled: true },
      ai_copilot: { enabled: true, limitValue: 2_000 },
      audit_export: { enabled: true },
      zero_data_retention: { enabled: false },
    },
  },
  ENTERPRISE: {
    seatLimit: 10_000,
    monthlyComputeCredits: 250_000,
    entitlements: {
      sso: { enabled: true },
      scim: { enabled: true },
      ai_copilot: { enabled: true, limitValue: null },
      audit_export: { enabled: true },
      zero_data_retention: { enabled: true },
    },
  },
};

export interface SubscriptionRecord {
  id: string;
  orgId: string;
  planTier: BillingPlanTier;
  status: BillingSubscriptionStatus;
  seatLimit: number;
  monthlyComputeCredits: number;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
}

export interface EntitlementRecord {
  featureKey: string;
  enabled: boolean;
  limitValue: number | null;
}

export interface BillingOverview {
  subscription: SubscriptionRecord;
  entitlements: EntitlementRecord[];
  seatsUsed: number;
  orgAiEnabled: boolean;
  creditsUsedThisPeriod: number;
  creditsRemaining: number;
}
