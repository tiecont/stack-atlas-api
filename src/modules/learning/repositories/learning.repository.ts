import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import { insertDomainEventOutbox } from '../../../database/unit-of-work.service';
import {
  EVIDENCE_TIER_RANK,
  type CheckpointDefinition,
  type CheckpointQuestion,
  type CompetencyAssessmentRecord,
  type EnrollmentRecord,
  type EnrollmentStatus,
  type LearningEvidenceRecord,
  type LearningEvidenceTier,
  type ReviewScheduleRecord,
} from '../types/learning.types';

interface EnrollmentRow extends QueryResultRow {
  id: string;
  account_id: string;
  path_id: string;
  status: EnrollmentStatus;
  enrolled_at: Date | string;
  completed_at: Date | string | null;
  updated_at: Date | string;
}

interface EvidenceRow extends QueryResultRow {
  id: string;
  account_id: string;
  topic_key: string;
  tier: LearningEvidenceTier;
  source_type: string;
  source_id: string;
  score: string | number | null;
  metadata_json: Record<string, unknown>;
  recorded_at: Date | string;
}

interface CheckpointRow extends QueryResultRow {
  article_slug: string;
  title: string;
  passing_score: number;
  questions_json: CheckpointQuestion[];
}

interface ReviewRow extends QueryResultRow {
  id: string;
  account_id: string;
  topic_key: string;
  stability_days: number;
  difficulty: number;
  reps: number;
  lapses: number;
  last_reviewed_at: Date | string | null;
  due_at: Date | string;
  created_at?: Date | string;
}

interface CompetencyRow extends QueryResultRow {
  id: string;
  account_id: string;
  domain: string;
  mastery_score: string | number;
  highest_tier: LearningEvidenceTier;
  evidence_count: number;
  assessed_at: Date | string;
}

@Injectable()
export class LearningRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  async listEnrollments(accountId: string): Promise<EnrollmentRecord[]> {
    const result = await this.database.query<EnrollmentRow>(
      `SELECT id, account_id, path_id, status, enrolled_at, completed_at, updated_at
       FROM stack_atlas.enrollments
       WHERE account_id = $1
       ORDER BY enrolled_at DESC`,
      [accountId],
    );
    return result.rows.map(mapEnrollment);
  }

  async upsertEnrollment(
    accountId: string,
    pathId: string,
    status: EnrollmentStatus,
  ): Promise<EnrollmentRecord> {
    const result = await this.database.query<EnrollmentRow>(
      `INSERT INTO stack_atlas.enrollments (id, account_id, path_id, status, completed_at)
       VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'COMPLETED' THEN now() ELSE NULL END)
       ON CONFLICT (account_id, path_id) DO UPDATE
         SET status = EXCLUDED.status,
             completed_at = CASE WHEN EXCLUDED.status = 'COMPLETED' THEN now() ELSE stack_atlas.enrollments.completed_at END,
             updated_at = now()
       RETURNING id, account_id, path_id, status, enrolled_at, completed_at, updated_at`,
      [randomUUID(), accountId, pathId, status],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Enrollment upsert did not return a row.');
    return mapEnrollment(row);
  }

  async recordEvidenceAndUpdateCompetency(input: {
    accountId: string;
    topicKey: string;
    domain: string;
    tier: LearningEvidenceTier;
    sourceType: string;
    sourceId: string;
    score: number | null;
    metadata: Record<string, unknown>;
    scheduleInitialReviewAt?: Date;
  }): Promise<LearningEvidenceRecord> {
    return this.database.transaction(async (client) => {
      const metadataWithDomain = {
        ...input.metadata,
        domain: input.domain,
      };
      const inserted = await client.query<EvidenceRow>(
        `INSERT INTO stack_atlas.learning_evidence (
           id, account_id, topic_key, tier, source_type, source_id, score, metadata_json
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         RETURNING id, account_id, topic_key, tier, source_type, source_id, score, metadata_json, recorded_at`,
        [
          randomUUID(),
          input.accountId,
          input.topicKey,
          input.tier,
          input.sourceType,
          input.sourceId,
          input.score,
          JSON.stringify(metadataWithDomain),
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('Learning evidence insert returned no row.');

      const existingComp = await client.query<CompetencyRow>(
        `SELECT id, account_id, domain, mastery_score, highest_tier, evidence_count, assessed_at
         FROM stack_atlas.competency_assessments
         WHERE account_id = $1 AND domain = $2
         FOR UPDATE`,
        [input.accountId, input.domain],
      );
      const current = existingComp.rows[0];

      // Deduplicate by distinct topic_key so repeated READ/events on the same topic
      // never inflate competency_assessments.evidence_count or mastery_score.
      const escapedDomain = input.domain
        .replaceAll('\\', '\\\\')
        .replaceAll('%', '\\%')
        .replaceAll('_', '\\_');
      const exercisePrefix =
        input.domain === 'golang'
          ? 'go'
          : input.domain === 'python'
            ? 'py'
            : input.domain === 'javascript'
              ? 'js'
              : input.domain === 'databases' || input.domain === 'postgresql'
                ? 'sql'
                : null;
      const distinctStats = await client.query<{
        topic_key: string;
        tier: LearningEvidenceTier;
      }>(
        `SELECT DISTINCT topic_key, tier
         FROM stack_atlas.learning_evidence
         WHERE account_id = $1
           AND (
             metadata_json->>'domain' = $2
             OR lower(topic_key) LIKE 'articles/' || $3 || '/%' ESCAPE '\\'
             OR ($4::text IS NOT NULL AND lower(topic_key) LIKE 'exercise:' || $4 || '-%' ESCAPE '\\')
             OR lower(topic_key) = $2
             OR lower(topic_key) LIKE $2 || ':%'
           )`,
        [input.accountId, input.domain, escapedDomain, exercisePrefix],
      );
      const distinctTopics = new Set<string>(
        distinctStats.rows.map((r) => r.topic_key),
      );
      distinctTopics.add(input.topicKey);
      const nextCount = distinctTopics.size;

      let highestTier: LearningEvidenceTier =
        current?.highest_tier ?? input.tier;
      let highestRank = EVIDENCE_TIER_RANK[highestTier];
      for (const r of distinctStats.rows) {
        const rank = EVIDENCE_TIER_RANK[r.tier];
        if (rank > highestRank) {
          highestRank = rank;
          highestTier = r.tier;
        }
      }
      if (EVIDENCE_TIER_RANK[input.tier] >= highestRank) {
        highestTier = input.tier;
      }

      const masteryScore = Math.min(
        1,
        Number(
          (
            (EVIDENCE_TIER_RANK[highestTier] / 5) * 0.7 +
            Math.min(1, nextCount / 10) * 0.3
          ).toFixed(4),
        ),
      );

      await client.query(
        `INSERT INTO stack_atlas.competency_assessments (
           id, account_id, domain, mastery_score, highest_tier, evidence_count, assessed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (account_id, domain) DO UPDATE
           SET mastery_score = EXCLUDED.mastery_score,
               highest_tier = EXCLUDED.highest_tier,
               evidence_count = EXCLUDED.evidence_count,
               assessed_at = now()`,
        [
          randomUUID(),
          input.accountId,
          input.domain,
          masteryScore,
          highestTier,
          nextCount,
        ],
      );

      if (input.scheduleInitialReviewAt) {
        await client.query(
          `INSERT INTO stack_atlas.review_schedules (
             id, account_id, topic_key, stability_days, difficulty, reps, lapses, due_at
           )
           VALUES ($1, $2, $3, 1.0, 5.0, 1, 0, $4)
           ON CONFLICT (account_id, topic_key) DO NOTHING`,
          [
            randomUUID(),
            input.accountId,
            input.topicKey,
            input.scheduleInitialReviewAt,
          ],
        );
      }

      await client.query(
        `SELECT set_config('app.current_account_id', $1, true)`,
        [input.accountId],
      );
      const outboxEventType =
        input.tier === 'CHECKPOINT_PASSED'
          ? 'learning.checkpoint_passed.v1'
          : input.tier === 'VERIFIED_LATER'
            ? 'learning.review_completed.v1'
            : 'learning.evidence_recorded.v1';
      await insertDomainEventOutbox(client, {
        eventType: outboxEventType,
        aggregateType: 'learning_evidence',
        aggregateId: row.id,
        actorAccountId: input.accountId,
        payload: {
          evidenceId: row.id,
          topicKey: input.topicKey,
          domain: input.domain,
          tier: input.tier,
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          score: input.score,
        },
      });

      return mapEvidence(row);
    });
  }

  async listEvidence(
    accountId: string,
    limit = 100,
  ): Promise<LearningEvidenceRecord[]> {
    const result = await this.database.query<EvidenceRow>(
      `SELECT id, account_id, topic_key, tier, source_type, source_id, score, metadata_json, recorded_at
       FROM stack_atlas.learning_evidence
       WHERE account_id = $1
       ORDER BY recorded_at DESC
       LIMIT $2`,
      [accountId, limit],
    );
    return result.rows.map(mapEvidence);
  }

  async listCompetencies(
    accountId: string,
  ): Promise<CompetencyAssessmentRecord[]> {
    const result = await this.database.query<CompetencyRow>(
      `SELECT id, account_id, domain, mastery_score, highest_tier, evidence_count, assessed_at
       FROM stack_atlas.competency_assessments
       WHERE account_id = $1
       ORDER BY mastery_score DESC, domain ASC`,
      [accountId],
    );
    return result.rows.map(mapCompetency);
  }

  async findPrimaryOrgIdForAccount(accountId: string): Promise<string | null> {
    return this.database.transaction(async (client) => {
      await client.query(`SELECT set_config('app.rls_bypass', 'on', true)`);
      const res = await client.query<{ org_id: string }>(
        `SELECT org_id
         FROM stack_atlas.org_memberships
         WHERE user_id = $1 AND status = 'ACTIVE'
         ORDER BY created_at ASC
         LIMIT 1`,
        [accountId],
      );
      return res.rows[0]?.org_id ?? null;
    });
  }

  /**
   * Resolves the highest-precedence published checkpoint for `articleSlug` with
   * explicit transaction-local `app.current_org_id` RLS scoping (`P2-4`) so org-private
   * checkpoints are readable under `NOSUPERUSER NOBYPASSRLS`.
   */
  async findCheckpointBySlug(
    articleSlug: string,
    orgId?: string | null,
  ): Promise<CheckpointDefinition | null> {
    return this.database.transaction(async (client) => {
      await client.query(
        `SELECT set_config('app.rls_bypass', 'off', true),
                set_config('app.current_org_id', $1, true)`,
        [orgId ?? ''],
      );
      const result = await client.query<CheckpointRow>(
        `SELECT article_slug, title, passing_score, questions_json
         FROM stack_atlas.checkpoints
         WHERE article_slug = $1
           AND status = 'PUBLISHED'
         ORDER BY (org_id IS NOT NULL) DESC, version DESC
         LIMIT 1`,
        [articleSlug],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        articleSlug: row.article_slug,
        title: row.title,
        passingScore: row.passing_score,
        questions: row.questions_json,
      };
    });
  }

  async listDueReviews(
    accountId: string,
    limit = 50,
  ): Promise<ReviewScheduleRecord[]> {
    const result = await this.database.query<ReviewRow>(
      `SELECT id, account_id, topic_key, stability_days, difficulty, reps, lapses, last_reviewed_at, due_at, created_at
       FROM stack_atlas.review_schedules
       WHERE account_id = $1
         AND due_at <= now()
       ORDER BY due_at ASC
       LIMIT $2`,
      [accountId, limit],
    );
    return result.rows.map(mapReview);
  }

  async findReviewOwnedById(
    reviewId: string,
    accountId: string,
  ): Promise<ReviewScheduleRecord | null> {
    const result = await this.database.query<ReviewRow>(
      `SELECT id, account_id, topic_key, stability_days, difficulty, reps, lapses, last_reviewed_at, due_at, created_at
       FROM stack_atlas.review_schedules
       WHERE id = $1 AND account_id = $2`,
      [reviewId, accountId],
    );
    const row = result.rows[0];
    return row ? mapReview(row) : null;
  }

  async updateReviewSchedule(
    reviewId: string,
    accountId: string,
    next: {
      stabilityDays: number;
      difficulty: number;
      reps: number;
      lapses: number;
      dueAt: Date;
    },
  ): Promise<ReviewScheduleRecord | null> {
    const result = await this.database.query<ReviewRow>(
      `UPDATE stack_atlas.review_schedules
       SET stability_days = $3,
           difficulty = $4,
           reps = $5,
           lapses = $6,
           last_reviewed_at = now(),
           due_at = $7,
           updated_at = now()
       WHERE id = $1 AND account_id = $2
       RETURNING id, account_id, topic_key, stability_days, difficulty, reps, lapses, last_reviewed_at, due_at, created_at`,
      [
        reviewId,
        accountId,
        next.stabilityDays,
        next.difficulty,
        next.reps,
        next.lapses,
        next.dueAt,
      ],
    );
    const row = result.rows[0];
    return row ? mapReview(row) : null;
  }
}

function mapEnrollment(row: EnrollmentRow): EnrollmentRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    pathId: row.path_id,
    status: row.status,
    enrolledAt: new Date(row.enrolled_at),
    completedAt: row.completed_at ? new Date(row.completed_at) : null,
    updatedAt: new Date(row.updated_at),
  };
}

function mapEvidence(row: EvidenceRow): LearningEvidenceRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    topicKey: row.topic_key,
    tier: row.tier,
    sourceType: row.source_type,
    sourceId: row.source_id,
    score: row.score === null ? null : Number(row.score),
    metadata: row.metadata_json ?? {},
    recordedAt: new Date(row.recorded_at),
  };
}

function mapReview(row: ReviewRow): ReviewScheduleRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    topicKey: row.topic_key,
    stabilityDays: Number(row.stability_days),
    difficulty: Number(row.difficulty),
    reps: row.reps,
    lapses: row.lapses,
    lastReviewedAt: row.last_reviewed_at
      ? new Date(row.last_reviewed_at)
      : null,
    dueAt: new Date(row.due_at),
    ...(row.created_at ? { createdAt: new Date(row.created_at) } : {}),
  };
}

function mapCompetency(row: CompetencyRow): CompetencyAssessmentRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    domain: row.domain,
    masteryScore: Number(row.mastery_score),
    highestTier: row.highest_tier,
    evidenceCount: row.evidence_count,
    assessedAt: new Date(row.assessed_at),
  };
}
