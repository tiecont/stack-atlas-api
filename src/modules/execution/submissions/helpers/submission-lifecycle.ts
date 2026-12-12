import {
  EXECUTION_TERMINAL_STATUSES,
  type ExecutionTerminalStatusV1,
} from '../../contracts/execution-contract-v1';
import {
  SUBMISSION_STATUS,
  StaleSubmissionTransitionError,
  type SubmissionStatus,
} from '../types/submissions.types';

const TERMINAL_STATUS_SET = new Set<string>(EXECUTION_TERMINAL_STATUSES);

const ALLOWED_LIFECYCLE_TRANSITIONS: Readonly<
  Record<SubmissionStatus, readonly SubmissionStatus[]>
> = Object.freeze({
  [SUBMISSION_STATUS.DRAFT]: [SUBMISSION_STATUS.QUEUED],
  [SUBMISSION_STATUS.QUEUED]: [
    SUBMISSION_STATUS.RUNNING,
    ...EXECUTION_TERMINAL_STATUSES,
  ],
  [SUBMISSION_STATUS.RUNNING]: [...EXECUTION_TERMINAL_STATUSES],
  [SUBMISSION_STATUS.PASSED]: [],
  [SUBMISSION_STATUS.FAILED]: [],
  [SUBMISSION_STATUS.COMPILE_ERROR]: [],
  [SUBMISSION_STATUS.RUNTIME_ERROR]: [],
  [SUBMISSION_STATUS.TIMEOUT]: [],
  [SUBMISSION_STATUS.SYSTEM_ERROR]: [],
});

/** Return true if `status` is a terminal execution status. */
export function isTerminalSubmissionStatus(
  status: SubmissionStatus,
): status is ExecutionTerminalStatusV1 {
  return TERMINAL_STATUS_SET.has(status);
}

/** Return true if a submission in `from` can transition to `to`. */
export function canTransitionSubmissionStatus(
  from: SubmissionStatus,
  to: SubmissionStatus,
): boolean {
  return ALLOWED_LIFECYCLE_TRANSITIONS[from].includes(to);
}

/** Return true if an execution result event can be applied from `currentStatus`. */
export function canApplyResultFromStatus(
  currentStatus: SubmissionStatus,
): boolean {
  return (
    currentStatus === SUBMISSION_STATUS.QUEUED ||
    currentStatus === SUBMISSION_STATUS.RUNNING
  );
}

/** Assert that applying a terminal execution result from `currentStatus` is valid. */
export function assertCanApplyResult(
  currentStatus: SubmissionStatus,
  targetStatus: ExecutionTerminalStatusV1,
): void {
  if (
    !canApplyResultFromStatus(currentStatus) ||
    !canTransitionSubmissionStatus(currentStatus, targetStatus)
  ) {
    throw new StaleSubmissionTransitionError(currentStatus, targetStatus);
  }
}
