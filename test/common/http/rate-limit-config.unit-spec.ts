import { describe, expect, it } from 'vitest';
import { validateEnvironment } from '../../../src/config/environment';

const validValues = {
  DATABASE_URL: 'postgresql://atlas:secret@localhost:5432/atlas',
};

describe('rate limit environment configuration', () => {
  it('applies conservative defaults in development/production and higher defaults in test', () => {
    const dev = validateEnvironment({
      ...validValues,
      NODE_ENV: 'development',
    }).application as { rateLimit: Record<string, unknown> };
    expect(dev.rateLimit).toEqual({
      enabled: true,
      maxTrackedKeys: 10_000,
      accountCreate: { maxRequests: 10, windowSeconds: 60 },
      authLogin: { maxRequests: 10, windowSeconds: 60 },
      submissionCreate: { maxRequests: 30, windowSeconds: 60 },
    });

    const testEnv = validateEnvironment({
      ...validValues,
      NODE_ENV: 'test',
    }).application as { rateLimit: Record<string, unknown> };
    expect(testEnv.rateLimit).toEqual({
      enabled: true,
      maxTrackedKeys: 10_000,
      accountCreate: { maxRequests: 200, windowSeconds: 60 },
      authLogin: { maxRequests: 200, windowSeconds: 60 },
      submissionCreate: { maxRequests: 200, windowSeconds: 60 },
    });
  });

  it('accepts explicit rate limit overrides and rejects malformed settings', () => {
    const configured = validateEnvironment({
      ...validValues,
      RATE_LIMIT_ENABLED: 'false',
      RATE_LIMIT_MAX_KEYS: '500',
      RATE_LIMIT_ACCOUNT_CREATE_MAX: '3',
      RATE_LIMIT_ACCOUNT_CREATE_WINDOW_SECONDS: '30',
      RATE_LIMIT_AUTH_LOGIN_MAX: '5',
      RATE_LIMIT_AUTH_LOGIN_WINDOW_SECONDS: '120',
      RATE_LIMIT_SUBMISSION_CREATE_MAX: '15',
      RATE_LIMIT_SUBMISSION_CREATE_WINDOW_SECONDS: '90',
    }).application as { rateLimit: Record<string, unknown> };

    expect(configured.rateLimit).toEqual({
      enabled: false,
      maxTrackedKeys: 500,
      accountCreate: { maxRequests: 3, windowSeconds: 30 },
      authLogin: { maxRequests: 5, windowSeconds: 120 },
      submissionCreate: { maxRequests: 15, windowSeconds: 90 },
    });

    expect(() =>
      validateEnvironment({ ...validValues, RATE_LIMIT_ENABLED: 'yes' }),
    ).toThrow('RATE_LIMIT_ENABLED');
    expect(() =>
      validateEnvironment({ ...validValues, RATE_LIMIT_MAX_KEYS: '5' }),
    ).toThrow('RATE_LIMIT_MAX_KEYS');
    expect(() =>
      validateEnvironment({ ...validValues, RATE_LIMIT_AUTH_LOGIN_MAX: '0' }),
    ).toThrow('RATE_LIMIT_AUTH_LOGIN_MAX');
    expect(() =>
      validateEnvironment({
        ...validValues,
        RATE_LIMIT_SUBMISSION_CREATE_WINDOW_SECONDS: '90000',
      }),
    ).toThrow('RATE_LIMIT_SUBMISSION_CREATE_WINDOW_SECONDS');
  });
});
