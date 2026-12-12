import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthenticatedPrincipal } from '../../../identity/authentication/types/authenticated-principal';
import {
  EXECUTION_CONTRACT_SCHEMA_VERSION,
  EXECUTION_KAFKA_TOPICS,
  EXECUTION_PRODUCERS,
  validateExecutionRequestedEvent,
  type ExecutionGraderSpecV1,
  type ExecutionLimitsV1,
  type ExecutionSourceFileV1,
} from '../../contracts/execution-contract-v1';
import { SubmissionsRepository } from '../repositories/submissions.repository';
import {
  InvalidIdempotencyKeyError,
  SubmissionNotFoundError,
  type CreateSubmissionInput,
  type CreateSubmissionMetadata,
  type CreateSubmissionResult,
  type ListSubmissionsQuery,
  type ListSubmissionsResult,
  type SubmissionRecord,
} from '../types/submissions.types';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const CORRELATION_ID_PATTERN = /^[^\u0000-\u0020\u007f]{1,128}$/;
const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/** Owns learner submission creation, transactional outbox staging, and owner-scoped reads. */
@Injectable()
export class SubmissionsService {
  private readonly logger = new Logger(SubmissionsService.name);

  constructor(
    @Inject(SubmissionsRepository)
    private readonly repository: SubmissionsRepository,
  ) {}

  async createSubmission(
    input: CreateSubmissionInput,
    principal: AuthenticatedPrincipal,
    metadata: CreateSubmissionMetadata = {},
  ): Promise<CreateSubmissionResult> {
    const idempotencyKey = normalizeIdempotencyKey(metadata.idempotencyKey);
    const submissionId = randomUUID();
    const executionId = randomUUID();
    const correlationId = normalizeCorrelationId(metadata.correlationId);
    const traceparent = normalizeTraceparent(metadata.traceparent);

    const sourceFiles: ExecutionSourceFileV1[] = input.sourceFiles.map(
      (file) => ({
        path: file.path,
        content: file.content,
      }),
    );
    const graderSpec: ExecutionGraderSpecV1 = {
      mode: input.graderSpec.mode,
      entry_package: input.graderSpec.entryPackage,
      test_files: input.graderSpec.testFiles.map((file) => ({
        path: file.path,
        content: file.content,
      })),
    };
    const limits: ExecutionLimitsV1 = {
      timeout_ms: input.limits.timeoutMs,
      memory_mb: input.limits.memoryMb,
      cpu_millicores: input.limits.cpuMillicores,
      pids_limit: input.limits.pidsLimit,
      max_output_bytes: input.limits.maxOutputBytes,
    };

    const outboxEvent = validateExecutionRequestedEvent({
      event_id: randomUUID(),
      event_type: EXECUTION_KAFKA_TOPICS.requested,
      schema_version: EXECUTION_CONTRACT_SCHEMA_VERSION,
      occurred_at: new Date().toISOString(),
      correlation_id: correlationId,
      ...(traceparent === undefined ? {} : { traceparent }),
      producer: EXECUTION_PRODUCERS.api,
      data: {
        submission_id: submissionId,
        execution_id: executionId,
        exercise_id: input.exerciseId,
        exercise_version: input.exerciseVersion,
        runtime: input.runtime,
        source_files: sourceFiles,
        grader_spec: graderSpec,
        limits,
      },
    });

    const result = await this.repository.createSubmissionWithOutbox({
      submissionId,
      accountId: principal.accountId,
      executionId,
      idempotencyKey,
      exerciseId: input.exerciseId,
      exerciseVersion: input.exerciseVersion,
      runtime: input.runtime,
      sourceFiles,
      graderSpec,
      limits,
      outboxEvent,
    });

    this.logger.log(
      JSON.stringify({
        event: result.created ? 'submission_created' : 'submission_replayed',
        submissionId: result.submission.id,
        executionId: result.submission.executionId,
        correlationId,
        exerciseId: result.submission.exerciseId,
        exerciseVersion: result.submission.exerciseVersion,
      }),
    );

    return result;
  }

  async listSubmissions(
    query: ListSubmissionsQuery,
    principal: AuthenticatedPrincipal,
  ): Promise<ListSubmissionsResult> {
    const items = await this.repository.listByAccount(
      principal.accountId,
      query,
    );
    return {
      items,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async getSubmission(
    submissionId: string,
    principal: AuthenticatedPrincipal,
  ): Promise<SubmissionRecord> {
    const submission = await this.repository.findOwnedById(
      submissionId,
      principal.accountId,
    );
    if (!submission) {
      throw new SubmissionNotFoundError();
    }
    return submission;
  }
}

function normalizeIdempotencyKey(value?: string | null): string | null {
  if (value === undefined || value === null) return null;
  if (
    value.length === 0 ||
    value.length > MAX_IDEMPOTENCY_KEY_LENGTH ||
    value.trim().length === 0 ||
    CONTROL_CHAR_PATTERN.test(value)
  ) {
    throw new InvalidIdempotencyKeyError();
  }
  return value;
}

function normalizeCorrelationId(value?: string): string {
  if (value && CORRELATION_ID_PATTERN.test(value)) {
    return value;
  }
  return randomUUID();
}

function normalizeTraceparent(value?: string): string | undefined {
  if (!value) return undefined;
  const match = TRACEPARENT_PATTERN.exec(value);
  if (
    !match ||
    match[1] === '00000000000000000000000000000000' ||
    match[2] === '0000000000000000'
  ) {
    return undefined;
  }
  return value;
}
