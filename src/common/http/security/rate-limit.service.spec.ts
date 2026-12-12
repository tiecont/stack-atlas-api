import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { ApplicationConfig } from '../../../config/application-config';
import { RateLimitService } from './rate-limit.service';

function createConfigService(maxTrackedKeys: number): ConfigService {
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
      maxTrackedKeys,
      accountCreate: { maxRequests: 5, windowSeconds: 60 },
      authLogin: { maxRequests: 5, windowSeconds: 60 },
      submissionCreate: { maxRequests: 5, windowSeconds: 60 },
    },
  };
  return {
    getOrThrow: vi.fn().mockReturnValue(application),
  } as unknown as ConfigService;
}

describe('RateLimitService', () => {
  it('enforces a sliding window and resets after the window expires', () => {
    const service = new RateLimitService(createConfigService(100));
    const rule = { maxRequests: 2, windowSeconds: 10 };

    const first = service.consume('auth_login:ip:127.0.0.1', rule, 1_000);
    const second = service.consume('auth_login:ip:127.0.0.1', rule, 3_000);
    const blocked = service.consume('auth_login:ip:127.0.0.1', rule, 5_000);

    expect(first).toMatchObject({ allowed: true, remaining: 1, limit: 2 });
    expect(second).toMatchObject({ allowed: true, remaining: 0, limit: 2 });
    expect(blocked).toMatchObject({
      allowed: false,
      remaining: 0,
      limit: 2,
      retryAfterSeconds: 6,
    });

    // At 11_001ms, the first timestamp (1_000ms) has slid out of the 10s window.
    const allowedAgain = service.consume(
      'auth_login:ip:127.0.0.1',
      rule,
      11_001,
    );
    expect(allowedAgain).toMatchObject({
      allowed: true,
      remaining: 0,
      limit: 2,
    });
  });

  it('bounds tracked keys with automatic eviction so key-spray attacks cannot OOM', () => {
    const service = new RateLimitService(createConfigService(3));
    const rule = { maxRequests: 2, windowSeconds: 60 };

    service.consume('k1', rule, 1_000);
    service.consume('k2', rule, 1_000);
    service.consume('k3', rule, 1_000);
    expect(service.trackedKeyCount()).toBe(3);

    // Touch k1 so k2 becomes the least-recently-used key.
    service.consume('k1', rule, 2_000);
    service.consume('k4', rule, 2_000);

    expect(service.trackedKeyCount()).toBe(3);
    // k2 was evicted, so it gets a fresh quota of 2 (remaining 1 after 1 call).
    expect(service.consume('k2', rule, 2_500)).toMatchObject({
      allowed: true,
      remaining: 1,
    });
  });
});
