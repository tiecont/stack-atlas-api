import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { StructuredProblemException } from '../../../src/common/errors/problem-details';
import {
  RateLimit,
  type RateLimitScope,
} from '../../../src/common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../src/common/http/security/rate-limit.guard';
import { RateLimitService } from '../../../src/common/http/security/rate-limit.service';
import type { MetricsService } from '../../../src/common/observability/metrics.service';
import type { StructuredLoggerService } from '../../../src/common/observability/structured-logger.service';
import type { ApplicationConfig } from '../../../src/config/application-config';

function makeConfigService(
  overrides: Partial<NonNullable<ApplicationConfig['rateLimit']>> = {},
): ConfigService {
  const application: ApplicationConfig = {
    environment: 'test',
    port: 3000,
    database: {
      url: 'postgresql://stack_atlas:test@127.0.0.1:5432/stack_atlas_test',
      poolMax: 2,
    },
    http: { apiPrefix: 'api/v1', corsOrigins: [] },
    session: {
      cookieName: 'stack_atlas_session',
      cookiePath: '/api/v1',
      ttlSeconds: 3600,
      secure: false,
    },
    kafka: {
      brokers: [],
      clientId: 'stack-atlas-api',
      consumerGroupId: 'stack-atlas-api-execution-results',
      outboxPollIntervalMs: 1000,
      outboxBatchSize: 20,
    },
    rateLimit: {
      enabled: true,
      maxTrackedKeys: 100,
      accountCreate: { maxRequests: 2, windowSeconds: 60 },
      authLogin: { maxRequests: 2, windowSeconds: 60 },
      submissionCreate: { maxRequests: 2, windowSeconds: 60 },
      ...overrides,
    },
  };

  return {
    getOrThrow: vi.fn().mockReturnValue(application),
  } as unknown as ConfigService;
}

class TestController {
  @RateLimit('auth_login')
  login(): void {}

  @RateLimit('submission_create')
  createSubmission(): void {}
}

function makeContext(
  handlerName: 'login' | 'createSubmission',
  requestData: {
    ip?: string;
    path?: string;
    accountId?: string;
  },
): {
  context: ExecutionContext;
  headers: Record<string, string>;
} {
  const headers: Record<string, string> = {};
  const handler = TestController.prototype[handlerName];
  const request = {
    ip: requestData.ip ?? '127.0.0.1',
    path: requestData.path ?? '/api/v1/auth/login',
    ...(requestData.accountId
      ? { principal: { accountId: requestData.accountId } }
      : {}),
  };
  const response = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  };

  const context = {
    getHandler: () => handler,
    getClass: () => TestController,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;

  return { context, headers };
}

describe('RateLimitGuard', () => {
  it('allows requests under quota, sets rate limit headers, and returns 429 Problem Details with Retry-After when exceeded', () => {
    const configService = makeConfigService();
    const rateLimiter = new RateLimitService(configService);
    const metrics = {
      recordRateLimitRejected: vi.fn(),
      recordAuthFailure: vi.fn(),
    } as unknown as MetricsService;
    const logger = {
      logEvent: vi.fn(),
    } as unknown as StructuredLoggerService;

    const guard = new RateLimitGuard(
      new Reflector(),
      configService,
      rateLimiter,
      metrics,
      logger,
    );

    const first = makeContext('login', { ip: '198.51.100.1' });
    expect(guard.canActivate(first.context)).toBe(true);
    expect(first.headers['X-RateLimit-Limit']).toBe('2');
    expect(first.headers['X-RateLimit-Remaining']).toBe('1');

    const second = makeContext('login', { ip: '198.51.100.1' });
    expect(guard.canActivate(second.context)).toBe(true);
    expect(second.headers['X-RateLimit-Remaining']).toBe('0');

    const third = makeContext('login', { ip: '198.51.100.1' });
    let thrown: unknown;
    try {
      guard.canActivate(third.context);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(StructuredProblemException);
    const problem = thrown as StructuredProblemException;
    expect(problem.getStatus()).toBe(429);
    expect(problem.code).toBe('rate_limit_exceeded');
    expect(problem.retryable).toBe(true);
    expect(Number(third.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
    expect(metrics.recordRateLimitRejected).toHaveBeenCalledWith(
      'auth_login' satisfies RateLimitScope,
    );
    expect(metrics.recordAuthFailure).toHaveBeenCalledWith('rate_limited');
    expect(logger.logEvent).toHaveBeenCalledWith(
      'warn',
      'rate_limit_exceeded',
      expect.objectContaining({ scope: 'auth_login' }),
      'RateLimitGuard',
    );
  });

  it('keys submission_create per authenticated accountId independently of shared IP', () => {
    const configService = makeConfigService({
      submissionCreate: { maxRequests: 1, windowSeconds: 60 },
    });
    const guard = new RateLimitGuard(
      new Reflector(),
      configService,
      new RateLimitService(configService),
    );

    const accountA1 = makeContext('createSubmission', {
      ip: '127.0.0.1',
      path: '/api/v1/submissions',
      accountId: 'account-a',
    });
    const accountA2 = makeContext('createSubmission', {
      ip: '127.0.0.1',
      path: '/api/v1/submissions',
      accountId: 'account-a',
    });
    const accountB1 = makeContext('createSubmission', {
      ip: '127.0.0.1',
      path: '/api/v1/submissions',
      accountId: 'account-b',
    });

    expect(guard.canActivate(accountA1.context)).toBe(true);
    expect(() => guard.canActivate(accountA2.context)).toThrow(
      StructuredProblemException,
    );
    expect(guard.canActivate(accountB1.context)).toBe(true);
  });

  it('bypasses enforcement when rate limiting is disabled', () => {
    const configService = makeConfigService({
      enabled: false,
      authLogin: { maxRequests: 1, windowSeconds: 60 },
    });
    const guard = new RateLimitGuard(
      new Reflector(),
      configService,
      new RateLimitService(configService),
    );

    expect(guard.canActivate(makeContext('login', {}).context)).toBe(true);
    expect(guard.canActivate(makeContext('login', {}).context)).toBe(true);
  });
});
