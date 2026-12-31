import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  BILLING_PLAN_TIERS,
  SUBSCRIPTION_STATUSES,
  type BillingPlanTier,
  type BillingSubscriptionStatus,
} from '../types/billing.types';

export class UpdateBillingSubscriptionDto {
  @ApiPropertyOptional({ enum: BILLING_PLAN_TIERS })
  @IsOptional()
  @IsIn(BILLING_PLAN_TIERS)
  planTier?: BillingPlanTier;

  @ApiPropertyOptional({ enum: BILLING_PLAN_TIERS })
  @IsOptional()
  @IsIn(BILLING_PLAN_TIERS)
  plan?: BillingPlanTier;

  @ApiPropertyOptional({ enum: SUBSCRIPTION_STATUSES })
  @IsOptional()
  @IsIn(SUBSCRIPTION_STATUSES)
  status?: BillingSubscriptionStatus;

  @ApiPropertyOptional({ minimum: 1, maximum: 100000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  seatLimit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10000000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  monthlyComputeCredits?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  aiEnabled?: boolean;
}
