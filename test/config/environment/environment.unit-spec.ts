import { describe, expect, it } from 'vitest';
import { validateEnvironment } from '../../../src/config/environment';

const validValues = {
  DATABASE_URL: 'postgresql://atlas:secret@localhost:5432/atlas',
};

describe('validateEnvironment', () => {
  it('applies documented local defaults and returns typed configuration', () => {
    expect(validateEnvironment(validValues)).toMatchObject({
      application: {
        environment: 'development',
        port: 3000,
        database: { url: validValues.DATABASE_URL, poolMax: 10 },
        http: {
          apiPrefix: 'api/v1',
          corsOrigins: ['http://localhost:3001'],
        },
        session: {
          cookieName: 'stack_atlas_session',
          cookiePath: '/api/v1',
          ttlSeconds: 604_800,
          secure: false,
        },
      },
    });
  });

  it('requires a database URL with a PostgreSQL scheme, host, and database', () => {
    expect(() => validateEnvironment({})).toThrow('DATABASE_URL');
    expect(() =>
      validateEnvironment({ DATABASE_URL: 'https://db.example/atlas' }),
    ).toThrow('PostgreSQL URL');
    expect(() =>
      validateEnvironment({ DATABASE_URL: 'postgresql://localhost' }),
    ).toThrow('host and database name');
  });

  it('rejects malformed integer settings and out-of-range session duration', () => {
    for (const PORT of ['0', '65536', '3.2', '1e3']) {
      expect(() => validateEnvironment({ ...validValues, PORT })).toThrow(
        'PORT',
      );
    }
    expect(() =>
      validateEnvironment({ ...validValues, DB_POOL_MAX: '101' }),
    ).toThrow('DB_POOL_MAX');
    expect(() =>
      validateEnvironment({ ...validValues, SESSION_TTL_SECONDS: '0' }),
    ).toThrow('SESSION_TTL_SECONDS');
    expect(() =>
      validateEnvironment({ ...validValues, SESSION_TTL_SECONDS: '2592001' }),
    ).toThrow('SESSION_TTL_SECONDS');
  });

  it('requires exact origins and HTTPS origins in production', () => {
    expect(() =>
      validateEnvironment({ ...validValues, CORS_ORIGINS: '*' }),
    ).toThrow('exact HTTP or HTTPS origins');
    expect(() =>
      validateEnvironment({
        ...validValues,
        NODE_ENV: 'production',
        CORS_ORIGINS: 'http://learn.example',
        SSO_ENCRYPTION_KEY: 'prod-encryption-key-with-at-least-32-chars!',
      }),
    ).toThrow('HTTPS in production');
    expect(() =>
      validateEnvironment({
        ...validValues,
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://learn.example',
      }),
    ).toThrow('SSO_ENCRYPTION_KEY');
    expect(
      validateEnvironment({
        ...validValues,
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://learn.example',
        SSO_ENCRYPTION_KEY: 'prod-encryption-key-with-at-least-32-chars!',
      }).application,
    ).toMatchObject({ session: { secure: true, cookiePath: '/api/v1' } });
    expect(
      validateEnvironment({
        ...validValues,
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://learn.example',
        SSO_ENCRYPTION_KEY: 'prod-encryption-key-with-at-least-32-chars!',
        SESSION_COOKIE_NAME: '__Host-stack_atlas_session',
      }).application,
    ).toMatchObject({
      session: {
        cookieName: '__Host-stack_atlas_session',
        cookiePath: '/',
        secure: true,
      },
    });
    expect(() =>
      validateEnvironment({
        ...validValues,
        NODE_ENV: 'development',
        SESSION_COOKIE_NAME: '__Host-stack_atlas_session',
        SESSION_COOKIE_SECURE: 'false',
      }),
    ).toThrow('SESSION_COOKIE_SECURE=true');
  });

  it('allows an explicitly empty CORS allowlist and rejects invalid cookie names', () => {
    expect(
      validateEnvironment({ ...validValues, CORS_ORIGINS: '' }).application,
    ).toMatchObject({ http: { corsOrigins: [] } });
    expect(() =>
      validateEnvironment({ ...validValues, SESSION_COOKIE_NAME: 'bad name' }),
    ).toThrow('SESSION_COOKIE_NAME');
  });

  it('parses EMAIL_PROVIDER, EMAIL_FROM, SMTP_HOST, SMTP_PORT, and SES_REGION with safe defaults', () => {
    expect(validateEnvironment(validValues).application).toMatchObject({
      email: {
        provider: 'console',
        from: 'noreply@stack-atlas.local',
      },
    });

    expect(
      validateEnvironment({
        ...validValues,
        EMAIL_PROVIDER: 'smtp',
        EMAIL_FROM: 'security@stack-atlas.example',
        SMTP_HOST: 'smtp.stack-atlas.example',
        SMTP_PORT: '465',
      }).application,
    ).toMatchObject({
      email: {
        provider: 'smtp',
        from: 'security@stack-atlas.example',
        smtpHost: 'smtp.stack-atlas.example',
        smtpPort: 465,
      },
    });

    expect(
      validateEnvironment({
        ...validValues,
        EMAIL_PROVIDER: 'ses',
        SES_REGION: 'ap-southeast-1',
      }).application,
    ).toMatchObject({
      email: {
        provider: 'ses',
        sesRegion: 'ap-southeast-1',
      },
    });

    expect(() =>
      validateEnvironment({ ...validValues, EMAIL_PROVIDER: 'mailgun' }),
    ).toThrow('EMAIL_PROVIDER');
  });
});
