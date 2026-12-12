import { describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../../database/database.service';
import { MetricsService } from './metrics.service';

describe('MetricsService', () => {
  it('renders HTTP, auth, rate-limit, submission, consumer, and admin metrics in Prometheus format', async () => {
    const database = {
      query: vi.fn().mockResolvedValue({
        rows: [{ backlog_count: 4, publish_failures_total: 2 }],
      }),
    } as unknown as DatabaseService;

    const service = new MetricsService(database);
    service.recordHttpRequest('get', '/api/v1/health', 200, 12);
    service.recordAuthFailure('invalid_credentials');
    service.recordRateLimitRejected('auth_login');
    service.recordSubmissionOutcome('created');
    service.recordResultConsumerFailure('invalid_contract');
    service.recordAdminMutation('content.publish', 'succeeded');

    const output = await service.renderPrometheus();

    expect(output).toContain('# TYPE http_requests_total counter');
    expect(output).toContain(
      'http_requests_total{method="GET",route="/api/v1/health",status_code="200"} 1',
    );
    expect(output).toContain(
      'http_request_duration_seconds_bucket{method="GET",route="/api/v1/health",le="0.025"} 1',
    );
    expect(output).toContain(
      'http_request_duration_seconds_count{method="GET",route="/api/v1/health"} 1',
    );
    expect(output).toContain(
      'auth_failures_total{reason="invalid_credentials"} 1',
    );
    expect(output).toContain('rate_limit_rejected_total{scope="auth_login"} 1');
    expect(output).toContain('submissions_created_total{outcome="created"} 1');
    expect(output).toContain('execution_outbox_backlog 4');
    expect(output).toContain('execution_outbox_publish_failures_total 2');
    expect(output).toContain(
      'execution_result_consumer_failures_total{classification="invalid_contract"} 1',
    );
    expect(output).toContain(
      'admin_content_mutations_total{action="content.publish",outcome="succeeded"} 1',
    );
  });

  it('falls back safely when outbox database query fails or returns unrelated mock rows', async () => {
    const failingDatabase = {
      query: vi.fn().mockRejectedValue(new Error('db unavailable')),
    } as unknown as DatabaseService;

    const service = new MetricsService(failingDatabase);
    service.recordOutboxPublishFailure();

    const output = await service.renderPrometheus();
    expect(output).toContain('execution_outbox_backlog 0');
    expect(output).toContain('execution_outbox_publish_failures_total 1');
  });
});
