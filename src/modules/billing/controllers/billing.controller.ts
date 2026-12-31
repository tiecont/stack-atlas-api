import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { OriginGuard } from '../../../common/http/security/origin.guard';
import { ProblemDetailsDto } from '../../../common/openapi/problem-details.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../identity/authentication/guards/session-auth.guard';
import { UpdateBillingSubscriptionDto } from '../dto/billing.dto';
import { BillingService } from '../services/billing.service';

@ApiTags('billing')
@ApiExtraModels(ProblemDetailsDto)
@Controller()
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('organizations/:orgId/billing')
  @UseGuards(SessionAuthGuard)
  @ApiCookieAuth('sessionCookie')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Get organization subscription plan, entitlements, and compute credit usage',
  })
  async getBilling(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const overview = await this.billing.getOrgBilling(
      orgId,
      request.principal.accountId,
    );
    return serializeBillingOverview(orgId, overview);
  }

  @Put('organizations/:orgId/billing')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @ApiCookieAuth('sessionCookie')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Update organization subscription plan and entitlements',
  })
  async updateBilling(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Body() input: UpdateBillingSubscriptionDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const overview = await this.billing.updateOrgBilling(
      orgId,
      request.principal.accountId,
      input,
    );
    return serializeBillingOverview(orgId, overview);
  }

  @Post('webhooks/stripe')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Receive HMAC-SHA256 verified Stripe billing webhook events',
  })
  handleStripeWebhook(@Req() request: Request & { rawBody?: Buffer }) {
    const rawBody =
      request.rawBody ??
      Buffer.from(JSON.stringify(request.body ?? {}), 'utf8');
    const signature = request.get('stripe-signature');
    return this.billing.handleStripeWebhook(rawBody, signature);
  }
}

function serializeBillingOverview(
  orgId: string,
  overview: Awaited<ReturnType<BillingService['getOrgBilling']>>,
) {
  const entitlementMap = new Map(
    overview.entitlements.map((e) => [e.featureKey, e.enabled]),
  );
  const renewalAt = overview.subscription.currentPeriodEnd.toISOString();
  return {
    organizationId: orgId,
    plan: overview.subscription.planTier,
    status: overview.subscription.status,
    seatLimit: overview.subscription.seatLimit,
    seatsUsed: overview.seatsUsed,
    computeCreditsTotal: overview.subscription.monthlyComputeCredits,
    computeCreditsUsed: overview.creditsUsedThisPeriod,
    computeCreditsRemaining: overview.creditsRemaining,
    aiEnabled:
      overview.orgAiEnabled && (entitlementMap.get('ai_copilot') ?? true),
    ssoEnabled:
      entitlementMap.get('sso') ??
      entitlementMap.get('enterprise_sso') ??
      overview.subscription.planTier === 'ENTERPRISE',
    scimEnabled:
      entitlementMap.get('scim') ??
      entitlementMap.get('enterprise_scim') ??
      overview.subscription.planTier === 'ENTERPRISE',
    renewalAt,
    subscription: {
      ...overview.subscription,
      currentPeriodStart:
        overview.subscription.currentPeriodStart.toISOString(),
      currentPeriodEnd: renewalAt,
    },
    entitlements: overview.entitlements,
    creditsUsedThisPeriod: overview.creditsUsedThisPeriod,
    creditsRemaining: overview.creditsRemaining,
  };
}
