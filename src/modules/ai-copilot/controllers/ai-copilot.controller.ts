import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { OriginGuard } from '../../../common/http/security/origin.guard';
import { RateLimit } from '../../../common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../common/http/security/rate-limit.guard';
import { ProblemDetailsDto } from '../../../common/openapi/problem-details.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../identity/authentication/guards/session-auth.guard';
import { RequestAiHintDto, RequestAiReviewDto } from '../dto/ai-copilot.dto';
import { AiCopilotService } from '../services/ai-copilot.service';

@ApiTags('ai-copilot')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(ProblemDetailsDto)
@Controller('ai')
export class AiCopilotController {
  constructor(private readonly copilot: AiCopilotService) {}

  @Post('hint')
  @UseGuards(SessionAuthGuard, OriginGuard, RateLimitGuard)
  @RateLimit('submission_create')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Request a governed 3-tier Socratic hint (never exposes hidden tests; applies PII scrubbing and org ZDR policy)',
  })
  getHint(
    @Body() input: RequestAiHintDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.copilot.getHint(request.principal.accountId, input);
  }

  @Post('review')
  @UseGuards(SessionAuthGuard, OriginGuard, RateLimitGuard)
  @RateLimit('submission_create')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Request a governed post-PASS rubric code review (correctness, complexity, idiomatic style, edge cases, security)',
  })
  review(
    @Body() input: RequestAiReviewDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.copilot.reviewSolution(request.principal.accountId, input);
  }
}
