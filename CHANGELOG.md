# Changelog — `stack-atlas-api`

## v1.0.0 — Production-Ready Platform Release

### Content Platform & Redirect History (PR `#12`)
- Atomic article route mutation (`POST /api/v1/admin/content/:contentId/change-route`) with immutable `content_route_redirects` history table and canonical redirect resolution for `stack-atlas` Web.

### Execution Contract Freeze & Repo Hygiene (PR `#13`)
- Froze Execution Event Contract V1 (`docs/contracts/execution-v1.md`) and canonical test fixtures (`execution.requested.v1`, `execution.result.v1`, `execution.dlq.v1`) with strict TypeScript validation.
- Added automated OpenAPI contract export (`scripts/contracts/export-openapi.mjs`) and repository hygiene CI guard (`scripts/verify-repo-hygiene.sh`).
- Resolved `npm audit` vulnerabilities and fixed `GIT_*` environment leakage in `git-content-source.unit-spec.mts`.

### Transactional Outbox & Learner Submissions (PR `#14`)
- Added schema migration `1797084975723-AddExecutionSubmissionsAndOutbox.ts` (`submissions`, `execution_jobs`, `outbox_events`, `processed_execution_events`).
- Implemented `SubmissionsController` (`POST /api/v1/submissions`, `GET /api/v1/submissions`, `GET /api/v1/submissions/:id`), `Idempotency-Key` replay semantics, transactional outbox relay, idempotent `execution.result.v1` consumer with stale-terminal guards, and opt-in `kafkajs` broker transport.

### Security, Observability & Operations (PR `#15`)
- Added bounded-memory `RateLimitGuard` (RFC 9457 `429` + `Retry-After`) across account registration, login, and submissions endpoints.
- Added `StructuredLoggerService` with `AsyncLocalStorage` `X-Request-Id` / correlation propagation and credential/token redaction.
- Exposed Prometheus metrics (`GET /api/v1/metrics`), admin content mutation audit logs, and [`docs/operations/operations.md`](docs/operations/operations.md).

### Cross-Repo E2E Integration & Platform Release Prep (PR `#16`)
- Added [`compose.platform.yaml`](compose.platform.yaml) multi-repo reference topology and [`docs/integration/cross-repo-e2e.md`](docs/integration/cross-repo-e2e.md) recording full verified cross-repo E2E results across `stack-atlas-api`, `stack-atlas-engine`, and `stack-atlas`.
