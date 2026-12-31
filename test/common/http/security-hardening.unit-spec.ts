import {
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { OriginGuard } from '../../../src/common/http/security/origin.guard';
import { encodeRespCommand } from '../../../src/common/http/security/redis-rate-limit-store';
import { MetricsAuthGuard } from '../../../src/common/observability/metrics-auth.guard';
import { scrubPiiAndSecrets } from '../../../src/modules/ai-copilot/helpers/pii-scrubber';

function createContext(request: {
  headers: Record<string, string | undefined>;
}): ExecutionContext {
  const expressReq = {
    headers: request.headers,
    get: (name: string) => request.headers[name.toLowerCase()],
  };
  return {
    switchToHttp: () => ({
      getRequest: () => expressReq,
    }),
  } as unknown as ExecutionContext;
}

describe('Enterprise HTTP security hardening', () => {
  it('OriginGuard enforces Sec-Fetch-Site on cookie-authenticated mutations without Origin', () => {
    const configService = new ConfigService({
      application: {
        environment: 'production',
        http: { corsOrigins: ['https://learn.example'] },
        session: {
          cookieName: 'stack_atlas_session',
          ttlSeconds: 604800,
          secure: true,
        },
      },
    });
    const guard = new OriginGuard(configService);

    // Cross-site Sec-Fetch-Site with session cookie and no Origin -> 403
    expect(() =>
      guard.canActivate(
        createContext({
          headers: {
            cookie: 'stack_atlas_session=abc',
            'sec-fetch-site': 'cross-site',
          },
        }),
      ),
    ).toThrow(ForbiddenException);

    // same-origin Sec-Fetch-Site -> allowed
    expect(
      guard.canActivate(
        createContext({
          headers: {
            cookie: 'stack_atlas_session=abc',
            'sec-fetch-site': 'same-origin',
          },
        }),
      ),
    ).toBe(true);

    // Non-browser client without Origin or Sec-Fetch-Site -> allowed
    expect(
      guard.canActivate(
        createContext({
          headers: {
            cookie: 'stack_atlas_session=abc',
          },
        }),
      ),
    ).toBe(true);
  });

  it('MetricsAuthGuard protects /metrics when METRICS_BEARER_TOKEN is set or in production', async () => {
    const tokenConfig = new ConfigService({
      application: {
        environment: 'test',
        session: {
          cookieName: 'stack_atlas_session',
          ttlSeconds: 604800,
          secure: false,
        },
        observability: {
          metricsBearerToken: 'super-secret-scrape-token',
          logLevel: 'info',
        },
      },
    });
    const guard = new MetricsAuthGuard(tokenConfig);

    await expect(
      guard.canActivate(createContext({ headers: {} })),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await expect(
      guard.canActivate(
        createContext({ headers: { authorization: 'Bearer wrong-token' } }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await expect(
      guard.canActivate(
        createContext({
          headers: { authorization: 'Bearer super-secret-scrape-token' },
        }),
      ),
    ).resolves.toBe(true);

    // Test mode without token allows scrape
    const openTestConfig = new ConfigService({
      application: {
        environment: 'test',
        session: {
          cookieName: 'stack_atlas_session',
          ttlSeconds: 604800,
          secure: false,
        },
        observability: { logLevel: 'info' },
      },
    });
    const openGuard = new MetricsAuthGuard(openTestConfig);
    await expect(
      openGuard.canActivate(createContext({ headers: {} })),
    ).resolves.toBe(true);
  });

  it('encodes Redis RESP commands properly and scrubs PII/secrets for AI Copilot', () => {
    const frame = encodeRespCommand(['PING', 'hello']);
    expect(frame).toBe('*2\r\n$4\r\nPING\r\n$5\r\nhello\r\n');

    const scrubbed = scrubPiiAndSecrets(
      [
        'email alice@corp.example',
        'token sa_live_abcdef1234567890',
        'aws AKIAIOSFODNN7EXAMPLE',
        'openai sk-proj-abcdefghijklmnopqrstuvwxyz123456',
        'ghp ghp_abcdefghijklmnopqrstuvwxyz1234567890',
        'db postgresql://admin:supersecret@db.internal:5432/prod',
        'hdr X-Api-Key: secret-header-key-9999',
      ].join(' '),
    );
    expect(scrubbed.redactionCount).toBeGreaterThanOrEqual(7);
    expect(scrubbed.text).not.toContain('alice@corp.example');
    expect(scrubbed.text).not.toContain('sa_live_abcdef1234567890');
    expect(scrubbed.text).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(scrubbed.text).not.toContain('sk-proj-');
    expect(scrubbed.text).not.toContain('ghp_');
    expect(scrubbed.text).not.toContain('supersecret');
    expect(scrubbed.text).not.toContain('secret-header-key-9999');
  });
});
