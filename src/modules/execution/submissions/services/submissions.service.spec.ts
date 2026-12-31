import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { BillingService } from '../../../billing/services/billing.service';
import type { AuthenticatedPrincipal } from '../../../identity/authentication/types/authenticated-principal';
import {
  ExecutionContractValidationError,
  type ExecutionRequestedEventV1,
} from '../../contracts/execution-contract-v1';
import { ExercisesRepository } from '../../exercises/repositories/exercises.repository';
import { ExercisesService } from '../../exercises/services/exercises.service';
import type { SubmissionsRepository } from '../repositories/submissions.repository';
import {
  InvalidIdempotencyKeyError,
  SUBMISSION_STATUS,
  SubmissionIdempotencyConflictError,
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
    findOwnedByIdempotencyKey: vi.fn().mockResolvedValue(null),
    applyExecutionResult: vi.fn(),
    processOutboxBatch: vi.fn(),
  } satisfies Pick<
    SubmissionsRepository,
    | 'createSubmissionWithOutbox'
    | 'listByAccount'
    | 'findOwnedById'
    | 'findOwnedByIdempotencyKey'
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

  it('enforces server-authoritative graderSpec + hidden tests and rejects learner test filenames', async () => {
    const repository = makeRepository();
    const record = makeSubmissionRecord({ exerciseId: 'go-basics-sum' });
    repository.createSubmissionWithOutbox.mockResolvedValue({
      submission: record,
      created: true,
    });
    const exercises = new ExercisesService(new ExercisesRepository());
    const service = new SubmissionsService(
      repository as unknown as SubmissionsRepository,
      exercises,
    );

    // Client omits graderSpec & limits — server populates authoritative visible + hidden tests
    await service.createSubmission(
      {
        exerciseId: 'go-basics-sum',
        exerciseVersion: '1.0.0',
        runtime: 'go',
        sourceFiles: [
          {
            path: 'solution.go',
            content: 'package practice\nfunc Sum(v []int) int { return 0 }',
          },
        ],
      },
      principal,
    );
    const call = repository.createSubmissionWithOutbox.mock.calls[0]?.[0];
    expect(call?.graderSpec.mode).toBe('go_test');
    expect(call?.graderSpec.test_files.length).toBeGreaterThanOrEqual(2);
    expect(
      call?.graderSpec.test_files.some((f: { path: string }) =>
        f.path.includes('hidden'),
      ),
    ).toBe(true);

    // Client attempts to inject a learner test file -> rejected with 400 validation error
    await expect(
      service.createSubmission(
        {
          exerciseId: 'go-basics-sum',
          exerciseVersion: '1.0.0',
          runtime: 'go',
          sourceFiles: [
            { path: 'solution_test.go', content: 'package practice' },
          ],
        },
        principal,
      ),
    ).rejects.toBeInstanceOf(ExecutionContractValidationError);
  });

  it('skips billing credit reservation on idempotent replay and releases reservation on concurrent replay race', async () => {
    const repository = makeRepository();
    const existing = makeSubmissionRecord({ idempotencyKey: 'idem-zero-burn' });
    const billing = {
      checkAndReserveExecutionCredit: vi.fn().mockResolvedValue(undefined),
      releaseReservedExecutionCredit: vi.fn().mockResolvedValue(undefined),
    } as unknown as BillingService;

    const service = new SubmissionsService(
      repository as unknown as SubmissionsRepository,
      undefined,
      undefined,
      billing,
    );

    // 1. Sequential idempotent replay: pre-lookup hits -> 0 credits reserved
    repository.findOwnedByIdempotencyKey.mockResolvedValueOnce(existing);
    const replayed = await service.createSubmission(makeInput(), principal, {
      idempotencyKey: 'idem-zero-burn',
    });
    expect(replayed).toEqual({ submission: existing, created: false });
    expect(billing.checkAndReserveExecutionCredit).not.toHaveBeenCalled();
    expect(repository.createSubmissionWithOutbox).not.toHaveBeenCalled();

    // 2. Conflicting payload on same Idempotency-Key -> 409 without reserving credits
    repository.findOwnedByIdempotencyKey.mockResolvedValueOnce(existing);
    const conflicting = makeInput();
    conflicting.sourceFiles[0]!.content = '// mutated payload';
    await expect(
      service.createSubmission(conflicting, principal, {
        idempotencyKey: 'idem-zero-burn',
      }),
    ).rejects.toBeInstanceOf(SubmissionIdempotencyConflictError);
    expect(billing.checkAndReserveExecutionCredit).not.toHaveBeenCalled();

    // 3. Concurrent race where pre-lookup misses but DB returns created=false -> refunds reservation
    repository.findOwnedByIdempotencyKey.mockResolvedValueOnce(null);
    repository.createSubmissionWithOutbox.mockResolvedValueOnce({
      submission: existing,
      created: false,
    });
    const raceResult = await service.createSubmission(makeInput(), principal, {
      idempotencyKey: 'idem-race',
    });
    expect(raceResult.created).toBe(false);
    expect(billing.checkAndReserveExecutionCredit).toHaveBeenCalledTimes(1);
    expect(billing.releaseReservedExecutionCredit).toHaveBeenCalledTimes(1);
  });

  it('executes single-TX credit reservation via onCreatedInTransaction and supports scratchpad runs with SQL schema injection', async () => {
    const repository = makeRepository();
    const record = makeSubmissionRecord({ executionMode: 'graded' });
    const fakeClient = {} as never;
    const reserveInTx = vi.fn().mockResolvedValue(undefined);
    const billing = {
      resolvePrimaryOrgIdForAccount: vi.fn().mockResolvedValue('org-1'),
      reserveExecutionCreditInTransaction: reserveInTx,
    } as unknown as BillingService;

    repository.createSubmissionWithOutbox.mockImplementationOnce(
      async (params: {
        onCreatedInTransaction?: (c: never) => Promise<void>;
      }) => {
        await params.onCreatedInTransaction?.(fakeClient);
        return { submission: record, created: true };
      },
    );

    const exercises = new ExercisesService(new ExercisesRepository());
    const service = new SubmissionsService(
      repository as unknown as SubmissionsRepository,
      exercises,
      undefined,
      billing,
    );

    await service.createSubmission(makeInput(), principal);
    expect(reserveInTx).toHaveBeenCalledWith(
      fakeClient,
      expect.objectContaining({
        orgId: 'org-1',
        accountId: principal.accountId,
        runtime: 'go',
      }),
    );

    // Scratchpad SQL run injects ONLY visible schema.sql (never hidden assertions.json/seed.sql) and does not reserve graded credits
    const scratchRecord = makeSubmissionRecord({
      executionMode: 'scratchpad',
      runtime: 'sql',
      exerciseId: 'sql-cohort-retention',
    });
    repository.createSubmissionWithOutbox.mockResolvedValueOnce({
      submission: scratchRecord,
      created: true,
    });

    await service.createScratchpadRun(
      {
        runtime: 'sql',
        exerciseId: 'sql-cohort-retention',
        sourceFiles: [{ path: 'query.sql', content: 'SELECT 1;' }],
        stdin: 'hello',
      },
      principal,
    );
    const scratchCall =
      repository.createSubmissionWithOutbox.mock.calls[1]?.[0];
    expect(scratchCall?.executionMode).toBe('scratchpad');
    expect(scratchCall?.onCreatedInTransaction).toBeUndefined();
    expect(scratchCall?.outboxEvent.data.execution_mode).toBe('scratchpad');
    expect(scratchCall?.outboxEvent.data.stdin).toBe('hello');
    expect(
      scratchCall?.graderSpec.test_files.map((f: { path: string }) => f.path),
    ).toEqual(['schema.sql']);

    // Rejects forbidden learner test filenames and stdin > 16384 bytes
    await expect(
      service.createScratchpadRun(
        {
          runtime: 'sql',
          sourceFiles: [{ path: 'assertions.json', content: '{}' }],
        },
        principal,
      ),
    ).rejects.toBeInstanceOf(ExecutionContractValidationError);

    await expect(
      service.createScratchpadRun(
        {
          runtime: 'go',
          sourceFiles: [{ path: 'main.go', content: 'package main' }],
          stdin: 'a'.repeat(16_385),
        },
        principal,
      ),
    ).rejects.toBeInstanceOf(ExecutionContractValidationError);
  });

  it('rejects forbidden Go directives, go.mod replace, and JS package.json synchronously with 400 BEFORE debiting credits (R2-SYS-P1-1)', async () => {
    const repository = {
      createSubmissionWithOutbox: vi.fn(),
      findOwnedByIdempotencyKey: vi.fn(),
    } as unknown as SubmissionsRepository;
    const billing = {
      resolvePrimaryOrgIdForAccount: vi.fn().mockResolvedValue('org-1'),
      reserveExecutionCreditInTransaction: vi.fn(),
    } as unknown as BillingService;
    const exercises = new ExercisesService(new ExercisesRepository());
    const service = new SubmissionsService(
      repository,
      exercises,
      undefined,
      billing,
    );

    const rejectedCases: CreateSubmissionInput[] = [
      {
        exerciseId: 'go-basics-sum',
        exerciseVersion: 'v1',
        runtime: 'go',
        sourceFiles: [
          {
            path: 'solution.go',
            content:
              'package practice\n//go:linkname foo runtime.nanotime\nfunc Sum(v []int) int { return 0 }',
          },
        ],
      },
      {
        exerciseId: 'go-basics-sum',
        exerciseVersion: 'v1',
        runtime: 'go',
        sourceFiles: [
          {
            path: 'solution.go',
            content:
              'package practice\nimport _ "embed"\n//go:embed hidden_edge_test.go\nvar leaked string\nfunc Sum(v []int) int { return 0 }',
          },
        ],
      },
      {
        exerciseId: 'go-basics-sum',
        exerciseVersion: 'v1',
        runtime: 'go',
        sourceFiles: [
          {
            path: 'solution.go',
            content:
              'package practice\n//go:cgo_ldflag -lc\nfunc Sum(v []int) int { return 0 }',
          },
        ],
      },
      {
        exerciseId: 'go-basics-sum',
        exerciseVersion: 'v1',
        runtime: 'go',
        sourceFiles: [
          {
            path: 'go.mod',
            content:
              'module stackatlas.local/practice\ngo 1.24\nreplace foo => /etc\n',
          },
          {
            path: 'solution.go',
            content: 'package practice\nfunc Sum(v []int) int { return 0 }',
          },
        ],
      },
      {
        exerciseId: 'js-async-pool',
        exerciseVersion: 'v1',
        runtime: 'javascript',
        sourceFiles: [
          { path: 'package.json', content: '{"type":"commonjs"}' },
          {
            path: 'solution.mjs',
            content: 'export async function runPool() { return []; }',
          },
        ],
      },
    ];

    for (const payload of rejectedCases) {
      await expect(
        service.createSubmission(payload, principal),
      ).rejects.toBeInstanceOf(ExecutionContractValidationError);
    }

    // Also enforced on scratchpad playground runs
    await expect(
      service.createScratchpadRun(
        {
          runtime: 'go',
          sourceFiles: [
            {
              path: 'main.go',
              content: 'package main\n//go:linkname x y\nfunc main(){}',
            },
          ],
        },
        principal,
      ),
    ).rejects.toBeInstanceOf(ExecutionContractValidationError);

    expect(repository.createSubmissionWithOutbox).not.toHaveBeenCalled();
    expect(billing.reserveExecutionCreditInTransaction).not.toHaveBeenCalled();
  });
});
