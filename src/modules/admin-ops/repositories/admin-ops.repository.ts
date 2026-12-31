import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import { SERVER_EXERCISE_CATALOG } from '../../execution/exercises/data/exercises.catalog';
import type { ExerciseDefinition } from '../../execution/exercises/types/exercises.types';
import { TenantContextService } from '../../organizations/services/tenant-context.service';
import type {
  UpdateOrgPlanDto,
  UpsertAdminCheckpointDto,
  UpsertAdminExerciseDto,
  UpsertAdminPathDto,
} from '../dto/admin-ops.dto';

export interface AdminUserListItem {
  id: string;
  email: string;
  status: string;
  mfaEnabled: boolean;
  platformRoles: string[];
  orgCount: number;
  createdAt: string;
}

export interface AdminCheckpointRecord {
  id: string;
  articleSlug: string;
  title: string;
  passingScore: number;
  orgId: string | null;
  version: number;
  status: string;
  source: string;
  questions: unknown[];
  authorAccountId: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminOrgListItem {
  id: string;
  slug: string;
  name: string;
  primaryDomain: string | null;
  planTier: string;
  subscriptionStatus: string;
  seatLimit: number;
  monthlyComputeCredits: number;
  activeMembers: number;
  totalSubmissions: number;
  createdAt: string;
}

interface AdminUserRow extends QueryResultRow {
  id: string;
  email: string;
  status: string;
  mfa_enabled: boolean;
  platform_roles: string[] | null;
  org_count: number;
  created_at: Date | string;
}

interface DbExerciseRow extends QueryResultRow {
  id: string;
  version: string;
  title: string;
  track: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  estimated_minutes: number;
  summary: string;
  instructions: string;
  hints_json: string[];
  runtime: 'go' | 'python' | 'javascript' | 'sql';
  grader_mode: 'go_test' | 'python_unittest' | 'node_test' | 'sql_assert';
  entry_package: string;
  starter_files_json: Array<{ path: string; content: string }>;
  visible_tests_json: Array<{ path: string; content: string }>;
  hidden_tests_json: Array<{ path: string; content: string }>;
  limits_json: Record<string, unknown>;
}

interface CheckpointRow extends QueryResultRow {
  id: string;
  article_slug: string;
  title: string;
  passing_score: number;
  questions_json: unknown[];
  org_id: string | null;
  version: number;
  status: string;
  source: string;
  author_account_id: string | null;
  published_by: string | null;
  published_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface AdminOrgRow extends QueryResultRow {
  id: string;
  slug: string;
  name: string;
  primary_domain: string | null;
  plan_tier: string;
  subscription_status: string;
  seat_limit: number;
  monthly_compute_credits: number;
  active_members: number;
  total_submissions: number;
  created_at: Date | string;
}

const DEFAULT_LIMITS = {
  timeout_ms: 10_000,
  memory_mb: 256,
  cpu_millicores: 1_000,
  pids_limit: 64,
  max_output_bytes: 65_536,
};

const DEFAULT_GRADER_BY_RUNTIME: Record<
  'go' | 'python' | 'javascript' | 'sql',
  'go_test' | 'python_unittest' | 'node_test' | 'sql_assert'
> = {
  go: 'go_test',
  python: 'python_unittest',
  javascript: 'node_test',
  sql: 'sql_assert',
};

@Injectable()
export class AdminOpsRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
  ) {}

  // ======================== 1. USERS & ROLES ========================

  async listUsers(query: {
    search?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: AdminUserListItem[]; total: number }> {
    const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 50)));
    const offset = Math.max(0, Math.trunc(query.offset ?? 0));

    return this.tenantContext.runWithSystemBypass(async (client) => {
      const params: unknown[] = [];
      const clauses: string[] = [];
      if (query.search?.trim()) {
        params.push(`%${query.search.trim().toLowerCase()}%`);
        clauses.push(`lower(u.email) LIKE $${params.length}`);
      }
      if (query.status?.trim()) {
        params.push(query.status.trim().toUpperCase());
        clauses.push(`u.status = $${params.length}`);
      }
      const whereSql =
        clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

      const countRes = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM stack_atlas.users u ${whereSql}`,
        params,
      );

      params.push(limit, offset);
      const listRes = await client.query<AdminUserRow>(
        `SELECT u.id, u.email, u.status, u.mfa_enabled, u.created_at,
                COALESCE(
                  (SELECT array_agg(r.role_key ORDER BY r.role_key)
                   FROM stack_atlas.user_platform_roles r
                   WHERE r.user_id = u.id),
                  ARRAY[]::text[]
                ) AS platform_roles,
                (SELECT COUNT(*)::int
                 FROM stack_atlas.org_memberships m
                 WHERE m.user_id = u.id AND m.status = 'ACTIVE') AS org_count
         FROM stack_atlas.users u
         ${whereSql}
         ORDER BY u.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );

      return {
        items: listRes.rows.map((r) => ({
          id: r.id,
          email: r.email,
          status: r.status,
          mfaEnabled: Boolean(r.mfa_enabled),
          platformRoles: r.platform_roles ?? [],
          orgCount: Number(r.org_count ?? 0),
          createdAt: new Date(r.created_at).toISOString(),
        })),
        total: countRes.rows[0]?.count ?? 0,
      };
    });
  }

  async updateUserStatus(
    targetUserId: string,
    status: 'ACTIVE' | 'SUSPENDED',
  ): Promise<
    | { ok: true; user: { id: string; email: string; status: string } }
    | { ok: false; reason: 'not_found' | 'last_platform_admin' }
  > {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const userRes = await client.query<{
        id: string;
        email: string;
        status: string;
      }>(
        `SELECT id, email, status FROM stack_atlas.users WHERE id = $1 FOR UPDATE`,
        [targetUserId],
      );
      const user = userRes.rows[0];
      if (!user) return { ok: false, reason: 'not_found' };

      if (status === 'SUSPENDED') {
        const remainingAdmins = await countRemainingActivePlatformAdminsLocked(
          client,
          targetUserId,
        );
        const isTargetAdmin = await hasPlatformAdminRole(client, targetUserId);
        if (isTargetAdmin && remainingAdmins < 1) {
          return { ok: false, reason: 'last_platform_admin' };
        }
      }

      const updated = await client.query<{
        id: string;
        email: string;
        status: string;
      }>(
        `UPDATE stack_atlas.users
         SET status = $2, updated_at = now()
         WHERE id = $1
         RETURNING id, email, status`,
        [targetUserId, status],
      );

      if (status === 'SUSPENDED') {
        await client.query(
          `UPDATE stack_atlas.sessions SET revoked_at = now()
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [targetUserId],
        );
        await client.query(
          `UPDATE stack_atlas.session_metadata SET revoked_at = now()
           WHERE account_id = $1 AND revoked_at IS NULL`,
          [targetUserId],
        );
      }

      return { ok: true, user: updated.rows[0]! };
    });
  }

  async grantUserRole(
    targetUserId: string,
    roleKey: string,
  ): Promise<
    { ok: true; roles: string[] } | { ok: false; reason: 'not_found' }
  > {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const userCheck = await client.query<{ id: string }>(
        `SELECT id FROM stack_atlas.users WHERE id = $1`,
        [targetUserId],
      );
      if (userCheck.rowCount === 0) return { ok: false, reason: 'not_found' };

      await client.query(
        `INSERT INTO stack_atlas.user_platform_roles (user_id, role_key)
         VALUES ($1, $2)
         ON CONFLICT (user_id, role_key) DO NOTHING`,
        [targetUserId, roleKey],
      );
      const rolesRes = await client.query<{ role_key: string }>(
        `SELECT role_key FROM stack_atlas.user_platform_roles
         WHERE user_id = $1 ORDER BY role_key ASC`,
        [targetUserId],
      );
      return { ok: true, roles: rolesRes.rows.map((r) => r.role_key) };
    });
  }

  async revokeUserRole(
    targetUserId: string,
    roleKey: string,
  ): Promise<
    | { ok: true; roles: string[] }
    | { ok: false; reason: 'not_found' | 'last_platform_admin' }
  > {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const userCheck = await client.query<{ id: string }>(
        `SELECT id FROM stack_atlas.users WHERE id = $1`,
        [targetUserId],
      );
      if (userCheck.rowCount === 0) return { ok: false, reason: 'not_found' };

      if (roleKey === 'platform-admin') {
        const remaining = await countRemainingActivePlatformAdminsLocked(
          client,
          targetUserId,
        );
        const isTargetAdmin = await hasPlatformAdminRole(client, targetUserId);
        if (isTargetAdmin && remaining < 1) {
          return { ok: false, reason: 'last_platform_admin' };
        }
      }

      await client.query(
        `DELETE FROM stack_atlas.user_platform_roles
         WHERE user_id = $1 AND role_key = $2`,
        [targetUserId, roleKey],
      );
      const rolesRes = await client.query<{ role_key: string }>(
        `SELECT role_key FROM stack_atlas.user_platform_roles
         WHERE user_id = $1 ORDER BY role_key ASC`,
        [targetUserId],
      );
      return { ok: true, roles: rolesRes.rows.map((r) => r.role_key) };
    });
  }

  // ======================== 2. EXERCISES ========================

  async listExercises(): Promise<ExerciseDefinition[]> {
    const res = await this.database.query<DbExerciseRow>(
      `SELECT id, version, title, track, difficulty, estimated_minutes,
              summary, instructions, hints_json, runtime, grader_mode, entry_package,
              starter_files_json, visible_tests_json, hidden_tests_json, limits_json
       FROM stack_atlas.exercises
       ORDER BY track ASC, id ASC`,
    );

    const merged = new Map<string, ExerciseDefinition>();
    for (const ex of SERVER_EXERCISE_CATALOG) {
      merged.set(ex.exerciseId, ex);
    }
    for (const row of res.rows) {
      merged.set(row.id, mapDbExerciseRow(row));
    }
    return [...merged.values()];
  }

  async findExerciseById(
    exerciseId: string,
  ): Promise<ExerciseDefinition | null> {
    const res = await this.database.query<DbExerciseRow>(
      `SELECT id, version, title, track, difficulty, estimated_minutes,
              summary, instructions, hints_json, runtime, grader_mode, entry_package,
              starter_files_json, visible_tests_json, hidden_tests_json, limits_json
       FROM stack_atlas.exercises
       WHERE id = $1`,
      [exerciseId],
    );
    if (res.rows[0]) return mapDbExerciseRow(res.rows[0]);
    return (
      SERVER_EXERCISE_CATALOG.find((e) => e.exerciseId === exerciseId) ?? null
    );
  }

  async upsertExercise(
    exerciseId: string,
    input: UpsertAdminExerciseDto,
  ): Promise<ExerciseDefinition> {
    const graderMode =
      input.graderMode ?? DEFAULT_GRADER_BY_RUNTIME[input.runtime];
    const limits = { ...DEFAULT_LIMITS, ...(input.limits ?? {}) };
    const res = await this.database.query<DbExerciseRow>(
      `INSERT INTO stack_atlas.exercises (
         id, version, title, track, difficulty, estimated_minutes,
         summary, instructions, hints_json, runtime, grader_mode, entry_package,
         starter_files_json, visible_tests_json, hidden_tests_json, limits_json, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13::jsonb, $14::jsonb, $15::jsonb, $16::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET
         version = EXCLUDED.version,
         title = EXCLUDED.title,
         track = EXCLUDED.track,
         difficulty = EXCLUDED.difficulty,
         estimated_minutes = EXCLUDED.estimated_minutes,
         summary = EXCLUDED.summary,
         instructions = EXCLUDED.instructions,
         hints_json = EXCLUDED.hints_json,
         runtime = EXCLUDED.runtime,
         grader_mode = EXCLUDED.grader_mode,
         entry_package = EXCLUDED.entry_package,
         starter_files_json = EXCLUDED.starter_files_json,
         visible_tests_json = EXCLUDED.visible_tests_json,
         hidden_tests_json = EXCLUDED.hidden_tests_json,
         limits_json = EXCLUDED.limits_json,
         updated_at = now()
       RETURNING id, version, title, track, difficulty, estimated_minutes,
                 summary, instructions, hints_json, runtime, grader_mode, entry_package,
                 starter_files_json, visible_tests_json, hidden_tests_json, limits_json`,
      [
        exerciseId,
        input.exerciseVersion ?? 'v1',
        input.title.trim(),
        input.track.trim(),
        input.difficulty,
        input.estimatedMinutes,
        input.summary.trim(),
        input.instructions.trim(),
        JSON.stringify(input.hints ?? []),
        input.runtime,
        graderMode,
        input.entryPackage ?? '.',
        JSON.stringify(input.starterFiles),
        JSON.stringify(input.visibleTestFiles),
        JSON.stringify(input.hiddenTestFiles ?? []),
        JSON.stringify(limits),
      ],
    );
    return mapDbExerciseRow(res.rows[0]!);
  }

  async deleteExercise(exerciseId: string): Promise<boolean> {
    const res = await this.database.query(
      `DELETE FROM stack_atlas.exercises WHERE id = $1`,
      [exerciseId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  // ======================== 3. LEARNING PATHS (IMMUTABLE SNAPSHOT) ========================

  async listPaths(): Promise<Array<Record<string, unknown>>> {
    const res = await this.database.query<{ catalog: Record<string, unknown> }>(
      `SELECT s.catalog
       FROM stack_atlas.content_catalog_active_snapshot a
       JOIN stack_atlas.content_catalog_snapshots s ON s.id = a.snapshot_id
       WHERE a.slot = 1`,
    );
    const paths = res.rows[0]?.catalog?.['paths'];
    return Array.isArray(paths)
      ? (paths as Array<Record<string, unknown>>)
      : [];
  }

  async upsertPath(
    actorAccountId: string,
    pathId: string,
    input: UpsertAdminPathDto,
  ): Promise<Record<string, unknown>> {
    return this.database.transaction(async (client) => {
      const currentRes = await client.query<{
        catalog: Record<string, unknown>;
      }>(
        `SELECT s.catalog
         FROM stack_atlas.content_catalog_active_snapshot a
         JOIN stack_atlas.content_catalog_snapshots s ON s.id = a.snapshot_id
         WHERE a.slot = 1`,
      );
      const baseCatalog: Record<string, unknown> = currentRes.rows[0]?.catalog
        ? { ...currentRes.rows[0].catalog }
        : { schema_version: '1', articles: [], paths: [] };
      if (!Array.isArray(baseCatalog['articles'])) {
        baseCatalog['articles'] = [];
      }
      baseCatalog['schema_version'] = '1';

      const existingPaths = Array.isArray(baseCatalog['paths'])
        ? [...(baseCatalog['paths'] as Array<Record<string, unknown>>)]
        : [];
      const nextEntry: Record<string, unknown> = {
        id: pathId,
        title: input.title.trim(),
        summary: input.summary?.trim() ?? '',
        description: input.description?.trim() ?? input.summary?.trim() ?? '',
        level: input.level?.trim() ?? 'Intermediate',
        estimatedHours: input.estimatedHours ?? 12,
        domains: input.domains ?? [],
        modules: input.modules ?? [],
        updatedAt: new Date().toISOString(),
      };
      const idx = existingPaths.findIndex((p) => p['id'] === pathId);
      if (idx >= 0) {
        existingPaths[idx] = { ...existingPaths[idx], ...nextEntry };
      } else {
        existingPaths.push(nextEntry);
      }
      baseCatalog['paths'] = existingPaths;

      await publishNewCatalogSnapshot(client, actorAccountId, baseCatalog);
      return nextEntry;
    });
  }

  async deletePath(actorAccountId: string, pathId: string): Promise<boolean> {
    return this.database.transaction(async (client) => {
      const currentRes = await client.query<{
        catalog: Record<string, unknown>;
      }>(
        `SELECT s.catalog
         FROM stack_atlas.content_catalog_active_snapshot a
         JOIN stack_atlas.content_catalog_snapshots s ON s.id = a.snapshot_id
         WHERE a.slot = 1`,
      );
      const baseCatalog = currentRes.rows[0]?.catalog
        ? { ...currentRes.rows[0].catalog }
        : null;
      if (!baseCatalog || !Array.isArray(baseCatalog['paths'])) {
        return false;
      }
      const before = baseCatalog['paths'] as Array<Record<string, unknown>>;
      const filtered = before.filter((p) => p['id'] !== pathId);
      if (filtered.length === before.length) {
        return false;
      }
      baseCatalog['paths'] = filtered;
      await publishNewCatalogSnapshot(client, actorAccountId, baseCatalog);
      return true;
    });
  }

  // ======================== 4. CHECKPOINTS ========================

  async listCheckpoints(query: {
    search?: string;
    status?: string;
    limit?: number;
  }): Promise<AdminCheckpointRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.trunc(query.limit ?? 100)));
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const params: unknown[] = [];
      const clauses: string[] = [];
      if (query.search?.trim()) {
        params.push(`%${query.search.trim().toLowerCase()}%`);
        clauses.push(
          `(lower(article_slug) LIKE $${params.length} OR lower(title) LIKE $${params.length})`,
        );
      }
      if (query.status?.trim()) {
        params.push(query.status.trim().toUpperCase());
        clauses.push(`status = $${params.length}`);
      }
      params.push(limit);
      const whereSql =
        clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await client.query<CheckpointRow>(
        `SELECT id, article_slug, title, passing_score, questions_json,
                org_id, version, status, source, author_account_id,
                published_by, published_at, created_at, updated_at
         FROM stack_atlas.checkpoints
         ${whereSql}
         ORDER BY updated_at DESC, article_slug ASC
         LIMIT $${params.length}`,
        params,
      );
      return res.rows.map(mapCheckpointRow);
    });
  }

  async upsertCheckpoint(
    actorAccountId: string,
    input: UpsertAdminCheckpointDto,
    existingId?: string,
  ): Promise<AdminCheckpointRecord | null> {
    const status = input.status ?? 'PUBLISHED';
    const passingScore = input.passingScore ?? 70;
    const normalizedSlug = input.articleSlug.trim().replace(/^\/+|\/+$/g, '');
    const orgId = input.orgId ?? null;

    return this.tenantContext.runWithSystemBypass(async (client) => {
      if (existingId) {
        if (status === 'PUBLISHED') {
          await client.query(
            `UPDATE stack_atlas.checkpoints
             SET status = 'ARCHIVED', updated_at = now()
             WHERE article_slug = $1
               AND (org_id IS NOT DISTINCT FROM $2::uuid)
               AND status = 'PUBLISHED'
               AND id <> $3`,
            [normalizedSlug, orgId, existingId],
          );
        }
        const updated = await client.query<CheckpointRow>(
          `UPDATE stack_atlas.checkpoints
           SET article_slug = $2,
               title = $3,
               passing_score = $4,
               questions_json = $5::jsonb,
               status = $6,
               source = 'cms',
               published_by = CASE WHEN $6 = 'PUBLISHED' THEN $7::uuid ELSE published_by END,
               published_at = CASE WHEN $6 = 'PUBLISHED' THEN COALESCE(published_at, now()) ELSE published_at END,
               updated_at = now()
           WHERE id = $1
           RETURNING id, article_slug, title, passing_score, questions_json,
                     org_id, version, status, source, author_account_id,
                     published_by, published_at, created_at, updated_at`,
          [
            existingId,
            normalizedSlug,
            input.title.trim(),
            passingScore,
            JSON.stringify(input.questions),
            status,
            actorAccountId,
          ],
        );
        return updated.rows[0] ? mapCheckpointRow(updated.rows[0]) : null;
      }

      if (status === 'PUBLISHED') {
        await client.query(
          `UPDATE stack_atlas.checkpoints
           SET status = 'ARCHIVED', updated_at = now()
           WHERE article_slug = $1
             AND (org_id IS NOT DISTINCT FROM $2::uuid)
             AND status = 'PUBLISHED'`,
          [normalizedSlug, orgId],
        );
      }

      const verRes = await client.query<{ next_ver: number }>(
        `SELECT COALESCE(MAX(version), 0)::int + 1 AS next_ver
         FROM stack_atlas.checkpoints
         WHERE article_slug = $1
           AND (org_id IS NOT DISTINCT FROM $2::uuid)`,
        [normalizedSlug, orgId],
      );
      const nextVersion = verRes.rows[0]?.next_ver ?? 1;

      const inserted = await client.query<CheckpointRow>(
        `INSERT INTO stack_atlas.checkpoints (
           id, article_slug, title, passing_score, questions_json,
           org_id, version, status, source, author_account_id,
           published_by, published_at, updated_at
         )
         VALUES (
           $1, $2, $3, $4, $5::jsonb,
           $6::uuid, $7, $8, 'cms', $9::uuid,
           CASE WHEN $8 = 'PUBLISHED' THEN $9::uuid ELSE NULL END,
           CASE WHEN $8 = 'PUBLISHED' THEN now() ELSE NULL END,
           now()
         )
         RETURNING id, article_slug, title, passing_score, questions_json,
                   org_id, version, status, source, author_account_id,
                   published_by, published_at, created_at, updated_at`,
        [
          randomUUID(),
          normalizedSlug,
          input.title.trim(),
          passingScore,
          JSON.stringify(input.questions),
          orgId,
          nextVersion,
          status,
          actorAccountId,
        ],
      );
      return mapCheckpointRow(inserted.rows[0]!);
    });
  }

  async deleteCheckpoint(id: string): Promise<boolean> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const res = await client.query(
        `DELETE FROM stack_atlas.checkpoints WHERE id = $1`,
        [id],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  // ======================== 5. ORGANIZATIONS & PLANS ========================

  async listOrganizations(query: {
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: AdminOrgListItem[]; total: number }> {
    const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 50)));
    const offset = Math.max(0, Math.trunc(query.offset ?? 0));
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const params: unknown[] = [];
      let whereSql = '';
      if (query.search?.trim()) {
        params.push(`%${query.search.trim().toLowerCase()}%`);
        whereSql = `WHERE lower(o.name) LIKE $1 OR lower(o.slug) LIKE $1`;
      }
      const countRes = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM stack_atlas.organizations o ${whereSql}`,
        params,
      );
      params.push(limit, offset);
      const res = await client.query<AdminOrgRow>(
        `SELECT o.id, o.slug, o.name, o.primary_domain, o.created_at,
                COALESCE(s.plan_tier, 'FREE') AS plan_tier,
                COALESCE(s.status, 'ACTIVE') AS subscription_status,
                COALESCE(s.seat_limit, 5) AS seat_limit,
                COALESCE(s.monthly_compute_credits, 500) AS monthly_compute_credits,
                (SELECT COUNT(*)::int FROM stack_atlas.org_memberships m
                 WHERE m.org_id = o.id AND m.status = 'ACTIVE') AS active_members,
                (SELECT COUNT(*)::int FROM stack_atlas.submissions sub
                 WHERE sub.org_id = o.id) AS total_submissions
         FROM stack_atlas.organizations o
         LEFT JOIN stack_atlas.subscriptions s ON s.org_id = o.id
         ${whereSql}
         ORDER BY o.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return {
        items: res.rows.map((r) => ({
          id: r.id,
          slug: r.slug,
          name: r.name,
          primaryDomain: r.primary_domain,
          planTier: r.plan_tier,
          subscriptionStatus: r.subscription_status,
          seatLimit: Number(r.seat_limit),
          monthlyComputeCredits: Number(r.monthly_compute_credits),
          activeMembers: Number(r.active_members),
          totalSubmissions: Number(r.total_submissions),
          createdAt: new Date(r.created_at).toISOString(),
        })),
        total: countRes.rows[0]?.count ?? 0,
      };
    });
  }

  async updateOrganizationPlan(
    orgId: string,
    actorAccountId: string,
    input: UpdateOrgPlanDto,
  ): Promise<{
    orgId: string;
    planTier: string;
    seatLimit: number;
    monthlyComputeCredits: number;
    grantedCredits: number;
  } | null> {
    const defaultSeats: Record<UpdateOrgPlanDto['planTier'], number> = {
      FREE: 5,
      PRO: 15,
      TEAM: 50,
      ENTERPRISE: 500,
    };
    const defaultCredits: Record<UpdateOrgPlanDto['planTier'], number> = {
      FREE: 500,
      PRO: 5_000,
      TEAM: 25_000,
      ENTERPRISE: 250_000,
    };

    return this.tenantContext.runWithSystemBypass(async (client) => {
      const orgCheck = await client.query<{ id: string }>(
        `SELECT id FROM stack_atlas.organizations WHERE id = $1`,
        [orgId],
      );
      if (orgCheck.rowCount === 0) return null;

      const seatLimit = input.seatLimit ?? defaultSeats[input.planTier];
      const monthlyCredits =
        input.monthlyComputeCredits ?? defaultCredits[input.planTier];

      await client.query(
        `INSERT INTO stack_atlas.subscriptions (
           id, org_id, plan_tier, status, seat_limit, monthly_compute_credits, updated_at
         )
         VALUES ($1, $2, $3, 'ACTIVE', $4, $5, now())
         ON CONFLICT (org_id) DO UPDATE SET
           plan_tier = EXCLUDED.plan_tier,
           status = 'ACTIVE',
           seat_limit = EXCLUDED.seat_limit,
           monthly_compute_credits = EXCLUDED.monthly_compute_credits,
           updated_at = now()`,
        [randomUUID(), orgId, input.planTier, seatLimit, monthlyCredits],
      );

      const grantCredits = input.grantCredits ?? 0;
      if (grantCredits > 0) {
        await client.query(
          `INSERT INTO stack_atlas.compute_credit_ledger (
             id, org_id, account_id, delta_credits, reason, metadata_json
           )
           VALUES ($1, $2, $3, $4, 'admin_plan_credit_grant', $5::jsonb)`,
          [
            randomUUID(),
            orgId,
            actorAccountId,
            grantCredits,
            JSON.stringify({ planTier: input.planTier }),
          ],
        );
      }

      return {
        orgId,
        planTier: input.planTier,
        seatLimit,
        monthlyComputeCredits: monthlyCredits,
        grantedCredits: grantCredits,
      };
    });
  }

  // ======================== 6. EXECUTION QUEUE & DLQ OPS ========================

  async getExecutionQueueSnapshot() {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const [
        subCountsRes,
        execOutboxRes,
        domainOutboxRes,
        emailOutboxRes,
        recentSubsRes,
      ] = await Promise.all([
        client.query<{ status: string; count: number }>(
          `SELECT status, COUNT(*)::int AS count
           FROM stack_atlas.submissions
           GROUP BY status`,
        ),
        client.query<{ pending: number; failed: number }>(
          `SELECT COUNT(*) FILTER (WHERE published_at IS NULL)::int AS pending,
                  COUNT(*) FILTER (WHERE published_at IS NULL AND attempts > 0)::int AS failed
           FROM stack_atlas.outbox_events`,
        ),
        client.query<{ pending: number; dead_lettered: number }>(
          `SELECT COUNT(*) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL)::int AS pending,
                  COUNT(*) FILTER (WHERE dead_lettered_at IS NOT NULL)::int AS dead_lettered
           FROM stack_atlas.domain_events_outbox`,
        ),
        client.query<{ pending: number; dead_lettered: number }>(
          `SELECT COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending,
                  COUNT(*) FILTER (WHERE status = 'DEAD_LETTERED')::int AS dead_lettered
           FROM stack_atlas.email_outbox`,
        ),
        client.query<{
          id: string;
          exercise_id: string;
          runtime: string;
          execution_mode: string;
          status: string;
          created_at: Date | string;
        }>(
          `SELECT id, exercise_id, runtime, execution_mode, status, created_at
           FROM stack_atlas.submissions
           ORDER BY created_at DESC
           LIMIT 25`,
        ),
      ]);

      const submissionsByStatus: Record<string, number> = {};
      for (const row of subCountsRes.rows) {
        submissionsByStatus[row.status] = Number(row.count);
      }

      return {
        submissionsByStatus,
        executionOutbox: {
          pending: execOutboxRes.rows[0]?.pending ?? 0,
          retrying: execOutboxRes.rows[0]?.failed ?? 0,
        },
        domainOutbox: {
          pending: domainOutboxRes.rows[0]?.pending ?? 0,
          deadLettered: domainOutboxRes.rows[0]?.dead_lettered ?? 0,
        },
        emailOutbox: {
          pending: emailOutboxRes.rows[0]?.pending ?? 0,
          deadLettered: emailOutboxRes.rows[0]?.dead_lettered ?? 0,
        },
        recentSubmissions: recentSubsRes.rows.map((r) => ({
          id: r.id,
          exerciseId: r.exercise_id,
          runtime: r.runtime,
          executionMode: r.execution_mode,
          status: r.status,
          createdAt: new Date(r.created_at).toISOString(),
        })),
      };
    });
  }

  async listDeadLetters(limit = 50) {
    const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)));
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const [domainDlq, emailDlq, execOutboxFailed] = await Promise.all([
        client.query<{
          id: string;
          event_type: string;
          aggregate_id: string;
          attempt_count: number;
          last_error: string | null;
          dead_lettered_at: Date | string;
        }>(
          `SELECT id, event_type, aggregate_id, attempt_count, last_error, dead_lettered_at
           FROM stack_atlas.domain_events_outbox
           WHERE dead_lettered_at IS NOT NULL
           ORDER BY dead_lettered_at DESC
           LIMIT $1`,
          [safeLimit],
        ),
        client.query<{
          id: string;
          template_key: string;
          recipient_email: string;
          attempt_count: number;
          last_error: string | null;
          dead_lettered_at: Date | string;
        }>(
          `SELECT id, template_key, recipient_email, attempt_count, last_error, dead_lettered_at
           FROM stack_atlas.email_outbox
           WHERE status = 'DEAD_LETTERED'
           ORDER BY dead_lettered_at DESC
           LIMIT $1`,
          [safeLimit],
        ),
        client.query<{
          id: string;
          event_type: string;
          aggregate_id: string;
          attempts: number;
          last_error: string | null;
          created_at: Date | string;
        }>(
          `SELECT id, event_type, aggregate_id, attempts, last_error, created_at
           FROM stack_atlas.outbox_events
           WHERE published_at IS NULL AND attempts > 0
           ORDER BY created_at DESC
           LIMIT $1`,
          [safeLimit],
        ),
      ]);

      return {
        items: [
          ...domainDlq.rows.map((r) => ({
            id: r.id,
            source: 'domain_events_outbox' as const,
            eventType: r.event_type,
            aggregateId: r.aggregate_id,
            attempts: r.attempt_count,
            lastError: r.last_error,
            failedAt: new Date(r.dead_lettered_at).toISOString(),
          })),
          ...emailDlq.rows.map((r) => ({
            id: r.id,
            source: 'email_outbox' as const,
            eventType: r.template_key,
            aggregateId: r.recipient_email,
            attempts: r.attempt_count,
            lastError: r.last_error,
            failedAt: new Date(r.dead_lettered_at).toISOString(),
          })),
          ...execOutboxFailed.rows.map((r) => ({
            id: r.id,
            source: 'outbox_events' as const,
            eventType: r.event_type,
            aggregateId: r.aggregate_id,
            attempts: r.attempts,
            lastError: r.last_error,
            failedAt: new Date(r.created_at).toISOString(),
          })),
        ],
      };
    });
  }

  async replayDeadLetterOrOutbox(id: string): Promise<{
    replayed: boolean;
    source: 'domain_events_outbox' | 'email_outbox' | 'outbox_events' | null;
  }> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const domainRes = await client.query(
        `UPDATE stack_atlas.domain_events_outbox
         SET dead_lettered_at = NULL,
             dispatched_at = NULL,
             attempt_count = 0,
             locked_until = NULL,
             next_attempt_at = now(),
             last_error = NULL
         WHERE id = $1`,
        [id],
      );
      if ((domainRes.rowCount ?? 0) > 0) {
        return { replayed: true, source: 'domain_events_outbox' };
      }

      const execRes = await client.query(
        `UPDATE stack_atlas.outbox_events
         SET published_at = NULL,
             attempts = 0,
             last_error = NULL
         WHERE id = $1`,
        [id],
      );
      if ((execRes.rowCount ?? 0) > 0) {
        return { replayed: true, source: 'outbox_events' };
      }

      const emailRes = await client.query(
        `UPDATE stack_atlas.email_outbox
         SET status = 'PENDING',
             dead_lettered_at = NULL,
             attempt_count = 0,
             locked_until = NULL,
             next_attempt_at = now(),
             last_error = NULL
         WHERE id = $1 AND payload_encrypted IS NOT NULL`,
        [id],
      );
      if ((emailRes.rowCount ?? 0) > 0) {
        return { replayed: true, source: 'email_outbox' };
      }

      return { replayed: false, source: null };
    });
  }
}

async function hasPlatformAdminRole(
  client: import('pg').PoolClient,
  userId: string,
): Promise<boolean> {
  const res = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM stack_atlas.user_platform_roles
       WHERE user_id = $1 AND role_key = 'platform-admin'
     ) AS exists`,
    [userId],
  );
  return Boolean(res.rows[0]?.exists);
}

async function countRemainingActivePlatformAdminsLocked(
  client: import('pg').PoolClient,
  excludeUserId: string,
): Promise<number> {
  // Lock all platform-admin assignment rows to serialize concurrent demotions/suspensions.
  const locked = await client.query<{ user_id: string }>(
    `SELECT r.user_id
     FROM stack_atlas.user_platform_roles r
     WHERE r.role_key = 'platform-admin'
     FOR UPDATE`,
  );
  if (locked.rows.length === 0) return 0;
  const remaining = await client.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count
     FROM stack_atlas.user_platform_roles r
     JOIN stack_atlas.users u ON u.id = r.user_id
     WHERE r.role_key = 'platform-admin'
       AND u.status = 'ACTIVE'
       AND r.user_id <> $1`,
    [excludeUserId],
  );
  return remaining.rows[0]?.count ?? 0;
}

async function publishNewCatalogSnapshot(
  client: import('pg').PoolClient,
  actorAccountId: string,
  catalog: Record<string, unknown>,
): Promise<void> {
  const serialized = JSON.stringify(catalog);
  const checksumSha256 = createHash('sha256').update(serialized).digest('hex');
  const commitSha = createHash('sha1')
    .update(`${randomUUID()}:${Date.now()}:${checksumSha256}`)
    .digest('hex');
  const snapshotId = randomUUID();

  await client.query(
    `INSERT INTO stack_atlas.content_catalog_snapshots (
       id, source_repository, source_commit_sha, checksum_sha256, catalog, created_by
     )
     VALUES ($1, 'tiecont/stack-atlas', $2, $3, $4::jsonb, $5)`,
    [snapshotId, commitSha, checksumSha256, serialized, actorAccountId],
  );
  await client.query(
    `INSERT INTO stack_atlas.content_catalog_active_snapshot (slot, snapshot_id, updated_at)
     VALUES (1, $1, now())
     ON CONFLICT (slot) DO UPDATE SET
       snapshot_id = EXCLUDED.snapshot_id,
       updated_at = now()`,
    [snapshotId],
  );
}

function mapDbExerciseRow(row: DbExerciseRow): ExerciseDefinition {
  const rawLimits = row.limits_json ?? {};
  return {
    exerciseId: row.id,
    exerciseVersion: row.version,
    title: row.title,
    track: row.track,
    difficulty: row.difficulty,
    estimatedMinutes: Number(row.estimated_minutes),
    summary: row.summary,
    instructions: row.instructions,
    hints: Array.isArray(row.hints_json) ? row.hints_json : [],
    runtime: row.runtime,
    graderMode: row.grader_mode,
    entryPackage: row.entry_package,
    starterFiles: Array.isArray(row.starter_files_json)
      ? row.starter_files_json
      : [],
    visibleTestFiles: Array.isArray(row.visible_tests_json)
      ? row.visible_tests_json
      : [],
    hiddenTestFiles: Array.isArray(row.hidden_tests_json)
      ? row.hidden_tests_json
      : [],
    limits: {
      timeout_ms: Number(rawLimits['timeout_ms'] ?? DEFAULT_LIMITS.timeout_ms),
      memory_mb: Number(rawLimits['memory_mb'] ?? DEFAULT_LIMITS.memory_mb),
      cpu_millicores: Number(
        rawLimits['cpu_millicores'] ?? DEFAULT_LIMITS.cpu_millicores,
      ),
      pids_limit: Number(rawLimits['pids_limit'] ?? DEFAULT_LIMITS.pids_limit),
      max_output_bytes: Number(
        rawLimits['max_output_bytes'] ?? DEFAULT_LIMITS.max_output_bytes,
      ),
    },
  };
}

function mapCheckpointRow(row: CheckpointRow): AdminCheckpointRecord {
  return {
    id: row.id,
    articleSlug: row.article_slug,
    title: row.title,
    passingScore: Number(row.passing_score),
    orgId: row.org_id,
    version: Number(row.version),
    status: row.status,
    source: row.source,
    questions: Array.isArray(row.questions_json) ? row.questions_json : [],
    authorAccountId: row.author_account_id,
    publishedBy: row.published_by,
    publishedAt: row.published_at
      ? new Date(row.published_at).toISOString()
      : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}
