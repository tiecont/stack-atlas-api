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
import { AppModule } from '../../../src/app.module.js';
import { DATABASE_POOL } from '../../../src/database/database.constants.js';
import {
  EXECUTION_CONTRACT_SCHEMA_VERSION,
  EXECUTION_KAFKA_TOPICS,
  EXECUTION_PRODUCERS,
  type ExecutionRequestedEventV1,
  type ExecutionResultEventV1,
} from '../../../src/modules/execution/contracts/execution-contract-v1.js';
import { SubmissionResultService } from '../../../src/modules/execution/submissions/services/submission-result.service.js';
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

const resultFixture = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'test/fixtures/execution/execution-result-v1.json'),
    'utf8',
  ),
) as ExecutionResultEventV1;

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
): Promise<{ accountId: string; cookie: string }> {
  const email = `${label}-${randomUUID()}@example.test`;
  const password = 'a-test-password-with-enough-length';
  const created = await request(app.getHttpServer())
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
  return {
    accountId: created.body.id as string,
    cookie: cookie.split(';', 1)[0]!,
  };
}

describe('submissions HTTP and PostgreSQL e2e flow', () => {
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
    await migrate('up', databaseUrl);
    await migrate('data-up', databaseUrl);
    pool = new Pool({ connectionString: databaseUrl });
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

  it('enforces authentication, origin, ownership, idempotency, validation, and result updates', async () => {
    const anonymousPost = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .send(validRequestBody())
      .expect(401)
      .expect('Content-Type', /application\/problem\+json/);
    expect(anonymousPost.body.status).toBe(401);

    await request(app.getHttpServer())
      .get('/api/v1/submissions')
      .expect(401)
      .expect('Content-Type', /application\/problem\+json/);

    await request(app.getHttpServer())
      .get(`/api/v1/submissions/${randomUUID()}`)
      .expect(401)
      .expect('Content-Type', /application\/problem\+json/);

    const owner = await createAccountAndLogin(app, 'submission-owner');
    const otherUser = await createAccountAndLogin(app, 'submission-other');

    // Disallowed origin
    await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', 'https://attacker.example')
      .set('Cookie', owner.cookie)
      .send(validRequestBody())
      .expect(403)
      .expect('Content-Type', /application\/problem\+json/);

    // Reject client-supplied accountId or unknown fields
    await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', owner.cookie)
      .send({ ...validRequestBody(), accountId: otherUser.accountId })
      .expect(400)
      .expect('Content-Type', /application\/problem\+json/);

    // Reject path traversal & unknown nested fields
    const traversalBody = validRequestBody();
    traversalBody.sourceFiles[0]!.path = '../escape.go';
    const traversalResponse = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', owner.cookie)
      .send(traversalBody)
      .expect(400)
      .expect('Content-Type', /application\/problem\+json/);
    expect(traversalResponse.body.code).toBe('invalid_submission_request');

    // Reject invalid Idempotency-Key
    const badIdemResponse = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', owner.cookie)
      .set('Idempotency-Key', 'x'.repeat(129))
      .send(validRequestBody())
      .expect(400)
      .expect('Content-Type', /application\/problem\+json/);
    expect(badIdemResponse.body.code).toBe('invalid_idempotency_key');

    // Happy path creation (201)
    const idempotencyKey = `http-idem-${randomUUID()}`;
    const created = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', owner.cookie)
      .set('Idempotency-Key', idempotencyKey)
      .send(validRequestBody())
      .expect(201)
      .expect('Cache-Control', 'no-store');

    const submissionId = created.body.id as string;
    const executionId = created.body.executionId as string;
    expect(created.body).toMatchObject({
      id: submissionId,
      executionId,
      exerciseId: 'go-two-sum',
      exerciseVersion: '1.0.0',
      runtime: 'go',
      status: 'QUEUED',
      exitCode: null,
      stdout: '',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      durationMs: null,
      testSummary: null,
      completedAt: null,
    });

    // Idempotent replay (200)
    const replayed = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', owner.cookie)
      .set('Idempotency-Key', idempotencyKey)
      .send(validRequestBody())
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(replayed.body.id).toBe(submissionId);
    expect(replayed.body.executionId).toBe(executionId);

    // Same idempotency key with different payload (409)
    const conflictingBody = validRequestBody();
    conflictingBody.exerciseVersion = '2.0.0';
    const conflict = await request(app.getHttpServer())
      .post('/api/v1/submissions')
      .set('Origin', allowedOrigin)
      .set('Cookie', owner.cookie)
      .set('Idempotency-Key', idempotencyKey)
      .send(conflictingBody)
      .expect(409)
      .expect('Content-Type', /application\/problem\+json/);
    expect(conflict.body.code).toBe('idempotency_key_conflict');

    // Verify PostgreSQL atomicity (1 submission, 1 job, 1 outbox event)
    const dbCheck = await pool.query<{
      submissions_count: string;
      jobs_count: string;
      outbox_count: string;
    }>(
      `SELECT
         (SELECT count(*)::text FROM stack_atlas.submissions WHERE id = $1) AS submissions_count,
         (SELECT count(*)::text FROM stack_atlas.execution_jobs WHERE submission_id = $1) AS jobs_count,
         (SELECT count(*)::text FROM stack_atlas.outbox_events WHERE aggregate_id = $1) AS outbox_count`,
      [submissionId],
    );
    expect(dbCheck.rows[0]).toEqual({
      submissions_count: '1',
      jobs_count: '1',
      outbox_count: '1',
    });

    // Owner GET list & detail
    const ownerList = await request(app.getHttpServer())
      .get('/api/v1/submissions?limit=10&offset=0')
      .set('Cookie', owner.cookie)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(ownerList.body.items).toHaveLength(1);
    expect(ownerList.body.items[0]).toMatchObject({
      id: submissionId,
      executionId,
      status: 'QUEUED',
    });

    const ownerDetail = await request(app.getHttpServer())
      .get(`/api/v1/submissions/${submissionId}`)
      .set('Cookie', owner.cookie)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(ownerDetail.body.id).toBe(submissionId);
    expect(ownerDetail.body.sourceFiles).toEqual(
      validRequestBody().sourceFiles,
    );

    // Wrong-owner denial returns 404 without leaking existence
    const otherList = await request(app.getHttpServer())
      .get('/api/v1/submissions')
      .set('Cookie', otherUser.cookie)
      .expect(200);
    expect(otherList.body.items).toEqual([]);

    const wrongOwnerDetail = await request(app.getHttpServer())
      .get(`/api/v1/submissions/${submissionId}`)
      .set('Cookie', otherUser.cookie)
      .expect(404)
      .expect('Content-Type', /application\/problem\+json/);
    expect(wrongOwnerDetail.body.code).toBe('submission_not_found');

    // Invalid UUID param -> 400
    await request(app.getHttpServer())
      .get('/api/v1/submissions/not-a-uuid')
      .set('Cookie', owner.cookie)
      .expect(400)
      .expect('Content-Type', /application\/problem\+json/);

    // Apply execution result and observe updated submission via HTTP
    const resultService = app.get(SubmissionResultService);
    const resultEvent: ExecutionResultEventV1 = {
      event_id: randomUUID(),
      event_type: EXECUTION_KAFKA_TOPICS.result,
      schema_version: EXECUTION_CONTRACT_SCHEMA_VERSION,
      occurred_at: '2026-12-12T14:00:01.250Z',
      correlation_id: requestedFixture.correlation_id,
      causation_id: requestedFixture.event_id,
      traceparent: resultFixture.traceparent,
      producer: EXECUTION_PRODUCERS.engine,
      data: {
        ...structuredClone(resultFixture.data),
        submission_id: submissionId,
        execution_id: executionId,
      },
    };
    const outcome = await resultService.applyResultEvent(resultEvent);
    expect(outcome.applied).toBe(true);

    const updatedDetail = await request(app.getHttpServer())
      .get(`/api/v1/submissions/${submissionId}`)
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(updatedDetail.body).toMatchObject({
      id: submissionId,
      status: 'PASSED',
      exitCode: 0,
      stdout: resultFixture.data.stdout,
      stderr: '',
      durationMs: 125,
      testSummary: { total: 1, passed: 1, failed: 0 },
    });
    expect(Date.parse(updatedDetail.body.completedAt)).not.toBeNaN();

    // OpenAPI documents the new routes and ProblemDetails responses
    const docs = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    expect(docs.body.paths['/api/v1/submissions'].post).toBeDefined();
    expect(docs.body.paths['/api/v1/submissions'].get).toBeDefined();
    expect(docs.body.paths['/api/v1/submissions/{id}'].get).toBeDefined();
    expect(
      docs.body.paths['/api/v1/submissions/{id}'].get.responses['404'].content[
        'application/problem+json'
      ].schema,
    ).toMatchObject({ $ref: '#/components/schemas/ProblemDetailsDto' });
  });
});
