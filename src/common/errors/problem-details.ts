import { BadRequestException, HttpException } from '@nestjs/common';
import { STATUS_CODES } from 'node:http';

export interface ProblemValidationError {
  field?: string;
  message: string;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance: string;
  requestId?: string;
  code?: string;
  retryable?: boolean;
  errors?: ProblemValidationError[];
}

export class StructuredProblemException extends HttpException {
  readonly type: string;

  constructor(
    status: number,
    readonly code: string,
    detail: string,
    readonly retryable = false,
  ) {
    super(detail, status);
    this.type = `urn:stack-atlas:problem:${code}`;
  }
}

export function toProblemDetails(
  exception: unknown,
  instance: string,
  requestId?: string,
): ProblemDetails {
  const status =
    exception instanceof HttpException ? exception.getStatus() : 500;
  const problem: ProblemDetails = {
    type:
      exception instanceof StructuredProblemException
        ? exception.type
        : 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    instance,
  };
  if (exception instanceof StructuredProblemException) {
    problem.code = exception.code;
    problem.retryable = exception.retryable;
    problem.detail = exception.message;
  } else if (exception instanceof BadRequestException && status === 400) {
    const errors = extractValidationErrors(exception.getResponse());
    if (errors.length > 0) {
      problem.errors = errors;
      problem.detail = 'One or more request fields failed validation.';
    }
  }
  if (requestId) problem.requestId = requestId;

  return problem;
}

function extractValidationErrors(response: unknown): ProblemValidationError[] {
  if (typeof response !== 'object' || response === null) {
    return [];
  }
  const message = (response as { message?: unknown }).message;
  if (Array.isArray(message)) {
    return message
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => {
        const firstToken = entry.split(' ', 1)[0];
        const field =
          firstToken && /^[a-zA-Z_][a-zA-Z0-9_.\[\]]*$/.test(firstToken)
            ? firstToken
            : undefined;
        return field ? { field, message: entry } : { message: entry };
      });
  }
  return [];
}
