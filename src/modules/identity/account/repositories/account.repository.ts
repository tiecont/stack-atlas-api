import { randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { DatabaseService } from '../../../../database/database.service';
import { TenantContextService } from '../../../organizations/services/tenant-context.service';
import type {
  Account,
  AccountCredentials,
  AccountOrganizationMembershipSummary,
  AccountSecurityProfile,
  AccountStatus,
} from '../types/account.types';

interface AccountRow extends QueryResultRow {
  id: string;
  email: string;
  created_at: Date | string;
  status?: AccountStatus;
}

interface CredentialAccountRow extends AccountRow {
  password_hash: string;
  failed_login_count?: number;
  locked_until?: Date | string | null;
  mfa_enabled?: boolean;
  mfa_secret_encrypted?: string | null;
  mfa_pending_secret_encrypted?: string | null;
  mfa_last_used_step?: string | number | null;
  mfa_recovery_codes_json?: string[] | null;
}

/** Owns account SQL and maps database rows into the account feature contract. */
@Injectable()
export class AccountRepository {
  constructor(
    private readonly database: DatabaseService,
    @Optional()
    @Inject(TenantContextService)
    private readonly tenantContext?: TenantContextService,
  ) {}

  private runSystemBypass<T>(
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (this.tenantContext) {
      return this.tenantContext.runWithSystemBypass(fn);
    }
    return this.database.transaction(async (client) => {
      await client.query(`SELECT set_config('app.rls_bypass', 'on', true)`);
      return fn(client);
    });
  }

  async create(
    accountId: string,
    email: string,
    passwordHash: string,
  ): Promise<Account> {
    const result = await this.database.query<AccountRow>(
      `INSERT INTO stack_atlas.users (id, email, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, email, created_at`,
      [accountId, email, passwordHash],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Account insert did not return a row.');
    return toAccount(row);
  }

  async findById(accountId: string): Promise<Account | null> {
    const result = await this.database.query<AccountRow>(
      `SELECT id, email, created_at, status
       FROM stack_atlas.users
       WHERE id = $1`,
      [accountId],
    );
    const row = result.rows[0];
    if (!row) return null;
    if (row.status && row.status !== 'ACTIVE') {
      return { ...toAccount(row), status: row.status };
    }
    return toAccount(row);
  }

  async findCredentialsByEmail(
    normalizedEmail: string,
  ): Promise<AccountCredentials | null> {
    const result = await this.database.query<CredentialAccountRow>(
      `SELECT id, email, created_at, password_hash,
              status, failed_login_count, locked_until,
              mfa_enabled, mfa_secret_encrypted, mfa_last_used_step,
              mfa_recovery_codes_json
       FROM stack_atlas.users
       WHERE email = $1`,
      [normalizedEmail],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      account: toAccount(row),
      passwordHash: row.password_hash,
      status: row.status ?? 'ACTIVE',
      failedLoginCount: row.failed_login_count ?? 0,
      lockedUntil: row.locked_until ? new Date(row.locked_until) : null,
      mfaEnabled: Boolean(row.mfa_enabled),
      mfaSecretEncrypted: row.mfa_secret_encrypted ?? null,
      ...(row.mfa_last_used_step !== undefined &&
      row.mfa_last_used_step !== null
        ? { mfaLastUsedStep: Number(row.mfa_last_used_step) }
        : {}),
      ...(Array.isArray(row.mfa_recovery_codes_json)
        ? { mfaRecoveryCodeHashes: row.mfa_recovery_codes_json }
        : {}),
    };
  }

  async findSecurityProfile(
    accountId: string,
  ): Promise<AccountSecurityProfile | null> {
    const result = await this.database.query<CredentialAccountRow>(
      `SELECT id, email, created_at, status, mfa_enabled,
              mfa_secret_encrypted, mfa_pending_secret_encrypted, mfa_last_used_step
       FROM stack_atlas.users
       WHERE id = $1`,
      [accountId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      account: toAccount(row),
      status: row.status ?? 'ACTIVE',
      mfaEnabled: Boolean(row.mfa_enabled),
      mfaSecretEncrypted: row.mfa_secret_encrypted ?? null,
      mfaPendingSecretEncrypted: row.mfa_pending_secret_encrypted ?? null,
      mfaLastUsedStep:
        row.mfa_last_used_step !== undefined && row.mfa_last_used_step !== null
          ? Number(row.mfa_last_used_step)
          : null,
    };
  }

  async recordFailedLogin(
    accountId: string,
    maxAttempts = 5,
    lockMinutes = 15,
  ): Promise<{ failedLoginCount: number; lockedUntil: Date | null }> {
    const result = await this.database.query<{
      failed_login_count: number;
      locked_until: Date | string | null;
    }>(
      `UPDATE stack_atlas.users
       SET failed_login_count = failed_login_count + 1,
           locked_until = CASE
             WHEN failed_login_count + 1 >= $2
               THEN now() + ($3 * interval '1 minute')
             ELSE locked_until
           END,
           updated_at = now()
       WHERE id = $1
       RETURNING failed_login_count, locked_until`,
      [accountId, maxAttempts, lockMinutes],
    );
    const row = result.rows[0];
    return {
      failedLoginCount: row?.failed_login_count ?? 0,
      lockedUntil: row?.locked_until ? new Date(row.locked_until) : null,
    };
  }

  async clearFailedLogins(accountId: string): Promise<void> {
    await this.database.query(
      `UPDATE stack_atlas.users
       SET failed_login_count = 0, locked_until = NULL, updated_at = now()
       WHERE id = $1 AND (failed_login_count > 0 OR locked_until IS NOT NULL)`,
      [accountId],
    );
  }

  async storePendingMfaSecret(
    accountId: string,
    encryptedSecret: string,
    hashedRecoveryCodes: string[],
  ): Promise<void> {
    await this.database.query(
      `UPDATE stack_atlas.users
       SET mfa_pending_secret_encrypted = $2,
           mfa_recovery_codes_json = $3::jsonb,
           updated_at = now()
       WHERE id = $1`,
      [accountId, encryptedSecret, JSON.stringify(hashedRecoveryCodes)],
    );
  }

  async activatePendingMfa(
    accountId: string,
    matchedStep: number,
  ): Promise<void> {
    await this.database.query(
      `UPDATE stack_atlas.users
       SET mfa_enabled = true,
           mfa_secret_encrypted = mfa_pending_secret_encrypted,
           mfa_pending_secret_encrypted = NULL,
           mfa_last_used_step = $2,
           updated_at = now()
       WHERE id = $1 AND mfa_pending_secret_encrypted IS NOT NULL`,
      [accountId, matchedStep],
    );
  }

  /** Atomically claims a strictly higher TOTP step to defeat 30s replay attacks. */
  async claimMfaTotpStep(accountId: string, step: number): Promise<boolean> {
    const res = await this.database.query<{ id: string }>(
      `UPDATE stack_atlas.users
       SET mfa_last_used_step = $2, updated_at = now()
       WHERE id = $1
         AND (mfa_last_used_step IS NULL OR mfa_last_used_step < $2)
       RETURNING id`,
      [accountId, step],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Atomically consumes a single-use MFA recovery code under a row lock. */
  async consumeRecoveryCode(
    accountId: string,
    candidateHashes: string[],
  ): Promise<boolean> {
    if (candidateHashes.length === 0) return false;
    return this.database.transaction(async (client) => {
      const rowRes = await client.query<{
        mfa_recovery_codes_json: string[] | null;
      }>(
        `SELECT mfa_recovery_codes_json
         FROM stack_atlas.users
         WHERE id = $1
         FOR UPDATE`,
        [accountId],
      );
      const stored = rowRes.rows[0]?.mfa_recovery_codes_json;
      if (!Array.isArray(stored) || stored.length === 0) {
        return false;
      }

      let matchedIndex = -1;
      for (let i = 0; i < stored.length; i += 1) {
        const storedBuf = Buffer.from(stored[i] ?? '', 'utf8');
        for (const candidate of candidateHashes) {
          const candBuf = Buffer.from(candidate, 'utf8');
          if (
            storedBuf.length === candBuf.length &&
            timingSafeEqual(storedBuf, candBuf)
          ) {
            matchedIndex = i;
            break;
          }
        }
        if (matchedIndex !== -1) break;
      }

      if (matchedIndex === -1) return false;
      const remaining = stored.filter((_, idx) => idx !== matchedIndex);
      await client.query(
        `UPDATE stack_atlas.users
         SET mfa_recovery_codes_json = $2::jsonb, updated_at = now()
         WHERE id = $1`,
        [accountId, JSON.stringify(remaining)],
      );
      return true;
    });
  }

  async setMfaEnabled(accountId: string, enabled: boolean): Promise<void> {
    await this.database.query(
      `UPDATE stack_atlas.users
       SET mfa_enabled = $2,
           mfa_secret_encrypted = CASE WHEN $2 THEN mfa_secret_encrypted ELSE NULL END,
           mfa_pending_secret_encrypted = NULL,
           mfa_recovery_codes_json = CASE WHEN $2 THEN mfa_recovery_codes_json ELSE NULL END,
           mfa_last_used_step = CASE WHEN $2 THEN mfa_last_used_step ELSE NULL END,
           updated_at = now()
       WHERE id = $1`,
      [accountId, enabled],
    );
  }

  async createPasswordResetToken(
    accountId: string,
    tokenHash: string,
    ttlMinutes = 30,
  ): Promise<void> {
    await this.database.transaction(async (client) => {
      await client.query(
        `UPDATE stack_atlas.password_reset_tokens
         SET used_at = now()
         WHERE user_id = $1 AND used_at IS NULL`,
        [accountId],
      );
      await client.query(
        `INSERT INTO stack_atlas.password_reset_tokens (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, now() + ($4 * interval '1 minute'))`,
        [randomUUID(), accountId, tokenHash, ttlMinutes],
      );
    });
  }

  async consumePasswordResetAndUpdatePassword(
    tokenHash: string,
    newPasswordHash: string,
  ): Promise<string | null> {
    return this.database.transaction(async (client) => {
      const tokenResult = await client.query<{ id: string; user_id: string }>(
        `UPDATE stack_atlas.password_reset_tokens AS t
         SET used_at = now()
         FROM stack_atlas.users AS u
         WHERE t.user_id = u.id
           AND t.token_hash = $1
           AND t.used_at IS NULL
           AND t.expires_at > now()
           AND u.status = 'ACTIVE'
         RETURNING t.id, t.user_id`,
        [tokenHash],
      );
      const tokenRow = tokenResult.rows[0];
      if (!tokenRow) return null;

      await client.query(
        `UPDATE stack_atlas.users
         SET password_hash = $2,
             failed_login_count = 0,
             locked_until = NULL,
             updated_at = now()
         WHERE id = $1`,
        [tokenRow.user_id, newPasswordHash],
      );
      await client.query(
        `UPDATE stack_atlas.sessions
         SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [tokenRow.user_id],
      );
      return tokenRow.user_id;
    });
  }

  async isEnforcedSsoDomain(
    normalizedEmail: string,
    accountId: string,
  ): Promise<{ enforced: boolean; orgId?: string }> {
    const domain = normalizedEmail.split('@')[1];
    if (!domain) return { enforced: false };
    try {
      return await this.runSystemBypass(async (client) => {
        const res = await client.query<{
          org_id: string;
          is_break_glass: boolean;
        }>(
          `SELECT p.org_id,
                  (
                    EXISTS (
                      SELECT 1 FROM stack_atlas.org_memberships AS m
                      WHERE m.org_id = p.org_id
                        AND m.user_id = $2
                        AND m.status = 'ACTIVE'
                        AND m.role = 'ORG_OWNER'
                    )
                    OR EXISTS (
                      SELECT 1 FROM stack_atlas.user_platform_roles AS r
                      WHERE r.user_id = $2 AND r.role_key = 'platform-admin'
                    )
                  ) AS is_break_glass
           FROM stack_atlas.sso_providers AS p
           WHERE p.enabled = true
             AND p.enforced = true
             AND (lower(p.domain) = lower($1) OR lower($1) = ANY(p.domains))
           LIMIT 1`,
          [domain, accountId],
        );
        const row = res.rows[0];
        if (!row || row.is_break_glass) return { enforced: false };
        return { enforced: true, orgId: row.org_id };
      });
    } catch {
      return { enforced: false };
    }
  }

  async listPlatformRoles(accountId: string): Promise<string[]> {
    const result = await this.database.query<{ role_key: string }>(
      `SELECT role_key
       FROM stack_atlas.user_platform_roles
       WHERE user_id = $1
       ORDER BY role_key ASC`,
      [accountId],
    );
    return result.rows.map((row) => row.role_key);
  }

  async listPlatformPermissions(
    accountId: string,
    sessionId: string,
  ): Promise<string[]> {
    const result = await this.database.query<{ permission: string }>(
      `SELECT DISTINCT permission.permission
       FROM stack_atlas.user_platform_roles AS assignment
       JOIN stack_atlas.platform_role_permissions AS permission
         ON permission.role_key = assignment.role_key
       JOIN stack_atlas.sessions AS session
         ON session.user_id = assignment.user_id
       WHERE assignment.user_id = $1
         AND session.id = $2
         AND session.revoked_at IS NULL
         AND session.expires_at > now()
       ORDER BY permission.permission ASC`,
      [accountId, sessionId],
    );
    return result.rows.map((row) => row.permission);
  }

  async listOrganizationMemberships(
    accountId: string,
  ): Promise<AccountOrganizationMembershipSummary[]> {
    try {
      return await this.runSystemBypass(async (client) => {
        const result = await client.query<{
          org_id: string;
          slug: string;
          name: string;
          role: string;
          status: string;
        }>(
          `SELECT o.id AS org_id, o.slug, o.name, m.role, m.status
           FROM stack_atlas.org_memberships AS m
           JOIN stack_atlas.organizations AS o ON o.id = m.org_id
           WHERE m.user_id = $1 AND m.status = 'ACTIVE'
           ORDER BY o.name ASC`,
          [accountId],
        );
        return result.rows.map((row) => ({
          orgId: row.org_id,
          slug: row.slug,
          name: row.name,
          role: row.role,
          status: row.status,
        }));
      });
    } catch {
      return [];
    }
  }

  async exportDsarData(accountId: string): Promise<Record<string, unknown>> {
    const [account, roles, memberships, sessions, submissions, evidence] =
      await Promise.all([
        this.findById(accountId),
        this.listPlatformRoles(accountId),
        this.listOrganizationMemberships(accountId),
        this.database
          .query<{
            id: string;
            created_at: Date;
            expires_at: Date;
            revoked_at: Date | null;
          }>(
            `SELECT id, created_at, expires_at, revoked_at
             FROM stack_atlas.sessions
             WHERE user_id = $1
             ORDER BY created_at DESC`,
            [accountId],
          )
          .then((r) => r.rows)
          .catch(() => []),
        this.database
          .query<{
            id: string;
            exercise_id: string;
            runtime: string;
            status: string;
            created_at: Date;
          }>(
            `SELECT id, exercise_id, runtime, status, created_at
             FROM stack_atlas.submissions
             WHERE account_id = $1
             ORDER BY created_at DESC
             LIMIT 500`,
            [accountId],
          )
          .then((r) => r.rows)
          .catch(() => []),
        this.database
          .query<{
            topic_key: string;
            tier: string;
            source_type: string;
            recorded_at: Date;
          }>(
            `SELECT topic_key, tier, source_type, recorded_at
             FROM stack_atlas.learning_evidence
             WHERE account_id = $1
             ORDER BY recorded_at DESC
             LIMIT 500`,
            [accountId],
          )
          .then((r) => r.rows)
          .catch(() => []),
      ]);

    return {
      exportedAt: new Date().toISOString(),
      account,
      platformRoles: roles,
      organizations: memberships,
      sessions,
      submissions,
      learningEvidence: evidence,
    };
  }

  /** GDPR tombstone anonymization revoking sessions, org memberships, platform roles, and MFA while preserving FK integrity. */
  async eraseAccountTombstone(
    accountId: string,
    replacementPasswordHash: string,
  ): Promise<void> {
    const tombstoneEmail = `erased-${accountId}@erased.invalid`;
    await this.runSystemBypass(async (client) => {
      await client.query(
        `UPDATE stack_atlas.users
         SET email = $2,
             password_hash = $3,
             status = 'DELETED',
             mfa_enabled = false,
             mfa_secret_encrypted = NULL,
             mfa_pending_secret_encrypted = NULL,
             mfa_recovery_codes_json = NULL,
             mfa_last_used_step = NULL,
             failed_login_count = 0,
             locked_until = NULL,
             erased_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [accountId, tombstoneEmail, replacementPasswordHash],
      );
      await client.query(
        `UPDATE stack_atlas.sessions
         SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [accountId],
      );
      await client.query(
        `DELETE FROM stack_atlas.password_reset_tokens WHERE user_id = $1`,
        [accountId],
      );
      await client.query(
        `DELETE FROM stack_atlas.org_memberships WHERE user_id = $1`,
        [accountId],
      );
      await client.query(
        `DELETE FROM stack_atlas.user_platform_roles WHERE user_id = $1`,
        [accountId],
      );
    });
  }
}

function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    email: row.email,
    createdAt: new Date(row.created_at).toISOString(),
  };
}
