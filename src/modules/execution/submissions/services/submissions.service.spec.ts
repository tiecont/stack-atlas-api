import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedPrincipal } from '../../../identity/authentication/types/authenticated-principal';
import {
  ExecutionContractValidationError,
  type ExecutionRequestedEventV1,
} from '../../contracts/execution-contract-v1';
import type { SubmissionsRepository } from '../repositories/submissions.repository';
import {
  InvalidIdempotencyKeyError,
  SUBMISSION_STATUS,
  SubmissionNotFoundError,
  type CreateSubmissionInput,
  type SubmissionRecord,
} from '../types/submissions.types';
import { SubmissionsService } from './submissions.service';

const requestedFixture = JSON.parse(
  readFileSync(
    resolve(
      process.cwd(),
      'test/fixtures/execution/execution-requested-v1.json',
    ),
    'utf8',
  ),
) as ExecutionRequestedEventV1;

const principal: AuthenticatedPrincipal = {
  accountId: '20000000-0000-4000-8000-000000000001',
  sessionId: '30000000-0000-4000-8000-000000000001',
  email: 'learner@example.test',
};

function makeInput(): CreateSubmissionInput {
  return {
    exerciseId: requestedFixture.data.exercise_id,
    exerciseVersion: requestedFixture.data.exercise_version,
    runtime: requestedFixture.data.runtime,
    sourceFiles: requestedFixture.data.source_files.map((file) => ({
      ...file,
    })),
    graderSpec: {
      mode: requestedFixture.data.grader_spec.mode,
      entryPackage: requestedFixture.data.grader_spec.entry_package,
      testFiles: requestedFixture.data.grader_spec.test_files.map((file) => ({
        ...file,
      })),
    },
    limits: {
      timeoutMs: requestedFixture.data.limits.timeout_ms,
      memoryMb: requestedFixture.data.limits.memory_mb,
      cpuMillicores: requestedFixture.data.limits.cpu_millicores,
      pidsLimit: requestedFixture.data.limits.pids_limit,
      maxOutputBytes: requestedFixture.data.limits.max_output_bytes,
    },
  };
}

function makeRepository() {
  return {
    createSubmissionWithOutbox: vi.fn(),
    listByAccount: vi.fn(),
    findOwnedById: vi.fn(),
    applyExecutionResult: vi.fn(),
    processOutboxBatch: vi.fn(),
  } satisfies Pick<
    SubmissionsRepository,
    | 'createSubmissionWithOutbox'
    | 'listByAccount'
    | 'findOwnedById'
    | 'applyExecutionResult'
    | 'processOutboxBatch'
  >;
}

function makeSubmissionRecord(
  overrides: Partial<SubmissionRecord> = {},
): SubmissionRecord {
  const now = new Date('2026-12-12T14:00:00.000Z');
  return {
    id: '22222222-3333-4444-8555-666666666661',
    accountId: principal.accountId,
    executionId: '33333333-4444-4555-8666-777777777771',
    idempotencyKey: null,
    exerciseId: requestedFixture.data.exercise_id,
    exerciseVersion: requestedFixture.data.exercise_version,
    runtime: 'go',
    sourceFiles: requestedFixture.data.source_files,
    graderSpec: requestedFixture.data.grader_spec,
    limits: requestedFixture.data.limits,
    status: SUBMISSION_STATUS.QUEUED,
    exitCode: null,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: null,
    testSummary: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  };
}

describe('SubmissionsService', () => {
  it('validates execution.requested.v1 and creates submission, job, and outbox atomically for principal', async () => {
    const repository = makeRepository();
    const record = makeSubmissionRecord({ idempotencyKey: 'idem-1' });
    repository.createSubmissionWithOutbox.mockResolvedValue({
      submission: record,
      created: true,
    });

    const service = new SubmissionsService(
      repository as unknown as SubmissionsRepository,
    );
    const result = await service.createSubmission(makeInput(), principal, {
      idempotencyKey: 'idem-1',
      correlationId: requestedFixture.correlation_id,
      traceparent: requestedFixture.traceparent,
    });

    expect(result).toEqual({ submission: record, created: true });
    expect(repository.createSubmissionWithOutbox).toHaveBeenCalledTimes(1);
    const call = repository.createSubmissionWithOutbox.mock.calls[0]?.[0];
    expect(call).toMatchObject({
      accountId: principal.accountId,
      idempotencyKey: 'idem-1',
      exerciseId: 'go-two-sum',
      exerciseVersion: '1.0.0',
      runtime: 'go',
    });
    expect(call?.outboxEvent).toMatchObject({
      event_type: 'execution.requested.v1',
      schema_version: 1,
      producer: 'stack-atlas-api',
      correlation_id: requestedFixture.correlation_id,
      traceparent: requestedFixture.traceparent,
      data: {
        submission_id: call?.submissionId,
        execution_id: call?.executionId,
        exercise_id: 'go-two-sum',
        exercise_version: '1.0.0',
        runtime: 'go',
      },
    });
  });

  it('rejects invalid idempotency keys and path traversal payloads before calling the repository', async () => {
    const repository = makeRepository();
    const service = new SubmissionsService(
      repository as unknown as SubmissionsRepository,
    );

    await expect(
      service.createSubmission(makeInput(), principal, { idempotencyKey: '' }),
    ).rejects.toBeInstanceOf(InvalidIdempotencyKeyError);

    await expect(
      service.createSubmission(makeInput(), principal, {
        idempotencyKey: 'x'.repeat(129),
      }),
    ).rejects.toBeInstanceOf(InvalidIdempotencyKeyError);

    const badInput = makeInput();
    badInput.sourceFiles[0]!.path = '../escape.go';
    await expect(
      service.createSubmission(badInput, principal),
    ).rejects.toBeInstanceOf(ExecutionContractValidationError);

    expect(repository.createSubmissionWithOutbox).not.toHaveBeenCalled();
  });

  it('lists submissions strictly scoped to principal.accountId and throws SubmissionNotFoundError when unowned or missing', async () => {
    const repository = makeRepository();
    repository.listByAccount.mockResolvedValue([]);
    repository.findOwnedById.mockResolvedValue(null);

    const service = new SubmissionsService(
      repository as unknown as SubmissionsRepository,
    );

    const listResult = await service.listSubmissions(
      { limit: 20, offset: 0, status: SUBMISSION_STATUS.QUEUED },
      principal,
    );
    expect(listResult).toEqual({ items: [], limit: 20, offset: 0 });
    expect(repository.listByAccount).toHaveBeenCalledWith(principal.accountId, {
      limit: 20,
      offset: 0,
      status: SUBMISSION_STATUS.QUEUED,
    });

    await expect(
      service.getSubmission('22222222-3333-4444-8555-666666666661', principal),
    ).rejects.toBeInstanceOf(SubmissionNotFoundError);
    expect(repository.findOwnedById).toHaveBeenCalledWith(
      '22222222-3333-4444-8555-666666666661',
      principal.accountId,
    );
  });
});
