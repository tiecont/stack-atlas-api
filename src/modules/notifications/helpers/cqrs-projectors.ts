import type { PoolClient } from 'pg';
import type { AuditRepository } from '../../audit/repositories/audit.repository';
import type { AuditOutcome } from '../../audit/types/audit.types';
import type {
  NotificationCategory,
  NotificationsRepository,
} from '../repositories/notifications.repository';
import type { NotificationsService } from '../services/notifications.service';
import type {
  DomainEventConsumer,
  DomainOutboxRowRecord,
} from '../types/notifications.types';

export interface StreakComputation {
  currentStreakDays: number;
  longestStreakDays: number;
  lastActivityDate: string | null;
}

/**
 * Computes current & longest daily streaks from distinct `YYYY-MM-DD` activity dates.
 */
export function computeStreakDays(
  isoDates: readonly string[],
  referenceTodayIso?: string,
): StreakComputation {
  const uniqueSorted = [...new Set(isoDates.filter(Boolean))].sort();
  if (uniqueSorted.length === 0) {
    return {
      currentStreakDays: 0,
      longestStreakDays: 0,
      lastActivityDate: null,
    };
  }

  let longest = 1;
  let running = 1;
  for (let i = 1; i < uniqueSorted.length; i += 1) {
    const prevMs = Date.parse(`${uniqueSorted[i - 1]}T00:00:00.000Z`);
    const curMs = Date.parse(`${uniqueSorted[i]}T00:00:00.000Z`);
    const diffDays = Math.round((curMs - prevMs) / 86_400_000);
    if (diffDays === 1) {
      running += 1;
      if (running > longest) longest = running;
    } else if (diffDays > 1) {
      running = 1;
    }
  }

  const lastDate = uniqueSorted[uniqueSorted.length - 1]!;
  const todayIso = referenceTodayIso ?? new Date().toISOString().slice(0, 10);
  const gapFromToday = Math.round(
    (Date.parse(`${todayIso}T00:00:00.000Z`) -
      Date.parse(`${lastDate}T00:00:00.000Z`)) /
      86_400_000,
  );
  // Streak remains active if the learner was active today (gap = 0) or yesterday (gap = 1).
  const currentStreakDays = gapFromToday <= 1 ? running : 0;

  return {
    currentStreakDays,
    longestStreakDays: longest,
    lastActivityDate: lastDate,
  };
}

/**
 * Recomputes and upserts `stack_atlas.learner_dashboard_projections` inside an active
 * TX client (shared by `dashboard-projector` and on-miss hydration).
 */
export async function recomputeDashboardProjectionWithClient(
  client: PoolClient,
  accountId: string,
  eventSeq = 0,
): Promise<void> {
  const [
    activityDatesRes,
    evidenceRes,
    masteredRes,
    passedExRes,
    dueReviewsRes,
    unreadNotifRes,
    bookmarksRes,
    notesRes,
    certsRes,
    enrollmentsRes,
  ] = await Promise.all([
    client.query<{ activity_date: string }>(
      `SELECT to_char(activity_date, 'YYYY-MM-DD') AS activity_date
       FROM stack_atlas.learner_daily_activity
       WHERE account_id = $1
         AND (
           articles_read_count > 0 OR checkpoints_passed_count > 0
           OR exercises_passed_count > 0 OR reviews_completed_count > 0
           OR scratchpad_runs_count > 0
         )
       ORDER BY activity_date DESC
       LIMIT 400`,
      [accountId],
    ),
    client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM stack_atlas.learning_evidence
       WHERE account_id = $1`,
      [accountId],
    ),
    client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM stack_atlas.competency_assessments
       WHERE account_id = $1 AND mastery_score >= 0.7`,
      [accountId],
    ),
    client.query<{ count: number }>(
      `SELECT COUNT(DISTINCT exercise_id)::int AS count
       FROM stack_atlas.submissions
       WHERE account_id = $1
         AND status = 'PASSED'
         AND execution_mode = 'graded'`,
      [accountId],
    ),
    client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM stack_atlas.review_schedules
       WHERE account_id = $1 AND due_at <= now()`,
      [accountId],
    ),
    client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM stack_atlas.notifications
       WHERE account_id = $1 AND read_at IS NULL AND archived_at IS NULL`,
      [accountId],
    ),
    client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM stack_atlas.bookmarks
       WHERE account_id = $1`,
      [accountId],
    ),
    client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM stack_atlas.study_notes
       WHERE account_id = $1`,
      [accountId],
    ),
    client.query<{
      id: string;
      credential_type: string;
      subject_slug: string;
      subject_title: string;
      issued_at: Date;
    }>(
      `SELECT id, credential_type, subject_slug, subject_title, issued_at
       FROM stack_atlas.skill_certificates
       WHERE account_id = $1 AND revoked_at IS NULL
       ORDER BY issued_at DESC
       LIMIT 20`,
      [accountId],
    ),
    client.query<{
      path_id: string;
      status: string;
      enrolled_at: Date;
      updated_at: Date;
    }>(
      `SELECT path_id, status, enrolled_at, updated_at
       FROM stack_atlas.enrollments
       WHERE account_id = $1
       ORDER BY updated_at DESC
       LIMIT 12`,
      [accountId],
    ),
  ]);

  const streak = computeStreakDays(
    activityDatesRes.rows.map((r) => r.activity_date),
  );
  const certsJson = certsRes.rows.map((row) => ({
    id: row.id,
    credentialType: row.credential_type,
    subjectSlug: row.subject_slug,
    subjectTitle: row.subject_title,
    issuedAt: new Date(row.issued_at).toISOString(),
  }));
  const enrollmentsJson = enrollmentsRes.rows.map((row) => ({
    pathId: row.path_id,
    status: row.status,
    enrolledAt: new Date(row.enrolled_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));

  await client.query(
    `INSERT INTO stack_atlas.learner_dashboard_projections (
       account_id, current_streak_days, longest_streak_days, last_activity_date,
       total_evidence_count, mastered_domains_count, passed_exercises_count,
       due_reviews_count, unread_notifications_count, bookmarks_count, notes_count,
       unlocked_certificates_json, active_enrollments_json,
       last_projected_event_seq, projected_at
     )
     VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14::bigint, now())
     ON CONFLICT (account_id) DO UPDATE SET
       current_streak_days = EXCLUDED.current_streak_days,
       longest_streak_days = EXCLUDED.longest_streak_days,
       last_activity_date = EXCLUDED.last_activity_date,
       total_evidence_count = EXCLUDED.total_evidence_count,
       mastered_domains_count = EXCLUDED.mastered_domains_count,
       passed_exercises_count = EXCLUDED.passed_exercises_count,
       due_reviews_count = EXCLUDED.due_reviews_count,
       unread_notifications_count = EXCLUDED.unread_notifications_count,
       bookmarks_count = EXCLUDED.bookmarks_count,
       notes_count = EXCLUDED.notes_count,
       unlocked_certificates_json = EXCLUDED.unlocked_certificates_json,
       active_enrollments_json = EXCLUDED.active_enrollments_json,
       last_projected_event_seq = GREATEST(
         stack_atlas.learner_dashboard_projections.last_projected_event_seq,
         EXCLUDED.last_projected_event_seq
       ),
       projected_at = now()`,
    [
      accountId,
      streak.currentStreakDays,
      streak.longestStreakDays,
      streak.lastActivityDate,
      evidenceRes.rows[0]?.count ?? 0,
      masteredRes.rows[0]?.count ?? 0,
      passedExRes.rows[0]?.count ?? 0,
      dueReviewsRes.rows[0]?.count ?? 0,
      unreadNotifRes.rows[0]?.count ?? 0,
      bookmarksRes.rows[0]?.count ?? 0,
      notesRes.rows[0]?.count ?? 0,
      JSON.stringify(certsJson),
      JSON.stringify(enrollmentsJson),
      String(eventSeq),
    ],
  );
}

/** Consumer 1: Updates `stack_atlas.learner_daily_activity` heatmap buckets. */
export function createActivityHeatmapProjectorConsumer(): DomainEventConsumer {
  return {
    name: 'activity-heatmap-projector',
    eventTypes: [
      'execution.submission_completed.v1',
      'learning.checkpoint_passed.v1',
      'learning.review_completed.v1',
      'learning.evidence_recorded.v1',
    ],
    lockByAccount: true,
    async handle(
      event: DomainOutboxRowRecord,
      client: PoolClient,
    ): Promise<void> {
      const accountId = event.actorAccountId;
      if (!accountId) return;

      const activityDate = event.occurredAt.toISOString().slice(0, 10);
      let articlesRead = 0;
      let checkpointsPassed = 0;
      let exercisesPassed = 0;
      let reviewsCompleted = 0;
      let scratchpadRuns = 0;
      let minutes = 0;
      let xp = 0;

      if (event.eventType === 'execution.submission_completed.v1') {
        const mode = event.payload['executionMode'];
        const status = event.payload['status'];
        if (mode === 'scratchpad') {
          scratchpadRuns = 1;
          minutes = 3;
          xp = 5;
        } else if (status === 'PASSED') {
          exercisesPassed = 1;
          minutes = 10;
          xp = 25;
        } else {
          minutes = 2;
          xp = 2;
        }
      } else if (event.eventType === 'learning.checkpoint_passed.v1') {
        checkpointsPassed = 1;
        minutes = 5;
        xp = 15;
      } else if (event.eventType === 'learning.review_completed.v1') {
        reviewsCompleted = 1;
        minutes = 3;
        xp = 10;
      } else if (event.eventType === 'learning.evidence_recorded.v1') {
        if (event.payload['tier'] === 'READ') {
          articlesRead = 1;
          minutes = 5;
          xp = 5;
        } else {
          return;
        }
      }

      await client.query(
        `INSERT INTO stack_atlas.learner_daily_activity (
           account_id, activity_date, articles_read_count, checkpoints_passed_count,
           exercises_passed_count, reviews_completed_count, scratchpad_runs_count,
           active_minutes_estimate, xp_points, updated_at
         )
         VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, now())
         ON CONFLICT (account_id, activity_date) DO UPDATE SET
           articles_read_count = stack_atlas.learner_daily_activity.articles_read_count + EXCLUDED.articles_read_count,
           checkpoints_passed_count = stack_atlas.learner_daily_activity.checkpoints_passed_count + EXCLUDED.checkpoints_passed_count,
           exercises_passed_count = stack_atlas.learner_daily_activity.exercises_passed_count + EXCLUDED.exercises_passed_count,
           reviews_completed_count = stack_atlas.learner_daily_activity.reviews_completed_count + EXCLUDED.reviews_completed_count,
           scratchpad_runs_count = stack_atlas.learner_daily_activity.scratchpad_runs_count + EXCLUDED.scratchpad_runs_count,
           active_minutes_estimate = stack_atlas.learner_daily_activity.active_minutes_estimate + EXCLUDED.active_minutes_estimate,
           xp_points = stack_atlas.learner_daily_activity.xp_points + EXCLUDED.xp_points,
           updated_at = now()`,
        [
          accountId,
          activityDate,
          articlesRead,
          checkpointsPassed,
          exercisesPassed,
          reviewsCompleted,
          scratchpadRuns,
          minutes,
          xp,
        ],
      );
    },
  };
}

/** Consumer 2: Maintains `stack_atlas.learner_dashboard_projections` CQRS read model. */
export function createDashboardProjectorConsumer(): DomainEventConsumer {
  return {
    name: 'dashboard-projector',
    eventTypes: [
      'execution.submission_completed.v1',
      'learning.checkpoint_passed.v1',
      'learning.review_completed.v1',
      'learning.evidence_recorded.v1',
      'workspace.bookmark_toggled.v1',
      'workspace.study_note_saved.v1',
      'credentials.certificate_issued.v1',
      'credentials.certificate_unlocked.v1',
      'identity.profile_updated.v1',
      'tenant.organization_invitation_accepted.v1',
    ],
    lockByAccount: true,
    async handle(
      event: DomainOutboxRowRecord,
      client: PoolClient,
    ): Promise<void> {
      const accountId = event.actorAccountId;
      if (!accountId) return;
      const seqNum = Number.parseInt(event.seq, 10);
      await recomputeDashboardProjectionWithClient(
        client,
        accountId,
        Number.isFinite(seqNum) ? seqNum : 0,
      );
    },
  };
}

/** Consumer 3: Maintains `stack_atlas.org_cohort_analytics_projections` read model. */
export function createOrgAnalyticsProjectorConsumer(): DomainEventConsumer {
  return {
    name: 'org-analytics-projector',
    eventTypes: [
      'execution.submission_completed.v1',
      'learning.checkpoint_passed.v1',
      'learning.review_completed.v1',
      'tenant.organization_invitation_accepted.v1',
      'tenant.governance_updated.v1',
      'audit.org.member_added.v1',
      'audit.org.member_removed.v1',
    ],
    lockByAccount: false,
    async handle(
      event: DomainOutboxRowRecord,
      client: PoolClient,
    ): Promise<void> {
      const orgId = event.orgId;
      if (!orgId) return;

      const [membersRes, submissionsRes, dueReviewsRes, evidenceRes, teamsRes] =
        await Promise.all([
          client.query<{ total: number; active_learners: number }>(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (
                      WHERE EXISTS (
                        SELECT 1 FROM stack_atlas.learning_evidence le
                        WHERE le.account_id = m.user_id
                          AND le.recorded_at >= now() - interval '30 days'
                      )
                    )::int AS active_learners
             FROM stack_atlas.org_memberships m
             WHERE m.org_id = $1 AND m.status = 'ACTIVE'`,
            [orgId],
          ),
          client.query<{ total: number; passed: number }>(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE s.status = 'PASSED')::int AS passed
             FROM stack_atlas.submissions s
             JOIN stack_atlas.org_memberships m
               ON m.user_id = s.account_id AND m.org_id = $1 AND m.status = 'ACTIVE'
             WHERE s.execution_mode = 'graded'`,
            [orgId],
          ),
          client.query<{ count: number }>(
            `SELECT COUNT(*)::int AS count
             FROM stack_atlas.review_schedules r
             JOIN stack_atlas.org_memberships m
               ON m.user_id = r.account_id AND m.org_id = $1 AND m.status = 'ACTIVE'
             WHERE r.due_at <= now()`,
            [orgId],
          ),
          client.query<{ tier: string; count: number }>(
            `SELECT le.tier, COUNT(*)::int AS count
             FROM stack_atlas.learning_evidence le
             JOIN stack_atlas.org_memberships m
               ON m.user_id = le.account_id AND m.org_id = $1 AND m.status = 'ACTIVE'
             GROUP BY le.tier`,
            [orgId],
          ),
          client.query<{ team_id: string; team_name: string; members: number }>(
            `SELECT t.id AS team_id, t.name AS team_name,
                    COUNT(m.id)::int AS members
             FROM stack_atlas.teams t
             LEFT JOIN stack_atlas.org_memberships m
               ON m.team_id = t.id AND m.status = 'ACTIVE'
             WHERE t.org_id = $1
             GROUP BY t.id, t.name
             ORDER BY t.name ASC`,
            [orgId],
          ),
        ]);

      const evidenceByTier: Record<string, number> = {};
      for (const row of evidenceRes.rows) {
        evidenceByTier[row.tier] = row.count;
      }

      const teamBreakdown = teamsRes.rows.map((row) => ({
        teamId: row.team_id,
        teamName: row.team_name,
        memberCount: row.members,
      }));

      await client.query(
        `INSERT INTO stack_atlas.org_cohort_analytics_projections (
           org_id, total_members, active_learners, total_submissions,
           passed_submissions, due_reviews_count, evidence_by_tier_json,
           skill_matrix_json, team_breakdown_json, projected_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, '[]'::jsonb, $8::jsonb, now())
         ON CONFLICT (org_id) DO UPDATE SET
           total_members = EXCLUDED.total_members,
           active_learners = EXCLUDED.active_learners,
           total_submissions = EXCLUDED.total_submissions,
           passed_submissions = EXCLUDED.passed_submissions,
           due_reviews_count = EXCLUDED.due_reviews_count,
           evidence_by_tier_json = EXCLUDED.evidence_by_tier_json,
           team_breakdown_json = EXCLUDED.team_breakdown_json,
           projected_at = now()`,
        [
          orgId,
          membersRes.rows[0]?.total ?? 0,
          membersRes.rows[0]?.active_learners ?? 0,
          submissionsRes.rows[0]?.total ?? 0,
          submissionsRes.rows[0]?.passed ?? 0,
          dueReviewsRes.rows[0]?.count ?? 0,
          JSON.stringify(evidenceByTier),
          JSON.stringify(teamBreakdown),
        ],
      );
    },
  };
}

/** Consumer 4: Populates personal inbox `stack_atlas.notifications` and pushes Redis SSE. */
export function createNotificationInboxProjectorConsumer(
  notificationsRepo: NotificationsRepository,
  notificationsService?: NotificationsService,
): DomainEventConsumer {
  return {
    name: 'notification-inbox-projector',
    eventTypes: [
      'identity.password_changed.v1',
      'identity.mfa_status_changed.v1',
      'tenant.organization_invitation_created.v1',
      'credentials.certificate_issued.v1',
      'credentials.certificate_unlocked.v1',
      'execution.submission_completed.v1',
    ],
    lockByAccount: true,
    async handle(
      event: DomainOutboxRowRecord,
      client: PoolClient,
    ): Promise<void> {
      const p = event.payload;
      let targetAccountId = event.actorAccountId;
      let category: NotificationCategory = 'LEARNING';
      let title = '';
      let body = '';
      let actionUrl: string | null = '/dashboard';
      let dedupeKey: string | null = `${event.eventType}:${event.id}`;

      if (event.eventType === 'identity.password_changed.v1') {
        category = 'SECURITY';
        title = 'Password updated';
        body =
          'Your account password was changed and other active sessions were revoked.';
        actionUrl = '/settings';
      } else if (event.eventType === 'identity.mfa_status_changed.v1') {
        category = 'SECURITY';
        const enabled = Boolean(p['enabled']);
        title = enabled
          ? 'Two-factor authentication enabled'
          : 'Two-factor authentication disabled';
        body = enabled
          ? 'TOTP MFA is now protecting your Stack Atlas account.'
          : 'TOTP MFA was disabled on your account.';
        actionUrl = '/settings';
      } else if (
        event.eventType === 'tenant.organization_invitation_created.v1'
      ) {
        const inviteeAccountId =
          typeof p['inviteeAccountId'] === 'string'
            ? p['inviteeAccountId']
            : null;
        if (!inviteeAccountId) return;
        targetAccountId = inviteeAccountId;
        category = 'INVITATION';
        const orgName =
          typeof p['orgName'] === 'string' ? p['orgName'] : 'an organization';
        title = `Organization invitation: ${orgName}`;
        body = `You have been invited to join ${orgName}. Review and respond from your dashboard.`;
        actionUrl = '/dashboard';
        dedupeKey = `invite:${event.aggregateId}`;
      } else if (
        event.eventType === 'credentials.certificate_issued.v1' ||
        event.eventType === 'credentials.certificate_unlocked.v1'
      ) {
        category = 'CREDENTIAL';
        const subjectTitle =
          typeof p['subjectTitle'] === 'string'
            ? p['subjectTitle']
            : 'Verifiable Skill Certificate';
        title =
          event.eventType === 'credentials.certificate_issued.v1'
            ? `Certificate issued: ${subjectTitle}`
            : `Certificate unlocked: ${subjectTitle}`;
        body = `Your credential for ${subjectTitle} is ready in your Certificate Wallet.`;
        actionUrl = '/dashboard';
      } else if (event.eventType === 'execution.submission_completed.v1') {
        if (p['status'] !== 'PASSED' || p['executionMode'] === 'scratchpad') {
          return;
        }
        category = 'EXECUTION';
        const exId =
          typeof p['exerciseId'] === 'string' ? p['exerciseId'] : 'exercise';
        title = `Exercise passed: ${exId}`;
        body = `Your graded submission for ${exId} passed all visible and hidden test suites.`;
        actionUrl = `/practice?exercise=${encodeURIComponent(exId)}`;
      } else {
        return;
      }

      if (!targetAccountId) return;

      const created = await notificationsRepo.insertWithClient(client, {
        accountId: targetAccountId,
        orgId: event.orgId,
        category,
        eventType: event.eventType,
        title,
        body,
        actionUrl,
        metadata: p,
        dedupeKey,
      });

      if (created) {
        notificationsService?.publishRealtime(targetAccountId, created);
      }
    },
  };
}

/**
 * Consumer 5: Projects non-inline domain events into tamper-evident hash-chained
 * `stack_atlas.audit_events` (`domain_event_deliveries` prevents any duplicates).
 */
export function createAuditLedgerProjectorConsumer(
  auditRepository: AuditRepository,
): DomainEventConsumer {
  return {
    name: 'audit-ledger-projector',
    eventTypes: '*',
    lockByAccount: false,
    async handle(
      event: DomainOutboxRowRecord,
      client: PoolClient,
    ): Promise<void> {
      const p = event.payload;
      const action =
        typeof p['action'] === 'string' && p['action'].trim().length > 0
          ? p['action'].trim()
          : event.eventType;
      const resourceType =
        typeof p['resourceType'] === 'string' &&
        p['resourceType'].trim().length > 0
          ? p['resourceType'].trim()
          : event.aggregateType;
      const resourceId =
        typeof p['resourceId'] === 'string'
          ? p['resourceId']
          : event.aggregateId;
      const outcome: AuditOutcome =
        p['outcome'] === 'failed' ? 'failed' : 'succeeded';
      const metadata =
        typeof p['metadata'] === 'object' && p['metadata'] !== null
          ? (p['metadata'] as Record<string, unknown>)
          : p;

      await auditRepository.appendWithClient(client, {
        orgId: event.orgId,
        actorAccountId: event.actorAccountId,
        actorSessionId: event.actorSessionId,
        action,
        resourceType,
        resourceId,
        outcome,
        metadata,
        ipAddress: typeof p['ipAddress'] === 'string' ? p['ipAddress'] : null,
        requestId:
          typeof p['requestId'] === 'string'
            ? p['requestId']
            : event.correlationId,
      });
    },
  };
}
