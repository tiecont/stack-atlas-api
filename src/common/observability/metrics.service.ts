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

const OUTBOX_STATS_CACHE_TTL_MS = 5_000;

interface HistogramSeries {
  bucketCounts: number[];
  sumSeconds: number;
  count: number;
}

interface OutboxStatsRow {
  backlog_count?: unknown;
  publish_failures_total?: unknown;
  oldest_age_seconds?: unknown;
}

interface CachedOutboxStats {
  expiresAtMs: number;
  backlogCount: number;
  publishFailuresTotal: number;
  oldestAgeSeconds: number;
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
  private auditWriteFailures = 0;
  private rateLimitRedisFallbacks = 0;
  private sseActiveStreams = 0;
  private sseRedisFanoutFailures = 0;
  private domainOutboxDeadLetters = 0;
  private cachedOutboxStats: CachedOutboxStats | null = null;
  private cachedV3OutboxStats: {
    expiresAtMs: number;
    domainBacklog: number;
    domainDeadLetters: number;
    emailBacklog: number;
  } | null = null;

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

  recordAuditWriteFailure(): void {
    this.auditWriteFailures += 1;
  }

  recordRateLimitFallback(): void {
    this.rateLimitRedisFallbacks += 1;
  }

  incrementSseActiveStreams(): void {
    this.sseActiveStreams += 1;
  }

  decrementSseActiveStreams(): void {
    this.sseActiveStreams = Math.max(0, this.sseActiveStreams - 1);
  }

  recordSseRedisFanoutFailure(): void {
    this.sseRedisFanoutFailures += 1;
  }

  recordDomainOutboxDeadLetter(): void {
    this.domainOutboxDeadLetters += 1;
  }

  async renderPrometheus(): Promise<string> {
    const [outboxStats, v3OutboxStats] = await Promise.all([
      this.queryOutboxStats(),
      this.queryV3OutboxStats(),
    ]);
    const outboxBacklog = outboxStats?.backlogCount ?? 0;
    const outboxOldestAgeSeconds = outboxStats?.oldestAgeSeconds ?? 0;
    const outboxPublishFailures = Math.max(
      outboxStats?.publishFailuresTotal ?? 0,
      this.inMemoryOutboxPublishFailures,
    );
    const domainOutboxBacklog = v3OutboxStats?.domainBacklog ?? 0;
    const domainOutboxDeadLetterTotal = Math.max(
      v3OutboxStats?.domainDeadLetters ?? 0,
      this.domainOutboxDeadLetters,
    );
    const emailOutboxBacklog = v3OutboxStats?.emailBacklog ?? 0;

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
      '# HELP execution_outbox_oldest_age_seconds Age in seconds of the oldest unpublished execution outbox event.',
      '# TYPE execution_outbox_oldest_age_seconds gauge',
      `execution_outbox_oldest_age_seconds ${Number(outboxOldestAgeSeconds.toFixed(3))}`,
      '# HELP execution_outbox_publish_failures_total Total recorded execution outbox publish failure attempts.',
      '# TYPE execution_outbox_publish_failures_total counter',
      `execution_outbox_publish_failures_total ${outboxPublishFailures}`,
      '# HELP audit_write_failures_total Total failed immutable audit event writes.',
      '# TYPE audit_write_failures_total counter',
      `audit_write_failures_total ${this.auditWriteFailures}`,
      '# HELP rate_limit_redis_fallbacks_total Total Redis rate-limit failures falling back to local memory.',
      '# TYPE rate_limit_redis_fallbacks_total counter',
      `rate_limit_redis_fallbacks_total ${this.rateLimitRedisFallbacks}`,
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
      '# HELP domain_outbox_backlog Current number of undispatched domain outbox events.',
      '# TYPE domain_outbox_backlog gauge',
      `domain_outbox_backlog ${domainOutboxBacklog}`,
      '# HELP domain_outbox_dead_letter_total Total dead-lettered domain outbox events.',
      '# TYPE domain_outbox_dead_letter_total counter',
      `domain_outbox_dead_letter_total ${domainOutboxDeadLetterTotal}`,
      '# HELP email_outbox_backlog Current number of pending email outbox jobs.',
      '# TYPE email_outbox_backlog gauge',
      `email_outbox_backlog ${emailOutboxBacklog}`,
      '# HELP sse_active_streams Current number of active SSE client streams on this API pod.',
      '# TYPE sse_active_streams gauge',
      `sse_active_streams ${this.sseActiveStreams}`,
      '# HELP sse_redis_fanout_failures_total Total Redis Pub/Sub SSE fan-out or slot failures.',
      '# TYPE sse_redis_fanout_failures_total counter',
      `sse_redis_fanout_failures_total ${this.sseRedisFanoutFailures}`,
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
    oldestAgeSeconds: number;
  } | null> {
    if (!this.database) {
      return null;
    }

    const nowMs = Date.now();
    if (this.cachedOutboxStats && this.cachedOutboxStats.expiresAtMs > nowMs) {
      return {
        backlogCount: this.cachedOutboxStats.backlogCount,
        publishFailuresTotal: this.cachedOutboxStats.publishFailuresTotal,
        oldestAgeSeconds: this.cachedOutboxStats.oldestAgeSeconds,
      };
    }

    try {
      const result = await this.database.query<OutboxStatsRow>(
        `SELECT
           COUNT(*) FILTER (WHERE published_at IS NULL)::int AS backlog_count,
           COALESCE(EXTRACT(EPOCH FROM (now() - MIN(created_at))), 0)::double precision AS oldest_age_seconds
         FROM stack_atlas.outbox_events
         WHERE published_at IS NULL`,
      );
      const row = result.rows[0];
      if (!row) {
        return null;
      }
      const backlogCount = toNonNegativeInteger(row.backlog_count);
      const publishFailuresTotal =
        row.publish_failures_total !== undefined
          ? (toNonNegativeInteger(row.publish_failures_total) ?? 0)
          : this.inMemoryOutboxPublishFailures;
      const rawAge = Number(row.oldest_age_seconds ?? 0);
      const oldestAgeSeconds =
        Number.isFinite(rawAge) && rawAge >= 0 ? rawAge : 0;
      if (backlogCount === null) {
        return null;
      }
      this.cachedOutboxStats = {
        expiresAtMs: nowMs + OUTBOX_STATS_CACHE_TTL_MS,
        backlogCount,
        publishFailuresTotal,
        oldestAgeSeconds,
      };
      return { backlogCount, publishFailuresTotal, oldestAgeSeconds };
    } catch {
      return null;
    }
  }

  private async queryV3OutboxStats(): Promise<{
    domainBacklog: number;
    domainDeadLetters: number;
    emailBacklog: number;
  } | null> {
    if (!this.database) return null;
    const nowMs = Date.now();
    if (
      this.cachedV3OutboxStats &&
      this.cachedV3OutboxStats.expiresAtMs > nowMs
    ) {
      return {
        domainBacklog: this.cachedV3OutboxStats.domainBacklog,
        domainDeadLetters: this.cachedV3OutboxStats.domainDeadLetters,
        emailBacklog: this.cachedV3OutboxStats.emailBacklog,
      };
    }

    try {
      const result = await this.database.transaction(async (client) => {
        await client.query(`SELECT set_config('app.rls_bypass', 'on', true)`);
        return client.query<{
          domain_backlog?: unknown;
          domain_dead_letters?: unknown;
          email_backlog?: unknown;
        }>(
          `SELECT
             (SELECT COUNT(*)::int FROM stack_atlas.domain_events_outbox
              WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL) AS domain_backlog,
             (SELECT COUNT(*)::int FROM stack_atlas.domain_events_outbox
              WHERE dead_lettered_at IS NOT NULL) AS domain_dead_letters,
             (SELECT COUNT(*)::int FROM stack_atlas.email_outbox
              WHERE status = 'PENDING') AS email_backlog`,
        );
      });
      const row = result.rows[0];
      if (!row) return null;
      const domainBacklog = toNonNegativeInteger(row.domain_backlog) ?? 0;
      const domainDeadLetters =
        toNonNegativeInteger(row.domain_dead_letters) ?? 0;
      const emailBacklog = toNonNegativeInteger(row.email_backlog) ?? 0;
      this.cachedV3OutboxStats = {
        expiresAtMs: nowMs + OUTBOX_STATS_CACHE_TTL_MS,
        domainBacklog,
        domainDeadLetters,
        emailBacklog,
      };
      return { domainBacklog, domainDeadLetters, emailBacklog };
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
