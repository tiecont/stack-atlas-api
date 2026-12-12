# Cross-Repo End-to-End Integration Guide & Verification (`B2`)

This document describes the reproducible cross-repository integration topology and records the live end-to-end verification run across the three Stack Atlas repositories:

- `tiecont/stack-atlas-api` (`main` `84cf5eb`) — NestJS control/business plane, PostgreSQL 16 transactional outbox, and Kafka consumer/producer
- `tiecont/stack-atlas-engine` (`feat/go-sandbox-runner-and-observability` `9798e2e`, PR `#3`) — Go execution worker and Linux-namespace sandbox runner
- `tiecont/stack-atlas` (`feat/api-redirects-and-submissions` `8e7306b`, PR `#9`) — Next.js App Router web application and learner practice workspace

Reference platform compose configuration: [`compose.platform.yaml`](../../compose.platform.yaml).

---

## Architecture & Message Flow

```text
Learner / Browser ──► stack-atlas (Next.js)
                          │ HTTP (/api/v1/*)
                          ▼
                    stack-atlas-api (NestJS) ◄──► PostgreSQL 16 (content, sessions, outbox_events,
                          │ ▲                      submissions, content_route_redirects)
  execution.requested.v1  │ │  execution.result.v1
  (Outbox Relay)          ▼ │  (Idempotent Consumer)
                    Redpanda / Kafka
                          │ ▲
                          ▼ │
                    stack-atlas-engine (Go worker)
                      └─ CLONE_NEWUSER | CLONE_NEWNET | CLONE_NEWIPC sandbox (`GOPROXY=off`)
```

---

## Reproducible Startup Steps

1. Start PostgreSQL 16 and Redpanda from [`compose.platform.yaml`](../../compose.platform.yaml):
   ```sh
   docker compose -f compose.platform.yaml up -d --wait postgres redpanda
   ```
2. Create the canonical Kafka topics frozen in [`docs/contracts/execution-v1.md`](../contracts/execution-v1.md):
   - `execution.requested.v1`
   - `execution.result.v1`
   - `execution.dlq.v1`
3. Run API migrations and import the content catalog:
   ```sh
   npm run build
   npm run migrate
   npm run content:git-import -- apply --repo ../web
   ```
4. Start all three services (`stack-atlas-api` with `KAFKA_BROKERS`, `stack-atlas-engine` with `ENGINE_KAFKA_BROKERS` and `ENGINE_SANDBOX_ALLOW_HOST_FALLBACK=false`, and `stack-atlas` Web with `API_BASE_URL` pointing at `/api/v1/`).

---

## Live Verification Summary (2026-12-12)

Executed simultaneously against isolated loopback infrastructure (PostgreSQL 16 on `127.0.0.1:15432`, Redpanda `v24.2.15` on `127.0.0.1:19092`, API on `127.0.0.1:18080`, Engine on `127.0.0.1:18081`, Web on `127.0.0.1:13000`; `346` catalog articles imported cleanly from Web commit `8e7306b`).

| Scenario | Check | Observed Result |
| :--- | :--- | :--- |
| **1. Article Redirect History** | Admin mutates `articles/golang/context` -> `articles/golang/context-b2-moved`; request old URL via Web | `POST /api/v1/admin/content/{id}/change-route` -> `HTTP 200`; `GET /articles/golang/context/` -> **`HTTP 308`** (`Location: /articles/golang/context-b2-moved/`) -> **`HTTP 200`** |
| **2. Admin Audit Trail** | Structured logs, DB redirect history, Prometheus counter | Emitted `category: "admin_audit"` (`action: "content.change_route"`, `outcome: "succeeded"`), `2` rows in `stack_atlas.content_route_redirects`, `admin_content_mutations_total{action="content.change_route",outcome="succeeded"} 2` |
| **3. Learner Submission + Idempotency** | `POST /api/v1/submissions` (`Idempotency-Key`) -> Outbox -> Redpanda -> Engine -> Result -> Poll & replay | Initial `201 QUEUED` -> terminal **`PASSED`** (`exitCode: 0`, `durationMs: 524`, `stdout` matched `"Hello, Stack Atlas B2"`, `testSummary: {"total":1,"passed":1,"failed":0}`); replay returned **`HTTP 200`** with identical `submissionId` and `executionId` |
| **4a. Infinite Loop Sandbox Timeout** | Go `for {}` with `timeoutMs: 2000` | Terminal **`TIMEOUT`** (`exitCode: -1`, `durationMs: 2002`) — process group terminated on deadline |
| **4b. Outbound Network Isolation** | Go `net.DialTimeout("tcp", "1.1.1.1:80", 2s)` | Terminal **`FAILED`** (`exitCode: 1`, `connect: network is unreachable` under `CLONE_NEWNET`) |
| **4c. Stdout Flood Bounding** | `>1.5 MiB` stdout under `maxOutputBytes: 16384` | **`PASSED`**, `stdoutTruncated: true`, byte length capped at `16384` without worker OOM |
| **4d. Post-Attack Resilience** | Worker `/healthz`, `/readyz`, `/metrics`, plus recovery submission | `/healthz` & `/readyz` returned `HTTP 200`; `engine_active_jobs 0`, `engine_publish_failures_total 0`, `engine_cleanup_failures_total 0`, `execution_outbox_backlog 0`; recovery submission **`PASSED`** (`durationMs: 447`) |

### Observed Next.js Revalidation Note
In Scenario 1, if Web had previously cached a `200 OK` response for an article inside `.next/cache/fetch-cache` before its route changed, subsequent background ISR revalidation hitting API `404` does not evict the cached `200` entry until cache invalidation or explicit `revalidateTag` webhook triggers. Uncached old paths immediately follow the API redirect history with `HTTP 308`.
