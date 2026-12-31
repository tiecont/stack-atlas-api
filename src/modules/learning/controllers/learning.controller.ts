import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { OriginGuard } from '../../../common/http/security/origin.guard';
import { ProblemDetailsDto } from '../../../common/openapi/problem-details.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../identity/authentication/guards/session-auth.guard';
import {
  AttemptCheckpointBySlugDto,
  AttemptCheckpointDto,
  CompleteReviewDto,
  RecordLearningEvidenceDto,
  UpsertEnrollmentDto,
  VerifyLabDto,
} from '../dto/learning.dto';
import { LearningService } from '../services/learning.service';

@ApiTags('learning')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(ProblemDetailsDto)
@Controller('learning')
export class LearningController {
  constructor(private readonly learning: LearningService) {}

  @Get('progress')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Get authenticated learner progress, evidence tiers, competencies, and due review count',
  })
  @ApiOkResponse({ description: 'Learner progress summary' })
  async getProgress(@Req() request: Request & AuthenticatedRequest) {
    const summary = await this.learning.getProgress(
      request.principal.accountId,
    );
    const byArticle: Record<string, string[]> = {};
    const completedSet = new Set<string>();
    for (const item of summary.evidence) {
      const tiers = byArticle[item.topicKey] ?? [];
      if (!tiers.includes(item.tier)) {
        tiers.push(item.tier);
      }
      byArticle[item.topicKey] = tiers;
      completedSet.add(item.topicKey);
    }
    const masteryCount = Object.values(byArticle).filter((tiers) =>
      tiers.some(
        (t) =>
          t === 'CHECKPOINT_PASSED' ||
          t === 'PRACTICED' ||
          t === 'APPLIED' ||
          t === 'VERIFIED_LATER',
      ),
    ).length;

    return {
      enrollments: summary.enrollments.map((item) => ({
        ...item,
        enrolledAt: item.enrolledAt.toISOString(),
        completedAt: item.completedAt?.toISOString() ?? null,
        updatedAt: item.updatedAt.toISOString(),
      })),
      evidence: summary.evidence.map((item) => ({
        ...item,
        articleSlug: item.topicKey,
        evidenceType: item.tier,
        recordedAt: item.recordedAt.toISOString(),
      })),
      completedSlugs: [...completedSet],
      byArticle,
      masteryCount,
      competencies: summary.competencies.map((item) => ({
        ...item,
        assessedAt: item.assessedAt.toISOString(),
      })),
      dueReviewCount: summary.dueReviewCount,
      tierCounts: summary.tierCounts,
    };
  }

  @Post('evidence')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Record self-attested LEARN-001 evidence (READ only; CHECKPOINT_PASSED, PRACTICED, APPLIED, and VERIFIED_LATER are strictly server-authoritative)',
  })
  async recordEvidence(
    @Body() input: RecordLearningEvidenceDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const recorded = await this.learning.recordEvidence(
      request.principal.accountId,
      input,
      { allowServerOnlyTiers: false },
    );
    return {
      ...recorded,
      recordedAt: recorded.recordedAt.toISOString(),
    };
  }

  @Get('labs/:labId/challenge')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Issue a signed 15-minute challenge nonce for running labs/<labId>/scripts/verify.sh with ATLAS_LAB_NONCE',
  })
  issueLabChallenge(
    @Param('labId') labId: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.learning.issueLabChallenge(request.principal.accountId, labId);
  }

  @Post('labs/:labId/verify')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Verify signed hands-on lab proof from verify.sh and award server-authoritative APPLIED evidence',
  })
  async verifyLab(
    @Param('labId') labId: string,
    @Body() input: VerifyLabDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const result = await this.learning.verifyLabCompletion(
      request.principal.accountId,
      labId,
      input,
    );
    return {
      ...result,
      evidence: {
        ...result.evidence,
        recordedAt: result.evidence.recordedAt.toISOString(),
      },
    };
  }

  @Get('checkpoints')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Get comprehension checkpoint questions for a slashed article slug (?slug=...&locale=en|vi)',
  })
  getCheckpointByQuery(
    @Req() request: Request & AuthenticatedRequest,
    @Query('slug') slug?: string,
    @Query('locale') locale?: string,
  ) {
    if (!slug?.trim()) {
      throw new BadRequestException('Query parameter "slug" is required.');
    }
    return this.learning.getCheckpoint(slug, {
      locale: locale === 'vi' ? 'vi' : 'en',
      accountId: request.principal.accountId,
    });
  }

  @Post('checkpoints/attempt')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Submit comprehension checkpoint answers for a slashed article slug in the request body',
  })
  attemptCheckpointByBody(
    @Body() input: AttemptCheckpointBySlugDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.learning.attemptCheckpoint(
      request.principal.accountId,
      input.slug,
      input.answers,
      { locale: input.locale },
    );
  }

  @Get('checkpoints/:articleSlug')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get comprehension checkpoint questions for an article slug',
  })
  getCheckpoint(
    @Param('articleSlug') articleSlug: string,
    @Req() request: Request & AuthenticatedRequest,
    @Query('locale') locale?: string,
  ) {
    return this.learning.getCheckpoint(articleSlug, {
      locale: locale === 'vi' ? 'vi' : 'en',
      accountId: request.principal.accountId,
    });
  }

  @Post('checkpoints/:articleSlug/attempt')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Submit answers for an article comprehension checkpoint',
  })
  attemptCheckpoint(
    @Param('articleSlug') articleSlug: string,
    @Body() input: AttemptCheckpointDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.learning.attemptCheckpoint(
      request.principal.accountId,
      articleSlug,
      input.answers,
      { locale: input.locale },
    );
  }

  @Get('reviews/due')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List spaced-repetition FSRS reviews currently due',
  })
  async listDueReviews(@Req() request: Request & AuthenticatedRequest) {
    const items = await this.learning.listDueReviews(
      request.principal.accountId,
    );
    return {
      items: items.map((item) => ({
        ...item,
        articleSlug: item.topicKey,
        stability: item.stabilityDays,
        state: item.reps > 0 ? 'review' : 'new',
        lastReviewedAt: item.lastReviewedAt?.toISOString() ?? null,
        dueAt: item.dueAt.toISOString(),
      })),
    };
  }

  @Post('reviews/:reviewId/complete')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Complete a due FSRS v4.5 review with active-recall verification and schedule the next interval',
  })
  async completeReview(
    @Param('reviewId', new ParseUUIDPipe()) reviewId: string,
    @Body() input: CompleteReviewDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const updated = await this.learning.completeReview(
      request.principal.accountId,
      reviewId,
      input.rating,
      input.answers,
    );
    return {
      ...updated,
      lastReviewedAt: updated.lastReviewedAt?.toISOString() ?? null,
      dueAt: updated.dueAt.toISOString(),
    };
  }

  @Get('enrollments')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List learning path enrollments for the current account',
  })
  async listEnrollments(@Req() request: Request & AuthenticatedRequest) {
    const items = await this.learning.listEnrollments(
      request.principal.accountId,
    );
    return {
      items: items.map((item) => ({
        ...item,
        enrolledAt: item.enrolledAt.toISOString(),
        completedAt: item.completedAt?.toISOString() ?? null,
        updatedAt: item.updatedAt.toISOString(),
      })),
    };
  }

  @Post('enrollments')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Enroll in or update status of a learning path' })
  async upsertEnrollment(
    @Body() input: UpsertEnrollmentDto,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    const record = await this.learning.upsertEnrollment(
      request.principal.accountId,
      input.pathId,
      input.status ?? 'ACTIVE',
    );
    return {
      ...record,
      enrolledAt: record.enrolledAt.toISOString(),
      completedAt: record.completedAt?.toISOString() ?? null,
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
