import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../scripts/migrations/runner.mjs';
import { configureHttp } from '../../../src/app.config.js';
import { DATABASE_POOL } from '../../../src/database/database.constants.js';
import type { ExecutionRequestedEventV1 } from '../../../src/modules/execution/contracts/execution-contract-v1.js';
import { requirePostgresTestDatabaseUrl } from '../../postgres-test-safety.js';

const databaseUrl = requirePostgresTestDatabaseUrl();
const allowedOrigin = 'https://learn.example';

const requestedFixture = JSON.parse(
  readFileSync(
    resolve(
      process.cwd(),
      'test/fixtures/execution/execution-requested-v1.json',
    ),
    'utf8',
  ),
) as ExecutionRequestedEventV1;

function validRequestBody() {
  return {
    exerciseId: requestedFixture.data.exercise_id,
    exerciseVersion: requestedFixture.data.exercise_version,
    runtime: requestedFixture.data.runtime,
    sourceFiles: requestedFixture.data.source_files.map((file) => ({
      ...file,
    })),
    graderSpec: {
      mode: requestedFixture.data.grader_spec.mode,
      entryPackage: requestedFixture.data.grader_spec.entry_package,
      testFiles: requestedFixture.data.grader_spec.test_files.map((file) => ({
        ...file,
      })),
    },
    limits: {
      timeoutMs: requestedFixture.data.limits.timeout_ms,
      memoryMb: requestedFixture.data.limits.memory_mb,
      cpuMillicores: requestedFixture.data.limits.cpu_millicores,
      pidsLimit: requestedFixture.data.limits.pids_limit,
      maxOutputBytes: requestedFixture.data.limits.max_output_bytes,
    },
  };
}

function responseCookies(headers: Record<string, unknown>): string[] {
  const value = headers['set-cookie'];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return typeof value === 'string' ? [value] : [];
}

async function createAccountAndLogin(
  app: INestApplication,
  label: string,
): Promise<string> {
  const email = `${label}-${randomUUID()}@example.test`;
  const password = 'a-test-password-with-enough-length';
  await request(app.getHttpServer())
    .post('/api/v1/account')
    .set('Origin', allowedOrigin)
    .send({ email, password })
    .expect(201);
  const login = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .set('Origin', allowedOrigin)
    .send({ email, password })
    .expect(200);
  const cookie = responseCookies(login.headers).find((item) =>
    item.startsWith('stack_atlas_session='),
  );
  if (!cookie) {
    throw new Error('Login did not return a session cookie.');
  }
  return cookie.split(';', 1)[0]!;
}

describe('submissions creation rate limiting e2e', () => {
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
    setEnvironment('RATE_LIMIT_SUBMISSION_CREATE_MAX', '2');
    setEnvironment('RATE_LIMIT_SUBMISSION_CREATE_WINDOW_SECONDS', '60');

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

  it('enforces per-account submission creation rate limits with 429 Problem Details and Retry-After', async () => {
    const firstUserCookie = await createAccountAndLogin(app, 'sub-rl-one');
    const secondUserCookie = await createAccountAndLogin(app, 'sub-rl-two');

    await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', firstUserCookie)
      .send(validRequestBody())
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', firstUserCookie)
      .send(validRequestBody())
      .expect(201);

    const limited = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', firstUserCookie)
      .send(validRequestBody())
      .expect(429)
      .expect('Content-Type', /application\/problem\+json/)
      .expect('Cache-Control', 'no-store');

    expect(limited.body).toMatchObject({
      type: 'urn:stack-atlas:problem:rate_limit_exceeded',
      status: 429,
      code: 'rate_limit_exceeded',
      retryable: true,
      instance: '/api/v1/submissions',
    });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Different authenticated account retains its own quota.
    await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', secondUserCookie)
      .send(validRequestBody())
      .expect(201);

    const metrics = await request(app.getHttpServer())
      .get('/api/v1/metrics')
      .expect(200);
    expect(metrics.text).toContain(
      'submissions_created_total{outcome="created"} 3',
    );
    expect(metrics.text).toContain(
      'rate_limit_rejected_total{scope="submission_create"} 1',
    );
  }, 30_000);
});
