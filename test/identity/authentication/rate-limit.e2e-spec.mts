import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../scripts/migrations/runner.mjs';
import { configureHttp } from '../../../src/app.config.js';
import { DATABASE_POOL } from '../../../src/database/database.constants.js';
import { requirePostgresTestDatabaseUrl } from '../../postgres-test-safety.js';

const databaseUrl = requirePostgresTestDatabaseUrl();
const allowedOrigin = 'https://learn.example';

describe('identity endpoints rate limiting e2e', () => {
  let app: INestApplication;
  let pool: Pool;
  const originalEnvironment = new Map<string, string | undefined>();

  const setEnvironment = (key: string, value: string) => {
    originalEnvironment.set(key, process.env[key]);
    process.env[key] = value;
  };

  beforeAll(async () => {
    setEnvironment('NODE_ENV', 'test');
    setEnvironment('DATABASE_URL', databaseUrl);
    setEnvironment('CORS_ORIGINS', allowedOrigin);
    setEnvironment('RATE_LIMIT_ENABLED', 'true');
    setEnvironment('RATE_LIMIT_ACCOUNT_CREATE_MAX', '2');
    setEnvironment('RATE_LIMIT_ACCOUNT_CREATE_WINDOW_SECONDS', '60');
    setEnvironment('RATE_LIMIT_AUTH_LOGIN_MAX', '2');
    setEnvironment('RATE_LIMIT_AUTH_LOGIN_WINDOW_SECONDS', '60');

    await migrate('up', databaseUrl);
    await migrate('data-up', databaseUrl);
    pool = new Pool({ connectionString: databaseUrl });

    const { AppModule } = await import('../../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_POOL)
      .useValue(pool)
      .compile();

    app = moduleRef.createNestApplication();
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of originalEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('returns 429 Problem Details with Retry-After when account creation or login exceeds the configured limit', async () => {
    const email = `ratelimit-${randomUUID()}@example.test`;
    const password = 'a-test-password-with-enough-length';

    await request(app.getHttpServer())
      .post('/api/v1/account')
      .set('Origin', allowedOrigin)
      .send({ email, password })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/account')
      .set('Origin', allowedOrigin)
      .send({ email: `second-${randomUUID()}@example.test`, password })
      .expect(201);

    const limitedAccount = await request(app.getHttpServer())
      .post('/api/v1/account')
      .set('Origin', allowedOrigin)
      .send({ email: `third-${randomUUID()}@example.test`, password })
      .expect(429)
      .expect('Content-Type', /application\/problem\+json/)
      .expect('Cache-Control', 'no-store');

    expect(limitedAccount.body).toMatchObject({
      type: 'urn:stack-atlas:problem:rate_limit_exceeded',
      title: 'Too Many Requests',
      status: 429,
      code: 'rate_limit_exceeded',
      retryable: true,
      instance: '/api/v1/account',
    });
    expect(Number(limitedAccount.headers['retry-after'])).toBeGreaterThanOrEqual(
      1,
    );

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', allowedOrigin)
      .send({ email, password })
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', allowedOrigin)
      .send({ email, password: 'wrong-password-for-second-try' })
      .expect(401);

    const limitedLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', allowedOrigin)
      .send({ email, password })
      .expect(429)
      .expect('Content-Type', /application\/problem\+json/);

    expect(limitedLogin.body).toMatchObject({
      type: 'urn:stack-atlas:problem:rate_limit_exceeded',
      status: 429,
      code: 'rate_limit_exceeded',
      retryable: true,
      instance: '/api/v1/auth/login',
    });
    expect(Number(limitedLogin.headers['retry-after'])).toBeGreaterThanOrEqual(
      1,
    );

    const metrics = await request(app.getHttpServer())
      .get('/api/v1/metrics')
      .expect(200);
    expect(metrics.text).toContain(
      'rate_limit_rejected_total{scope="account_create"} 1',
    );
    expect(metrics.text).toContain(
      'rate_limit_rejected_total{scope="auth_login"} 1',
    );
    expect(metrics.text).toContain(
      'auth_failures_total{reason="rate_limited"} 1',
    );
  }, 30_000);
});
