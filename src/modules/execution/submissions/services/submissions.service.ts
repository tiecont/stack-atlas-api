import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { BillingService } from '../../../billing/services/billing.service';
import type { AuthenticatedPrincipal } from '../../../identity/authentication/types/authenticated-principal';
import { PLATFORM_PERMISSION } from '../../../identity/platform-authorization/constants/platform-permissions';
import { PlatformAuthorizationService } from '../../../identity/platform-authorization/services/platform-authorization.service';
import {
  assertSafeLearnerSourceFiles,
  EXECUTION_CONTRACT_LIMITS_V1,
  EXECUTION_CONTRACT_SCHEMA_VERSION,
  EXECUTION_KAFKA_TOPICS,
  EXECUTION_PRODUCERS,
  EXECUTION_RUNTIME_GRADER_MODES,
  ExecutionContractValidationError,
  isForbiddenLearnerTestFilename,
  validateExecutionRequestedEvent,
  type ExecutionGraderSpecV1,
  type ExecutionLimitsV1,
  type ExecutionSourceFileV1,
} from '../../contracts/execution-contract-v1';
import { ExercisesService } from '../../exercises/services/exercises.service';
import { ExerciseNotFoundError } from '../../exercises/types/exercises.types';
import {
  SubmissionsRepository,
  decodeSubmissionCursor,
  encodeSubmissionCursor,
  isEquivalentSubmissionPayload,
} from '../repositories/submissions.repository';
import {
  InvalidIdempotencyKeyError,
  InvalidSubmissionCursorError,
  SubmissionIdempotencyConflictError,
  SubmissionNotFoundError,
  type CreateSubmissionInput,
  type CreateSubmissionMetadata,
  type CreateSubmissionResult,
  type ListSubmissionsQuery,
  type ListSubmissionsResult,
  type RunPlaygroundInput,
  type SubmissionRecord,
} from '../types/submissions.types';

const SCRATCHPAD_LIMITS: ExecutionLimitsV1 = Object.freeze({
  timeout_ms: 5_000,
  memory_mb: 128,
  cpu_millicores: 500,
  pids_limit: 32,
  max_output_bytes: 65_536,
});

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const CORRELATION_ID_PATTERN = /^[^\u0000-\u0020\u007f]{1,128}$/;
const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/** Owns learner submission creation, server-authoritative grader resolution, transactional outbox staging, and owner-scoped reads. */
@Injectable()
export class SubmissionsService {
  private readonly logger = new Logger(SubmissionsService.name);

  constructor(
    @Inject(SubmissionsRepository)
    private readonly repository: SubmissionsRepository,
    @Optional()
    @Inject(ExercisesService)
    private readonly exercises?: ExercisesService,
    @Optional()
    @Inject(PlatformAuthorizationService)
    private readonly authorization?: PlatformAuthorizationService,
    @Optional()
    @Inject(BillingService)
    private readonly billing?: BillingService,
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

    for (const file of sourceFiles) {
      if (isForbiddenLearnerTestFilename(file.path)) {
        throw new ExecutionContractValidationError(
          `sourceFiles path "${file.path}" is reserved for server-authoritative grader tests.`,
        );
      }
    }
    assertSafeLearnerSourceFiles(input.runtime, sourceFiles);

    const { graderSpec, limits } = await this.resolveGraderAndLimits(
      input,
      principal,
    );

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

    const resolvedOrgId =
      metadata.orgId !== undefined
        ? metadata.orgId
        : ((await this.billing?.resolvePrimaryOrgIdForAccount?.(
            principal.accountId,
          )) ?? null);

    const createParams = {
      submissionId,
      accountId: principal.accountId,
      orgId: resolvedOrgId,
      actorSessionId: metadata.actorSessionId ?? principal.sessionId ?? null,
      executionId,
      executionMode: 'graded' as const,
      idempotencyKey,
      exerciseId: input.exerciseId,
      exerciseVersion: input.exerciseVersion,
      runtime: input.runtime,
      sourceFiles,
      graderSpec,
      limits,
      outboxEvent,
    };

    if (idempotencyKey && this.repository.findOwnedByIdempotencyKey) {
      const existing = await this.repository.findOwnedByIdempotencyKey(
        principal.accountId,
        idempotencyKey,
      );
      if (existing) {
        if (!isEquivalentSubmissionPayload(existing, createParams)) {
          throw new SubmissionIdempotencyConflictError();
        }
        this.logger.log(
          JSON.stringify({
            event: 'submission_replayed',
            submissionId: existing.id,
            executionId: existing.executionId,
            correlationId,
            exerciseId: existing.exerciseId,
            exerciseVersion: existing.exerciseVersion,
          }),
        );
        return { submission: existing, created: false };
      }
    }

    let result: CreateSubmissionResult;
    if (this.billing?.reserveExecutionCreditInTransaction) {
      // Single-TX atomic path: submission insert + FOR UPDATE credit reservation +
      // execution_jobs + outbox_events + domain_events_outbox commit or roll back as one.
      result = await this.repository.createSubmissionWithOutbox({
        ...createParams,
        onCreatedInTransaction: (client) =>
          this.billing!.reserveExecutionCreditInTransaction(client, {
            orgId: resolvedOrgId,
            accountId: principal.accountId,
            submissionId,
            runtime: input.runtime,
          }),
      });
    } else if (this.billing) {
      // Legacy fallback for unit tests providing a minimal mock BillingService.
      await this.billing.checkAndReserveExecutionCredit({
        accountId: principal.accountId,
        submissionId,
        runtime: input.runtime,
      });
      try {
        result = await this.repository.createSubmissionWithOutbox(createParams);
      } catch (error) {
        await this.billing
          .releaseReservedExecutionCredit?.({
            accountId: principal.accountId,
            submissionId,
          })
          .catch(() => undefined);
        throw error;
      }
      if (!result.created) {
        await this.billing
          .releaseReservedExecutionCredit?.({
            accountId: principal.accountId,
            submissionId,
          })
          .catch(() => undefined);
      }
    } else {
      result = await this.repository.createSubmissionWithOutbox(createParams);
    }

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

  /**
   * Queues an ungraded playground/scratchpad run (`execution_mode: 'scratchpad'`).
   * Enforces all 13 forbidden learner test filenames, bounds `stdin <= 16384` UTF-8 bytes,
   * injects ONLY visible `schema.sql` server-side for SQL exercises, and never awards
   * `PRACTICED` evidence or reserves graded compute credits.
   */
  async createScratchpadRun(
    input: RunPlaygroundInput,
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

    for (const file of sourceFiles) {
      if (isForbiddenLearnerTestFilename(file.path)) {
        throw new ExecutionContractValidationError(
          `sourceFiles path "${file.path}" is reserved for server-authoritative grader tests.`,
        );
      }
    }
    assertSafeLearnerSourceFiles(input.runtime, sourceFiles);

    if (
      input.stdin !== undefined &&
      Buffer.byteLength(input.stdin, 'utf8') >
        EXECUTION_CONTRACT_LIMITS_V1.maxStdinBytes
    ) {
      throw new ExecutionContractValidationError(
        `stdin must not exceed ${EXECUTION_CONTRACT_LIMITS_V1.maxStdinBytes} UTF-8 bytes.`,
      );
    }

    let exerciseId = 'playground-scratchpad';
    let exerciseVersion = 'scratchpad-v1';
    const injectedTestFiles: ExecutionSourceFileV1[] = [];

    if (input.exerciseId) {
      const exercise = await this.exercises?.findAuthoritativeDefinition(
        input.exerciseId,
      );
      if (!exercise) {
        throw new ExerciseNotFoundError(input.exerciseId);
      }
      if (exercise.runtime !== input.runtime) {
        throw new ExecutionContractValidationError(
          `Exercise "${exercise.exerciseId}" requires runtime "${exercise.runtime}".`,
        );
      }
      exerciseId = exercise.exerciseId;
      exerciseVersion = exercise.exerciseVersion;
      if (input.runtime === 'sql') {
        for (const file of exercise.visibleTestFiles) {
          if (file.path === 'schema.sql') {
            injectedTestFiles.push({ path: file.path, content: file.content });
          }
        }
      }
    }

    const graderSpec: ExecutionGraderSpecV1 = {
      mode: EXECUTION_RUNTIME_GRADER_MODES[input.runtime],
      entry_package: '.',
      test_files: injectedTestFiles,
    };
    const limits: ExecutionLimitsV1 = { ...SCRATCHPAD_LIMITS };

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
        exercise_id: exerciseId,
        exercise_version: exerciseVersion,
        runtime: input.runtime,
        execution_mode: 'scratchpad',
        ...(input.stdin !== undefined ? { stdin: input.stdin } : {}),
        source_files: sourceFiles,
        grader_spec: graderSpec,
        limits,
      },
    });

    const resolvedOrgId =
      metadata.orgId !== undefined
        ? metadata.orgId
        : ((await this.billing?.resolvePrimaryOrgIdForAccount?.(
            principal.accountId,
          )) ?? null);

    const createParams = {
      submissionId,
      accountId: principal.accountId,
      orgId: resolvedOrgId,
      actorSessionId: metadata.actorSessionId ?? principal.sessionId ?? null,
      executionId,
      executionMode: 'scratchpad' as const,
      idempotencyKey,
      exerciseId,
      exerciseVersion,
      runtime: input.runtime,
      sourceFiles,
      graderSpec,
      limits,
      outboxEvent,
    };

    const result =
      await this.repository.createSubmissionWithOutbox(createParams);

    this.logger.log(
      JSON.stringify({
        event: result.created ? 'scratchpad_created' : 'scratchpad_replayed',
        submissionId: result.submission.id,
        executionId: result.submission.executionId,
        correlationId,
        exerciseId: result.submission.exerciseId,
        runtime: result.submission.runtime,
      }),
    );

    return result;
  }

  async listSubmissions(
    query: ListSubmissionsQuery,
    principal: AuthenticatedPrincipal,
  ): Promise<ListSubmissionsResult> {
    if (
      query.cursor !== undefined &&
      decodeSubmissionCursor(query.cursor) === null
    ) {
      throw new InvalidSubmissionCursorError();
    }
    const items = await this.repository.listByAccount(
      principal.accountId,
      query,
    );
    const last = items.at(-1);
    const nextCursor =
      items.length === query.limit && last
        ? encodeSubmissionCursor(last.createdAt, last.id)
        : null;
    return {
      items,
      limit: query.limit,
      offset: query.offset,
      ...(query.cursor !== undefined ||
      query.exerciseId !== undefined ||
      nextCursor !== null
        ? { nextCursor }
        : {}),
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

  private async resolveGraderAndLimits(
    input: CreateSubmissionInput,
    principal: AuthenticatedPrincipal,
  ): Promise<{ graderSpec: ExecutionGraderSpecV1; limits: ExecutionLimitsV1 }> {
    if (this.exercises) {
      const exercise = await this.exercises.findAuthoritativeDefinition(
        input.exerciseId,
      );
      if (exercise) {
        if (exercise.runtime !== input.runtime) {
          throw new ExecutionContractValidationError(
            `Exercise "${exercise.exerciseId}" requires runtime "${exercise.runtime}".`,
          );
        }
        return this.exercises.buildAuthoritativeGrader(exercise);
      }

      const isTestEnv = process.env['NODE_ENV'] === 'test';
      const isAdmin = this.authorization
        ? await this.authorization.hasPermissions(principal, [
            PLATFORM_PERMISSION.ADMIN_DASHBOARD,
          ])
        : false;
      if (!isTestEnv && !isAdmin) {
        throw new ExerciseNotFoundError(input.exerciseId);
      }
    }

    if (!input.graderSpec || !input.limits) {
      throw new ExecutionContractValidationError(
        'graderSpec and limits are required when submitting a non-catalog exercise.',
      );
    }

    return {
      graderSpec: {
        mode: input.graderSpec.mode,
        entry_package: input.graderSpec.entryPackage,
        test_files: input.graderSpec.testFiles.map((file) => ({
          path: file.path,
          content: file.content,
        })),
      },
      limits: {
        timeout_ms: input.limits.timeoutMs,
        memory_mb: input.limits.memoryMb,
        cpu_millicores: input.limits.cpuMillicores,
        pids_limit: input.limits.pidsLimit,
        max_output_bytes: input.limits.maxOutputBytes,
      },
    };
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
