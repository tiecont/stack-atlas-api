import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EXECUTION_CONTRACT_LIMITS_V1,
  EXECUTION_RUNTIME_GRADER_MODES,
  EXECUTION_RUNTIMES,
  EXECUTION_TERMINAL_STATUSES,
  ExecutionContractValidationError,
  isForbiddenLearnerTestFilename,
  readExecutionKafkaHeader,
  type ExecutionRequestedEventV1,
  type ExecutionResultEventV1,
  validateExecutionDlqEvent,
  validateExecutionEvent,
  validateExecutionRequestedEvent,
  validateExecutionResultEvent,
} from '../../../src/modules/execution/contracts/execution-contract-v1';

const dlqFixture = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'test/fixtures/execution/execution-dlq-v1.json'),
    'utf8',
  ),
) as unknown;

const requestedFixture = JSON.parse(
  readFileSync(
    resolve(
      process.cwd(),
      'test/fixtures/execution/execution-requested-v1.json',
    ),
    'utf8',
  ),
) as unknown;

const resultFixture = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'test/fixtures/execution/execution-result-v1.json'),
    'utf8',
  ),
) as unknown;

function cloneRequested(): Record<string, unknown> & ExecutionRequestedEventV1 {
  return structuredClone(requestedFixture) as Record<string, unknown> &
    ExecutionRequestedEventV1;
}

function cloneResult(): Record<string, unknown> & ExecutionResultEventV1 {
  return structuredClone(resultFixture) as Record<string, unknown> &
    ExecutionResultEventV1;
}

describe('Execution Event Contract V1', () => {
  it('accepts canonical execution.requested.v1 and execution.result.v1 fixtures', () => {
    const requested = validateExecutionRequestedEvent(requestedFixture);
    const result = validateExecutionResultEvent(resultFixture);

    expect(requested).toEqual(requestedFixture);
    expect(result).toEqual(resultFixture);
    expect(validateExecutionEvent(requestedFixture)).toEqual(requestedFixture);
    expect(validateExecutionEvent(resultFixture)).toEqual(resultFixture);
  });

  it('allows omitting optional causation_id and traceparent envelope fields', () => {
    const requested = cloneRequested();
    delete requested.causation_id;
    delete requested.traceparent;

    const result = cloneResult();
    delete result.causation_id;
    delete result.traceparent;

    expect(validateExecutionRequestedEvent(requested)).toEqual(requested);
    expect(validateExecutionResultEvent(result)).toEqual(result);
  });

  it('rejects unknown fields at every envelope and payload level', () => {
    const extraEnvelope = cloneRequested();
    extraEnvelope['unexpected'] = true;
    expect(() => validateExecutionEvent(extraEnvelope)).toThrow(
      'event.unexpected is not supported.',
    );

    const extraRequestedData = cloneRequested();
    (extraRequestedData.data as unknown as Record<string, unknown>)[
      'user_secret'
    ] = 'nope';
    expect(() => validateExecutionRequestedEvent(extraRequestedData)).toThrow(
      'event.data.user_secret is not supported.',
    );

    const extraSourceFile = cloneRequested();
    (
      extraSourceFile.data.source_files[0] as unknown as Record<string, unknown>
    )['mode'] = '0644';
    expect(() => validateExecutionRequestedEvent(extraSourceFile)).toThrow(
      'event.data.source_files[0].mode is not supported.',
    );

    const extraGraderSpec = cloneRequested();
    (extraGraderSpec.data.grader_spec as unknown as Record<string, unknown>)[
      'flags'
    ] = ['-v'];
    expect(() => validateExecutionRequestedEvent(extraGraderSpec)).toThrow(
      'event.data.grader_spec.flags is not supported.',
    );

    const extraTestFile = cloneRequested();
    (
      extraTestFile.data.grader_spec.test_files[0] as unknown as Record<
        string,
        unknown
      >
    )['hidden'] = true;
    expect(() => validateExecutionRequestedEvent(extraTestFile)).toThrow(
      'event.data.grader_spec.test_files[0].hidden is not supported.',
    );

    const extraLimits = cloneRequested();
    (extraLimits.data.limits as unknown as Record<string, unknown>)['network'] =
      true;
    expect(() => validateExecutionRequestedEvent(extraLimits)).toThrow(
      'event.data.limits.network is not supported.',
    );

    const extraResultData = cloneResult();
    (extraResultData.data as unknown as Record<string, unknown>)[
      'progress_updated'
    ] = true;
    expect(() => validateExecutionResultEvent(extraResultData)).toThrow(
      'event.data.progress_updated is not supported.',
    );

    const extraSummary = cloneResult();
    (extraSummary.data.test_summary as unknown as Record<string, unknown>)[
      'skipped'
    ] = 0;
    expect(() => validateExecutionResultEvent(extraSummary)).toThrow(
      'event.data.test_summary.skipped is not supported.',
    );
  });

  it('rejects missing required fields and null optional envelope fields', () => {
    const missingData = cloneRequested();
    delete (missingData as Record<string, unknown>)['data'];
    expect(() => validateExecutionEvent(missingData)).toThrow(
      'event.data is required.',
    );

    const nullCausation = cloneRequested();
    (nullCausation as unknown as Record<string, unknown>)['causation_id'] =
      null;
    expect(() => validateExecutionEvent(nullCausation)).toThrow(
      ExecutionContractValidationError,
    );

    const nullTraceparent = cloneResult();
    (nullTraceparent as unknown as Record<string, unknown>)['traceparent'] =
      null;
    expect(() => validateExecutionEvent(nullTraceparent)).toThrow(
      ExecutionContractValidationError,
    );
  });

  it('rejects unsupported schema_version, event_type, producer mismatches, and malformed metadata', () => {
    for (const badVersion of [0, 2, '1', null]) {
      const event = cloneRequested();
      (event as unknown as Record<string, unknown>)['schema_version'] =
        badVersion;
      expect(() => validateExecutionEvent(event)).toThrow(
        'event.schema_version must be 1.',
      );
    }

    const unknownType = cloneRequested();
    (unknownType as unknown as Record<string, unknown>)['event_type'] =
      'execution.cancelled.v1';
    expect(() => validateExecutionEvent(unknownType)).toThrow(
      'event.event_type is not supported.',
    );

    const wrongRequestedType = cloneResult();
    expect(() => validateExecutionRequestedEvent(wrongRequestedType)).toThrow(
      'event.event_type must be execution.requested.v1.',
    );

    const wrongResultType = cloneRequested();
    expect(() => validateExecutionResultEvent(wrongResultType)).toThrow(
      'event.event_type must be execution.result.v1.',
    );

    const wrongRequestedProducer = cloneRequested();
    (wrongRequestedProducer as unknown as Record<string, unknown>)['producer'] =
      'stack-atlas-engine';
    expect(() =>
      validateExecutionRequestedEvent(wrongRequestedProducer),
    ).toThrow(
      'event.producer must be stack-atlas-api for execution.requested.v1.',
    );

    const wrongResultProducer = cloneResult();
    (wrongResultProducer as unknown as Record<string, unknown>)['producer'] =
      'stack-atlas-api';
    expect(() => validateExecutionResultEvent(wrongResultProducer)).toThrow(
      'event.producer must be stack-atlas-engine for execution.result.v1.',
    );

    const nonUtcOccurredAt = cloneRequested();
    nonUtcOccurredAt.occurred_at = '2026-12-12T14:00:00+07:00';
    expect(() => validateExecutionEvent(nonUtcOccurredAt)).toThrow(
      'event.occurred_at must be an ISO-8601 UTC timestamp.',
    );

    const invalidCalendarDate = cloneRequested();
    invalidCalendarDate.occurred_at = '2026-02-30T00:00:00Z';
    expect(() => validateExecutionEvent(invalidCalendarDate)).toThrow(
      'event.occurred_at must be a valid ISO-8601 UTC calendar timestamp.',
    );

    const badTraceparent = cloneRequested();
    badTraceparent.traceparent =
      '00-00000000000000000000000000000000-00f067aa0ba902b7-01';
    expect(() => validateExecutionEvent(badTraceparent)).toThrow(
      'event.traceparent must be a valid W3C traceparent header.',
    );

    const blankCorrelation = cloneRequested();
    blankCorrelation.correlation_id = '   ';
    expect(() => validateExecutionEvent(blankCorrelation)).toThrow(
      ExecutionContractValidationError,
    );
  });

  it('rejects invalid UUIDs in envelope and data fields', () => {
    const badEventId = cloneRequested();
    badEventId.event_id = 'not-a-uuid';
    expect(() => validateExecutionEvent(badEventId)).toThrow(
      'event.event_id must be a valid UUID.',
    );

    const badRequestedSubmission = cloneRequested();
    badRequestedSubmission.data.submission_id =
      '00000000-0000-0000-0000-000000000000';
    expect(() =>
      validateExecutionRequestedEvent(badRequestedSubmission),
    ).toThrow('event.data.submission_id must be a valid UUID.');

    const badRequestedExecution = cloneRequested();
    badRequestedExecution.data.execution_id = '1234';
    expect(() =>
      validateExecutionRequestedEvent(badRequestedExecution),
    ).toThrow('event.data.execution_id must be a valid UUID.');

    const badResultSubmission = cloneResult();
    badResultSubmission.data.submission_id = 'invalid';
    expect(() => validateExecutionResultEvent(badResultSubmission)).toThrow(
      'event.data.submission_id must be a valid UUID.',
    );

    const badResultExecution = cloneResult();
    badResultExecution.data.execution_id = 'invalid';
    expect(() => validateExecutionResultEvent(badResultExecution)).toThrow(
      'event.data.execution_id must be a valid UUID.',
    );
  });

  it('rejects path traversal, unsafe paths, duplicate paths, and path collisions in source_files and test_files', () => {
    const unsafePaths = [
      '',
      '/abs/solution.go',
      '../escape.go',
      'pkg/../escape.go',
      '..',
      '.',
      './solution.go',
      'pkg/',
      'pkg//solution.go',
      'pkg\\solution.go',
      'C:solution.go',
      'solution.go\u0000.txt',
      `${'a'.repeat(253)}.go`,
    ];

    for (const badPath of unsafePaths) {
      const badSource = cloneRequested();
      badSource.data.source_files[0]!.path = badPath;
      expect(() => validateExecutionRequestedEvent(badSource)).toThrow(
        ExecutionContractValidationError,
      );

      const badTest = cloneRequested();
      badTest.data.grader_spec.test_files[0]!.path = badPath;
      expect(() => validateExecutionRequestedEvent(badTest)).toThrow(
        ExecutionContractValidationError,
      );
    }

    const duplicateSource = cloneRequested();
    duplicateSource.data.source_files = [
      { path: 'solution.go', content: 'package exercise\n' },
      { path: 'solution.go', content: 'package exercise\n' },
    ];
    expect(() => validateExecutionRequestedEvent(duplicateSource)).toThrow(
      'event.data.source_files[1].path must be unique within event.data.source_files.',
    );

    const duplicateTests = cloneRequested();
    duplicateTests.data.grader_spec.test_files = [
      { path: 'solution_test.go', content: 'package exercise\n' },
      { path: 'solution_test.go', content: 'package exercise\n' },
    ];
    expect(() => validateExecutionRequestedEvent(duplicateTests)).toThrow(
      'event.data.grader_spec.test_files[1].path must be unique within event.data.grader_spec.test_files.',
    );

    const collision = cloneRequested();
    collision.data.grader_spec.test_files[0]!.path = 'solution.go';
    expect(() => validateExecutionRequestedEvent(collision)).toThrow(
      'event.data.grader_spec.test_files[0].path must not collide with source_files.',
    );
  });

  it('enforces file counts, UTF-8 byte limits, runtime, and grader_spec rules', () => {
    const emptyFiles = cloneRequested();
    emptyFiles.data.source_files = [];
    expect(() => validateExecutionRequestedEvent(emptyFiles)).toThrow(
      ExecutionContractValidationError,
    );

    const tooManyFiles = cloneRequested();
    tooManyFiles.data.source_files = Array.from(
      { length: EXECUTION_CONTRACT_LIMITS_V1.maxFilesPerBucket + 1 },
      (_, index) => ({
        path: `file_${index}.go`,
        content: 'package exercise\n',
      }),
    );
    expect(() => validateExecutionRequestedEvent(tooManyFiles)).toThrow(
      ExecutionContractValidationError,
    );

    const oversizedFileContent = cloneRequested();
    oversizedFileContent.data.source_files[0]!.content = '€'.repeat(87_382); // 262,146 bytes > 262,144
    expect(() => validateExecutionRequestedEvent(oversizedFileContent)).toThrow(
      'must not exceed 262144 UTF-8 bytes.',
    );

    const oversizedEvent = cloneRequested();
    oversizedEvent.data.source_files = Array.from({ length: 5 }, (_, idx) => ({
      path: `big_${idx}.go`,
      content: 'a'.repeat(250_000),
    }));
    expect(() => validateExecutionRequestedEvent(oversizedEvent)).toThrow(
      `event must not exceed ${EXECUTION_CONTRACT_LIMITS_V1.maxEventBytes} UTF-8 bytes.`,
    );

    const badRuntime = cloneRequested();
    (badRuntime.data as unknown as Record<string, unknown>)['runtime'] = 'ruby';
    expect(() => validateExecutionRequestedEvent(badRuntime)).toThrow(
      'event.data.runtime must be one of go, python, javascript, sql.',
    );

    const badGraderMode = cloneRequested();
    (badGraderMode.data.grader_spec as unknown as Record<string, unknown>)[
      'mode'
    ] = 'pytest';
    expect(() => validateExecutionRequestedEvent(badGraderMode)).toThrow(
      'event.data.grader_spec.mode must be one of go_test, python_unittest, node_test, sql_assert.',
    );

    const mismatchedPair = cloneRequested();
    mismatchedPair.data.runtime = 'python';
    mismatchedPair.data.grader_spec.mode = 'go_test';
    expect(() => validateExecutionRequestedEvent(mismatchedPair)).toThrow(
      'event.data.grader_spec.mode must be python_unittest for runtime python.',
    );

    for (const runtime of EXECUTION_RUNTIMES) {
      const validRuntimeEvent = cloneRequested();
      validRuntimeEvent.data.runtime = runtime;
      validRuntimeEvent.data.grader_spec.mode =
        EXECUTION_RUNTIME_GRADER_MODES[runtime];
      expect(
        validateExecutionRequestedEvent(validRuntimeEvent).data.runtime,
      ).toBe(runtime);
    }

    for (const badPkg of [
      '/abs/pkg',
      '../pkg',
      '-exec=sh',
      'pkg with space',
      'a//b',
    ]) {
      const badEntryPackage = cloneRequested();
      badEntryPackage.data.grader_spec.entry_package = badPkg;
      expect(() => validateExecutionRequestedEvent(badEntryPackage)).toThrow(
        ExecutionContractValidationError,
      );
    }
  });

  it('caps output budgets at 262144 bytes, validates execution.dlq.v1 fixture, checks forbidden test names, and reads underscore/hyphen headers', () => {
    expect(EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.max).toBe(262_144);
    expect(EXECUTION_CONTRACT_LIMITS_V1.maxOutputTextBytes).toBe(262_144);
    expect(validateExecutionDlqEvent(dlqFixture)).toEqual(dlqFixture);

    const invalidDlq = structuredClone(dlqFixture) as Record<string, unknown>;
    invalidDlq['event_type'] = 'execution.result.v1';
    expect(() => validateExecutionDlqEvent(invalidDlq)).toThrow(
      'event.event_type must be execution.dlq.v1.',
    );

    expect(isForbiddenLearnerTestFilename('solution_test.go')).toBe(true);
    expect(isForbiddenLearnerTestFilename('pkg/test_solution.py')).toBe(true);
    expect(isForbiddenLearnerTestFilename('solution.test.js')).toBe(true);
    expect(isForbiddenLearnerTestFilename('schema.sql')).toBe(true);
    expect(isForbiddenLearnerTestFilename('nested/seed.sql')).toBe(true);
    expect(isForbiddenLearnerTestFilename('assertions.json')).toBe(true);
    expect(isForbiddenLearnerTestFilename('solution.go')).toBe(false);
    expect(isForbiddenLearnerTestFilename('query.sql')).toBe(false);

    expect(
      readExecutionKafkaHeader(
        { event_id: 'e1', 'correlation-id': 'c1' },
        'event_id',
      ),
    ).toBe('e1');
    expect(
      readExecutionKafkaHeader(
        { event_id: 'e1', 'correlation-id': 'c1' },
        'correlation_id',
      ),
    ).toBe('c1');
  });

  it('enforces exact inclusive bounds on execution limits', () => {
    const minBoundary = cloneRequested();
    minBoundary.data.limits = {
      timeout_ms: EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.min,
      memory_mb: EXECUTION_CONTRACT_LIMITS_V1.memoryMb.min,
      cpu_millicores: EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.min,
      pids_limit: EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.min,
      max_output_bytes: EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.min,
    };
    expect(validateExecutionRequestedEvent(minBoundary)).toEqual(minBoundary);

    const maxBoundary = cloneRequested();
    maxBoundary.data.limits = {
      timeout_ms: EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.max,
      memory_mb: EXECUTION_CONTRACT_LIMITS_V1.memoryMb.max,
      cpu_millicores: EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.max,
      pids_limit: EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.max,
      max_output_bytes: EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.max,
    };
    expect(validateExecutionRequestedEvent(maxBoundary)).toEqual(maxBoundary);

    const outOfRangeCases: Array<
      [keyof typeof minBoundary.data.limits, number]
    > = [
      ['timeout_ms', EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.min - 1],
      ['timeout_ms', EXECUTION_CONTRACT_LIMITS_V1.timeoutMs.max + 1],
      ['memory_mb', EXECUTION_CONTRACT_LIMITS_V1.memoryMb.min - 1],
      ['memory_mb', EXECUTION_CONTRACT_LIMITS_V1.memoryMb.max + 1],
      ['cpu_millicores', EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.min - 1],
      ['cpu_millicores', EXECUTION_CONTRACT_LIMITS_V1.cpuMillicores.max + 1],
      ['pids_limit', EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.min - 1],
      ['pids_limit', EXECUTION_CONTRACT_LIMITS_V1.pidsLimit.max + 1],
      ['max_output_bytes', EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.min - 1],
      ['max_output_bytes', EXECUTION_CONTRACT_LIMITS_V1.maxOutputBytes.max + 1],
      ['timeout_ms', 1500.5],
    ];

    for (const [field, value] of outOfRangeCases) {
      const event = cloneRequested();
      event.data.limits[field] = value;
      expect(() => validateExecutionRequestedEvent(event)).toThrow(
        ExecutionContractValidationError,
      );
    }
  });

  it('accepts every documented terminal status and enforces result invariants', () => {
    for (const status of EXECUTION_TERMINAL_STATUSES) {
      const event = cloneResult();
      event.data.status = status;
      if (status !== 'PASSED') {
        event.data.exit_code = status === 'SYSTEM_ERROR' ? -1 : 1;
      }
      expect(validateExecutionResultEvent(event).data.status).toBe(status);
    }

    const nonTerminalStatus = cloneResult();
    (nonTerminalStatus.data as unknown as Record<string, unknown>)['status'] =
      'RUNNING';
    expect(() => validateExecutionResultEvent(nonTerminalStatus)).toThrow(
      ExecutionContractValidationError,
    );

    const floatExitCode = cloneResult();
    floatExitCode.data.exit_code = 1.5;
    expect(() => validateExecutionResultEvent(floatExitCode)).toThrow(
      'event.data.exit_code must be a safe integer.',
    );

    const negativeDuration = cloneResult();
    negativeDuration.data.duration_ms = -1;
    expect(() => validateExecutionResultEvent(negativeDuration)).toThrow(
      'event.data.duration_ms must be a non-negative integer.',
    );

    const inconsistentSummary = cloneResult();
    inconsistentSummary.data.test_summary = { total: 2, passed: 2, failed: 1 };
    expect(() => validateExecutionResultEvent(inconsistentSummary)).toThrow(
      'event.data.test_summary passed + failed must not exceed total.',
    );

    const skippedSummary = cloneResult();
    skippedSummary.data.test_summary = { total: 3, passed: 1, failed: 1 };
    expect(
      validateExecutionResultEvent(skippedSummary).data.test_summary,
    ).toEqual({ total: 3, passed: 1, failed: 1 });
  });

  it('supports optional execution_mode=scratchpad and stdin <= 16384 bytes while preserving graded defaults', () => {
    const scratch = cloneRequested();
    scratch.data.execution_mode = 'scratchpad';
    scratch.data.stdin = 'sample-input\n';
    scratch.data.grader_spec.test_files = [];

    const validated = validateExecutionRequestedEvent(scratch);
    expect(validated.data.execution_mode).toBe('scratchpad');
    expect(validated.data.stdin).toBe('sample-input\n');
    expect(validated.data.grader_spec.test_files).toEqual([]);

    // stdin is forbidden in graded mode
    const gradedWithStdin = cloneRequested();
    gradedWithStdin.data.execution_mode = 'graded';
    gradedWithStdin.data.stdin = 'forbidden';
    expect(() => validateExecutionRequestedEvent(gradedWithStdin)).toThrow(
      'event.data.stdin is only permitted when execution_mode is scratchpad.',
    );

    // stdin > 16384 UTF-8 bytes is rejected
    const oversizedStdin = cloneRequested();
    oversizedStdin.data.execution_mode = 'scratchpad';
    oversizedStdin.data.stdin = 'x'.repeat(16_385);
    expect(() => validateExecutionRequestedEvent(oversizedStdin)).toThrow(
      'event.data.stdin must not exceed 16384 UTF-8 bytes.',
    );

    // Empty test_files still rejected in graded mode
    const gradedEmptyTests = cloneRequested();
    gradedEmptyTests.data.grader_spec.test_files = [];
    expect(() => validateExecutionRequestedEvent(gradedEmptyTests)).toThrow(
      ExecutionContractValidationError,
    );
  });
});
