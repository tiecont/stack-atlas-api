import {
  Body,
  Controller,
  Header,
  HttpStatus,
  Optional,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiCreatedResponse,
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
import { problemDetailsResponse } from '../../../../common/openapi/problem-response';
import type { AuthenticatedRequest } from '../../../identity/authentication/guards/session-auth.guard';
import {
  RequireApiKeyScopes,
  SessionOrApiKeyGuard,
  type ApiKeyAuthenticatedRequest,
} from '../../../organizations/guards/api-key-auth.guard';
import {
  RunPlaygroundDto,
  SubmissionResponseDto,
} from '../dto/submissions.dto';
import { withSubmissionsProblems } from '../helpers/submissions-http-problems';
import { SubmissionsService } from '../services/submissions.service';
import {
  InvalidIdempotencyKeyError,
  type SubmissionRecord,
} from '../types/submissions.types';

@ApiTags('playground')
@ApiCookieAuth('sessionCookie')
@Controller('playground')
export class PlaygroundController {
  constructor(
    private readonly submissions: SubmissionsService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  @Post('run')
  @UseGuards(SessionOrApiKeyGuard, OriginGuard, RateLimitGuard)
  @RequireApiKeyScopes('submissions:write')
  @RateLimit('submission_create')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Execute ungraded code in the air-gapped sandbox (scratchpad mode)',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Optional client idempotency key (1 to 128 characters)',
    schema: { type: 'string', minLength: 1, maxLength: 128 },
  })
  @ApiCreatedResponse({
    type: SubmissionResponseDto,
    description: 'Scratchpad execution queued',
  })
  @ApiOkResponse({
    type: SubmissionResponseDto,
    description: 'Idempotent replay of an existing scratchpad run',
  })
  @ApiResponse(problemDetailsResponse(400, 'Invalid scratchpad payload'))
  @ApiResponse(
    problemDetailsResponse(401, 'A valid session or API key is required'),
  )
  @ApiResponse(problemDetailsResponse(403, 'Origin or API key scope denied'))
  @ApiResponse(problemDetailsResponse(429, 'Rate limit exceeded'))
  async run(
    @Body() input: RunPlaygroundDto,
    @Req()
    request: Request &
      AuthenticatedRequest &
      ApiKeyAuthenticatedRequest &
      RequestWithContext,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SubmissionResponseDto> {
    const rawIdempotencyKey = request.headers['idempotency-key'];
    if (Array.isArray(rawIdempotencyKey)) {
      throw new InvalidIdempotencyKeyError(
        'Multiple Idempotency-Key headers are not supported.',
      );
    }

    const result = await withSubmissionsProblems(
      this.submissions.createScratchpadRun(input, request.principal, {
        idempotencyKey: rawIdempotencyKey ?? null,
        correlationId:
          singleHeaderValue(request.headers['x-correlation-id']) ??
          request.requestId,
        traceparent: singleHeaderValue(request.headers['traceparent']),
        orgId: request.apiKeyPrincipal?.orgId,
        actorSessionId: request.principal.sessionId,
      }),
    );

    this.metrics?.recordSubmissionOutcome(
      result.created ? 'created' : 'replayed',
    );
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return toPlaygroundSubmissionResponse(result.submission);
  }
}

function singleHeaderValue(
  value: string | string[] | undefined,
): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function toPlaygroundSubmissionResponse(
  submission: SubmissionRecord,
): SubmissionResponseDto {
  return {
    id: submission.id,
    executionId: submission.executionId,
    executionMode: submission.executionMode ?? 'scratchpad',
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
