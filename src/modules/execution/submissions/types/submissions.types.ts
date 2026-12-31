import type {
  ExecutionGraderModeV1,
  ExecutionGraderSpecV1,
  ExecutionLimitsV1,
  ExecutionModeV1,
  ExecutionRequestedEventV1,
  ExecutionRuntimeV1,
  ExecutionSourceFileV1,
  ExecutionTerminalStatusV1,
  ExecutionTestSummaryV1,
} from '../../contracts/execution-contract-v1';

export const SUBMISSION_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  PASSED: 'PASSED',
  FAILED: 'FAILED',
  COMPILE_ERROR: 'COMPILE_ERROR',
  RUNTIME_ERROR: 'RUNTIME_ERROR',
  TIMEOUT: 'TIMEOUT',
  SYSTEM_ERROR: 'SYSTEM_ERROR',
} as const);

export type SubmissionStatus =
  (typeof SUBMISSION_STATUS)[keyof typeof SUBMISSION_STATUS];

export const SUBMISSION_STATUSES = Object.values(
  SUBMISSION_STATUS,
) as readonly SubmissionStatus[];

export interface SubmissionRecord {
  id: string;
  accountId: string;
  orgId?: string | null;
  executionId: string;
  executionMode?: ExecutionModeV1;
  idempotencyKey: string | null;
  exerciseId: string;
  exerciseVersion: string;
  runtime: ExecutionRuntimeV1;
  sourceFiles: ExecutionSourceFileV1[];
  graderSpec: ExecutionGraderSpecV1;
  limits: ExecutionLimitsV1;
  status: SubmissionStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number | null;
  testSummary: ExecutionTestSummaryV1 | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface SubmissionSummaryRecord {
  id: string;
  executionId: string;
  executionMode?: ExecutionModeV1;
  exerciseId: string;
  exerciseVersion: string;
  runtime: ExecutionRuntimeV1;
  status: SubmissionStatus;
  exitCode: number | null;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number | null;
  testSummary: ExecutionTestSummaryV1 | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface CreateSubmissionInput {
  exerciseId: string;
  exerciseVersion: string;
  runtime: ExecutionRuntimeV1;
  sourceFiles: ExecutionSourceFileV1[];
  graderSpec?: {
    mode: ExecutionGraderModeV1;
    entryPackage: string;
    testFiles: ExecutionSourceFileV1[];
  };
  limits?: {
    timeoutMs: number;
    memoryMb: number;
    cpuMillicores: number;
    pidsLimit: number;
    maxOutputBytes: number;
  };
}

export interface CreateSubmissionMetadata {
  idempotencyKey?: string | null;
  correlationId?: string;
  traceparent?: string;
  orgId?: string | null;
  actorSessionId?: string | null;
}

export interface RunPlaygroundInput {
  runtime: ExecutionRuntimeV1;
  sourceFiles: ExecutionSourceFileV1[];
  stdin?: string;
  exerciseId?: string;
}

export interface CreateSubmissionResult {
  submission: SubmissionRecord;
  created: boolean;
}

export interface ListSubmissionsQuery {
  limit: number;
  offset: number;
  status?: SubmissionStatus;
  exerciseId?: string;
  cursor?: string;
}

export interface ListSubmissionsResult {
  items: SubmissionSummaryRecord[];
  limit: number;
  offset: number;
  nextCursor?: string | null;
}

export interface OutboxEventRecord {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  partitionKey: string;
  payload: ExecutionRequestedEventV1;
  publishedAt: Date | null;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
}

export type ApplyExecutionResultOutcome =
  | {
      applied: true;
      submission: SubmissionRecord;
      eventId: string;
      executionId: string;
    }
  | {
      applied: false;
      reason: 'duplicate_event';
      eventId: string;
      submissionId: string;
      executionId: string;
    };

/** Raised when a submission is missing or not owned by the authenticated account. */
export class SubmissionNotFoundError extends Error {
  constructor() {
    super('Submission not found.');
    this.name = 'SubmissionNotFoundError';
  }
}

/** Raised when the Idempotency-Key header violates length or character bounds. */
export class InvalidIdempotencyKeyError extends Error {
  constructor(message = 'Idempotency-Key header is invalid.') {
    super(message);
    this.name = 'InvalidIdempotencyKeyError';
  }
}

/** Raised when an idempotency key is reused with a different submission payload. */
export class SubmissionIdempotencyConflictError extends Error {
  constructor() {
    super(
      'Idempotency-Key was already used with a different submission payload.',
    );
    this.name = 'SubmissionIdempotencyConflictError';
  }
}

/** Raised when an execution result or lifecycle transition is stale or disallowed. */
export class StaleSubmissionTransitionError extends Error {
  constructor(
    readonly currentStatus: SubmissionStatus,
    readonly targetStatus: SubmissionStatus | ExecutionTerminalStatusV1,
  ) {
    super(
      `Cannot transition submission from ${currentStatus} to ${targetStatus}.`,
    );
    this.name = 'StaleSubmissionTransitionError';
  }
}

/** Raised when a submissions list pagination cursor is malformed. */
export class InvalidSubmissionCursorError extends Error {
  constructor(message = 'The pagination cursor is malformed.') {
    super(message);
    this.name = 'InvalidSubmissionCursorError';
  }
}

/** Raised when an execution result references an execution ID not matching the submission job. */
export class ExecutionJobMismatchError extends Error {
  constructor() {
    super('Execution job does not match the result execution_id.');
    this.name = 'ExecutionJobMismatchError';
  }
}
