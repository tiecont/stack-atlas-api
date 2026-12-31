import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import {
  issueLabChallengeToken,
  KNOWN_LAB_DEFINITIONS,
  resolveFallbackCheckpoint,
  verifyLabChallengeProof,
  verifyLabVerificationProof,
  verifyOfflineLabProofLine,
} from '../helpers/checkpoint-bank';
import { computeNextFsrsReview } from '../helpers/fsrs';
import { LearningRepository } from '../repositories/learning.repository';
import type {
  CompleteReviewResult,
  EnrollmentRecord,
  EnrollmentStatus,
  LabChallengeResponse,
  LearningEvidenceRecord,
  LearningEvidenceTier,
  LearningProgressSummary,
  PublicCheckpointQuestion,
  ReviewScheduleWithRecallRecord,
} from '../types/learning.types';

const CLIENT_ALLOWED_EVIDENCE_TIERS = new Set<LearningEvidenceTier>(['READ']);
const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);
const MAX_CHECKPOINT_ANSWERS = 25;

/** Owns LEARN-001 competency evidence, checkpoints, enrollments, and FSRS reviews. */
@Injectable()
export class LearningService {
  constructor(
    @Inject(LearningRepository)
    private readonly repository: LearningRepository,
  ) {}

  async getProgress(accountId: string): Promise<LearningProgressSummary> {
    const [enrollments, evidence, competencies, dueReviews] = await Promise.all(
      [
        this.repository.listEnrollments(accountId),
        this.repository.listEvidence(accountId),
        this.repository.listCompetencies(accountId),
        this.repository.listDueReviews(accountId),
      ],
    );

    const tierCounts: Record<LearningEvidenceTier, number> = {
      READ: 0,
      CHECKPOINT_PASSED: 0,
      PRACTICED: 0,
      APPLIED: 0,
      VERIFIED_LATER: 0,
    };
    for (const item of evidence) {
      tierCounts[item.tier] += 1;
    }

    return {
      enrollments,
      evidence,
      competencies,
      dueReviewCount: dueReviews.length,
      tierCounts,
    };
  }

  async recordEvidence(
    accountId: string,
    input: {
      topicKey?: string;
      articleSlug?: string;
      tier?: LearningEvidenceTier;
      evidenceType?: LearningEvidenceTier;
      sourceType?: string;
      sourceId?: string;
      score?: number | null;
      metadata?: Record<string, unknown>;
    },
    options: { allowServerOnlyTiers?: boolean } = {},
  ): Promise<LearningEvidenceRecord> {
    const topicKey = (input.topicKey ?? input.articleSlug ?? '').trim();
    const tier = input.tier ?? input.evidenceType;
    if (!topicKey || !tier) {
      throw new BadRequestException(
        'Both topicKey/articleSlug and tier/evidenceType are required.',
      );
    }
    if (
      !options.allowServerOnlyTiers &&
      !CLIENT_ALLOWED_EVIDENCE_TIERS.has(tier)
    ) {
      throw new StructuredProblemException(
        403,
        'evidence_tier_server_only',
        `Evidence tier '${tier}' is awarded exclusively by server-side grading and cannot be self-asserted.`,
      );
    }

    const sourceType = input.sourceType?.trim() || 'article';
    const sourceId = input.sourceId?.trim() || topicKey;
    const domain = deriveDomainFromTopicKey(topicKey);
    const shouldScheduleReview =
      tier === 'CHECKPOINT_PASSED' ||
      tier === 'PRACTICED' ||
      tier === 'APPLIED';
    const initialReviewDue = shouldScheduleReview
      ? new Date(Date.now() + 24 * 60 * 60 * 1000)
      : undefined;

    return this.repository.recordEvidenceAndUpdateCompetency({
      accountId,
      topicKey,
      domain,
      tier,
      sourceType,
      sourceId,
      score: input.score ?? null,
      metadata: input.metadata ?? {},
      ...(initialReviewDue
        ? { scheduleInitialReviewAt: initialReviewDue }
        : {}),
    });
  }

  async recordPassedSubmissionEvidence(params: {
    accountId: string;
    exerciseId: string;
    submissionId: string;
    runtime: string;
  }): Promise<LearningEvidenceRecord> {
    return this.recordEvidence(
      params.accountId,
      {
        topicKey: `exercise:${params.exerciseId}`,
        tier: 'PRACTICED',
        sourceType: 'submission',
        sourceId: params.submissionId,
        score: 1,
        metadata: {
          exerciseId: params.exerciseId,
          runtime: params.runtime,
        },
      },
      { allowServerOnlyTiers: true },
    );
  }

  async getCheckpoint(
    articleSlug: string,
    options: {
      locale?: 'en' | 'vi';
      accountId?: string;
      orgId?: string | null;
    } = {},
  ): Promise<{
    articleSlug: string;
    title: string;
    passingScore: number;
    passThreshold: number;
    locale: 'en' | 'vi';
    questions: PublicCheckpointQuestion[];
  }> {
    const normalized = articleSlug.trim().replace(/^\/+|\/+$/g, '');
    const locale: 'en' | 'vi' = options.locale === 'vi' ? 'vi' : 'en';
    const resolvedOrgId =
      options.orgId !== undefined
        ? options.orgId
        : options.accountId && this.repository.findPrimaryOrgIdForAccount
          ? await this.repository.findPrimaryOrgIdForAccount(options.accountId)
          : null;
    const definition =
      (await this.repository.findCheckpointBySlug(normalized, resolvedOrgId)) ??
      resolveFallbackCheckpoint(normalized);
    return {
      articleSlug: definition.articleSlug,
      title: definition.title,
      passingScore: definition.passingScore,
      passThreshold: definition.passingScore,
      locale,
      questions: definition.questions.map((q) => ({
        id: q.id,
        ...(q.sectionAnchor ? { sectionAnchor: q.sectionAnchor } : {}),
        prompt: locale === 'vi' && q.promptVi ? q.promptVi : q.prompt,
        options:
          locale === 'vi' &&
          q.optionsVi &&
          q.optionsVi.length === q.options.length
            ? q.optionsVi
            : q.options,
      })),
    };
  }

  async attemptCheckpoint(
    accountId: string,
    articleSlug: string,
    answers:
      | Array<{ questionId: string; selectedIndex: number }>
      | Record<string, number>,
    options: { locale?: 'en' | 'vi'; orgId?: string | null } = {},
  ): Promise<{
    articleSlug: string;
    passed: boolean;
    score: number;
    scorePercent: number;
    passingScore: number;
    totalQuestions: number;
    correctCount: number;
    evidenceRecorded: LearningEvidenceTier | null;
    feedback: Array<{
      questionId: string;
      correct: boolean;
      explanation: string;
    }>;
    results: Array<{
      questionId: string;
      correct: boolean;
      explanation: string;
    }>;
  }> {
    const normalizedAnswers = validateAndNormalizeAnswers(answers);
    const normalized = articleSlug.trim().replace(/^\/+|\/+$/g, '');
    const locale: 'en' | 'vi' = options.locale === 'vi' ? 'vi' : 'en';
    const resolvedOrgId =
      options.orgId !== undefined
        ? options.orgId
        : this.repository.findPrimaryOrgIdForAccount
          ? await this.repository.findPrimaryOrgIdForAccount(accountId)
          : null;
    const definition =
      (await this.repository.findCheckpointBySlug(normalized, resolvedOrgId)) ??
      resolveFallbackCheckpoint(normalized);

    const answerMap = new Map(
      normalizedAnswers.map((entry) => [entry.questionId, entry.selectedIndex]),
    );
    let correctCount = 0;
    const results = definition.questions.map((question) => {
      const selected = answerMap.get(question.id);
      const correct = selected === question.correctIndex;
      if (correct) correctCount += 1;
      return {
        questionId: question.id,
        correct,
        explanation:
          locale === 'vi' && question.explanationVi
            ? question.explanationVi
            : question.explanation,
      };
    });

    const totalQuestions = definition.questions.length;
    const scorePercent =
      totalQuestions > 0
        ? Math.round((correctCount / totalQuestions) * 100)
        : 0;
    const passed = scorePercent >= definition.passingScore;

    if (passed) {
      await this.recordEvidence(
        accountId,
        {
          topicKey: definition.articleSlug,
          tier: 'CHECKPOINT_PASSED',
          sourceType: 'checkpoint',
          sourceId: definition.articleSlug,
          score: Number((scorePercent / 100).toFixed(4)),
          metadata: { correctCount, totalQuestions },
        },
        { allowServerOnlyTiers: true },
      );
    }

    return {
      articleSlug: definition.articleSlug,
      passed,
      score: scorePercent,
      scorePercent,
      passingScore: definition.passingScore,
      totalQuestions,
      correctCount,
      evidenceRecorded: passed ? 'CHECKPOINT_PASSED' : null,
      feedback: results,
      results,
    };
  }

  issueLabChallenge(accountId: string, labId: string): LabChallengeResponse {
    const challenge = issueLabChallengeToken(accountId, labId);
    if (!challenge) {
      throw new NotFoundException(`Unknown hands-on lab '${labId}'.`);
    }
    return challenge;
  }

  async verifyLabCompletion(
    accountId: string,
    labId: string,
    input: {
      passedChecks?: string[];
      proofSignature?: string;
      proofLine?: string;
      challengeToken?: string;
      outputSummary?: string;
    },
  ): Promise<{
    labId: string;
    domain: string;
    verified: true;
    verificationMode: 'hmac' | 'challenge' | 'offline_digest';
    evidence: LearningEvidenceRecord;
  }> {
    const normalizedLabId = labId.trim().toLowerCase();
    const lab = KNOWN_LAB_DEFINITIONS[normalizedLabId];
    if (!lab) {
      throw new NotFoundException(`Unknown hands-on lab '${labId}'.`);
    }

    let verificationMode: 'hmac' | 'challenge' | 'offline_digest' | null = null;
    let recordedChecks: string[] = [...lab.requiredChecks];

    if (input.challengeToken && input.proofLine) {
      if (
        !verifyLabChallengeProof(
          accountId,
          normalizedLabId,
          input.challengeToken,
          input.proofLine,
        )
      ) {
        throw new StructuredProblemException(
          403,
          'lab_verification_failed',
          'Lab challenge proof is invalid, expired, or does not match the issued nonce.',
        );
      }
      verificationMode = 'challenge';
    } else if (input.proofLine) {
      if (!verifyOfflineLabProofLine(normalizedLabId, input.proofLine)) {
        throw new StructuredProblemException(
          403,
          'lab_verification_failed',
          `Lab verification proof line does not match the expected ATLAS_LAB_VERIFIED digest for '${normalizedLabId}'.`,
        );
      }
      verificationMode = 'offline_digest';
    } else if (input.passedChecks && input.proofSignature) {
      const passedSet = new Set(input.passedChecks.map((c) => c.trim()));
      const missingChecks = lab.requiredChecks.filter(
        (req) => !passedSet.has(req),
      );
      if (missingChecks.length > 0) {
        throw new StructuredProblemException(
          403,
          'lab_verification_failed',
          `Lab '${normalizedLabId}' verification missing required check(s): ${missingChecks.join(', ')}.`,
        );
      }

      const signatureValid = verifyLabVerificationProof(
        accountId,
        normalizedLabId,
        input.passedChecks,
        input.proofSignature,
      );
      if (!signatureValid) {
        throw new StructuredProblemException(
          403,
          'lab_verification_failed',
          'Lab verification proof signature is invalid or tampered.',
        );
      }
      recordedChecks = [...passedSet].sort();
      verificationMode = 'hmac';
    } else {
      throw new StructuredProblemException(
        400,
        'lab_verification_proof_required',
        'Provide either proofLine (ATLAS_LAB_VERIFIED / ATLAS_LAB_CHALLENGE + challengeToken) or passedChecks + proofSignature.',
      );
    }

    const evidence = await this.recordEvidence(
      accountId,
      {
        topicKey: `lab:${normalizedLabId}`,
        tier: 'APPLIED',
        sourceType: 'lab_verification',
        sourceId: normalizedLabId,
        score: 1,
        metadata: {
          labId: normalizedLabId,
          domain: lab.domain,
          verificationMode,
          passedChecks: recordedChecks,
          ...(input.outputSummary
            ? { outputSummary: input.outputSummary }
            : {}),
        },
      },
      { allowServerOnlyTiers: true },
    );

    return {
      labId: normalizedLabId,
      domain: lab.domain,
      verified: true,
      verificationMode,
      evidence,
    };
  }

  async listDueReviews(
    accountId: string,
    locale: 'en' | 'vi' = 'en',
  ): Promise<ReviewScheduleWithRecallRecord[]> {
    const due = await this.repository.listDueReviews(accountId);
    const orgId = this.repository.findPrimaryOrgIdForAccount
      ? await this.repository.findPrimaryOrgIdForAccount(accountId)
      : null;
    const enriched = await Promise.all(
      due.map(async (item) => {
        const checkpoint =
          (await this.repository.findCheckpointBySlug?.(
            item.topicKey,
            orgId,
          )) ?? resolveFallbackCheckpoint(item.topicKey);
        const recallQuestions: PublicCheckpointQuestion[] = checkpoint.questions
          .slice(0, 2)
          .map((q) => ({
            id: q.id,
            ...(q.sectionAnchor ? { sectionAnchor: q.sectionAnchor } : {}),
            prompt: locale === 'vi' && q.promptVi ? q.promptVi : q.prompt,
            options:
              locale === 'vi' &&
              q.optionsVi &&
              q.optionsVi.length === q.options.length
                ? q.optionsVi
                : q.options,
          }));
        return {
          ...item,
          recallQuestions,
        };
      }),
    );
    return enriched;
  }

  async completeReview(
    accountId: string,
    reviewId: string,
    rating: 1 | 2 | 3 | 4,
    answers?:
      | Array<{ questionId: string; selectedIndex: number }>
      | Record<string, number>,
  ): Promise<CompleteReviewResult> {
    const existing = await this.repository.findReviewOwnedById(
      reviewId,
      accountId,
    );
    if (!existing) {
      throw new NotFoundException('Review schedule not found.');
    }

    // Active-recall verification: evaluate submitted answers against real checkpoint questions.
    const orgId = this.repository.findPrimaryOrgIdForAccount
      ? await this.repository.findPrimaryOrgIdForAccount(accountId)
      : null;
    const checkpoint =
      (await this.repository.findCheckpointBySlug?.(
        existing.topicKey,
        orgId,
      )) ?? resolveFallbackCheckpoint(existing.topicKey);
    const recallQuestions = checkpoint.questions.slice(0, 2);
    let recallPassed = false;
    if (answers !== undefined) {
      const normalizedAnswers = validateAndNormalizeAnswers(answers);
      const answerMap = new Map(
        normalizedAnswers.map((entry) => [
          entry.questionId,
          entry.selectedIndex,
        ]),
      );
      recallPassed =
        recallQuestions.length > 0 &&
        recallQuestions.every((q) => answerMap.get(q.id) === q.correctIndex);
    }

    // If learner failed active recall despite submitting a high self-rating, downgrade FSRS rating to Again (1).
    const effectiveRating: 1 | 2 | 3 | 4 =
      rating >= 3 && !recallPassed ? 1 : rating;

    const next = computeNextFsrsReview(
      {
        stabilityDays: existing.stabilityDays,
        difficulty: existing.difficulty,
        reps: existing.reps,
        lapses: existing.lapses,
        lastReviewedAt: existing.lastReviewedAt,
        createdAt: existing.createdAt,
        dueAt: existing.dueAt,
      },
      effectiveRating,
    );
    const updated = await this.repository.updateReviewSchedule(
      reviewId,
      accountId,
      next,
    );
    if (!updated) {
      throw new NotFoundException('Review schedule not found.');
    }

    // SECURITY INVARIANT (Pedagogy): VERIFIED_LATER is granted ONLY when
    // active-recall questions are answered correctly AND rating >= 3 AND elapsedDays >= 1.
    const verifiedLaterAwarded =
      rating >= 3 && recallPassed && next.elapsedDays >= 1;

    if (verifiedLaterAwarded) {
      await this.recordEvidence(
        accountId,
        {
          topicKey: existing.topicKey,
          tier: 'VERIFIED_LATER',
          sourceType: 'fsrs_review',
          sourceId: reviewId,
          score: rating === 4 ? 1 : 0.85,
          metadata: {
            rating,
            intervalDays: next.intervalDays,
            reps: next.reps,
            elapsedDays: next.elapsedDays,
            retrievability: next.retrievability,
            recallPassed: true,
          },
        },
        { allowServerOnlyTiers: true },
      );
    }

    return {
      ...updated,
      recallPassed,
      verifiedLaterAwarded,
      elapsedDays: next.elapsedDays,
      retrievability: next.retrievability,
    };
  }

  listEnrollments(accountId: string): Promise<EnrollmentRecord[]> {
    return this.repository.listEnrollments(accountId);
  }

  upsertEnrollment(
    accountId: string,
    pathId: string,
    status: EnrollmentStatus = 'ACTIVE',
  ): Promise<EnrollmentRecord> {
    return this.repository.upsertEnrollment(accountId, pathId, status);
  }
}

function validateAndNormalizeAnswers(
  answers:
    | Array<{ questionId: string; selectedIndex: number }>
    | Record<string, number>,
): Array<{ questionId: string; selectedIndex: number }> {
  if (Array.isArray(answers)) {
    if (answers.length === 0 || answers.length > MAX_CHECKPOINT_ANSWERS) {
      throw new BadRequestException(
        `answers must contain between 1 and ${MAX_CHECKPOINT_ANSWERS} entries.`,
      );
    }
    return answers.map((entry) => {
      if (
        typeof entry !== 'object' ||
        entry === null ||
        typeof entry.questionId !== 'string' ||
        entry.questionId.trim().length === 0 ||
        entry.questionId.length > 64 ||
        typeof entry.selectedIndex !== 'number' ||
        !Number.isInteger(entry.selectedIndex) ||
        entry.selectedIndex < 0 ||
        entry.selectedIndex > 10
      ) {
        throw new BadRequestException(
          'Each answer must have a valid questionId (1..64 chars) and integer selectedIndex (0..10).',
        );
      }
      return {
        questionId: entry.questionId.trim(),
        selectedIndex: entry.selectedIndex,
      };
    });
  }

  if (typeof answers === 'object' && answers !== null) {
    const entries = Object.entries(answers);
    if (entries.length === 0 || entries.length > MAX_CHECKPOINT_ANSWERS) {
      throw new BadRequestException(
        `answers must contain between 1 and ${MAX_CHECKPOINT_ANSWERS} entries.`,
      );
    }
    return entries.map(([questionId, selectedIndex]) => {
      if (
        FORBIDDEN_OBJECT_KEYS.has(questionId) ||
        questionId.trim().length === 0 ||
        questionId.length > 64 ||
        typeof selectedIndex !== 'number' ||
        !Number.isInteger(selectedIndex) ||
        selectedIndex < 0 ||
        selectedIndex > 10
      ) {
        throw new BadRequestException(
          'Each answer map entry must have a valid questionId (1..64 chars) and integer selectedIndex (0..10).',
        );
      }
      return { questionId: questionId.trim(), selectedIndex };
    });
  }

  throw new BadRequestException(
    'answers must be a non-empty array or questionId->index object.',
  );
}

export function deriveDomainFromTopicKey(topicKey: string): string {
  const cleaned = topicKey.trim().replace(/^\/+|\/+$/g, '');
  if (cleaned.startsWith('articles/')) {
    return cleaned.split('/')[1] ?? 'general';
  }
  if (cleaned.startsWith('exercise:')) {
    const id = cleaned.slice('exercise:'.length);
    const prefix = id.split('-')[0];
    if (prefix === 'go') return 'golang';
    if (prefix === 'py') return 'python';
    if (prefix === 'js') return 'javascript';
    if (prefix === 'sql') return 'databases';
    return prefix || 'practice';
  }
  if (cleaned.startsWith('lab:')) {
    const labId = cleaned.slice('lab:'.length).toLowerCase();
    return KNOWN_LAB_DEFINITIONS[labId]?.domain ?? 'kubernetes';
  }
  return cleaned.split(/[:/]/)[0] || 'general';
}
