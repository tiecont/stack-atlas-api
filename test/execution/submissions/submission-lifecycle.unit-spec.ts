import { describe, expect, it } from 'vitest';
import { EXECUTION_TERMINAL_STATUSES } from '../../../src/modules/execution/contracts/execution-contract-v1';
import {
  assertCanApplyResult,
  canApplyResultFromStatus,
  canTransitionSubmissionStatus,
  isTerminalSubmissionStatus,
} from '../../../src/modules/execution/submissions/helpers/submission-lifecycle';
import {
  SUBMISSION_STATUS,
  SUBMISSION_STATUSES,
  StaleSubmissionTransitionError,
} from '../../../src/modules/execution/submissions/types/submissions.types';

describe('submission lifecycle transitions (EXEC-002)', () => {
  it('classifies terminal and non-terminal statuses accurately', () => {
    for (const status of EXECUTION_TERMINAL_STATUSES) {
      expect(isTerminalSubmissionStatus(status)).toBe(true);
      expect(canApplyResultFromStatus(status)).toBe(false);
    }

    expect(isTerminalSubmissionStatus(SUBMISSION_STATUS.DRAFT)).toBe(false);
    expect(isTerminalSubmissionStatus(SUBMISSION_STATUS.QUEUED)).toBe(false);
    expect(isTerminalSubmissionStatus(SUBMISSION_STATUS.RUNNING)).toBe(false);

    expect(canApplyResultFromStatus(SUBMISSION_STATUS.DRAFT)).toBe(false);
    expect(canApplyResultFromStatus(SUBMISSION_STATUS.QUEUED)).toBe(true);
    expect(canApplyResultFromStatus(SUBMISSION_STATUS.RUNNING)).toBe(true);
  });

  it('allows valid forward transitions and rejects invalid or stale terminal transitions', () => {
    expect(
      canTransitionSubmissionStatus(
        SUBMISSION_STATUS.DRAFT,
        SUBMISSION_STATUS.QUEUED,
      ),
    ).toBe(true);
    expect(
      canTransitionSubmissionStatus(
        SUBMISSION_STATUS.QUEUED,
        SUBMISSION_STATUS.RUNNING,
      ),
    ).toBe(true);
    expect(
      canTransitionSubmissionStatus(
        SUBMISSION_STATUS.DRAFT,
        SUBMISSION_STATUS.PASSED,
      ),
    ).toBe(false);
    expect(
      canTransitionSubmissionStatus(
        SUBMISSION_STATUS.RUNNING,
        SUBMISSION_STATUS.QUEUED,
      ),
    ).toBe(false);

    for (const terminalStatus of EXECUTION_TERMINAL_STATUSES) {
      expect(() =>
        assertCanApplyResult(SUBMISSION_STATUS.QUEUED, terminalStatus),
      ).not.toThrow();
      expect(() =>
        assertCanApplyResult(SUBMISSION_STATUS.RUNNING, terminalStatus),
      ).not.toThrow();
      expect(() =>
        assertCanApplyResult(SUBMISSION_STATUS.DRAFT, terminalStatus),
      ).toThrow(StaleSubmissionTransitionError);

      for (const anyStatus of SUBMISSION_STATUSES) {
        expect(canTransitionSubmissionStatus(terminalStatus, anyStatus)).toBe(
          false,
        );
      }
      expect(() =>
        assertCanApplyResult(terminalStatus, SUBMISSION_STATUS.PASSED),
      ).toThrow(StaleSubmissionTransitionError);
    }
  });
});
