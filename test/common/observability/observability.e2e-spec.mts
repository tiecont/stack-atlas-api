import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../scripts/migrations/runner.mjs';
import { configureHttp } from '../../../src/app.config.js';
import { AppModule } from '../../../src/app.module.js';
import {
  LOG_WRITER,
  StructuredLoggerService,
  type LogWriter,
} from '../../../src/common/observability/structured-logger.service.js';
import { DATABASE_POOL } from '../../../src/database/database.constants.js';
import { PlatformAuthorizationService } from '../../../src/modules/identity/platform-authorization/services/platform-authorization.service.js';
import { requirePostgresTestDatabaseUrl } from '../../postgres-test-safety.js';

const databaseUrl = requirePostgresTestDatabaseUrl();
const allowedOrigin = 'https://learn.example';

function responseCookies(headers: Record<string, unknown>): string[] {
  const value = headers['set-cookie'];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return typeof value === 'string' ? [value] : [];
}

function contentDocument(title: string): Record<string, unknown> {
  return {
    schema_version: 1,
    title,
    description: `${title} description`,
    blocks: [
      {
        id: 'body',
        type: 'rich_text',
        version: 1,
        props: {
          nodes: [
            {
              type: 'paragraph',
              children: [{ type: 'text', text: `${title} body` }],
            },
          ],
        },
      },
    ],
  };
}

describe('observability correlation logging, redaction, admin audit, and metrics e2e', () => {
  let app: INestApplication;
  let pool: Pool;
  const capturedLines: string[] = [];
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

    const captureWriter: LogWriter = (_level, line) => {
      capturedLines.push(line);
    };

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_POOL)
      .useValue(pool)
      .overrideProvider(LOG_WRITER)
      .useValue(captureWriter)
      .compile();

    app = moduleRef.createNestApplication();
    app.useLogger(app.get(StructuredLoggerService));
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

  it('propagates correlation headers, redacts secrets, emits admin audit logs, and exposes Prometheus metrics', async () => {
    const email = `obs-admin-${randomUUID()}@example.test`;
    const secretPassword = `obs-secret-password-${randomUUID()}`;
    const correlationId = `corr-${randomUUID()}`;
    const querySecret = `secret-query-token-${randomUUID()}`;

    await request(app.getHttpServer())
      .get(`/api/v1/articles/missing?token=${querySecret}`)
      .set('X-Correlation-Id', correlationId)
      .expect(404)
      .expect('X-Correlation-Id', correlationId);

    const createdAccount = await request(app.getHttpServer())
      .post('/api/v1/account')
      .set('Origin', allowedOrigin)
      .send({ email, password: secretPassword })
      .expect(201);
    const accountId = createdAccount.body.id as string;

    // Trigger an invalid login first to verify auth failure metrics.
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', allowedOrigin)
      .send({ email, password: 'wrong-password-for-metrics-check' })
      .expect(401);

    const loginResponse = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', allowedOrigin)
      .set('X-Correlation-Id', correlationId)
      .send({ email, password: secretPassword })
      .expect(200);

    const cookieHeader = responseCookies(loginResponse.headers).find((item) =>
      item.startsWith('stack_atlas_session='),
    )!;
    const rawSessionCookie = cookieHeader.split(';', 1)[0]!;
    const rawSessionToken = rawSessionCookie.slice(
      'stack_atlas_session='.length,
    );

    const authorization = app.get(PlatformAuthorizationService);
    await authorization.changeRoleAssignment(accountId, 'content-editor', true);
    await authorization.changeRoleAssignment(
      accountId,
      'content-publisher',
      true,
    );

    const slug = `articles/observability/audit-${randomUUID()}`;
    const contentKey = `article:${randomUUID()}`;
    const createContent = await request(app.getHttpServer())
      .post('/api/v1/admin/content')
      .set('Origin', allowedOrigin)
      .set('Cookie', rawSessionCookie)
      .set('X-Correlation-Id', correlationId)
      .send({
        contentKey,
        slug,
        document: contentDocument('Observability Audit'),
      })
      .expect(201);

    const contentId = createContent.body.contentId as string;
    const revisionId = createContent.body.revisionId as string;

    await request(app.getHttpServer())
      .post(`/api/v1/admin/content/${contentId}/submit-for-review`)
      .set('Origin', allowedOrigin)
      .set('Cookie', rawSessionCookie)
      .set('X-Correlation-Id', correlationId)
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/content/${contentId}/publish`)
      .set('Origin', allowedOrigin)
      .set('Cookie', rawSessionCookie)
      .set('X-Correlation-Id', correlationId)
      .send({ revisionId })
      .expect(200);

    const parsedLogs = capturedLines.map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );

    // Ensure no raw password, session token, or query secret ever leaked into logs.
    const serializedLogs = capturedLines.join('\n');
    expect(serializedLogs).not.toContain(secretPassword);
    expect(serializedLogs).not.toContain(rawSessionToken);
    expect(serializedLogs).not.toContain(querySecret);

    // Verify structured access log carries correlation + authenticated accountId and stripped path.
    const notFoundAccess = parsedLogs.find(
      (entry) =>
        entry['event'] === 'http_request_completed' &&
        entry['correlationId'] === correlationId &&
        entry['statusCode'] === 404,
    );
    expect(notFoundAccess).toMatchObject({
      method: 'GET',
      path: '/api/v1/articles/missing',
      statusCode: 404,
      correlationId,
    });
    expect(typeof notFoundAccess?.['requestId']).toBe('string');
    expect(typeof notFoundAccess?.['durationMs']).toBe('number');

    const publishAccess = parsedLogs.find(
      (entry) =>
        entry['event'] === 'http_request_completed' &&
        entry['path'] === `/api/v1/admin/content/${contentId}/publish`,
    );
    expect(publishAccess).toMatchObject({
      method: 'POST',
      statusCode: 200,
      accountId,
      correlationId,
    });

    // Verify admin content mutations recorded structured audit events with actor + action + target.
    const publishAudit = parsedLogs.find(
      (entry) =>
        entry['event'] === 'admin_content_mutation' &&
        entry['action'] === 'content.publish' &&
        entry['outcome'] === 'succeeded',
    );
    expect(publishAudit).toMatchObject({
      category: 'admin_audit',
      action: 'content.publish',
      outcome: 'succeeded',
      actorAccountId: accountId,
      correlationId,
      target: {
        contentId,
        revisionId,
        slug,
      },
    });
    expect(typeof publishAudit?.['actorSessionId']).toBe('string');

    // Verify Prometheus metrics endpoint.
    const metricsResponse = await request(app.getHttpServer())
      .get('/api/v1/metrics')
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(metricsResponse.headers['content-type']).toMatch(/^text\/plain/);
    expect(metricsResponse.text).toContain('http_requests_total');
    expect(metricsResponse.text).toContain('http_request_duration_seconds_bucket');
    expect(metricsResponse.text).toContain(
      'auth_failures_total{reason="invalid_credentials"} 1',
    );
    expect(metricsResponse.text).toContain('execution_outbox_backlog');
    expect(metricsResponse.text).toContain(
      'execution_outbox_publish_failures_total',
    );
    expect(metricsResponse.text).toContain(
      'execution_result_consumer_failures_total',
    );
    expect(metricsResponse.text).toContain(
      'admin_content_mutations_total{action="content.publish",outcome="succeeded"} 1',
    );
  }, 30_000);
});
