import {
  Body,
  Controller,
  Get,
  Header,
  HttpStatus,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { StructuredProblemException } from '../../../../common/errors/problem-details';
import { OriginGuard } from '../../../../common/http/security/origin.guard';
import { RateLimit } from '../../../../common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../../common/http/security/rate-limit.guard';
import type { RequestWithContext } from '../../../../common/http/request-context.middleware';
import { MetricsService } from '../../../../common/observability/metrics.service';
import { ProblemDetailsDto } from '../../../../common/openapi/problem-details.dto';
import { problemDetailsResponse } from '../../../../common/openapi/problem-response';
import type { AuthenticatedRequest } from '../../../identity/authentication/guards/session-auth.guard';
import {
  RequireAnyApiKeyScope,
  RequireApiKeyScopes,
  SessionOrApiKeyGuard,
  type ApiKeyAuthenticatedRequest,
} from '../../../organizations/guards/api-key-auth.guard';
import { ExecutionContractValidationError } from '../../contracts/execution-contract-v1';
import {
  CreateSubmissionDto,
  ListSubmissionsQueryDto,
  SubmissionListResponseDto,
  SubmissionResponseDto,
  SubmissionSummaryResponseDto,
} from '../dto/submissions.dto';
import { withSubmissionsProblems } from '../helpers/submissions-http-problems';
import { isTerminalSubmissionStatus } from '../helpers/submission-lifecycle';
import {
  SubmissionEventsService,
  toSubmissionStatusEventPayload,
  type SubmissionStatusEventPayload,
} from '../services/submission-events.service';
import { SubmissionsService } from '../services/submissions.service';
import {
  InvalidIdempotencyKeyError,
  SubmissionIdempotencyConflictError,
  type SubmissionRecord,
  type SubmissionSummaryRecord,
} from '../types/submissions.types';

@ApiTags('submissions')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(
  ProblemDetailsDto,
  SubmissionResponseDto,
  SubmissionSummaryResponseDto,
  SubmissionListResponseDto,
)
@Controller('submissions')
export class SubmissionsController {
  constructor(
    private readonly submissions: SubmissionsService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly events?: SubmissionEventsService,
  ) {}

  @Post()
  @UseGuards(SessionOrApiKeyGuard, OriginGuard, RateLimitGuard)
  @RequireApiKeyScopes('submissions:write')
  @RateLimit('submission_create')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Create a learner submission and stage an execution outbox event',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Optional client idempotency key (1 to 128 characters)',
    schema: { type: 'string', minLength: 1, maxLength: 128 },
  })
  @ApiCreatedResponse({
    type: SubmissionResponseDto,
    description: 'Submission created and queued for execution',
  })
  @ApiOkResponse({
    type: SubmissionResponseDto,
    description: 'Idempotent replay of an existing submission',
  })
  @ApiResponse(
    problemDetailsResponse(
      400,
      'Invalid submission payload or idempotency key',
    ),
  )
  @ApiResponse(problemDetailsResponse(401, 'A valid session is required'))
  @ApiResponse(problemDetailsResponse(403, 'Origin is not allowed'))
  @ApiResponse(
    problemDetailsResponse(
      409,
      'Idempotency key reused with a different submission payload',
    ),
  )
  @ApiResponse(
    problemDetailsResponse(429, 'Too many submission creation requests'),
  )
  create(
    @Body() input: CreateSubmissionDto,
    @Req()
    request: Request &
      AuthenticatedRequest &
      ApiKeyAuthenticatedRequest &
      RequestWithContext,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SubmissionResponseDto> {
    return withSubmissionsProblems(
      this.createFromRequest(input, request).then(
        (result) => {
          this.metrics?.recordSubmissionOutcome(
            result.created ? 'created' : 'replayed',
          );
          response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
          return toSubmissionResponse(result.submission);
        },
        (error: unknown) => {
          this.metrics?.recordSubmissionOutcome(
            classifySubmissionFailure(error),
          );
          throw error;
        },
      ),
    );
  }

  @Get()
  @UseGuards(SessionOrApiKeyGuard)
  @RequireAnyApiKeyScope('exercises:read', 'submissions:write')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List submissions belonging to the authenticated account',
  })
  @ApiOkResponse({ type: SubmissionListResponseDto })
  @ApiResponse(
    problemDetailsResponse(400, 'Invalid pagination or status filter'),
  )
  @ApiResponse(problemDetailsResponse(401, 'A valid session is required'))
  list(
    @Query() query: ListSubmissionsQueryDto,
    @Req() request: Request & AuthenticatedRequest,
  ): Promise<SubmissionListResponseDto> {
    return withSubmissionsProblems(
      this.submissions.listSubmissions(query, request.principal),
    ).then((result) => ({
      items: result.items.map(toSubmissionSummaryResponse),
      limit: result.limit,
      offset: result.offset,
      nextCursor: result.nextCursor ?? null,
    }));
  }

  @Get(':id/events')
  @UseGuards(SessionOrApiKeyGuard)
  @RequireAnyApiKeyScope('exercises:read', 'submissions:write')
  @ApiOperation({
    summary:
      'Stream live submission status transitions over Server-Sent Events (SSE)',
  })
  @ApiResponse(problemDetailsResponse(401, 'A valid session is required'))
  @ApiResponse(problemDetailsResponse(404, 'Submission not found'))
  async streamEvents(
    @Param('id', new ParseUUIDPipe()) submissionId: string,
    @Req() request: Request & AuthenticatedRequest,
    @Res() response: Response,
  ): Promise<void> {
    const accountId = request.principal.accountId;
    const lastEventId = singleHeaderValue(request.headers['last-event-id']);

    // Subscribe-before-snapshot eliminates the race window between DB snapshot and live stream.
    let snapshotReady = false;
    const bufferedEvents: SubmissionStatusEventPayload[] = [];
    let closed = false;
    let liveForward: ((payload: SubmissionStatusEventPayload) => void) | null =
      null;

    const unsubscribe = this.events
      ? await this.events.subscribeReady(submissionId, (payload) => {
          if (closed) return;
          if (!snapshotReady) {
            bufferedEvents.push(payload);
            return;
          }
          liveForward?.(payload);
        })
      : () => undefined;

    let current: SubmissionRecord;
    try {
      current = await withSubmissionsProblems(
        this.submissions.getSubmission(submissionId, request.principal),
      );
    } catch (error) {
      closed = true;
      unsubscribe();
      throw error;
    }

    const slotState = this.events
      ? await this.events.acquireStreamSlotAsync(accountId, 5)
      : { acquired: true, slotId: '', distributed: false };
    if (!slotState.acquired) {
      closed = true;
      unsubscribe();
      throw new StructuredProblemException(
        429,
        'too_many_event_streams',
        'Maximum concurrent submission event streams exceeded.',
        true,
      );
    }

    this.metrics?.incrementSseActiveStreams();

    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders?.();

    const emittedEventIds = new Set<string>();
    const writeEvent = (
      eventName: string,
      payload: unknown,
      eventId?: string,
    ): void => {
      if (response.writableEnded) return;
      if (eventId) {
        if (emittedEventIds.has(eventId)) return;
        emittedEventIds.add(eventId);
        response.write(
          `id: ${eventId}\nevent: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`,
        );
        return;
      }
      response.write(
        `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`,
      );
    };

    let keepalive: ReturnType<typeof setInterval> | null = null;
    let maxLifetime: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      unsubscribe();
      this.metrics?.decrementSseActiveStreams();
      void this.events?.releaseStreamSlotAsync(
        accountId,
        slotState.slotId,
        slotState.distributed,
      );
      if (keepalive) {
        clearInterval(keepalive);
        keepalive = null;
      }
      if (maxLifetime) {
        clearTimeout(maxLifetime);
        maxLifetime = null;
      }
    };

    const snapshotPayload = toSubmissionStatusEventPayload(current);
    const snapshotTimeMs = current.updatedAt.getTime();
    if (
      !lastEventId ||
      lastEventId !== snapshotPayload.eventId ||
      isTerminalSubmissionStatus(current.status)
    ) {
      writeEvent('status', snapshotPayload, snapshotPayload.eventId);
    }

    if (isTerminalSubmissionStatus(current.status) || !this.events) {
      cleanup();
      response.end();
      return;
    }

    let terminatedFromBuffer = false;
    for (const buffered of bufferedEvents) {
      const bufferedTimeMs = Date.parse(buffered.updatedAt);
      if (
        !Number.isNaN(bufferedTimeMs) &&
        bufferedTimeMs < snapshotTimeMs &&
        buffered.eventId === snapshotPayload.eventId
      ) {
        continue;
      }
      if (buffered.eventId && buffered.eventId === lastEventId) {
        continue;
      }
      writeEvent('status', buffered, buffered.eventId);
      if (isTerminalSubmissionStatus(buffered.status)) {
        terminatedFromBuffer = true;
        break;
      }
    }
    bufferedEvents.length = 0;

    if (terminatedFromBuffer) {
      cleanup();
      response.end();
      return;
    }

    liveForward = (payload: SubmissionStatusEventPayload) => {
      if (closed) return;
      writeEvent('status', payload, payload.eventId);
      if (isTerminalSubmissionStatus(payload.status)) {
        cleanup();
        response.end();
      }
    };
    snapshotReady = true;

    keepalive = setInterval(() => {
      if (!closed && !response.writableEnded) {
        response.write(': keepalive\n\n');
      }
    }, 15_000);
    keepalive.unref?.();

    maxLifetime = setTimeout(() => {
      if (!closed) {
        writeEvent('timeout', {
          submissionId: current.id,
          reason: 'stream_max_duration_reached',
        });
        cleanup();
        if (!response.writableEnded) response.end();
      }
    }, 120_000);
    maxLifetime.unref?.();

    request.on('close', cleanup);
  }

  @Get(':id')
  @UseGuards(SessionOrApiKeyGuard)
  @RequireAnyApiKeyScope('exercises:read', 'submissions:write')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get submission details owned by the authenticated account',
  })
  @ApiOkResponse({ type: SubmissionResponseDto })
  @ApiResponse(problemDetailsResponse(400, 'Invalid submission id'))
  @ApiResponse(problemDetailsResponse(401, 'A valid session is required'))
  @ApiResponse(problemDetailsResponse(404, 'Submission not found'))
  get(
    @Param('id', new ParseUUIDPipe()) submissionId: string,
    @Req() request: Request & AuthenticatedRequest,
  ): Promise<SubmissionResponseDto> {
    return withSubmissionsProblems(
      this.submissions.getSubmission(submissionId, request.principal),
    ).then(toSubmissionResponse);
  }

  private async createFromRequest(
    input: CreateSubmissionDto,
    request: Request &
      AuthenticatedRequest &
      ApiKeyAuthenticatedRequest &
      RequestWithContext,
  ) {
    const rawIdempotencyKey = request.headers['idempotency-key'];
    if (Array.isArray(rawIdempotencyKey)) {
      throw new InvalidIdempotencyKeyError(
        'Multiple Idempotency-Key headers are not supported.',
      );
    }

    return this.submissions.createSubmission(input, request.principal, {
      idempotencyKey: rawIdempotencyKey ?? null,
      correlationId:
        singleHeaderValue(request.headers['x-correlation-id']) ??
        request.requestId,
      traceparent: singleHeaderValue(request.headers['traceparent']),
      orgId: request.apiKeyPrincipal?.orgId,
      actorSessionId: request.principal.sessionId,
    });
  }
}

function singleHeaderValue(
  value: string | string[] | undefined,
): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function classifySubmissionFailure(
  error: unknown,
): 'conflict' | 'invalid' | 'error' {
  if (error instanceof SubmissionIdempotencyConflictError) {
    return 'conflict';
  }
  if (
    error instanceof InvalidIdempotencyKeyError ||
    error instanceof ExecutionContractValidationError
  ) {
    return 'invalid';
  }
  return 'error';
}

function toSubmissionSummaryResponse(
  submission: SubmissionSummaryRecord,
): SubmissionSummaryResponseDto {
  return {
    id: submission.id,
    executionId: submission.executionId,
    executionMode: submission.executionMode ?? 'graded',
    exerciseId: submission.exerciseId,
    exerciseVersion: submission.exerciseVersion,
    runtime: submission.runtime,
    status: submission.status,
    exitCode: submission.exitCode,
    stdoutTruncated: submission.stdoutTruncated,
    stderrTruncated: submission.stderrTruncated,
    durationMs: submission.durationMs,
    testSummary: submission.testSummary,
    createdAt: submission.createdAt.toISOString(),
    updatedAt: submission.updatedAt.toISOString(),
    completedAt: submission.completedAt?.toISOString() ?? null,
  };
}

function toSubmissionResponse(
  submission: SubmissionRecord,
): SubmissionResponseDto {
  return {
    ...toSubmissionSummaryResponse(submission),
    sourceFiles: submission.sourceFiles.map((file) => ({
      path: file.path,
      content: file.content,
    })),
    limits: {
      timeoutMs: submission.limits.timeout_ms,
      memoryMb: submission.limits.memory_mb,
      cpuMillicores: submission.limits.cpu_millicores,
      pidsLimit: submission.limits.pids_limit,
      maxOutputBytes: submission.limits.max_output_bytes,
    },
    stdout: submission.stdout,
    stderr: submission.stderr,
  };
}
