import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ExecutionContractValidationError,
  type ExecutionResultEventV1,
} from '../../contracts/execution-contract-v1';
import type { SubmissionsRepository } from '../repositories/submissions.repository';
import {
  SUBMISSION_STATUS,
  StaleSubmissionTransitionError,
  type SubmissionRecord,
} from '../types/submissions.types';
import { SubmissionResultService } from './submission-result.service';

const resultFixture = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'test/fixtures/execution/execution-result-v1.json'),
    'utf8',
  ),
) as ExecutionResultEventV1;

function makeRepository() {
  return {
    applyExecutionResult: vi.fn(),
  } satisfies Pick<SubmissionsRepository, 'applyExecutionResult'>;
}

function makePassedSubmission(): SubmissionRecord {
  const now = new Date('2026-12-12T14:00:01.250Z');
  return {
    id: resultFixture.data.submission_id,
    accountId: '20000000-0000-4000-8000-000000000001',
    executionId: resultFixture.data.execution_id,
    idempotencyKey: null,
    exerciseId: 'go-two-sum',
    exerciseVersion: '1.0.0',
    runtime: 'go',
    sourceFiles: [{ path: 'solution.go', content: 'package exercise\n' }],
    graderSpec: {
      mode: 'go_test',
      entry_package: '.',
      test_files: [{ path: 'solution_test.go', content: 'package exercise\n' }],
    },
    limits: {
      timeout_ms: 5000,
      memory_mb: 256,
      cpu_millicores: 500,
      pids_limit: 32,
      max_output_bytes: 65536,
    },
    status: SUBMISSION_STATUS.PASSED,
    exitCode: 0,
    stdout: resultFixture.data.stdout,
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: 125,
    testSummary: resultFixture.data.test_summary,
    createdAt: now,
    updatedAt: now,
    completedAt: now,
  };
}

describe('SubmissionResultService', () => {
  it('validates execution.result.v1 before calling repository and returns applied outcome', async () => {
    const repository = makeRepository();
    const submission = makePassedSubmission();
    repository.applyExecutionResult.mockResolvedValue({
      applied: true,
      submission,
      eventId: resultFixture.event_id,
      executionId: resultFixture.data.execution_id,
    });

    const service = new SubmissionResultService(
      repository as unknown as SubmissionsRepository,
    );
    const outcome = await service.applyResultEvent(
      structuredClone(resultFixture),
    );

    expect(outcome).toEqual({
      applied: true,
      submission,
      eventId: resultFixture.event_id,
      executionId: resultFixture.data.execution_id,
    });
    expect(repository.applyExecutionResult).toHaveBeenCalledWith(resultFixture);
  });

  it('rejects invalid execution.result.v1 payloads before database mutation', async () => {
    const repository = makeRepository();
    const service = new SubmissionResultService(
      repository as unknown as SubmissionsRepository,
    );

    const invalid = structuredClone(resultFixture) as unknown as Record<
      string,
      unknown
    >;
    invalid['schema_version'] = 2;

    await expect(service.applyResultEvent(invalid)).rejects.toBeInstanceOf(
      ExecutionContractValidationError,
    );
    expect(repository.applyExecutionResult).not.toHaveBeenCalled();
  });

  it('returns deduplicated outcome and propagates stale terminal transition rejections', async () => {
    const repository = makeRepository();
    repository.applyExecutionResult
      .mockResolvedValueOnce({
        applied: false,
        reason: 'duplicate_event',
        eventId: resultFixture.event_id,
        submissionId: resultFixture.data.submission_id,
        executionId: resultFixture.data.execution_id,
      })
      .mockRejectedValueOnce(
        new StaleSubmissionTransitionError(
          SUBMISSION_STATUS.PASSED,
          SUBMISSION_STATUS.FAILED,
        ),
      );

    const service = new SubmissionResultService(
      repository as unknown as SubmissionsRepository,
    );

    const deduped = await service.applyResultEvent(
      structuredClone(resultFixture),
    );
    expect(deduped).toEqual({
      applied: false,
      reason: 'duplicate_event',
      eventId: resultFixture.event_id,
      submissionId: resultFixture.data.submission_id,
      executionId: resultFixture.data.execution_id,
    });

    await expect(
      service.applyResultEvent(structuredClone(resultFixture)),
    ).rejects.toBeInstanceOf(StaleSubmissionTransitionError);
  });

  it('publishes SSE updates for scratchpad runs while skipping PRACTICED learning evidence and graded billing debits', async () => {
    const repository = makeRepository();
    const scratchSubmission = {
      ...makePassedSubmission(),
      executionMode: 'scratchpad' as const,
    };
    repository.applyExecutionResult.mockResolvedValue({
      applied: true,
      submission: scratchSubmission,
      eventId: resultFixture.event_id,
      executionId: resultFixture.data.execution_id,
    });

    const events = { publishUpdate: vi.fn() };
    const learning = { recordPassedSubmissionEvidence: vi.fn() };
    const billing = { recordExecutionComputeUsage: vi.fn() };

    const service = new SubmissionResultService(
      repository as unknown as SubmissionsRepository,
      events as never,
      learning as never,
      billing as never,
    );

    const outcome = await service.applyResultEvent(
      structuredClone(resultFixture),
    );
    expect(outcome.applied).toBe(true);
    expect(events.publishUpdate).toHaveBeenCalledWith(
      scratchSubmission,
      resultFixture.event_id,
    );
    expect(learning.recordPassedSubmissionEvidence).not.toHaveBeenCalled();
    expect(billing.recordExecutionComputeUsage).not.toHaveBeenCalled();
  });
});
