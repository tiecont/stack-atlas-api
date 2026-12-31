import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { UnitOfWorkService } from '../../../database/unit-of-work.service';
import {
  computeStreakDays,
  recomputeDashboardProjectionWithClient,
} from '../../notifications/helpers/cqrs-projectors';
import { TenantContextService } from '../../organizations/services/tenant-context.service';
import type {
  UpsertBookmarkDto,
  UpsertStudyNoteDto,
  WorkspaceTargetType,
} from '../dto/learner-workspace.dto';

export interface LearnerDashboardProjectionRecord {
  accountId: string;
  currentStreakDays: number;
  longestStreakDays: number;
  lastActivityDate: string | null;
  totalEvidenceCount: number;
  masteredDomainsCount: number;
  passedExercisesCount: number;
  dueReviewsCount: number;
  unreadNotificationsCount: number;
  bookmarksCount: number;
  notesCount: number;
  unlockedCertificates: Array<Record<string, unknown>>;
  activeEnrollments: Array<Record<string, unknown>>;
  lastProjectedEventSeq: number;
  projectedAt: string;
}

export interface ActivityHeatmapDayRecord {
  date: string;
  articlesReadCount: number;
  checkpointsPassedCount: number;
  exercisesPassedCount: number;
  reviewsCompletedCount: number;
  scratchpadRunsCount: number;
  activeMinutesEstimate: number;
  xpPoints: number;
  totalActions: number;
}

export interface BookmarkRecord {
  id: string;
  accountId: string;
  targetType: WorkspaceTargetType;
  targetSlug: string;
  titleSnapshot: string;
  folderTag: string;
  createdAt: string;
}

export interface StudyNoteRecord {
  id: string;
  accountId: string;
  targetType: WorkspaceTargetType;
  targetSlug: string;
  markdownBody: string;
  pinned: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

interface DashboardProjectionRow extends QueryResultRow {
  account_id: string;
  current_streak_days: number;
  longest_streak_days: number;
  last_activity_date: Date | string | null;
  total_evidence_count: number;
  mastered_domains_count: number;
  passed_exercises_count: number;
  due_reviews_count: number;
  unread_notifications_count: number;
  bookmarks_count: number;
  notes_count: number;
  unlocked_certificates_json: Array<Record<string, unknown>>;
  active_enrollments_json: Array<Record<string, unknown>>;
  last_projected_event_seq: string | number;
  projected_at: Date | string;
}

interface HeatmapRow extends QueryResultRow {
  activity_date: string;
  articles_read_count: number;
  checkpoints_passed_count: number;
  exercises_passed_count: number;
  reviews_completed_count: number;
  scratchpad_runs_count: number;
  active_minutes_estimate: number;
  xp_points: number;
}

interface BookmarkRow extends QueryResultRow {
  id: string;
  account_id: string;
  target_type: WorkspaceTargetType;
  target_slug: string;
  title_snapshot: string;
  folder_tag: string;
  created_at: Date | string;
}

interface StudyNoteRow extends QueryResultRow {
  id: string;
  account_id: string;
  target_type: WorkspaceTargetType;
  target_slug: string;
  markdown_body: string;
  pinned: boolean;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

@Injectable()
export class LearnerWorkspaceRepository {
  constructor(
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
    @Inject(UnitOfWorkService)
    private readonly uow: UnitOfWorkService,
  ) {}

  async getDashboardProjection(
    accountId: string,
  ): Promise<LearnerDashboardProjectionRecord> {
    const existing = await this.tenantContext.runInAccountContext(
      accountId,
      async (client) => {
        const res = await client.query<DashboardProjectionRow>(
          `SELECT account_id, current_streak_days, longest_streak_days, last_activity_date,
                  total_evidence_count, mastered_domains_count, passed_exercises_count,
                  due_reviews_count, unread_notifications_count, bookmarks_count, notes_count,
                  unlocked_certificates_json, active_enrollments_json,
                  last_projected_event_seq, projected_at
           FROM stack_atlas.learner_dashboard_projections
           WHERE account_id = $1`,
          [accountId],
        );
        return res.rows[0] ?? null;
      },
    );

    if (existing) {
      return mapDashboardRow(existing);
    }

    // Auto-hydrate on first visit so dashboard is immediately accurate even before any event relays.
    const hydrated = await this.tenantContext.runWithSystemBypass(
      async (client) => {
        await recomputeDashboardProjectionWithClient(client, accountId, 0);
        const res = await client.query<DashboardProjectionRow>(
          `SELECT account_id, current_streak_days, longest_streak_days, last_activity_date,
                  total_evidence_count, mastered_domains_count, passed_exercises_count,
                  due_reviews_count, unread_notifications_count, bookmarks_count, notes_count,
                  unlocked_certificates_json, active_enrollments_json,
                  last_projected_event_seq, projected_at
           FROM stack_atlas.learner_dashboard_projections
           WHERE account_id = $1`,
          [accountId],
        );
        return res.rows[0]!;
      },
    );
    return mapDashboardRow(hydrated);
  }

  async getActivityHeatmap(
    accountId: string,
    days = 365,
  ): Promise<{
    days: ActivityHeatmapDayRecord[];
    currentStreakDays: number;
    longestStreakDays: number;
    lastActivityDate: string | null;
    totalXp: number;
    activeDaysCount: number;
  }> {
    const clampedDays = Math.min(365, Math.max(7, Math.trunc(days)));
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const res = await client.query<HeatmapRow>(
        `SELECT to_char(activity_date, 'YYYY-MM-DD') AS activity_date,
                articles_read_count, checkpoints_passed_count,
                exercises_passed_count, reviews_completed_count,
                scratchpad_runs_count, active_minutes_estimate, xp_points
         FROM stack_atlas.learner_daily_activity
         WHERE account_id = $1
           AND activity_date >= current_date - ($2::integer * interval '1 day')
         ORDER BY activity_date ASC`,
        [accountId, clampedDays],
      );

      const mapped: ActivityHeatmapDayRecord[] = res.rows.map((row) => {
        const totalActions =
          row.articles_read_count +
          row.checkpoints_passed_count +
          row.exercises_passed_count +
          row.reviews_completed_count +
          row.scratchpad_runs_count;
        return {
          date: row.activity_date,
          articlesReadCount: row.articles_read_count,
          checkpointsPassedCount: row.checkpoints_passed_count,
          exercisesPassedCount: row.exercises_passed_count,
          reviewsCompletedCount: row.reviews_completed_count,
          scratchpadRunsCount: row.scratchpad_runs_count,
          activeMinutesEstimate: row.active_minutes_estimate,
          xpPoints: row.xp_points,
          totalActions,
        };
      });

      const activeDates = mapped
        .filter((d) => d.totalActions > 0)
        .map((d) => d.date);
      const streak = computeStreakDays(activeDates);
      const totalXp = mapped.reduce((sum, d) => sum + d.xpPoints, 0);

      return {
        days: mapped,
        currentStreakDays: streak.currentStreakDays,
        longestStreakDays: streak.longestStreakDays,
        lastActivityDate: streak.lastActivityDate,
        totalXp,
        activeDaysCount: activeDates.length,
      };
    });
  }

  async listBookmarks(
    accountId: string,
    folderTag?: string,
  ): Promise<BookmarkRecord[]> {
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const res = await client.query<BookmarkRow>(
        folderTag
          ? `SELECT id, account_id, target_type, target_slug, title_snapshot, folder_tag, created_at
             FROM stack_atlas.bookmarks
             WHERE account_id = $1 AND folder_tag = $2
             ORDER BY created_at DESC`
          : `SELECT id, account_id, target_type, target_slug, title_snapshot, folder_tag, created_at
             FROM stack_atlas.bookmarks
             WHERE account_id = $1
             ORDER BY created_at DESC`,
        folderTag ? [accountId, folderTag] : [accountId],
      );
      return res.rows.map(mapBookmarkRow);
    });
  }

  async upsertBookmark(
    accountId: string,
    input: UpsertBookmarkDto,
  ): Promise<BookmarkRecord> {
    return this.uow.runInTransaction({ accountId }, async (tx) => {
      const folderTag = input.folderTag?.trim() || 'saved';
      const res = await tx.client.query<BookmarkRow>(
        `INSERT INTO stack_atlas.bookmarks (
           id, account_id, target_type, target_slug, title_snapshot, folder_tag
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (account_id, target_type, target_slug) DO UPDATE SET
           title_snapshot = EXCLUDED.title_snapshot,
           folder_tag = EXCLUDED.folder_tag
         RETURNING id, account_id, target_type, target_slug, title_snapshot, folder_tag, created_at`,
        [
          randomUUID(),
          accountId,
          input.targetType,
          input.targetSlug.trim(),
          input.titleSnapshot.trim(),
          folderTag,
        ],
      );
      const record = mapBookmarkRow(res.rows[0]!);
      await tx.publishDomainEvent({
        eventType: 'workspace.bookmark_toggled.v1',
        aggregateType: 'bookmark',
        aggregateId: record.id,
        payload: {
          action: 'upserted',
          targetType: record.targetType,
          targetSlug: record.targetSlug,
          folderTag: record.folderTag,
        },
      });
      return record;
    });
  }

  async deleteBookmark(
    accountId: string,
    filter: { id?: string; targetType?: string; targetSlug?: string },
  ): Promise<boolean> {
    return this.uow.runInTransaction({ accountId }, async (tx) => {
      let deletedId: string | null = null;
      if (filter.id) {
        const res = await tx.client.query<{ id: string }>(
          `DELETE FROM stack_atlas.bookmarks
           WHERE id = $1 AND account_id = $2
           RETURNING id`,
          [filter.id, accountId],
        );
        deletedId = res.rows[0]?.id ?? null;
      } else if (filter.targetType && filter.targetSlug) {
        const res = await tx.client.query<{ id: string }>(
          `DELETE FROM stack_atlas.bookmarks
           WHERE account_id = $1 AND target_type = $2 AND target_slug = $3
           RETURNING id`,
          [accountId, filter.targetType, filter.targetSlug],
        );
        deletedId = res.rows[0]?.id ?? null;
      }

      if (deletedId) {
        await tx.publishDomainEvent({
          eventType: 'workspace.bookmark_toggled.v1',
          aggregateType: 'bookmark',
          aggregateId: deletedId,
          payload: {
            action: 'deleted',
            id: deletedId,
            targetType: filter.targetType ?? null,
            targetSlug: filter.targetSlug ?? null,
          },
        });
      }
      return deletedId !== null;
    });
  }

  async listNotes(
    accountId: string,
    filter?: { targetType?: string; targetSlug?: string },
  ): Promise<StudyNoteRecord[]> {
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const params: unknown[] = [accountId];
      const clauses = ['account_id = $1'];
      if (filter?.targetType) {
        params.push(filter.targetType);
        clauses.push(`target_type = $${params.length}`);
      }
      if (filter?.targetSlug) {
        params.push(filter.targetSlug);
        clauses.push(`target_slug = $${params.length}`);
      }
      const res = await client.query<StudyNoteRow>(
        `SELECT id, account_id, target_type, target_slug, markdown_body,
                pinned, version, created_at, updated_at
         FROM stack_atlas.study_notes
         WHERE ${clauses.join(' AND ')}
         ORDER BY pinned DESC, updated_at DESC`,
        params,
      );
      return res.rows.map(mapStudyNoteRow);
    });
  }

  async upsertNote(
    accountId: string,
    input: UpsertStudyNoteDto,
  ): Promise<
    | { conflict: true; currentVersion: number; note: StudyNoteRecord }
    | { conflict: false; note: StudyNoteRecord }
  > {
    return this.uow.runInTransaction({ accountId }, async (tx) => {
      const targetSlug = input.targetSlug.trim();
      const existingRes = await tx.client.query<StudyNoteRow>(
        `SELECT id, account_id, target_type, target_slug, markdown_body,
                pinned, version, created_at, updated_at
         FROM stack_atlas.study_notes
         WHERE account_id = $1 AND target_type = $2 AND target_slug = $3
         FOR UPDATE`,
        [accountId, input.targetType, targetSlug],
      );
      const existing = existingRes.rows[0];

      if (existing) {
        if (
          input.expectedVersion !== undefined &&
          existing.version !== input.expectedVersion
        ) {
          return {
            conflict: true,
            currentVersion: existing.version,
            note: mapStudyNoteRow(existing),
          };
        }
        const updatedRes = await tx.client.query<StudyNoteRow>(
          `UPDATE stack_atlas.study_notes
           SET markdown_body = $2,
               pinned = COALESCE($3, pinned),
               version = version + 1,
               updated_at = now()
           WHERE id = $1
           RETURNING id, account_id, target_type, target_slug, markdown_body,
                     pinned, version, created_at, updated_at`,
          [
            existing.id,
            input.markdownBody,
            input.pinned !== undefined ? input.pinned : null,
          ],
        );
        const note = mapStudyNoteRow(updatedRes.rows[0]!);
        await tx.publishDomainEvent({
          eventType: 'workspace.study_note_saved.v1',
          aggregateType: 'study_note',
          aggregateId: note.id,
          payload: {
            targetType: note.targetType,
            targetSlug: note.targetSlug,
            version: note.version,
          },
        });
        return { conflict: false, note };
      }

      const insertedRes = await tx.client.query<StudyNoteRow>(
        `INSERT INTO stack_atlas.study_notes (
           id, account_id, target_type, target_slug, markdown_body, pinned, version
         )
         VALUES ($1, $2, $3, $4, $5, $6, 1)
         RETURNING id, account_id, target_type, target_slug, markdown_body,
                   pinned, version, created_at, updated_at`,
        [
          randomUUID(),
          accountId,
          input.targetType,
          targetSlug,
          input.markdownBody,
          input.pinned ?? false,
        ],
      );
      const note = mapStudyNoteRow(insertedRes.rows[0]!);
      await tx.publishDomainEvent({
        eventType: 'workspace.study_note_saved.v1',
        aggregateType: 'study_note',
        aggregateId: note.id,
        payload: {
          targetType: note.targetType,
          targetSlug: note.targetSlug,
          version: note.version,
        },
      });
      return { conflict: false, note };
    });
  }

  async deleteNote(
    accountId: string,
    filter: { id?: string; targetType?: string; targetSlug?: string },
  ): Promise<boolean> {
    return this.uow.runInTransaction({ accountId }, async (tx) => {
      let deletedId: string | null = null;
      if (filter.id) {
        const res = await tx.client.query<{ id: string }>(
          `DELETE FROM stack_atlas.study_notes
           WHERE id = $1 AND account_id = $2
           RETURNING id`,
          [filter.id, accountId],
        );
        deletedId = res.rows[0]?.id ?? null;
      } else if (filter.targetType && filter.targetSlug) {
        const res = await tx.client.query<{ id: string }>(
          `DELETE FROM stack_atlas.study_notes
           WHERE account_id = $1 AND target_type = $2 AND target_slug = $3
           RETURNING id`,
          [accountId, filter.targetType, filter.targetSlug],
        );
        deletedId = res.rows[0]?.id ?? null;
      }
      if (deletedId) {
        await tx.publishDomainEvent({
          eventType: 'workspace.study_note_saved.v1',
          aggregateType: 'study_note',
          aggregateId: deletedId,
          payload: { action: 'deleted', id: deletedId },
        });
      }
      return deletedId !== null;
    });
  }
}

function mapDashboardRow(
  row: DashboardProjectionRow,
): LearnerDashboardProjectionRecord {
  return {
    accountId: row.account_id,
    currentStreakDays: Number(row.current_streak_days),
    longestStreakDays: Number(row.longest_streak_days),
    lastActivityDate: row.last_activity_date
      ? typeof row.last_activity_date === 'string'
        ? row.last_activity_date.slice(0, 10)
        : row.last_activity_date.toISOString().slice(0, 10)
      : null,
    totalEvidenceCount: Number(row.total_evidence_count),
    masteredDomainsCount: Number(row.mastered_domains_count),
    passedExercisesCount: Number(row.passed_exercises_count),
    dueReviewsCount: Number(row.due_reviews_count),
    unreadNotificationsCount: Number(row.unread_notifications_count),
    bookmarksCount: Number(row.bookmarks_count),
    notesCount: Number(row.notes_count),
    unlockedCertificates: Array.isArray(row.unlocked_certificates_json)
      ? row.unlocked_certificates_json
      : [],
    activeEnrollments: Array.isArray(row.active_enrollments_json)
      ? row.active_enrollments_json
      : [],
    lastProjectedEventSeq: Number(row.last_projected_event_seq),
    projectedAt: new Date(row.projected_at).toISOString(),
  };
}

function mapBookmarkRow(row: BookmarkRow): BookmarkRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    targetType: row.target_type,
    targetSlug: row.target_slug,
    titleSnapshot: row.title_snapshot,
    folderTag: row.folder_tag,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapStudyNoteRow(row: StudyNoteRow): StudyNoteRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    targetType: row.target_type,
    targetSlug: row.target_slug,
    markdownBody: row.markdown_body,
    pinned: Boolean(row.pinned),
    version: Number(row.version),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}
