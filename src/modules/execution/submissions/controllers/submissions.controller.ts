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
import { OriginGuard } from '../../../../common/http/security/origin.guard';
import { RateLimit } from '../../../../common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../../common/http/security/rate-limit.guard';
import type { RequestWithContext } from '../../../../common/http/request-context.middleware';
import { MetricsService } from '../../../../common/observability/metrics.service';
import { ProblemDetailsDto } from '../../../../common/openapi/problem-details.dto';
import { problemDetailsResponse } from '../../../../common/openapi/problem-response';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../../identity/authentication/guards/session-auth.guard';
import { ExecutionContractValidationError } from '../../contracts/execution-contract-v1';
import {
  CreateSubmissionDto,
  ListSubmissionsQueryDto,
  SubmissionListResponseDto,
  SubmissionResponseDto,
  SubmissionSummaryResponseDto,
} from '../dto/submissions.dto';
import { withSubmissionsProblems } from '../helpers/submissions-http-problems';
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
  ) {}

  @Post()
  @UseGuards(SessionAuthGuard, OriginGuard, RateLimitGuard)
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
    @Req() request: Request & AuthenticatedRequest & RequestWithContext,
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
  @UseGuards(SessionAuthGuard)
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
    }));
  }

  @Get(':id')
  @UseGuards(SessionAuthGuard)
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
    request: Request & AuthenticatedRequest & RequestWithContext,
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
    graderSpec: {
      mode: submission.graderSpec.mode,
      entryPackage: submission.graderSpec.entry_package,
      testFiles: submission.graderSpec.test_files.map((file) => ({
        path: file.path,
        content: file.content,
      })),
    },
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
