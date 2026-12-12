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

export const EXECUTION_RUNTIMES = ['go'] as const;

export const EXECUTION_GRADER_MODES = ['go_test'] as const;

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
  maxCorrelationIdLength: 128,
  maxExerciseIdLength: 128,
  maxExerciseVersionLength: 64,
  maxEntryPackageLength: 255,
  maxOutputTextBytes: 1_048_576,
  timeoutMs: Object.freeze({ min: 1_000, max: 30_000 }),
  memoryMb: Object.freeze({ min: 64, max: 1_024 }),
  cpuMillicores: Object.freeze({ min: 100, max: 2_000 }),
  pidsLimit: Object.freeze({ min: 8, max: 128 }),
  maxOutputBytes: Object.freeze({ min: 1_024, max: 1_048_576 }),
});

export type ExecutionEventTypeV1 = (typeof EXECUTION_EVENT_TYPES)[number];
export type ExecutionProducerV1 =
  (typeof EXECUTION_PRODUCERS)[keyof typeof EXECUTION_PRODUCERS];
export type ExecutionRuntimeV1 = (typeof EXECUTION_RUNTIMES)[number];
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
      'source_files',
      'grader_spec',
      'limits',
    ],
    path,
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

  if (data['runtime'] !== 'go') {
    throw new ExecutionContractValidationError(`${path}.runtime must be go.`);
  }

  const sourceFiles = validateFileList(
    data['source_files'],
    `${path}.source_files`,
  );
  const graderSpec = validateGraderSpec(
    data['grader_spec'],
    `${path}.grader_spec`,
    sourceFiles,
  );
  const limits = validateLimits(data['limits'], `${path}.limits`);

  return {
    submission_id: submissionId,
    execution_id: executionId,
    exercise_id: exerciseId,
    exercise_version: exerciseVersion,
    runtime: 'go',
    source_files: sourceFiles,
    grader_spec: graderSpec,
    limits,
  };
}

function validateFileList(
  value: unknown,
  path: string,
): ExecutionSourceFileV1[] {
  if (
    !Array.isArray(value) ||
    value.length < EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket ||
    value.length > EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket
  ) {
    throw new ExecutionContractValidationError(
      `${path} must contain ${EXECUTION_CONTRACT_LIMITS_V1.minFilesPerBucket} to ${EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket} file entries.`,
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
): ExecutionGraderSpecV1 {
  const spec = record(value, path);
  exactKeys(spec, ['mode', 'entry_package', 'test_files'], path);

  if (spec['mode'] !== 'go_test') {
    throw new ExecutionContractValidationError(`${path}.mode must be go_test.`);
  }

  const entryPackage = validateEntryPackage(
    spec['entry_package'],
    `${path}.entry_package`,
  );
  const testFiles = validateFileList(spec['test_files'], `${path}.test_files`);

  const sourcePaths = new Set(sourceFiles.map((file) => file.path));
  for (const [index, testFile] of testFiles.entries()) {
    if (sourcePaths.has(testFile.path)) {
      throw new ExecutionContractValidationError(
        `${path}.test_files[${index}].path must not collide with source_files.`,
      );
    }
  }

  return {
    mode: 'go_test',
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
  if (
    pkg.startsWith('/') ||
    pkg.startsWith('-') ||
    pkg.includes('\\') ||
    pkg.includes(':') ||
    pkg.split('/').includes('..')
  ) {
    throw new ExecutionContractValidationError(
      `${path} must be a safe relative Go package selector.`,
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
