# Execution Event Contract v1

This contract is owned by `stack-atlas-api` for asynchronous code execution
between `stack-atlas-api` and `stack-atlas-engine`. `stack-atlas-engine`
maintains an independent Go validator/encoder matching these exact semantics and
MUST NOT import source files or runtime artifacts from this repository.
`stack-atlas` (Web) never consumes Kafka topics directly; it interacts solely
through `stack-atlas-api` HTTP endpoints.

Both repositories maintain independent copies of the canonical JSON fixtures:

- API:
  - `test/fixtures/execution/execution-requested-v1.json`
  - `test/fixtures/execution/execution-result-v1.json`

## Kafka Topics and Ownership

| Topic | Producer | Consumer | Partition Key | Purpose |
| --- | --- | --- | --- | --- |
| `execution.requested.v1` | `stack-atlas-api` | `stack-atlas-engine` | `submission_id` | Dispatch a sandboxed execution job from the transactional outbox. |
| `execution.result.v1` | `stack-atlas-engine` | `stack-atlas-api` | `submission_id` | Report terminal execution outcome, bounded output, and test summary. |
| `execution.dlq.v1` | `stack-atlas-api` / `stack-atlas-engine` | Operations / Replay tooling | `submission_id` (if extractable) | Dead-letter sink for schema-invalid, poison, or retry-exhausted messages. |

## Lifecycle and Delivery Invariants (`EXEC-001`..`EXEC-004`)

1. **Atomic outbox creation (`EXEC-001`):** `stack-atlas-api` persists the
   submission, execution job, and `execution.requested.v1` outbox event in one
   PostgreSQL transaction. Direct DB writes followed by best-effort Kafka
   publish are forbidden.
2. **State transitions (`EXEC-002`):** Submissions only transition along
   `DRAFT -> QUEUED -> RUNNING ->` one terminal status in
   `PASSED | FAILED | COMPILE_ERROR | RUNTIME_ERROR | TIMEOUT | SYSTEM_ERROR`.
   The API never executes learner code; the Engine never mutates learner
   progress or mastery tables directly.
3. **At-least-once delivery (`EXEC-003`):** Both producers and consumers assume
   at-least-once Kafka delivery. Consumers MUST validate `schema_version === 1`
   and exact-key schemas before any state mutation, deduplicate by `event_id`
   (and execution/terminal-state guards), and preserve `submission_id`,
   `execution_id`, `correlation_id`, and `traceparent`.
4. **No secrets in events (`EXEC-003`):** Events MUST NEVER carry passwords,
   session tokens, API keys, database URLs, or learner PII.
5. **Transactional result application (`EXEC-004`):** `stack-atlas-api`
   validates `execution.result.v1`, deduplicates by `event_id`, rejects stale
   terminal updates, and applies the submission/attempt transition in one
   PostgreSQL transaction before recording learning evidence.
6. **DLQ handling (`execution.dlq.v1`):** Messages that fail V1 contract
   validation, contain unsupported `schema_version`, or exhaust bounded consumer
   retries are routed to `execution.dlq.v1` with failure classification, source
   topic/partition/offset, and extractable `event_id`/`correlation_id` without
   silently mutating submission state.

## Shared Event Envelope (V1)

All V1 execution events use strict exact-key objects. Unknown fields anywhere in
the envelope or nested payloads are rejected. The serialized compact JSON event
MUST NOT exceed **1,048,576 UTF-8 bytes**.

| Field | Required | Type & Format | Description |
| --- | --- | --- | --- |
| `event_id` | Yes | UUID string (RFC 4122, versions 1–8) | Unique immutable identifier for this event instance; used for consumer deduplication. |
| `event_type` | Yes | `"execution.requested.v1"` \| `"execution.result.v1"` | Discriminator matching the Kafka topic and `data` schema. |
| `schema_version` | Yes | Literal integer `1` | Contract major version. Unsupported versions fail validation. |
| `occurred_at` | Yes | ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:mm:ss(.sss...)Z`) | Valid UTC calendar timestamp when the event was emitted. |
| `correlation_id` | Yes | Non-empty bounded string (`1..128` chars, no whitespace/control chars) | End-to-end correlation identifier (typically UUID). |
| `causation_id` | No | Non-empty bounded string (`1..128` chars, no whitespace/control chars) | Upstream `event_id` or command identifier that caused this event. |
| `traceparent` | No | W3C Trace Context (`00-<32 hex>-<16 hex>-<2 hex>`) | Distributed trace context with non-zero trace ID and parent ID. |
| `producer` | Yes | `"stack-atlas-api"` \| `"stack-atlas-engine"` | Must equal `"stack-atlas-api"` for `execution.requested.v1` and `"stack-atlas-engine"` for `execution.result.v1`. |
| `data` | Yes | Event-specific object | Strictly typed payload for the `event_type`. |

## `execution.requested.v1` Payload (`data`)

Exact keys: `submission_id`, `execution_id`, `exercise_id`, `exercise_version`,
`runtime`, `source_files`, `grader_spec`, `limits`.

| Field | Required | Type & Constraints |
| --- | --- | --- |
| `submission_id` | Yes | UUID string |
| `execution_id` | Yes | UUID string |
| `exercise_id` | Yes | Non-empty bounded string (`1..128` chars, no whitespace or control characters) |
| `exercise_version` | Yes | Non-empty bounded string (`1..64` chars, no whitespace or control characters) |
| `runtime` | Yes | Literal `"go"` |
| `source_files` | Yes | Non-empty array (`1..32` entries) of `{ path, content }` |
| `grader_spec` | Yes | Object `{ mode, entry_package, test_files }` |
| `limits` | Yes | Object `{ timeout_ms, memory_mb, cpu_millicores, pids_limit, max_output_bytes }` |

### File Entry (`source_files[]` and `grader_spec.test_files[]`)

Exact keys: `path`, `content`.

- `path`: safe relative POSIX file path (`1..255` characters):
  - MUST NOT be empty or exceed 255 characters.
  - MUST NOT start with `/` (absolute paths rejected) or end with `/`.
  - MUST NOT contain `\`, `:`, NUL (`\0`), or ASCII control characters (`0x00–0x1F`, `0x7F`).
  - MUST NOT contain empty segments (`//`), `.` segments, or `..` traversal segments.
  - `path` values MUST be unique within `source_files`, unique within `grader_spec.test_files`, and MUST NOT collide between `source_files` and `grader_spec.test_files`.
- `content`: UTF-8 string of `0..262,144` UTF-8 bytes (`256 KiB` per file).

### Grader Spec (`grader_spec`)

Exact keys: `mode`, `entry_package`, `test_files`.

- `mode`: literal `"go_test"`.
- `entry_package`: bounded Go relative package selector (`1..255` characters,
  e.g. `"."`, `"./..."`, or `"./pkg/solution"`):
  - MUST NOT contain whitespace, `\`, `:`, NUL, or ASCII control characters.
  - MUST NOT start with `/` (absolute path) or `-` (CLI flag injection guard).
  - MUST NOT contain `..` path segments.
- `test_files`: non-empty array (`1..32` entries) of `{ path, content }` with
  the same safe relative path and UTF-8 byte constraints as `source_files`.

### Resource Limits (`limits`)

Exact keys: `timeout_ms`, `memory_mb`, `cpu_millicores`, `pids_limit`,
`max_output_bytes`. All values MUST be safe integers within inclusive bounds:

| Field | Minimum | Maximum | Unit |
| --- | ---: | ---: | --- |
| `timeout_ms` | `1,000` | `30,000` | Milliseconds |
| `memory_mb` | `64` | `1,024` | Mebibytes |
| `cpu_millicores` | `100` | `2,000` | Millicores |
| `pids_limit` | `8` | `128` | Processes/threads |
| `max_output_bytes` | `1,024` | `1,048,576` | Bytes per stream |

## `execution.result.v1` Payload (`data`)

Exact keys: `submission_id`, `execution_id`, `status`, `exit_code`, `stdout`,
`stderr`, `stdout_truncated`, `stderr_truncated`, `duration_ms`, `test_summary`.

| Field | Required | Type & Constraints |
| --- | --- | --- |
| `submission_id` | Yes | UUID string |
| `execution_id` | Yes | UUID string |
| `status` | Yes | Enum: `"PASSED"` \| `"FAILED"` \| `"COMPILE_ERROR"` \| `"RUNTIME_ERROR"` \| `"TIMEOUT"` \| `"SYSTEM_ERROR"` |
| `exit_code` | Yes | Safe integer (process exit code or `-1` when killed/unstarted) |
| `stdout` | Yes | String (`0..1,048,576` UTF-8 bytes) |
| `stderr` | Yes | String (`0..1,048,576` UTF-8 bytes) |
| `stdout_truncated` | Yes | Boolean |
| `stderr_truncated` | Yes | Boolean |
| `duration_ms` | Yes | Non-negative safe integer (`>= 0`) |
| `test_summary` | Yes | Object `{ total, passed, failed }` |

### Test Summary (`test_summary`)

Exact keys: `total`, `passed`, `failed`.

- `total`: non-negative safe integer (`>= 0`).
- `passed`: non-negative safe integer (`>= 0`).
- `failed`: non-negative safe integer (`>= 0`).
- Invariant: `passed + failed <= total` (remaining tests may be skipped).
