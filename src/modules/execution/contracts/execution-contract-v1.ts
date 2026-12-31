export const EXECUTION_CONTRACT_SCHEMA_VERSION = 1 as const;

export const EXECUTION_KAFKA_TOPICS = Object.freeze({
  requested: 'execution.requested.v1',
  result: 'execution.result.v1',
  dlq: 'execution.dlq.v1',
} as const);

export const EXECUTION_PRODUCERS = Object.freeze({
  api: 'stack-atlas-api',
  engine: 'stack-atlas-engine',
} as const);

export const EXECUTION_EVENT_TYPES = [
  'execution.requested.v1',
  'execution.result.v1',
] as const;

export const EXECUTION_RUNTIMES = [
  'go',
  'python',
  'javascript',
  'sql',
] as const;

export const EXECUTION_MODES = ['graded', 'scratchpad'] as const;

export const EXECUTION_GRADER_MODES = [
  'go_test',
  'python_unittest',
  'node_test',
  'sql_assert',
] as const;

export const EXECUTION_RUNTIME_GRADER_MODES: Readonly<
  Record<ExecutionRuntimeV1, ExecutionGraderModeV1>
> = Object.freeze({
  go: 'go_test',
  python: 'python_unittest',
  javascript: 'node_test',
  sql: 'sql_assert',
});

export const EXECUTION_DLQ_FAILURE_CLASSES = [
  'empty_message',
  'invalid_json',
  'invalid_contract',
  'stale_transition',
  'submission_not_found',
  'execution_job_mismatch',
  'permanent_platform',
  'transient_exhausted',
] as const;

export type ExecutionDlqFailureClassV1 =
  (typeof EXECUTION_DLQ_FAILURE_CLASSES)[number];

export const EXECUTION_TERMINAL_STATUSES = [
  'PASSED',
  'FAILED',
  'COMPILE_ERROR',
  'RUNTIME_ERROR',
  'TIMEOUT',
  'SYSTEM_ERROR',
] as const;

export const EXECUTION_CONTRACT_LIMITS_V1 = Object.freeze({
  maxEventBytes: 1_048_576,
  minFilesPerBucket: 1,
  maxFilesPerBucket: 32,
  maxFilePathLength: 255,
  maxFileContentBytes: 262_144,
  maxStdinBytes: 16_384,
  maxCorrelationIdLength: 128,
  maxExerciseIdLength: 128,
  maxExerciseVersionLength: 64,
  maxEntryPackageLength: 255,
  maxOutputTextBytes: 262_144,
  maxDlqOriginalValueBytes: 262_144,
  maxDlqFailureReasonLength: 1_024,
  timeoutMs: Object.freeze({ min: 1_000, max: 30_000 }),
  memoryMb: Object.freeze({ min: 64, max: 1_024 }),
  cpuMillicores: Object.freeze({ min: 100, max: 2_000 }),
  pidsLimit: Object.freeze({ min: 8, max: 128 }),
  maxOutputBytes: Object.freeze({ min: 1_024, max: 262_144 }),
});

export type ExecutionEventTypeV1 = (typeof EXECUTION_EVENT_TYPES)[number];
export type ExecutionProducerV1 =
  (typeof EXECUTION_PRODUCERS)[keyof typeof EXECUTION_PRODUCERS];
export type ExecutionRuntimeV1 = (typeof EXECUTION_RUNTIMES)[number];
export type ExecutionModeV1 = (typeof EXECUTION_MODES)[number];
export type ExecutionGraderModeV1 = (typeof EXECUTION_GRADER_MODES)[number];
export type ExecutionTerminalStatusV1 =
  (typeof EXECUTION_TERMINAL_STATUSES)[number];

export interface ExecutionSourceFileV1 {
  path: string;
  content: string;
}

export interface ExecutionGraderSpecV1 {
  mode: ExecutionGraderModeV1;
  entry_package: string;
  test_files: ExecutionSourceFileV1[];
}

export interface ExecutionLimitsV1 {
  timeout_ms: number;
  memory_mb: number;
  cpu_millicores: number;
  pids_limit: number;
  max_output_bytes: number;
}

export interface ExecutionRequestedDataV1 {
  submission_id: string;
  execution_id: string;
  exercise_id: string;
  exercise_version: string;
  runtime: ExecutionRuntimeV1;
  execution_mode?: ExecutionModeV1;
  stdin?: string;
  source_files: ExecutionSourceFileV1[];
  grader_spec: ExecutionGraderSpecV1;
  limits: ExecutionLimitsV1;
}

export interface ExecutionTestSummaryV1 {
  total: number;
  passed: number;
  failed: number;
}

export interface ExecutionResultDataV1 {
  submission_id: string;
  execution_id: string;
  status: ExecutionTerminalStatusV1;
  exit_code: number;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  duration_ms: number;
  test_summary: ExecutionTestSummaryV1;
}

export interface ExecutionEventEnvelopeV1<
  TEventType extends ExecutionEventTypeV1,
  TProducer extends ExecutionProducerV1,
  TData,
> {
  event_id: string;
  event_type: TEventType;
  schema_version: typeof EXECUTION_CONTRACT_SCHEMA_VERSION;
  occurred_at: string;
  correlation_id: string;
  causation_id?: string;
  traceparent?: string;
  producer: TProducer;
  data: TData;
}

export type ExecutionRequestedEventV1 = ExecutionEventEnvelopeV1<
  'execution.requested.v1',
  typeof EXECUTION_PRODUCERS.api,
  ExecutionRequestedDataV1
>;

export type ExecutionResultEventV1 = ExecutionEventEnvelopeV1<
  'execution.result.v1',
  typeof EXECUTION_PRODUCERS.engine,
  ExecutionResultDataV1
>;

export type ExecutionEventV1 =
  ExecutionRequestedEventV1 | ExecutionResultEventV1;

export interface ExecutionDlqSourceV1 {
  topic: string;
  partition: number;
  offset: number;
}

export interface ExecutionDlqExtractedV1 {
  event_id?: string;
  correlation_id?: string;
  causation_id?: string;
  traceparent?: string;
  submission_id?: string;
  execution_id?: string;
}

export interface ExecutionDlqHeaderV1 {
  key: string;
  value_base64?: string;
}

export interface ExecutionDlqEventV1 {
  event_id: string;
  event_type: 'execution.dlq.v1';
  schema_version: typeof EXECUTION_CONTRACT_SCHEMA_VERSION;
  occurred_at: string;
  producer: ExecutionProducerV1;
  failure_class: string;
  failure_reason: string;
  source: ExecutionDlqSourceV1;
  extracted?: ExecutionDlqExtractedV1;
  original_key_base64?: string;
  original_value_base64: string;
  original_value_bytes: number;
  original_value_truncated?: boolean;
  original_headers?: ExecutionDlqHeaderV1[];
}

/** Error raised when an execution contract payload violates V1 schema or bounds. */
export class ExecutionContractValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecutionContractValidationError';
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_UTC_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/;
const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const CONTROL_OR_WHITESPACE_PATTERN = /[\u0000-\u0020\u007f]/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

/** Validate and return an `execution.requested.v1` or `execution.result.v1` event. */
export function validateExecutionEvent(value: unknown): ExecutionEventV1 {
  const envelope = validateEnvelopeBase(value);
  switch (envelope.event_type) {
    case 'execution.requested.v1':
      return parseRequestedEnvelope(envelope);
    case 'execution.result.v1':
      return parseResultEnvelope(envelope);
    default:
      throw new ExecutionContractValidationError(
        'event.event_type is not supported.',
      );
  }
}

/** Validate and return a typed `execution.requested.v1` event. */
export function validateExecutionRequestedEvent(
  value: unknown,
): ExecutionRequestedEventV1 {
  const envelope = validateEnvelopeBase(value);
  if (envelope.event_type !== 'execution.requested.v1') {
    throw new ExecutionContractValidationError(
      'event.event_type must be execution.requested.v1.',
    );
  }
  return parseRequestedEnvelope(envelope);
}

/** Validate and return a typed `execution.result.v1` event. */
export function validateExecutionResultEvent(
  value: unknown,
): ExecutionResultEventV1 {
  const envelope = validateEnvelopeBase(value);
  if (envelope.event_type !== 'execution.result.v1') {
    throw new ExecutionContractValidationError(
      'event.event_type must be execution.result.v1.',
    );
  }
  return parseResultEnvelope(envelope);
}

/** Validate and return a typed `execution.dlq.v1` event matching Engine's 14-field envelope. */
export function validateExecutionDlqEvent(value: unknown): ExecutionDlqEventV1 {
  const envelope = record(value, 'event');
  assertEventSize(envelope);
  exactKeys(
    envelope,
    [
      'event_id',
      'event_type',
      'schema_version',
      'occurred_at',
      'producer',
      'failure_class',
      'failure_reason',
      'source',
      'extracted',
      'original_key_base64',
      'original_value_base64',
      'original_value_bytes',
      'original_value_truncated',
      'original_headers',
    ],
    'event',
    [
      'extracted',
      'original_key_base64',
      'original_value_truncated',
      'original_headers',
    ],
  );

  if (envelope['event_type'] !== EXECUTION_KAFKA_TOPICS.dlq) {
    throw new ExecutionContractValidationError(
      'event.event_type must be execution.dlq.v1.',
    );
  }
  if (envelope['schema_version'] !== EXECUTION_CONTRACT_SCHEMA_VERSION) {
    throw new ExecutionContractValidationError(
      'event.schema_version must be 1.',
    );
  }

  const eventId = uuidField(envelope['event_id'], 'event.event_id');
  const occurredAt = isoUtcTimestamp(
    envelope['occurred_at'],
    'event.occurred_at',
  );
  const producer = envelope['producer'];
  if (
    producer !== EXECUTION_PRODUCERS.api &&
    producer !== EXECUTION_PRODUCERS.engine
  ) {
    throw new ExecutionContractValidationError(
      `event.producer must be ${EXECUTION_PRODUCERS.api} or ${EXECUTION_PRODUCERS.engine}.`,
    );
  }

  const failureClass = boundedIdentifier(
    envelope['failure_class'],
    'event.failure_class',
    64,
  );
  const failureReason = boundedUtf8String(
    envelope['failure_reason'],
    'event.failure_reason',
    EXECUTION_CONTRACT_LIMITS_V1.maxDlqFailureReasonLength,
  );
  if (failureReason.trim().length === 0) {
    throw new ExecutionContractValidationError(
      'event.failure_reason must be non-empty.',
    );
  }

  const sourceRecord = record(envelope['source'], 'event.source');
  exactKeys(sourceRecord, ['topic', 'partition', 'offset'], 'event.source');
  const source: ExecutionDlqSourceV1 = {
    topic: boundedIdentifier(sourceRecord['topic'], 'event.source.topic', 255),
    partition: nonNegativeInteger(
      sourceRecord['partition'],
      'event.source.partition',
    ),
    offset: nonNegativeInteger(sourceRecord['offset'], 'event.source.offset'),
  };

  let extracted: ExecutionDlqExtractedV1 | undefined;
  if (envelope['extracted'] !== undefined) {
    const ext = record(envelope['extracted'], 'event.extracted');
    exactKeys(
      ext,
      [
        'event_id',
        'correlation_id',
        'causation_id',
        'traceparent',
        'submission_id',
        'execution_id',
      ],
      'event.extracted',
      [
        'event_id',
        'correlation_id',
        'causation_id',
        'traceparent',
        'submission_id',
        'execution_id',
      ],
    );
    extracted = {
      ...(ext['event_id'] !== undefined
        ? {
            event_id: boundedIdentifier(
              ext['event_id'],
              'event.extracted.event_id',
              128,
            ),
          }
        : {}),
      ...(ext['correlation_id'] !== undefined
        ? {
            correlation_id: boundedIdentifier(
              ext['correlation_id'],
              'event.extracted.correlation_id',
              EXECUTION_CONTRACT_LIMITS_V1.maxCorrelationIdLength,
            ),
          }
        : {}),
      ...(ext['causation_id'] !== undefined
        ? {
            causation_id: boundedIdentifier(
              ext['causation_id'],
              'event.extracted.causation_id',
              128,
            ),
          }
        : {}),
      ...(ext['traceparent'] !== undefined
        ? {
            traceparent: boundedIdentifier(
              ext['traceparent'],
              'event.extracted.traceparent',
              128,
            ),
          }
        : {}),
      ...(ext['submission_id'] !== undefined
        ? {
            submission_id: boundedIdentifier(
              ext['submission_id'],
              'event.extracted.submission_id',
              128,
            ),
          }
        : {}),
      ...(ext['execution_id'] !== undefined
        ? {
            execution_id: boundedIdentifier(
              ext['execution_id'],
              'event.extracted.execution_id',
              128,
            ),
          }
        : {}),
    };
  }

  const originalKeyBase64 =
    envelope['original_key_base64'] === undefined
      ? undefined
      : base64String(
          envelope['original_key_base64'],
          'event.original_key_base64',
        );
  const originalValueBase64 = base64String(
    envelope['original_value_base64'],
    'event.original_value_base64',
  );
  const originalValueBytes = nonNegativeInteger(
    envelope['original_value_bytes'],
    'event.original_value_bytes',
  );
  const originalValueTruncated =
    envelope['original_value_truncated'] === undefined
      ? undefined
      : booleanField(
          envelope['original_value_truncated'],
          'event.original_value_truncated',
        );

  let originalHeaders: ExecutionDlqHeaderV1[] | undefined;
  if (envelope['original_headers'] !== undefined) {
    if (!Array.isArray(envelope['original_headers'])) {
      throw new ExecutionContractValidationError(
        'event.original_headers must be an array of { key, value_base64? }.',
      );
    }
    if (envelope['original_headers'].length > 64) {
      throw new ExecutionContractValidationError(
        'event.original_headers must contain at most 64 entries.',
      );
    }
    originalHeaders = envelope['original_headers'].map((entry, index) => {
      const headerObj = record(entry, `event.original_headers[${index}]`);
      exactKeys(
        headerObj,
        ['key', 'value_base64'],
        `event.original_headers[${index}]`,
        ['value_base64'],
      );
      const key = boundedIdentifier(
        headerObj['key'],
        `event.original_headers[${index}].key`,
        128,
      );
      const valueBase64 =
        headerObj['value_base64'] === undefined
          ? undefined
          : base64String(
              headerObj['value_base64'],
              `event.original_headers[${index}].value_base64`,
            );
      return {
        key,
        ...(valueBase64 !== undefined ? { value_base64: valueBase64 } : {}),
      };
    });
  }

  return {
    event_id: eventId,
    event_type: EXECUTION_KAFKA_TOPICS.dlq,
    schema_version: EXECUTION_CONTRACT_SCHEMA_VERSION,
    occurred_at: occurredAt,
    producer,
    failure_class: failureClass,
    failure_reason: failureReason,
    source,
    ...(extracted !== undefined ? { extracted } : {}),
    ...(originalKeyBase64 !== undefined
      ? { original_key_base64: originalKeyBase64 }
      : {}),
    original_value_base64: originalValueBase64,
    original_value_bytes: originalValueBytes,
    ...(originalValueTruncated !== undefined
      ? { original_value_truncated: originalValueTruncated }
      : {}),
    ...(originalHeaders !== undefined
      ? { original_headers: originalHeaders }
      : {}),
  };
}

/** Return true if a learner-submitted file path looks like a grader test file. */
export function isForbiddenLearnerTestFilename(filePath: string): boolean {
  const baseName = filePath.split('/').at(-1)?.toLowerCase() ?? '';
  return (
    baseName.endsWith('_test.go') ||
    (baseName.startsWith('test_') && baseName.endsWith('.py')) ||
    baseName.endsWith('_test.py') ||
    baseName.endsWith('.test.js') ||
    baseName.endsWith('.spec.js') ||
    baseName.endsWith('.test.mjs') ||
    baseName.endsWith('.spec.mjs') ||
    baseName.endsWith('.test.cjs') ||
    baseName.endsWith('.spec.cjs') ||
    baseName === 'tests.sql' ||
    baseName === 'assertions.json' ||
    baseName === 'schema.sql' ||
    baseName === 'seed.sql'
  );
}

/** Read a Kafka header accepting both underscore (`event_id`) and hyphen (`event-id`) forms. */
export function readExecutionKafkaHeader(
  headers:
    | Record<string, string | Buffer | Array<string | Buffer> | undefined>
    | undefined,
  underscoreKey: 'event_id' | 'correlation_id' | 'causation_id' | 'traceparent',
): string | undefined {
  if (!headers) return undefined;
  const hyphenKey = underscoreKey.replaceAll('_', '-');
  const candidate = headers[underscoreKey] ?? headers[hyphenKey];
  if (candidate === undefined) return undefined;
  const single = Array.isArray(candidate) ? candidate[0] : candidate;
  if (typeof single === 'string') return single;
  if (Buffer.isBuffer(single)) return single.toString('utf8');
  return undefined;
}

/** Return true if `value` is a safe relative POSIX file path for execution workspaces. */
export function isSafeRelativeExecutionPath(value: string): boolean {
  if (
    value.length === 0 ||
    value.length > EXECUTION_CONTRACT_LIMITS_V1.maxFilePathLength ||
    CONTROL_CHAR_PATTERN.test(value) ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.includes('\\') ||
    value.includes(':')
  ) {
    return false;
  }
  const segments = value.split('/');
  return segments.every(
    (segment) => segment.length > 0 && segment !== '.' && segment !== '..',
  );
}

interface ValidatedEnvelopeBase {
  event_id: string;
  event_type: string;
  schema_version: 1;
  occurred_at: string;
  correlation_id: string;
  causation_id?: string;
  traceparent?: string;
  producer: unknown;
  data: Record<string, unknown>;
}

function validateEnvelopeBase(value: unknown): ValidatedEnvelopeBase {
  const envelope = record(value, 'event');
  assertEventSize(envelope);
  exactKeys(
    envelope,
    [
      'event_id',
      'event_type',
      'schema_version',
      'occurred_at',
      'correlation_id',
      'causation_id',
      'traceparent',
      'producer',
      'data',
    ],
    'event',
    ['causation_id', 'traceparent'],
  );

  if (envelope['schema_version'] !== EXECUTION_CONTRACT_SCHEMA_VERSION) {
    throw new ExecutionContractValidationError(
      'event.schema_version must be 1.',
    );
  }

  const eventId = uuidField(envelope['event_id'], 'event.event_id');
  const eventType = envelope['event_type'];
  if (typeof eventType !== 'string') {
    throw new ExecutionContractValidationError(
      'event.event_type must be a supported string.',
    );
  }
  const occurredAt = isoUtcTimestamp(
    envelope['occurred_at'],
    'event.occurred_at',
  );
  const correlationId = boundedIdentifier(
    envelope['correlation_id'],
    'event.correlation_id',
    EXECUTION_CONTRACT_LIMITS_V1.maxCorrelationIdLength,
  );
  const causationId =
    envelope['causation_id'] === undefined
      ? undefined
      : boundedIdentifier(
          envelope['causation_id'],
          'event.causation_id',
          EXECUTION_CONTRACT_LIMITS_V1.maxCorrelationIdLength,
        );
  const traceparent =
    envelope['traceparent'] === undefined
      ? undefined
      : validTraceparent(envelope['traceparent'], 'event.traceparent');
  const data = record(envelope['data'], 'event.data');

  return {
    event_id: eventId,
    event_type: eventType,
    schema_version: EXECUTION_CONTRACT_SCHEMA_VERSION,
    occurred_at: occurredAt,
    correlation_id: correlationId,
    ...(causationId === undefined ? {} : { causation_id: causationId }),
    ...(traceparent === undefined ? {} : { traceparent }),
    producer: envelope['producer'],
    data,
  };
}

function parseRequestedEnvelope(
  envelope: ValidatedEnvelopeBase,
): ExecutionRequestedEventV1 {
  if (envelope.producer !== EXECUTION_PRODUCERS.api) {
    throw new ExecutionContractValidationError(
      `event.producer must be ${EXECUTION_PRODUCERS.api} for execution.requested.v1.`,
    );
  }

  return {
    event_id: envelope.event_id,
    event_type: 'execution.requested.v1',
    schema_version: EXECUTION_CONTRACT_SCHEMA_VERSION,
    occurred_at: envelope.occurred_at,
    correlation_id: envelope.correlation_id,
    ...(envelope.causation_id === undefined
      ? {}
      : { causation_id: envelope.causation_id }),
    ...(envelope.traceparent === undefined
      ? {}
      : { traceparent: envelope.traceparent }),
    producer: EXECUTION_PRODUCERS.api,
    data: validateRequestedData(envelope.data, 'event.data'),
  };
}

function parseResultEnvelope(
  envelope: ValidatedEnvelopeBase,
): ExecutionResultEventV1 {
  if (envelope.producer !== EXECUTION_PRODUCERS.engine) {
    throw new ExecutionContractValidationError(
      `event.producer must be ${EXECUTION_PRODUCERS.engine} for execution.result.v1.`,
    );
  }

  return {
    event_id: envelope.event_id,
    event_type: 'execution.result.v1',
    schema_version: EXECUTION_CONTRACT_SCHEMA_VERSION,
    occurred_at: envelope.occurred_at,
    correlation_id: envelope.correlation_id,
    ...(envelope.causation_id === undefined
      ? {}
      : { causation_id: envelope.causation_id }),
    ...(envelope.traceparent === undefined
      ? {}
      : { traceparent: envelope.traceparent }),
    producer: EXECUTION_PRODUCERS.engine,
    data: validateResultData(envelope.data, 'event.data'),
  };
}

function validateRequestedData(
  data: Record<string, unknown>,
  path: string,
): ExecutionRequestedDataV1 {
  exactKeys(
    data,
    [
      'submission_id',
      'execution_id',
      'exercise_id',
      'exercise_version',
      'runtime',
      'execution_mode',
      'stdin',
      'source_files',
      'grader_spec',
      'limits',
    ],
    path,
    ['execution_mode', 'stdin'],
  );

  const submissionId = uuidField(
    data['submission_id'],
    `${path}.submission_id`,
  );
  const executionId = uuidField(data['execution_id'], `${path}.execution_id`);
  const exerciseId = boundedIdentifier(
    data['exercise_id'],
    `${path}.exercise_id`,
    EXECUTION_CONTRACT_LIMITS_V1.maxExerciseIdLength,
  );
  const exerciseVersion = boundedIdentifier(
    data['exercise_version'],
    `${path}.exercise_version`,
    EXECUTION_CONTRACT_LIMITS_V1.maxExerciseVersionLength,
  );

  const runtime = validateRuntime(data['runtime'], `${path}.runtime`);
  const executionMode =
    data['execution_mode'] === undefined
      ? undefined
      : validateExecutionMode(data['execution_mode'], `${path}.execution_mode`);
  const effectiveMode: ExecutionModeV1 = executionMode ?? 'graded';

  let stdin: string | undefined;
  if (data['stdin'] !== undefined) {
    if (effectiveMode !== 'scratchpad') {
      throw new ExecutionContractValidationError(
        `${path}.stdin is only permitted when execution_mode is scratchpad.`,
      );
    }
    stdin = boundedUtf8String(
      data['stdin'],
      `${path}.stdin`,
      EXECUTION_CONTRACT_LIMITS_V1.maxStdinBytes,
    );
  }

  const sourceFiles = validateFileList(
    data['source_files'],
    `${path}.source_files`,
  );
  const graderSpec = validateGraderSpec(
    data['grader_spec'],
    `${path}.grader_spec`,
    sourceFiles,
    runtime,
    effectiveMode,
  );
  const limits = validateLimits(data['limits'], `${path}.limits`);

  return {
    submission_id: submissionId,
    execution_id: executionId,
    exercise_id: exerciseId,
    exercise_version: exerciseVersion,
    runtime,
    ...(executionMode !== undefined ? { execution_mode: executionMode } : {}),
    ...(stdin !== undefined ? { stdin } : {}),
    source_files: sourceFiles,
    grader_spec: graderSpec,
    limits,
  };
}

function validateExecutionMode(value: unknown, path: string): ExecutionModeV1 {
  if (
    typeof value === 'string' &&
    (EXECUTION_MODES as readonly string[]).includes(value)
  ) {
    return value as ExecutionModeV1;
  }
  throw new ExecutionContractValidationError(
    `${path} must be one of ${EXECUTION_MODES.join(', ')}.`,
  );
}

function validateRuntime(value: unknown, path: string): ExecutionRuntimeV1 {
  if (
    typeof value === 'string' &&
    (EXECUTION_RUNTIMES as readonly string[]).includes(value)
  ) {
    return value as ExecutionRuntimeV1;
  }
  throw new ExecutionContractValidationError(
    `${path} must be one of ${EXECUTION_RUNTIMES.join(', ')}.`,
  );
}

function validateFileList(
  value: unknown,
  path: string,
  minFiles: number = EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket,
): ExecutionSourceFileV1[] {
  if (
    !Array.isArray(value) ||
    value.length < minFiles ||
    value.length > EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket
  ) {
    throw new ExecutionContractValidationError(
      `${path} must contain ${minFiles} to ${EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket} file entries.`,
    );
  }

  const seenPaths = new Set<string>();
  return value.map((entry, index) => {
    const entryPath = `${path}[${index}]`;
    const fileRecord = record(entry, entryPath);
    exactKeys(fileRecord, ['path', 'content'], entryPath);

    const filePath = fileRecord['path'];
    if (
      typeof filePath !== 'string' ||
      !isSafeRelativeExecutionPath(filePath)
    ) {
      throw new ExecutionContractValidationError(
        `${entryPath}.path must be a safe relative path of 1 to ${EXECUTION_CONTRACT_LIMITS_V1.maxFilePathLength} characters.`,
      );
    }
    if (seenPaths.has(filePath)) {
      throw new ExecutionContractValidationError(
        `${entryPath}.path must be unique within ${path}.`,
      );
    }
    seenPaths.add(filePath);

    const content = boundedUtf8String(
      fileRecord['content'],
      `${entryPath}.content`,
      EXECUTION_CONTRACT_LIMITS_V1.maxFileContentBytes,
    );

    return { path: filePath, content };
  });
}

function validateGraderSpec(
  value: unknown,
  path: string,
  sourceFiles: ExecutionSourceFileV1[],
  runtime: ExecutionRuntimeV1,
  executionMode: ExecutionModeV1 = 'graded',
): ExecutionGraderSpecV1 {
  const spec = record(value, path);
  exactKeys(spec, ['mode', 'entry_package', 'test_files'], path);

  const rawMode = spec['mode'];
  if (
    typeof rawMode !== 'string' ||
    !(EXECUTION_GRADER_MODES as readonly string[]).includes(rawMode)
  ) {
    throw new ExecutionContractValidationError(
      `${path}.mode must be one of ${EXECUTION_GRADER_MODES.join(', ')}.`,
    );
  }
  const mode = rawMode as ExecutionGraderModeV1;
  const expectedMode = EXECUTION_RUNTIME_GRADER_MODES[runtime];
  if (mode !== expectedMode) {
    throw new ExecutionContractValidationError(
      `${path}.mode must be ${expectedMode} for runtime ${runtime}.`,
    );
  }

  const entryPackage = validateEntryPackage(
    spec['entry_package'],
    `${path}.entry_package`,
  );
  const testFiles = validateFileList(
    spec['test_files'],
    `${path}.test_files`,
    executionMode === 'scratchpad'
      ? 0
      : EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket,
  );

  const sourcePaths = new Set(sourceFiles.map((file) => file.path));
  for (const [index, testFile] of testFiles.entries()) {
    if (sourcePaths.has(testFile.path)) {
      throw new ExecutionContractValidationError(
        `${path}.test_files[${index}].path must not collide with source_files.`,
      );
    }
  }

  return {
    mode,
    entry_package: entryPackage,
    test_files: testFiles,
  };
}

function validateEntryPackage(value: unknown, path: string): string {
  const pkg = boundedIdentifier(
    value,
    path,
    EXECUTION_CONTRACT_LIMITS_V1.maxEntryPackageLength,
  );
  const segments = pkg.split('/');
  if (
    pkg.startsWith('/') ||
    pkg.startsWith('-') ||
    pkg.includes('\\') ||
    pkg.includes(':') ||
    segments.includes('..') ||
    segments.some((segment) => segment.length === 0)
  ) {
    throw new ExecutionContractValidationError(
      `${path} must be a safe relative package selector.`,
    );
  }
  return pkg;
}

function validateLimits(value: unknown, path: string): ExecutionLimitsV1 {
  const limits = record(value, path);
  exactKeys(
    limits,
    [
      'timeout_ms',
      'memory_mb',
      'cpu_millicores',
      'pids_limit',
      'max_output_bytes',
    ],
    path,
  );

  return {
    timeout_ms: boundedInteger(
      limits['timeout_ms'],
      `${path}.timeout_ms`,
      EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.min,
      EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.max,
    ),
    memory_mb: boundedInteger(
      limits['memory_mb'],
      `${path}.memory_mb`,
      EXECUTION_CONTRACT_LIMITS_V1.memoryMb.min,
      EXECUTION_CONTRACT_LIMITS_V1.memoryMb.max,
    ),
    cpu_millicores: boundedInteger(
      limits['cpu_millicores'],
      `${path}.cpu_millicores`,
      EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.min,
      EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.max,
    ),
    pids_limit: boundedInteger(
      limits['pids_limit'],
      `${path}.pids_limit`,
      EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.min,
      EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.max,
    ),
    max_output_bytes: boundedInteger(
      limits['max_output_bytes'],
      `${path}.max_output_bytes`,
      EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.min,
      EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.max,
    ),
  };
}

function validateResultData(
  data: Record<string, unknown>,
  path: string,
): ExecutionResultDataV1 {
  exactKeys(
    data,
    [
      'submission_id',
      'execution_id',
      'status',
      'exit_code',
      'stdout',
      'stderr',
      'stdout_truncated',
      'stderr_truncated',
      'duration_ms',
      'test_summary',
    ],
    path,
  );

  const submissionId = uuidField(
    data['submission_id'],
    `${path}.submission_id`,
  );
  const executionId = uuidField(data['execution_id'], `${path}.execution_id`);
  const status = validateTerminalStatus(data['status'], `${path}.status`);
  const exitCode = safeInteger(data['exit_code'], `${path}.exit_code`);
  const stdout = boundedUtf8String(
    data['stdout'],
    `${path}.stdout`,
    EXECUTION_CONTRACT_LIMITS_V1.maxOutputTextBytes,
  );
  const stderr = boundedUtf8String(
    data['stderr'],
    `${path}.stderr`,
    EXECUTION_CONTRACT_LIMITS_V1.maxOutputTextBytes,
  );
  const stdoutTruncated = booleanField(
    data['stdout_truncated'],
    `${path}.stdout_truncated`,
  );
  const stderrTruncated = booleanField(
    data['stderr_truncated'],
    `${path}.stderr_truncated`,
  );
  const durationMs = nonNegativeInteger(
    data['duration_ms'],
    `${path}.duration_ms`,
  );
  const testSummary = validateTestSummary(
    data['test_summary'],
    `${path}.test_summary`,
  );

  return {
    submission_id: submissionId,
    execution_id: executionId,
    status,
    exit_code: exitCode,
    stdout,
    stderr,
    stdout_truncated: stdoutTruncated,
    stderr_truncated: stderrTruncated,
    duration_ms: durationMs,
    test_summary: testSummary,
  };
}

function validateTerminalStatus(
  value: unknown,
  path: string,
): ExecutionTerminalStatusV1 {
  if (
    typeof value === 'string' &&
    (EXECUTION_TERMINAL_STATUSES as readonly string[]).includes(value)
  ) {
    return value as ExecutionTerminalStatusV1;
  }
  throw new ExecutionContractValidationError(
    `${path} must be one of ${EXECUTION_TERMINAL_STATUSES.join(', ')}.`,
  );
}

function validateTestSummary(
  value: unknown,
  path: string,
): ExecutionTestSummaryV1 {
  const summary = record(value, path);
  exactKeys(summary, ['total', 'passed', 'failed'], path);

  const total = nonNegativeInteger(summary['total'], `${path}.total`);
  const passed = nonNegativeInteger(summary['passed'], `${path}.passed`);
  const failed = nonNegativeInteger(summary['failed'], `${path}.failed`);

  if (passed + failed > total) {
    throw new ExecutionContractValidationError(
      `${path} passed + failed must not exceed total.`,
    );
  }

  return { total, passed, failed };
}

function assertEventSize(value: Record<string, unknown>): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new ExecutionContractValidationError(
      'event must be JSON serializable.',
    );
  }
  if (serialized === undefined) {
    throw new ExecutionContractValidationError(
      'event must be JSON serializable.',
    );
  }
  if (
    Buffer.byteLength(serialized, 'utf8') >
    EXECUTION_CONTRACT_LIMITS_V1.maxEventBytes
  ) {
    throw new ExecutionContractValidationError(
      `event must not exceed ${EXECUTION_CONTRACT_LIMITS_V1.maxEventBytes} UTF-8 bytes.`,
    );
  }
}

function uuidField(value: unknown, path: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new ExecutionContractValidationError(`${path} must be a valid UUID.`);
  }
  return value;
}

function isoUtcTimestamp(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    throw new ExecutionContractValidationError(
      `${path} must be an ISO-8601 UTC timestamp.`,
    );
  }
  const match = ISO_UTC_TIMESTAMP_PATTERN.exec(value);
  if (!match) {
    throw new ExecutionContractValidationError(
      `${path} must be an ISO-8601 UTC timestamp.`,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day ||
    parsed.getUTCHours() !== hour ||
    parsed.getUTCMinutes() !== minute ||
    parsed.getUTCSeconds() !== second
  ) {
    throw new ExecutionContractValidationError(
      `${path} must be a valid ISO-8601 UTC calendar timestamp.`,
    );
  }
  return value;
}

function validTraceparent(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    throw new ExecutionContractValidationError(
      `${path} must be a valid W3C traceparent header.`,
    );
  }
  const match = TRACEPARENT_PATTERN.exec(value);
  if (
    !match ||
    match[1] === '00000000000000000000000000000000' ||
    match[2] === '0000000000000000'
  ) {
    throw new ExecutionContractValidationError(
      `${path} must be a valid W3C traceparent header.`,
    );
  }
  return value;
}

function boundedIdentifier(
  value: unknown,
  path: string,
  maxLength: number,
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    CONTROL_OR_WHITESPACE_PATTERN.test(value)
  ) {
    throw new ExecutionContractValidationError(
      `${path} must be a non-empty string of at most ${maxLength} characters without whitespace or control characters.`,
    );
  }
  return value;
}

function boundedUtf8String(
  value: unknown,
  path: string,
  maximumBytes: number,
): string {
  if (typeof value !== 'string') {
    throw new ExecutionContractValidationError(`${path} must be a string.`);
  }
  if (Buffer.byteLength(value, 'utf8') > maximumBytes) {
    throw new ExecutionContractValidationError(
      `${path} must not exceed ${maximumBytes} UTF-8 bytes.`,
    );
  }
  return value;
}

function safeInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ExecutionContractValidationError(
      `${path} must be a safe integer.`,
    );
  }
  return value;
}

function nonNegativeInteger(value: unknown, path: string): number {
  const num = safeInteger(value, path);
  if (num < 0) {
    throw new ExecutionContractValidationError(
      `${path} must be a non-negative integer.`,
    );
  }
  return num;
}

function boundedInteger(
  value: unknown,
  path: string,
  minimum: number,
  maximum: number,
): number {
  const num = safeInteger(value, path);
  if (num < minimum || num > maximum) {
    throw new ExecutionContractValidationError(
      `${path} must be an integer between ${minimum} and ${maximum}.`,
    );
  }
  return num;
}

function booleanField(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    throw new ExecutionContractValidationError(`${path} must be a boolean.`);
  }
  return value;
}

const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function base64String(value: unknown, path: string): string {
  if (typeof value !== 'string' || !BASE64_PATTERN.test(value)) {
    throw new ExecutionContractValidationError(
      `${path} must be a valid base64 string.`,
    );
  }
  return value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainRecord(value)) {
    throw new ExecutionContractValidationError(`${path} must be an object.`);
  }
  return value;
}

/**
 * Synchronous API-side learner source security validation mirroring Engine runner
 * invariants (`R2-SYS-P1-1`), rejecting forbidden directives and manifest files with
 * HTTP 400 BEFORE debiting compute credits or enqueuing a Kafka job.
 */
export function assertSafeLearnerSourceFiles(
  runtime: ExecutionRuntimeV1,
  sourceFiles: readonly ExecutionSourceFileV1[],
): void {
  for (const file of sourceFiles) {
    const normalizedPath = file.path.replaceAll('\\', '/');
    const base = normalizedPath.split('/').pop() ?? normalizedPath;
    const baseLower = base.toLowerCase();

    if (runtime === 'javascript' && baseLower === 'package.json') {
      throw new ExecutionContractValidationError(
        `sourceFiles path "${file.path}" is not allowed in JavaScript submissions.`,
      );
    }

    if (runtime === 'go') {
      if (baseLower === 'go.mod') {
        for (const rawLine of file.content.split('\n')) {
          const commentIdx = rawLine.indexOf('//');
          const withoutComment =
            commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine;
          const trimmed = withoutComment.trim();
          if (
            trimmed === 'replace' ||
            trimmed.startsWith('replace ') ||
            trimmed.startsWith('replace\t') ||
            trimmed.startsWith('replace(')
          ) {
            throw new ExecutionContractValidationError(
              `sourceFiles "${file.path}" contains forbidden go.mod replace directive.`,
            );
          }
        }
      } else if (baseLower.endsWith('.go')) {
        if (/\/\/go:(?:embed|linkname|cgo_)/i.test(file.content)) {
          throw new ExecutionContractValidationError(
            `sourceFiles "${file.path}" contains forbidden Go compiler directive.`,
          );
        }
      }
    }
  }
}

function exactKeys(
  value: Record<string, unknown>,
  keys: string[],
  path: string,
  optional: string[] = [],
): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new ExecutionContractValidationError(
        `${path}.${key} is not supported.`,
      );
    }
  }
  for (const key of keys) {
    if (!optional.includes(key) && !Object.hasOwn(value, key)) {
      throw new ExecutionContractValidationError(`${path}.${key} is required.`);
    }
  }
}
