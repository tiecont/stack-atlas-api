import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import {
  DEFAULT_PUBLIC_CATALOG_RATE_LIMIT,
  DEFAULT_PUBLIC_SEARCH_RATE_LIMIT,
  getRateLimitConfig,
  type RateLimitConfig,
  type RateLimitRuleConfig,
} from '../../../config/application-config';
import { StructuredProblemException } from '../../errors/problem-details';
import { MetricsService } from '../../observability/metrics.service';
import { sanitizeLogPath } from '../../observability/redaction';
import { StructuredLoggerService } from '../../observability/structured-logger.service';
import { markAuthFailureRecorded } from '../request-context';
import type { RequestWithContext } from '../request-context.middleware';
import {
  RATE_LIMIT_SCOPE_METADATA,
  type RateLimitScope,
} from './rate-limit.decorator';
import { RateLimitService, type RateLimitDecision } from './rate-limit.service';

/** Enforces per-route sliding-window rate limits with RFC 9457 429 Problem Details. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly config: RateLimitConfig;

  constructor(
    private readonly reflector: Reflector,
    configService: ConfigService,
    private readonly rateLimiter: RateLimitService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly logger?: StructuredLoggerService,
  ) {
    this.config = getRateLimitConfig(configService);
  }

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    if (!this.config.enabled) {
      return true;
    }

    const scope = this.reflector.getAllAndOverride<RateLimitScope>(
      RATE_LIMIT_SCOPE_METADATA,
      [context.getHandler(), context.getClass()],
    );
    if (!scope) {
      return true;
    }

    const rule = this.resolveRule(scope);
    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithContext>();
    const response = http.getResponse<Response>();
    const key = buildRateLimitKey(scope, request);

    if (this.rateLimiter.isDistributed()) {
      return this.rateLimiter
        .consumeAsync(key, rule)
        .then((decision) =>
          this.applyDecision(scope, request, response, decision),
        );
    }

    const decision = this.rateLimiter.consume(key, rule);
    return this.applyDecision(scope, request, response, decision);
  }

  private applyDecision(
    scope: RateLimitScope,
    request: RequestWithContext,
    response: Response,
    decision: RateLimitDecision,
  ): boolean {
    response.setHeader('X-RateLimit-Limit', String(decision.limit));
    response.setHeader('X-RateLimit-Remaining', String(decision.remaining));
    response.setHeader('X-RateLimit-Reset', String(decision.resetEpochSeconds));

    if (!decision.allowed) {
      response.setHeader('Retry-After', String(decision.retryAfterSeconds));
      this.metrics?.recordRateLimitRejected(scope);
      if (scope === 'auth_login') {
        this.metrics?.recordAuthFailure('rate_limited');
        markAuthFailureRecorded();
      }
      this.logger?.logEvent(
        'warn',
        'rate_limit_exceeded',
        {
          scope,
          limit: decision.limit,
          retryAfterSeconds: decision.retryAfterSeconds,
          path: sanitizeLogPath(request.path || '/'),
        },
        RateLimitGuard.name,
      );
      throw new StructuredProblemException(
        HttpStatus.TOO_MANY_REQUESTS,
        'rate_limit_exceeded',
        'Too many requests. Please try again later.',
        true,
      );
    }

    return true;
  }

  private resolveRule(scope: RateLimitScope): RateLimitRuleConfig {
    switch (scope) {
      case 'account_create':
        return this.config.accountCreate;
      case 'auth_login':
        return this.config.authLogin;
      case 'submission_create':
        return this.config.submissionCreate;
      case 'public_search':
        return this.config.publicSearch ?? DEFAULT_PUBLIC_SEARCH_RATE_LIMIT;
      case 'public_catalog':
        return this.config.publicCatalog ?? DEFAULT_PUBLIC_CATALOG_RATE_LIMIT;
    }
  }
}

function buildRateLimitKey(
  scope: RateLimitScope,
  request: RequestWithContext,
): string {
  if (scope === 'submission_create' && request.principal?.accountId) {
    return `${scope}:account:${request.principal.accountId}`;
  }
  const clientIp = request.ip || request.socket?.remoteAddress || 'unknown';
  return `${scope}:ip:${clientIp}`;
}
