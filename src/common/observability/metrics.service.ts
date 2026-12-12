import { Inject, Injectable, Optional } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';

export type AuthFailureReason =
  | 'invalid_credentials'
  | 'unauthenticated'
  | 'forbidden'
  | 'origin_denied'
  | 'rate_limited';

export type SubmissionOutcome =
  'created' | 'replayed' | 'conflict' | 'invalid' | 'error';

const DURATION_BUCKETS_SECONDS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
] as const;

const MAX_HTTP_SERIES = 2_000;

interface HistogramSeries {
  bucketCounts: number[];
  sumSeconds: number;
  count: number;
}

interface OutboxStatsRow {
  backlog_count?: unknown;
  publish_failures_total?: unknown;
}

/** Collects in-process HTTP/domain telemetry and renders Prometheus text format. */
@Injectable()
export class MetricsService {
  private readonly httpRequestCounts = new Map<string, number>();
  private readonly httpDurationHistograms = new Map<string, HistogramSeries>();
  private readonly authFailures = new Map<string, number>();
  private readonly rateLimitRejections = new Map<string, number>();
  private readonly submissionOutcomes = new Map<string, number>();
  private readonly resultConsumerFailures = new Map<string, number>();
  private readonly adminMutations = new Map<string, number>();
  private inMemoryOutboxPublishFailures = 0;

  constructor(
    @Optional()
    @Inject(DatabaseService)
    private readonly database?: DatabaseService,
  ) {}

  recordHttpRequest(
    method: string,
    route: string,
    statusCode: number,
    durationMs: number,
  ): void {
    const normalizedMethod = method.toUpperCase();
    const normalizedRoute = route || '/';
    const requestKey = labelKey({
      method: normalizedMethod,
      route: normalizedRoute,
      status_code: String(statusCode),
    });

    if (
      this.httpRequestCounts.has(requestKey) ||
      this.httpRequestCounts.size < MAX_HTTP_SERIES
    ) {
      incrementMap(this.httpRequestCounts, requestKey);
    }

    const durationKey = labelKey({
      method: normalizedMethod,
      route: normalizedRoute,
    });
    let series = this.httpDurationHistograms.get(durationKey);
    if (!series) {
      if (this.httpDurationHistograms.size >= MAX_HTTP_SERIES) {
        return;
      }
      series = {
        bucketCounts: new Array<number>(DURATION_BUCKETS_SECONDS.length).fill(
          0,
        ),
        sumSeconds: 0,
        count: 0,
      };
      this.httpDurationHistograms.set(durationKey, series);
    }

    const durationSeconds = Math.max(0, durationMs / 1000);
    series.count += 1;
    series.sumSeconds += durationSeconds;
    for (let i = 0; i < DURATION_BUCKETS_SECONDS.length; i += 1) {
      const bound = DURATION_BUCKETS_SECONDS[i]!;
      if (durationSeconds <= bound) {
        series.bucketCounts[i] = (series.bucketCounts[i] ?? 0) + 1;
      }
    }
  }

  recordAuthFailure(reason: AuthFailureReason): void {
    incrementMap(this.authFailures, labelKey({ reason }));
  }

  recordRateLimitRejected(scope: string): void {
    incrementMap(this.rateLimitRejections, labelKey({ scope }));
  }

  recordSubmissionOutcome(outcome: SubmissionOutcome): void {
    incrementMap(this.submissionOutcomes, labelKey({ outcome }));
  }

  recordOutboxPublishFailure(): void {
    this.inMemoryOutboxPublishFailures += 1;
  }

  recordResultConsumerFailure(classification: string): void {
    incrementMap(
      this.resultConsumerFailures,
      labelKey({ classification: classification || 'unknown' }),
    );
  }

  recordAdminMutation(action: string, outcome: 'succeeded' | 'failed'): void {
    incrementMap(this.adminMutations, labelKey({ action, outcome }));
  }

  async renderPrometheus(): Promise<string> {
    const outboxStats = await this.queryOutboxStats();
    const outboxBacklog = outboxStats?.backlogCount ?? 0;
    const outboxPublishFailures = Math.max(
      outboxStats?.publishFailuresTotal ?? 0,
      this.inMemoryOutboxPublishFailures,
    );

    const lines: string[] = [
      '# HELP http_requests_total Total number of HTTP requests handled by the API.',
      '# TYPE http_requests_total counter',
      ...renderCounterLines('http_requests_total', this.httpRequestCounts),
      '# HELP http_request_duration_seconds HTTP request duration in seconds.',
      '# TYPE http_request_duration_seconds histogram',
      ...this.renderHistogramLines(),
      '# HELP auth_failures_total Total number of authentication and authorization failures.',
      '# TYPE auth_failures_total counter',
      ...renderCounterLines('auth_failures_total', this.authFailures),
      '# HELP rate_limit_rejected_total Total number of requests rejected by rate limiting.',
      '# TYPE rate_limit_rejected_total counter',
      ...renderCounterLines(
        'rate_limit_rejected_total',
        this.rateLimitRejections,
      ),
      '# HELP submissions_created_total Total number of submission creation attempts by outcome.',
      '# TYPE submissions_created_total counter',
      ...renderCounterLines(
        'submissions_created_total',
        this.submissionOutcomes,
      ),
      '# HELP execution_outbox_backlog Current number of unpublished execution outbox events.',
      '# TYPE execution_outbox_backlog gauge',
      `execution_outbox_backlog ${outboxBacklog}`,
      '# HELP execution_outbox_publish_failures_total Total recorded execution outbox publish failure attempts.',
      '# TYPE execution_outbox_publish_failures_total counter',
      `execution_outbox_publish_failures_total ${outboxPublishFailures}`,
      '# HELP execution_result_consumer_failures_total Total execution result consumer failures by classification.',
      '# TYPE execution_result_consumer_failures_total counter',
      ...renderCounterLines(
        'execution_result_consumer_failures_total',
        this.resultConsumerFailures,
      ),
      '# HELP admin_content_mutations_total Total admin content mutations by action and outcome.',
      '# TYPE admin_content_mutations_total counter',
      ...renderCounterLines(
        'admin_content_mutations_total',
        this.adminMutations,
      ),
    ];

    return `${lines.join('\n')}\n`;
  }

  private renderHistogramLines(): string[] {
    const lines: string[] = [];
    for (const [labels, series] of this.httpDurationHistograms.entries()) {
      for (let i = 0; i < DURATION_BUCKETS_SECONDS.length; i += 1) {
        const bound = DURATION_BUCKETS_SECONDS[i]!;
        const count = series.bucketCounts[i] ?? 0;
        const bucketLabels = labels
          ? `${labels},le="${bound}"`
          : `le="${bound}"`;
        lines.push(
          `http_request_duration_seconds_bucket{${bucketLabels}} ${count}`,
        );
      }
      const infLabels = labels ? `${labels},le="+Inf"` : 'le="+Inf"';
      lines.push(
        `http_request_duration_seconds_bucket{${infLabels}} ${series.count}`,
      );
      lines.push(
        `http_request_duration_seconds_sum{${labels}} ${Number(series.sumSeconds.toFixed(6))}`,
      );
      lines.push(
        `http_request_duration_seconds_count{${labels}} ${series.count}`,
      );
    }
    return lines;
  }

  private async queryOutboxStats(): Promise<{
    backlogCount: number;
    publishFailuresTotal: number;
  } | null> {
    if (!this.database) {
      return null;
    }

    try {
      const result = await this.database.query<OutboxStatsRow>(
        `SELECT
           COUNT(*) FILTER (WHERE published_at IS NULL)::int AS backlog_count,
           COALESCE(
             SUM(
               CASE
                 WHEN published_at IS NOT NULL THEN GREATEST(attempts - 1, 0)
                 ELSE attempts
               END
             ),
             0
           )::int AS publish_failures_total
         FROM stack_atlas.outbox_events`,
      );
      const row = result.rows[0];
      if (!row) {
        return null;
      }
      const backlogCount = toNonNegativeInteger(row.backlog_count);
      const publishFailuresTotal = toNonNegativeInteger(
        row.publish_failures_total,
      );
      if (backlogCount === null || publishFailuresTotal === null) {
        return null;
      }
      return { backlogCount, publishFailuresTotal };
    } catch {
      return null;
    }
  }
}

function incrementMap(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function labelKey(labels: Record<string, string>): string {
  return Object.entries(labels)
    .map(([name, value]) => `${name}="${escapePrometheusLabel(value)}"`)
    .join(',');
}

function escapePrometheusLabel(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/"/g, '\\"');
}

function renderCounterLines(
  metricName: string,
  series: Map<string, number>,
): string[] {
  const lines: string[] = [];
  for (const [labels, value] of series.entries()) {
    lines.push(`${metricName}{${labels}} ${value}`);
  }
  return lines;
}

function toNonNegativeInteger(value: unknown): number | null {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
