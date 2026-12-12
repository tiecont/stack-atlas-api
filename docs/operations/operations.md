# Stack Atlas API Operations Runbook

Operational guide for deploying, monitoring, and recovering `stack-atlas-api` in production.
For database schema and data migrations, see [migrations.md](./migrations.md).

## 1. Production Deployment & Environment Configuration

`stack-atlas-api` validates all runtime configuration on startup in `src/config/environment.ts` and fails fast on invalid values.

### Required & Core Environment Variables

| Variable | Required | Default | Description & Constraints |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | Yes | `development` | Must be `development`, `test`, or `production`. In `production`, session cookies enforce `Secure` and `CORS_ORIGINS` requires `https://`. |
| `PORT` | No | `3000` | HTTP listen port (`1`..`65535`). Binds `0.0.0.0`. |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (`postgres://` or `postgresql://`) with host and database name. |
| `DB_POOL_MAX` | No | `10` | Maximum PostgreSQL pool connections (`1`..`100`). |
| `SESSION_COOKIE_NAME` | No | `stack_atlas_session` | Opaque session cookie name (HTTP token characters, max 128 chars). Cookie path is `/api/v1`, `HttpOnly`, `SameSite=Lax`. |
| `SESSION_TTL_SECONDS` | No | `604800` | Session lifetime in seconds (`1`..`2592000`, max 30 days). |
| `CORS_ORIGINS` | No | `http://localhost:3001` | Comma-separated exact origins (`https://...` in production). Wildcard `*` is rejected; empty string disables browser CORS allowlisting. |

### Rate Limit Environment Variables

Rate limiting uses an in-memory sliding-window limiter with bounded-key LRU eviction (`RATE_LIMIT_MAX_KEYS`) so key-spray attacks cannot exhaust heap memory.

| Variable | Default (`prod`/`dev`) | Default (`test`) | Bounds | Scope |
| :--- | :--- | :--- | :--- | :--- |
| `RATE_LIMIT_ENABLED` | `true` | `true` | `true` / `false` | Global toggle for `RateLimitGuard`. |
| `RATE_LIMIT_MAX_KEYS` | `10000` | `10000` | `10`..`1000000` | Maximum tracked keys in memory before LRU eviction. |
| `RATE_LIMIT_ACCOUNT_CREATE_MAX` | `10` | `200` | `1`..`10000` | Max requests per window on `POST /api/v1/account` (keyed by client IP). |
| `RATE_LIMIT_ACCOUNT_CREATE_WINDOW_SECONDS` | `60` | `60` | `1`..`86400` | Window size in seconds for `POST /api/v1/account`. |
| `RATE_LIMIT_AUTH_LOGIN_MAX` | `10` | `200` | `1`..`10000` | Max requests per window on `POST /api/v1/auth/login` (keyed by client IP). |
| `RATE_LIMIT_AUTH_LOGIN_WINDOW_SECONDS` | `60` | `60` | `1`..`86400` | Window size in seconds for `POST /api/v1/auth/login`. |
| `RATE_LIMIT_SUBMISSION_CREATE_MAX` | `30` | `200` | `1`..`10000` | Max requests per window on `POST /api/v1/submissions` (keyed by authenticated `accountId`, fallback to client IP). |
| `RATE_LIMIT_SUBMISSION_CREATE_WINDOW_SECONDS` | `60` | `60` | `1`..`86400` | Window size in seconds for `POST /api/v1/submissions`. |

When a limit is exceeded, the API returns `429 Too Many Requests` (`application/problem+json`, `code: "rate_limit_exceeded"`, `retryable: true`) with `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers.

> **Proxy note:** `RateLimitGuard` uses Express `request.ip`. If running behind a reverse proxy or load balancer (for example `aegis-gate` or Nginx), ensure trusted proxy hops are configured cleanly at the ingress boundary and never allow untrusted clients to spoof `X-Forwarded-For`.

### Kafka Execution Outbox & Result Consumer Variables

| Variable | Default | Description & Constraints |
| :--- | :--- | :--- |
| `KAFKA_BROKERS` | `""` (empty) | Comma-separated `host:port` list. When empty, Kafka producer/consumer stay completely inactive and the API starts without Kafka. |
| `KAFKA_CLIENT_ID` | `stack-atlas-api` | Kafka client identifier (max 128 chars, no whitespace). |
| `KAFKA_CONSUMER_GROUP_ID` | `stack-atlas-api-execution-results` | Consumer group for `execution.result.v1` (max 128 chars, no whitespace). |
| `KAFKA_OUTBOX_POLL_INTERVAL_MS` | `1000` | Outbox relay polling interval in ms (`100`..`60000`). |
| `KAFKA_OUTBOX_BATCH_SIZE` | `20` | Max outbox rows claimed per batch (`1`..`100`) using `FOR UPDATE SKIP LOCKED`. |

## 2. Health Probes: Liveness vs Readiness

| Endpoint | Purpose | Queries PostgreSQL? | Success | Failure |
| :--- | :--- | :--- | :--- | :--- |
| `GET /api/v1/health` | Process liveness probe | **No** | `200 {"status":"ok"}` | Process unresponsive |
| `GET /api/v1/health/ready` | Traffic readiness probe | **Yes** (`SELECT 1`) | `200 {"status":"ok","dependencies":{"postgres":"ok"}}` | `503` RFC 9457 Problem Details (no DB credentials/driver details leaked) |

Configure orchestrators (Kubernetes/Docker/load balancers) to route **liveness** checks exclusively to `/api/v1/health` and **readiness** checks exclusively to `/api/v1/health/ready`. Never query PostgreSQL in liveness probes so a transient database restart does not trigger crash-loop restarts of API replicas.

## 3. Observability: Metrics, Correlation & Redacted Structured Logging

### Prometheus Metrics (`GET /api/v1/metrics`)

`GET /api/v1/metrics` returns Prometheus text exposition (`Content-Type: text/plain; version=0.0.4; charset=utf-8`, `Cache-Control: no-store`).

Exposed metrics:

- `http_requests_total{method,route,status_code}` — Counter of completed HTTP requests (routes are normalized and unmatched 404 paths collapse to `route="unmatched"` to bound cardinality).
- `http_request_duration_seconds` — Histogram (`le` buckets `0.005`..`10`, `+Inf`, `_sum`, `_count`).
- `auth_failures_total{reason}` — Counter of auth/authz failures (`invalid_credentials`, `unauthenticated`, `forbidden`, `origin_denied`, `rate_limited`).
- `rate_limit_rejected_total{scope}` — Counter of rate-limit rejections (`account_create`, `auth_login`, `submission_create`).
- `submissions_created_total{outcome}` — Counter of submission creations (`created`, `replayed`, `conflict`, `invalid`, `error`).
- `execution_outbox_backlog` — Gauge querying unpublished rows in `stack_atlas.outbox_events` (`published_at IS NULL`).
- `execution_outbox_publish_failures_total` — Counter of recorded outbox publish failures.
- `execution_result_consumer_failures_total{classification}` — Counter of result consumer failures routed to `execution.dlq.v1`.
- `admin_content_mutations_total{action,outcome}` — Counter of `AdminContentController` mutations (`succeeded` / `failed`).

### Correlation & Structured JSON Logs

- Every request receives a fresh `X-Request-Id` (UUID) and propagates or initializes `X-Correlation-Id` and W3C `traceparent` across `AsyncLocalStorage`, HTTP response headers, structured logs, and `execution.requested.v1` events.
- Access logs include `requestId`, `correlationId`, `method`, `path` (query strings stripped), `statusCode`, `durationMs`, and `accountId` (when authenticated).
- Secret redaction (`src/common/observability/redaction.ts`) scrubs `password`, `passwordHash`, `cookie`, `authorization`, `token`, `sourceFiles`, `testFiles`, `secret`, Bearer/Basic credentials, session cookies, and database URL passwords before writing JSON logs.
- Admin mutations in `AdminContentController` emit structured `admin_content_mutation` (`category: "admin_audit"`) events recording `actorAccountId`, `actorSessionId`, `action`, `outcome`, and `target` without leaking tokens or document payloads.

## 4. Kafka Outbox & Consumer Operation

1. **Submission Creation (`EXEC-001`):** `POST /api/v1/submissions` atomically inserts into `stack_atlas.submissions`, `stack_atlas.execution_jobs`, and `stack_atlas.outbox_events` inside one PostgreSQL transaction.
2. **Outbox Relay:** `ExecutionKafkaService` polls `stack_atlas.outbox_events` where `published_at IS NULL` using `FOR UPDATE SKIP LOCKED`, publishes to `execution.requested.v1` keyed by `submission_id` with `event-id`, `correlation-id`, and `traceparent` headers, and sets `published_at = now()`. On failure, it increments `attempts` and stores a sanitized `last_error` (max 500 chars) so the row remains eligible for retry.
3. **Result Consumer (`EXEC-004`):** Consumes `execution.result.v1`, deduplicates by `event_id` in `stack_atlas.processed_execution_events`, enforces valid state transitions (`QUEUED -> RUNNING -> PASSED|FAILED|COMPILE_ERROR|RUNTIME_ERROR|TIMEOUT|SYSTEM_ERROR`), and routes invalid/stale/mismatched messages to `execution.dlq.v1` without crashing the consumer loop.

## 5. Incident Recovery Procedures

### A. Execution Outbox Backlog Growing / Publish Failures Increasing

**Symptoms:** `execution_outbox_backlog > 0` rising continuously, `execution_outbox_publish_failures_total` increasing, learners stuck in `QUEUED`.

1. Verify Kafka broker reachability from API pods/containers and inspect structured logs for `ExecutionKafkaService` errors.
2. Query unpublished outbox rows and recent errors in PostgreSQL (read-only):
   ```sql
   SELECT count(*) AS backlog, max(attempts) AS max_attempts
   FROM stack_atlas.outbox_events
   WHERE published_at IS NULL;

   SELECT id, aggregate_id, attempts, last_error, created_at
   FROM stack_atlas.outbox_events
   WHERE published_at IS NULL AND last_error IS NOT NULL
   ORDER BY created_at ASC
   LIMIT 20;
   ```
3. Restore Kafka broker connectivity/topic health (`execution.requested.v1`). Once Kafka recovers, `ExecutionKafkaService` automatically drains unpublished rows on its `KAFKA_OUTBOX_POLL_INTERVAL_MS` loop without manual replay.
4. Do not delete rows from `stack_atlas.outbox_events` unless a submission is confirmed permanently cancelled, as outbox rows are the durable dispatch record.

### B. Result Consumer Failures / DLQ Spikes (`execution.dlq.v1`)

**Symptoms:** `execution_result_consumer_failures_total` increasing; `execution_result_dlq` warnings in logs.

1. Inspect `execution_result_dlq` logs by `correlationId`, `submissionId`, `eventId`, and `classification` (`empty_message`, `invalid_json`, `invalid_contract`, `stale_transition`, `submission_not_found`, `execution_job_mismatch`).
2. `stale_transition` or `submission_not_found` usually indicate late/duplicate engine messages or cross-environment topic contamination—verify `KAFKA_CONSUMER_GROUP_ID` and engine environment isolation.
3. `invalid_contract` indicates a contract drift between `stack-atlas-engine` and `docs/contracts/execution-v1.md`. Halt incompatible engine rollouts, fix the producer schema, and only replay corrected messages after validation.

### C. PostgreSQL Readiness Failing (`503` on `/api/v1/health/ready`)

1. Keep the API process running if `/api/v1/health` returns `200`; load balancers should automatically drain traffic from unhealthy `/api/v1/health/ready` instances.
2. Check PostgreSQL availability, active connections vs `DB_POOL_MAX`, and long-running locks (`pg_stat_activity`).
3. Verify `DATABASE_URL` credentials and network reachability. Once PostgreSQL accepts `SELECT 1`, `/api/v1/health/ready` recovers automatically with `200`.

### D. Rate Limit Saturation or Attack Mitigation

1. Check `rate_limit_rejected_total{scope}` and `rate_limit_exceeded` logs to identify whether traffic targets `account_create`, `auth_login`, or `submission_create`.
2. If an upstream edge proxy (`aegis-gate`) is misconfigured and collapsing all client IPs into one proxy IP, fix `trust proxy` / edge forwarding before raising `RATE_LIMIT_*_MAX`.
3. For legitimate traffic bursts (e.g., classroom submission spikes), increase `RATE_LIMIT_SUBMISSION_CREATE_MAX` or `RATE_LIMIT_SUBMISSION_CREATE_WINDOW_SECONDS` via environment config and perform a rolling restart. Never disable `RATE_LIMIT_ENABLED` in production outside a documented emergency mitigation.

### E. Failed Schema/Data Release Rollout

1. Stop rollout immediately and follow [migrations.md](./migrations.md) failure handling (`npm run migration:preflight`, inspect `pgmigrations` / feature migration state).
2. Do **not** run `npm run migration:down` against production; recover with an audited forward migration or verified backup restore procedure.
