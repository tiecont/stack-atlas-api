import { StructuredProblemException } from '../../../../common/errors/problem-details';
import { ExecutionContractValidationError } from '../../contracts/execution-contract-v1';
import { ExerciseNotFoundError } from '../../exercises/types/exercises.types';
import {
  InvalidIdempotencyKeyError,
  InvalidSubmissionCursorError,
  StaleSubmissionTransitionError,
  SubmissionIdempotencyConflictError,
  SubmissionNotFoundError,
} from '../types/submissions.types';

/** Map submission domain/contract failures to RFC 9457 Problem Details exceptions. */
export async function withSubmissionsProblems<T>(
  operation: Promise<T>,
): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    const problem = toSubmissionProblem(error);
    if (problem) throw problem;
    throw error;
  }
}

function toSubmissionProblem(
  error: unknown,
): StructuredProblemException | null {
  if (error instanceof ExerciseNotFoundError) {
    return new StructuredProblemException(
      404,
      'exercise_not_found',
      error.message,
    );
  }
  if (error instanceof SubmissionNotFoundError) {
    return new StructuredProblemException(
      404,
      'submission_not_found',
      'The requested submission was not found.',
    );
  }
  if (error instanceof InvalidSubmissionCursorError) {
    return new StructuredProblemException(
      400,
      'invalid_pagination_cursor',
      error.message,
    );
  }
  if (error instanceof InvalidIdempotencyKeyError) {
    return new StructuredProblemException(
      400,
      'invalid_idempotency_key',
      'The Idempotency-Key header must be 1 to 128 visible characters.',
    );
  }
  if (error instanceof SubmissionIdempotencyConflictError) {
    return new StructuredProblemException(
      409,
      'idempotency_key_conflict',
      'The Idempotency-Key was already used for a different submission payload.',
    );
  }
  if (error instanceof StaleSubmissionTransitionError) {
    return new StructuredProblemException(
      409,
      'submission_state_conflict',
      'The submission cannot transition from its current state.',
    );
  }
  if (error instanceof ExecutionContractValidationError) {
    return new StructuredProblemException(
      400,
      'invalid_submission_request',
      error.message,
    );
  }
  return null;
}
