import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../../database/database.service';
import {
  insertDomainEventOutbox,
  UnitOfWorkService,
} from '../../../../database/unit-of-work.service';
import { TenantContextService } from '../../../organizations/services/tenant-context.service';
import type {
  UpdatePreferencesDto,
  UpdateProfileDto,
} from '../dto/account-settings.dto';

export interface AccountProfileRecord {
  accountId: string;
  email: string;
  displayName: string;
  username: string | null;
  jobTitle: string;
  targetRole: string;
  headline: string;
  bio: string;
  avatarUrl: string | null;
  location: string;
  githubHandle: string | null;
  linkedinUrl: string | null;
  timezone: string;
  publicProfileEnabled: boolean;
  onboardingCompletedAt: string | null;
  updatedAt: string;
}

export interface AccountPreferencesRecord {
  accountId: string;
  theme: 'system' | 'light' | 'dark';
  locale: 'en' | 'vi';
  weeklyGoalDays: number;
  dailyGoalMinutes: number;
  preferredRuntime: 'go' | 'python' | 'javascript' | 'sql';
  editorFontSize: number;
  editorTabSize: 2 | 4;
  editorKeybindings: 'default' | 'vim' | 'emacs';
  emailNotificationsEnabled: boolean;
  emailDigestFrequency: 'never' | 'daily' | 'weekly';
  inAppNotificationsEnabled: boolean;
  reducedMotionOverride: 'system' | 'reduce' | 'no-preference';
  updatedAt: string;
}

export interface ActiveSessionMetadataRecord {
  sessionId: string;
  isCurrent: boolean;
  deviceLabel: string;
  browser: string;
  os: string;
  browserFamily: string;
  osFamily: string;
  ipHash: string | null;
  lastSeenAt: string;
  createdAt: string;
  expiresAt: string;
}

export interface AccountPendingInvitationRecord {
  id: string;
  orgId: string;
  orgName: string;
  orgSlug: string;
  role: string;
  teamId: string | null;
  inviteeEmail: string;
  status: string;
  expiresAt: string;
  createdAt: string;
}

interface ProfileRow extends QueryResultRow {
  account_id: string;
  display_name: string;
  username: string | null;
  job_title: string;
  target_role: string;
  headline: string;
  bio: string;
  avatar_url: string | null;
  location: string;
  github_handle: string | null;
  linkedin_url: string | null;
  timezone: string;
  public_profile_enabled: boolean;
  onboarding_completed_at: Date | string | null;
  updated_at: Date | string;
}

interface PreferencesRow extends QueryResultRow {
  account_id: string;
  theme: 'system' | 'light' | 'dark';
  locale: 'en' | 'vi';
  weekly_goal_days: number;
  daily_goal_minutes: number;
  preferred_runtime: 'go' | 'python' | 'javascript' | 'sql';
  editor_font_size: number;
  editor_tab_size: 2 | 4;
  editor_keybindings: 'default' | 'vim' | 'emacs';
  email_notifications_enabled: boolean;
  email_digest_frequency: 'never' | 'daily' | 'weekly';
  in_app_notifications_enabled: boolean;
  reduced_motion_override: 'system' | 'reduce' | 'no-preference';
  updated_at: Date | string;
}

interface SessionMetadataJoinRow extends QueryResultRow {
  session_id: string;
  expires_at: Date | string;
  created_at: Date | string;
  device_label: string | null;
  browser_family: string | null;
  os_family: string | null;
  ip_hash: string | null;
  last_seen_at: Date | string | null;
}

interface PendingInvitationRow extends QueryResultRow {
  id: string;
  org_id: string;
  org_name: string;
  org_slug: string;
  role: string;
  team_id: string | null;
  invitee_email: string;
  status: string;
  expires_at: Date | string;
  created_at: Date | string;
}

@Injectable()
export class AccountSettingsRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
    @Inject(UnitOfWorkService) private readonly uow: UnitOfWorkService,
  ) {}

  async getProfile(
    accountId: string,
    email: string,
  ): Promise<AccountProfileRecord> {
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const result = await client.query<ProfileRow>(
        `SELECT account_id, display_name, username, job_title, target_role,
                headline, bio, avatar_url, location, github_handle, linkedin_url,
                timezone, public_profile_enabled, onboarding_completed_at, updated_at
         FROM stack_atlas.account_profiles
         WHERE account_id = $1`,
        [accountId],
      );
      const row = result.rows[0];
      if (!row) {
        return {
          accountId,
          email,
          displayName: '',
          username: null,
          jobTitle: '',
          targetRole: '',
          headline: '',
          bio: '',
          avatarUrl: null,
          location: '',
          githubHandle: null,
          linkedinUrl: null,
          timezone: 'UTC',
          publicProfileEnabled: false,
          onboardingCompletedAt: null,
          updatedAt: new Date().toISOString(),
        };
      }
      return mapProfileRow(row, email);
    });
  }

  async upsertProfile(
    accountId: string,
    email: string,
    patch: UpdateProfileDto,
  ): Promise<AccountProfileRecord> {
    return this.uow.runInTransaction({ accountId }, async (tx) => {
      const currentRes = await tx.client.query<ProfileRow>(
        `SELECT account_id, display_name, username, job_title, target_role,
                headline, bio, avatar_url, location, github_handle, linkedin_url,
                timezone, public_profile_enabled, onboarding_completed_at, updated_at
         FROM stack_atlas.account_profiles
         WHERE account_id = $1`,
        [accountId],
      );
      const existing = currentRes.rows[0];
      const displayName =
        patch.displayName !== undefined
          ? patch.displayName.trim()
          : (existing?.display_name ?? '');
      const username =
        patch.username !== undefined
          ? patch.username?.trim() || null
          : (existing?.username ?? null);
      const jobTitle =
        patch.jobTitle !== undefined
          ? patch.jobTitle.trim()
          : (existing?.job_title ?? '');
      const targetRole =
        patch.targetRole !== undefined
          ? patch.targetRole.trim()
          : (existing?.target_role ?? '');
      const headline =
        patch.headline !== undefined
          ? patch.headline.trim()
          : (existing?.headline ?? '');
      const bio =
        patch.bio !== undefined ? patch.bio.trim() : (existing?.bio ?? '');
      const avatarUrl =
        patch.avatarUrl !== undefined
          ? patch.avatarUrl?.trim() || null
          : (existing?.avatar_url ?? null);
      const location =
        patch.location !== undefined
          ? patch.location.trim()
          : (existing?.location ?? '');
      const githubHandle =
        patch.githubHandle !== undefined
          ? patch.githubHandle?.trim() || null
          : (existing?.github_handle ?? null);
      const linkedinUrl =
        patch.linkedinUrl !== undefined
          ? patch.linkedinUrl?.trim() || null
          : (existing?.linkedin_url ?? null);
      const timezone =
        patch.timezone !== undefined
          ? patch.timezone.trim()
          : (existing?.timezone ?? 'UTC');
      const publicProfileEnabled =
        patch.publicProfileEnabled !== undefined
          ? patch.publicProfileEnabled
          : (existing?.public_profile_enabled ?? false);
      const markOnboarded = patch.onboardingCompleted === true;

      const upserted = await tx.client.query<ProfileRow>(
        `INSERT INTO stack_atlas.account_profiles (
           account_id, display_name, username, job_title, target_role,
           headline, bio, avatar_url, location, github_handle, linkedin_url,
           timezone, public_profile_enabled, onboarding_completed_at, updated_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
           CASE WHEN $14 THEN now() ELSE NULL END, now()
         )
         ON CONFLICT (account_id) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           username = EXCLUDED.username,
           job_title = EXCLUDED.job_title,
           target_role = EXCLUDED.target_role,
           headline = EXCLUDED.headline,
           bio = EXCLUDED.bio,
           avatar_url = EXCLUDED.avatar_url,
           location = EXCLUDED.location,
           github_handle = EXCLUDED.github_handle,
           linkedin_url = EXCLUDED.linkedin_url,
           timezone = EXCLUDED.timezone,
           public_profile_enabled = EXCLUDED.public_profile_enabled,
           onboarding_completed_at = COALESCE(
             stack_atlas.account_profiles.onboarding_completed_at,
             CASE WHEN $14 THEN now() ELSE NULL END
           ),
           updated_at = now()
         RETURNING account_id, display_name, username, job_title, target_role,
                   headline, bio, avatar_url, location, github_handle, linkedin_url,
                   timezone, public_profile_enabled, onboarding_completed_at, updated_at`,
        [
          accountId,
          displayName,
          username,
          jobTitle,
          targetRole,
          headline,
          bio,
          avatarUrl,
          location,
          githubHandle,
          linkedinUrl,
          timezone,
          publicProfileEnabled,
          markOnboarded,
        ],
      );

      await tx.publishDomainEvent({
        eventType: 'identity.profile_updated.v1',
        aggregateType: 'account',
        aggregateId: accountId,
        payload: {
          accountId,
          displayName,
          targetRole,
          onboardingCompleted: Boolean(
            upserted.rows[0]?.onboarding_completed_at,
          ),
        },
      });

      return mapProfileRow(upserted.rows[0]!, email);
    });
  }

  async getPreferences(accountId: string): Promise<AccountPreferencesRecord> {
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const result = await client.query<PreferencesRow>(
        `SELECT account_id, theme, locale, weekly_goal_days, daily_goal_minutes,
                preferred_runtime, editor_font_size, editor_tab_size, editor_keybindings,
                email_notifications_enabled, email_digest_frequency,
                in_app_notifications_enabled, reduced_motion_override, updated_at
         FROM stack_atlas.account_preferences
         WHERE account_id = $1`,
        [accountId],
      );
      const row = result.rows[0];
      if (!row) {
        return {
          accountId,
          theme: 'system',
          locale: 'en',
          weeklyGoalDays: 5,
          dailyGoalMinutes: 20,
          preferredRuntime: 'go',
          editorFontSize: 14,
          editorTabSize: 2,
          editorKeybindings: 'default',
          emailNotificationsEnabled: true,
          emailDigestFrequency: 'weekly',
          inAppNotificationsEnabled: true,
          reducedMotionOverride: 'system',
          updatedAt: new Date().toISOString(),
        };
      }
      return mapPreferencesRow(row);
    });
  }

  async upsertPreferences(
    accountId: string,
    patch: UpdatePreferencesDto,
  ): Promise<AccountPreferencesRecord> {
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const currentRes = await client.query<PreferencesRow>(
        `SELECT account_id, theme, locale, weekly_goal_days, daily_goal_minutes,
                preferred_runtime, editor_font_size, editor_tab_size, editor_keybindings,
                email_notifications_enabled, email_digest_frequency,
                in_app_notifications_enabled, reduced_motion_override, updated_at
         FROM stack_atlas.account_preferences
         WHERE account_id = $1`,
        [accountId],
      );
      const cur = currentRes.rows[0];
      const upserted = await client.query<PreferencesRow>(
        `INSERT INTO stack_atlas.account_preferences (
           account_id, theme, locale, weekly_goal_days, daily_goal_minutes,
           preferred_runtime, editor_font_size, editor_tab_size, editor_keybindings,
           email_notifications_enabled, email_digest_frequency,
           in_app_notifications_enabled, reduced_motion_override, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now())
         ON CONFLICT (account_id) DO UPDATE SET
           theme = EXCLUDED.theme,
           locale = EXCLUDED.locale,
           weekly_goal_days = EXCLUDED.weekly_goal_days,
           daily_goal_minutes = EXCLUDED.daily_goal_minutes,
           preferred_runtime = EXCLUDED.preferred_runtime,
           editor_font_size = EXCLUDED.editor_font_size,
           editor_tab_size = EXCLUDED.editor_tab_size,
           editor_keybindings = EXCLUDED.editor_keybindings,
           email_notifications_enabled = EXCLUDED.email_notifications_enabled,
           email_digest_frequency = EXCLUDED.email_digest_frequency,
           in_app_notifications_enabled = EXCLUDED.in_app_notifications_enabled,
           reduced_motion_override = EXCLUDED.reduced_motion_override,
           updated_at = now()
         RETURNING account_id, theme, locale, weekly_goal_days, daily_goal_minutes,
                   preferred_runtime, editor_font_size, editor_tab_size, editor_keybindings,
                   email_notifications_enabled, email_digest_frequency,
                   in_app_notifications_enabled, reduced_motion_override, updated_at`,
        [
          accountId,
          patch.theme ?? cur?.theme ?? 'system',
          patch.locale ?? cur?.locale ?? 'en',
          patch.weeklyGoalDays ?? cur?.weekly_goal_days ?? 5,
          patch.dailyGoalMinutes ?? cur?.daily_goal_minutes ?? 20,
          patch.preferredRuntime ?? cur?.preferred_runtime ?? 'go',
          patch.editorFontSize ?? cur?.editor_font_size ?? 14,
          patch.editorTabSize ?? cur?.editor_tab_size ?? 2,
          patch.editorKeybindings ?? cur?.editor_keybindings ?? 'default',
          patch.emailNotificationsEnabled ??
            cur?.email_notifications_enabled ??
            true,
          patch.emailDigestFrequency ?? cur?.email_digest_frequency ?? 'weekly',
          patch.inAppNotificationsEnabled ??
            cur?.in_app_notifications_enabled ??
            true,
          patch.reducedMotionOverride ??
            cur?.reduced_motion_override ??
            'system',
        ],
      );
      return mapPreferencesRow(upserted.rows[0]!);
    });
  }

  async updatePasswordAndRevokeOtherSessions(
    accountId: string,
    currentSessionId: string,
    newPasswordHash: string,
  ): Promise<{ revokedOtherSessions: number }> {
    return this.uow.runInTransaction({ accountId }, async (tx) => {
      await tx.client.query(
        `UPDATE stack_atlas.users
         SET password_hash = $2, updated_at = now()
         WHERE id = $1`,
        [accountId, newPasswordHash],
      );
      const revoked = await tx.client.query(
        `UPDATE stack_atlas.sessions
         SET revoked_at = now()
         WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
        [accountId, currentSessionId],
      );
      await tx.client.query(
        `UPDATE stack_atlas.session_metadata
         SET revoked_at = now()
         WHERE account_id = $1 AND session_id <> $2 AND revoked_at IS NULL`,
        [accountId, currentSessionId],
      );
      await tx.publishDomainEvent({
        eventType: 'identity.password_changed.v1',
        aggregateType: 'account',
        aggregateId: accountId,
        actorSessionId: currentSessionId,
        payload: {
          accountId,
          revokedOtherSessions: revoked.rowCount ?? 0,
        },
      });
      return { revokedOtherSessions: revoked.rowCount ?? 0 };
    });
  }

  async isEmailTaken(
    email: string,
    excludeAccountId: string,
  ): Promise<boolean> {
    const res = await this.database.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM stack_atlas.users
         WHERE lower(email) = lower($1) AND id <> $2
       ) AS exists`,
      [email, excludeAccountId],
    );
    return Boolean(res.rows[0]?.exists);
  }

  async storePendingEmailChange(
    accountId: string,
    pendingEmail: string,
    otpHash: string,
    expiresAt: Date,
  ): Promise<void> {
    await this.database.query(
      `UPDATE stack_atlas.users
       SET pending_email = $2,
           pending_email_otp_hash = $3,
           pending_email_expires_at = $4,
           updated_at = now()
       WHERE id = $1`,
      [accountId, pendingEmail, otpHash, expiresAt],
    );
  }

  async getPendingEmailChange(accountId: string): Promise<{
    pendingEmail: string | null;
    otpHash: string | null;
    expiresAt: Date | null;
  }> {
    const res = await this.database.query<{
      pending_email: string | null;
      pending_email_otp_hash: string | null;
      pending_email_expires_at: Date | string | null;
    }>(
      `SELECT pending_email, pending_email_otp_hash, pending_email_expires_at
       FROM stack_atlas.users
       WHERE id = $1`,
      [accountId],
    );
    const row = res.rows[0];
    return {
      pendingEmail: row?.pending_email ?? null,
      otpHash: row?.pending_email_otp_hash ?? null,
      expiresAt: row?.pending_email_expires_at
        ? new Date(row.pending_email_expires_at)
        : null,
    };
  }

  async commitPendingEmailChange(
    accountId: string,
    newEmail: string,
  ): Promise<void> {
    await this.database.query(
      `UPDATE stack_atlas.users
       SET email = $2,
           pending_email = NULL,
           pending_email_otp_hash = NULL,
           pending_email_expires_at = NULL,
           updated_at = now()
       WHERE id = $1`,
      [accountId, newEmail],
    );
  }

  async listActiveSessions(
    accountId: string,
    currentSessionId: string,
  ): Promise<ActiveSessionMetadataRecord[]> {
    return this.tenantContext.runInAccountContext(accountId, async (client) => {
      const res = await client.query<SessionMetadataJoinRow>(
        `SELECT s.id AS session_id, s.expires_at, s.created_at,
                m.device_label, m.browser_family, m.os_family, m.ip_hash, m.last_seen_at
         FROM stack_atlas.sessions s
         LEFT JOIN stack_atlas.session_metadata m
           ON m.session_id = s.id AND m.account_id = s.user_id
         WHERE s.user_id = $1
           AND s.revoked_at IS NULL
           AND s.expires_at > now()
         ORDER BY COALESCE(m.last_seen_at, s.created_at) DESC`,
        [accountId],
      );
      return res.rows.map((row) => ({
        sessionId: row.session_id,
        isCurrent: row.session_id === currentSessionId,
        deviceLabel: row.device_label ?? 'Browser Session',
        browser: row.browser_family ?? 'Unknown',
        os: row.os_family ?? 'Unknown',
        browserFamily: row.browser_family ?? 'Unknown',
        osFamily: row.os_family ?? 'Unknown',
        ipHash: row.ip_hash ?? null,
        lastSeenAt: new Date(row.last_seen_at ?? row.created_at).toISOString(),
        createdAt: new Date(row.created_at).toISOString(),
        expiresAt: new Date(row.expires_at).toISOString(),
      }));
    });
  }

  async revokeOwnedSession(
    accountId: string,
    sessionId: string,
    actorSessionId: string,
  ): Promise<boolean> {
    return this.uow.runInTransaction({ accountId }, async (tx) => {
      const res = await tx.client.query(
        `UPDATE stack_atlas.sessions
         SET revoked_at = now()
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [sessionId, accountId],
      );
      await tx.client.query(
        `UPDATE stack_atlas.session_metadata
         SET revoked_at = now()
         WHERE session_id = $1 AND account_id = $2 AND revoked_at IS NULL`,
        [sessionId, accountId],
      );
      const revoked = (res.rowCount ?? 0) > 0;
      if (revoked) {
        await tx.publishDomainEvent({
          eventType: 'identity.session_revoked.v1',
          aggregateType: 'session',
          aggregateId: sessionId,
          actorSessionId,
          payload: { accountId, revokedSessionId: sessionId },
        });
      }
      return revoked;
    });
  }

  async listPendingInvitations(
    accountId: string,
    email: string,
  ): Promise<AccountPendingInvitationRecord[]> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const res = await client.query<PendingInvitationRow>(
        `SELECT i.id, i.org_id, o.name AS org_name, o.slug AS org_slug,
                i.role, i.team_id, i.invitee_email, i.status, i.expires_at, i.created_at
         FROM stack_atlas.organization_invitations i
         JOIN stack_atlas.organizations o ON o.id = i.org_id
         WHERE i.status = 'PENDING'
           AND i.expires_at > now()
           AND (i.invitee_account_id = $1 OR i.invitee_email = lower($2))
         ORDER BY i.created_at DESC`,
        [accountId, email],
      );
      return res.rows.map((row) => ({
        id: row.id,
        orgId: row.org_id,
        orgName: row.org_name,
        orgSlug: row.org_slug,
        role: row.role,
        teamId: row.team_id,
        inviteeEmail: row.invitee_email,
        status: row.status,
        expiresAt: new Date(row.expires_at).toISOString(),
        createdAt: new Date(row.created_at).toISOString(),
      }));
    });
  }

  async respondToInvitation(input: {
    invitationId: string;
    accountId: string;
    email: string;
    decision: 'ACCEPTED' | 'DECLINED';
  }): Promise<
    | {
        ok: true;
        orgId: string;
        role: string;
        decision: 'ACCEPTED' | 'DECLINED';
      }
    | { ok: false; reason: 'not_found' | 'expired' | 'seat_limit_reached' }
  > {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const res = await client.query<{
        id: string;
        org_id: string;
        role: string;
        team_id: string | null;
        status: string;
        expires_at: Date | string;
        seat_limit: number;
      }>(
        `SELECT i.id, i.org_id, i.role, i.team_id, i.status, i.expires_at,
                COALESCE(s.seat_limit, 5) AS seat_limit
         FROM stack_atlas.organization_invitations i
         JOIN stack_atlas.organizations o ON o.id = i.org_id
         LEFT JOIN stack_atlas.subscriptions s ON s.org_id = o.id
         WHERE i.id = $1
           AND (i.invitee_account_id = $2 OR i.invitee_email = lower($3))
         FOR UPDATE OF i`,
        [input.invitationId, input.accountId, input.email],
      );
      const invite = res.rows[0];
      if (!invite || invite.status !== 'PENDING') {
        return { ok: false, reason: 'not_found' };
      }
      if (new Date(invite.expires_at).getTime() <= Date.now()) {
        await client.query(
          `UPDATE stack_atlas.organization_invitations
           SET status = 'EXPIRED', responded_at = now()
           WHERE id = $1`,
          [invite.id],
        );
        return { ok: false, reason: 'expired' };
      }

      if (input.decision === 'ACCEPTED') {
        // R2-P2-1: Lock the parent organization row to serialize concurrent invitation
        // acceptances so active memberships can never exceed seat_limit.
        const lockedOrgRes = await client.query<{ seat_limit: number }>(
          `SELECT COALESCE(s.seat_limit, 5) AS seat_limit
           FROM stack_atlas.organizations o
           LEFT JOIN stack_atlas.subscriptions s ON s.org_id = o.id
           WHERE o.id = $1
           FOR UPDATE OF o`,
          [invite.org_id],
        );
        const authoritativeSeatLimit =
          lockedOrgRes.rows[0]?.seat_limit ?? invite.seat_limit;

        const existingMember = await client.query<{ id: string }>(
          `SELECT id FROM stack_atlas.org_memberships
           WHERE org_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
          [invite.org_id, input.accountId],
        );
        if (existingMember.rowCount === 0) {
          const activeSeats = await client.query<{ count: number }>(
            `SELECT COUNT(*)::int AS count
             FROM stack_atlas.org_memberships
             WHERE org_id = $1 AND status = 'ACTIVE'`,
            [invite.org_id],
          );
          if ((activeSeats.rows[0]?.count ?? 0) >= authoritativeSeatLimit) {
            return { ok: false, reason: 'seat_limit_reached' };
          }
        }

        await client.query(
          `INSERT INTO stack_atlas.org_memberships (id, org_id, user_id, team_id, role, status)
           VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
           ON CONFLICT (org_id, user_id) DO UPDATE SET
             team_id = COALESCE(EXCLUDED.team_id, stack_atlas.org_memberships.team_id),
             role = EXCLUDED.role,
             status = 'ACTIVE',
             updated_at = now()`,
          [
            randomUUID(),
            invite.org_id,
            input.accountId,
            invite.team_id,
            invite.role,
          ],
        );
      }

      await client.query(
        `UPDATE stack_atlas.organization_invitations
         SET status = $2,
             invitee_account_id = $3,
             responded_at = now()
         WHERE id = $1`,
        [invite.id, input.decision, input.accountId],
      );

      if (input.decision === 'ACCEPTED') {
        await insertDomainEventOutbox(client, {
          eventType: 'tenant.organization_invitation_accepted.v1',
          aggregateType: 'organization_invitation',
          aggregateId: invite.id,
          orgId: invite.org_id,
          actorAccountId: input.accountId,
          payload: {
            invitationId: invite.id,
            orgId: invite.org_id,
            accountId: input.accountId,
            role: invite.role,
          },
        });
      }

      return {
        ok: true,
        orgId: invite.org_id,
        role: invite.role,
        decision: input.decision,
      };
    });
  }
}

function mapProfileRow(row: ProfileRow, email: string): AccountProfileRecord {
  return {
    accountId: row.account_id,
    email,
    displayName: row.display_name,
    username: row.username,
    jobTitle: row.job_title,
    targetRole: row.target_role,
    headline: row.headline,
    bio: row.bio,
    avatarUrl: row.avatar_url,
    location: row.location,
    githubHandle: row.github_handle,
    linkedinUrl: row.linkedin_url,
    timezone: row.timezone,
    publicProfileEnabled: row.public_profile_enabled,
    onboardingCompletedAt: row.onboarding_completed_at
      ? new Date(row.onboarding_completed_at).toISOString()
      : null,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapPreferencesRow(row: PreferencesRow): AccountPreferencesRecord {
  return {
    accountId: row.account_id,
    theme: row.theme,
    locale: row.locale,
    weeklyGoalDays: Number(row.weekly_goal_days),
    dailyGoalMinutes: Number(row.daily_goal_minutes),
    preferredRuntime: row.preferred_runtime,
    editorFontSize: Number(row.editor_font_size),
    editorTabSize: Number(row.editor_tab_size) === 4 ? 4 : 2,
    editorKeybindings: row.editor_keybindings,
    emailNotificationsEnabled: Boolean(row.email_notifications_enabled),
    emailDigestFrequency: row.email_digest_frequency,
    inAppNotificationsEnabled: Boolean(row.in_app_notifications_enabled),
    reducedMotionOverride: row.reduced_motion_override,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}
