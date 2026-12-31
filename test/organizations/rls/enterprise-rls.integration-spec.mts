import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../scripts/migrations/runner.mjs';
import { DatabaseService } from '../../../src/database/database.service.js';
import { AuditRepository } from '../../../src/modules/audit/repositories/audit.repository.js';
import { AuditService } from '../../../src/modules/audit/services/audit.service.js';
import { TenantContextService } from '../../../src/modules/organizations/services/tenant-context.service.js';
import { requirePostgresTestDatabaseUrl } from '../../postgres-test-safety.js';

const databaseUrl = requirePostgresTestDatabaseUrl();

const EXPECTED_FORCE_RLS_TABLES = [
  'account_preferences',
  'account_profiles',
  'ai_interaction_audit',
  'api_keys',
  'audit_events',
  'bookmarks',
  'checkpoints',
  'compute_credit_ledger',
  'domain_event_deliveries',
  'domain_events_outbox',
  'email_outbox',
  'entitlements',
  'learner_daily_activity',
  'learner_dashboard_projections',
  'notifications',
  'org_cohort_analytics_projections',
  'org_memberships',
  'organization_invitations',
  'saml_consumed_assertions',
  'scim_tokens',
  'session_metadata',
  'skill_certificates',
  'sso_providers',
  'study_notes',
  'subscriptions',
  'teams',
  'workspaces',
] as const;

const EXPECTED_TOTAL_TABLES = 52;

describe('Enterprise PostgreSQL FORCE RLS and tamper-evident audit chain', () => {
  let pool: Pool;
  let database: DatabaseService;
  let tenantContext: TenantContextService;
  let rlsPool: Pool;
  let rlsTenantContext: TenantContextService;
  let rlsRoleName: string | null = null;
  let auditService: AuditService;

  const orgA = randomUUID();
  const orgB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();

  beforeAll(async () => {
    await migrate('up', databaseUrl);
    await migrate('data-up', databaseUrl);
    pool = new Pool({ connectionString: databaseUrl });
    database = new DatabaseService(pool);
    tenantContext = new TenantContextService(database);
    const auditRepo = new AuditRepository(tenantContext);
    auditService = new AuditService(auditRepo);

    // Seed two isolated users & orgs with FORCE RLS active
    await pool.query(
      `INSERT INTO stack_atlas.users (id, email, password_hash, status)
       VALUES ($1, $2, 'scrypt$test$hash', 'ACTIVE'),
              ($3, $4, 'scrypt$test$hash', 'ACTIVE')`,
      [
        userA,
        `rls-a-${orgA.slice(0, 8)}@acme.test`,
        userB,
        `rls-b-${orgB.slice(0, 8)}@beta.test`,
      ],
    );

    for (const [orgId, slug, ownerId] of [
      [orgA, `rls-org-a-${orgA.slice(0, 8)}`, userA],
      [orgB, `rls-org-b-${orgB.slice(0, 8)}`, userB],
    ] as const) {
      await tenantContext.runInOrgContext(orgId, async (client) => {
        await client.query(
          `INSERT INTO stack_atlas.organizations (id, slug, name, created_by)
           VALUES ($1, $2, $3, $4)`,
          [orgId, slug, `Org ${slug}`, ownerId],
        );
        await client.query(
          `INSERT INTO stack_atlas.workspaces (id, org_id, slug, name)
           VALUES ($1, $2, 'default', 'Default Workspace')`,
          [randomUUID(), orgId],
        );
        await client.query(
          `INSERT INTO stack_atlas.org_memberships (id, org_id, user_id, role, status)
           VALUES ($1, $2, $3, 'ORG_OWNER', 'ACTIVE')`,
          [randomUUID(), orgId, ownerId],
        );
      });
    }

    // PostgreSQL FORCE ROW LEVEL SECURITY applies to table owners, NOT to
    // SUPERUSER/BYPASSRLS roles (such as POSTGRES_USER=stack_atlas in CI).
    // Provision an ephemeral NOSUPERUSER NOBYPASSRLS role when needed so RLS
    // enforcement is exercised authentically against PostgreSQL.
    const roleCheck = await pool.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      current_db: string;
    }>(
      `SELECT r.rolsuper, r.rolbypassrls, current_database() AS current_db
       FROM pg_roles AS r
       WHERE r.rolname = current_user`,
    );
    const currentRole = roleCheck.rows[0];
    if (currentRole?.rolsuper || currentRole?.rolbypassrls) {
      rlsRoleName = `stack_atlas_rls_${randomBytes(6).toString('hex')}`;
      const rlsPassword = randomBytes(18).toString('hex');
      const quotedDb = currentRole.current_db.replaceAll('"', '""');
      await pool.query(
        `CREATE ROLE ${rlsRoleName} LOGIN PASSWORD '${rlsPassword}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
      );
      await pool.query(
        `GRANT CONNECT ON DATABASE "${quotedDb}" TO ${rlsRoleName}`,
      );
      await pool.query(`GRANT USAGE ON SCHEMA stack_atlas TO ${rlsRoleName}`);
      await pool.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA stack_atlas TO ${rlsRoleName}`,
      );
      await pool.query(
        `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA stack_atlas TO ${rlsRoleName}`,
      );

      const rlsUrl = new URL(databaseUrl);
      rlsUrl.username = rlsRoleName;
      rlsUrl.password = rlsPassword;
      rlsPool = new Pool({ connectionString: rlsUrl.toString() });
      rlsTenantContext = new TenantContextService(new DatabaseService(rlsPool));
    } else {
      rlsPool = pool;
      rlsTenantContext = tenantContext;
    }
  });

  afterAll(async () => {
    if (rlsPool && rlsPool !== pool) {
      await rlsPool.end();
    }
    if (rlsRoleName && pool) {
      await pool.query(`DROP OWNED BY ${rlsRoleName}`);
      await pool.query(`DROP ROLE IF EXISTS ${rlsRoleName}`);
    }
    await pool?.end();
  });

  it('enforces fail-closed FORCE ROW LEVEL SECURITY across tenant tables under a NOSUPERUSER NOBYPASSRLS role', async () => {
    // 0. Confirm exact v3 schema totals (52 tables & all 27 FORCE RLS tables)
    //    and that assertions execute under a NOSUPERUSER NOBYPASSRLS role.
    const allTables = await pool.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'stack_atlas'
         AND table_type = 'BASE TABLE'
       ORDER BY table_name ASC`,
    );
    expect(allTables.rows).toHaveLength(EXPECTED_TOTAL_TABLES);

    const allForcedRls = await pool.query<{ relname: string }>(
      `SELECT c.relname
       FROM pg_class AS c
       JOIN pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'stack_atlas'
         AND c.relkind = 'r'
         AND c.relrowsecurity = true
         AND c.relforcerowsecurity = true
       ORDER BY c.relname ASC`,
    );
    expect(allForcedRls.rows.map((r) => r.relname)).toEqual([
      ...EXPECTED_FORCE_RLS_TABLES,
    ]);

    const rlsCatalog = await pool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class AS c
       JOIN pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'stack_atlas'
         AND c.relname = ANY($1::text[])
       ORDER BY c.relname ASC`,
      [[...EXPECTED_FORCE_RLS_TABLES]],
    );
    expect(rlsCatalog.rows).toHaveLength(EXPECTED_FORCE_RLS_TABLES.length);
    for (const row of rlsCatalog.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }

    const rlsRoleFlags = await rlsPool.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls
       FROM pg_roles
       WHERE rolname = current_user`,
    );
    expect(rlsRoleFlags.rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
    });

    // 1. Querying without setting app.current_org_id returns 0 rows (fail-closed)
    const noCtxWorkspaces = await rlsPool.query(
      `SELECT id FROM stack_atlas.workspaces WHERE org_id IN ($1, $2)`,
      [orgA, orgB],
    );
    expect(noCtxWorkspaces.rowCount).toBe(0);

    const noCtxMemberships = await rlsPool.query(
      `SELECT id FROM stack_atlas.org_memberships WHERE org_id IN ($1, $2)`,
      [orgA, orgB],
    );
    expect(noCtxMemberships.rowCount).toBe(0);

    // 2. Direct INSERT without org context is rejected with PG 42501 (RLS violation)
    await expect(
      rlsPool.query(
        `INSERT INTO stack_atlas.workspaces (id, org_id, slug, name)
         VALUES ($1, $2, 'unscoped', 'Should Fail')`,
        [randomUUID(), orgA],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 3. Setting Org A context returns ONLY Org A rows and blocks inserting Org B rows
    await rlsTenantContext.runInOrgContext(orgA, async (client) => {
      const visible = await client.query<{ org_id: string }>(
        `SELECT org_id FROM stack_atlas.workspaces WHERE org_id IN ($1, $2)`,
        [orgA, orgB],
      );
      expect(visible.rows).toHaveLength(1);
      expect(visible.rows[0]?.org_id).toBe(orgA);
    });

    await expect(
      rlsTenantContext.runInOrgContext(orgA, (client) =>
        client.query(
          `INSERT INTO stack_atlas.workspaces (id, org_id, slug, name)
           VALUES ($1, $2, 'cross-tenant', 'Cross Tenant Fail')`,
          [randomUUID(), orgB],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 4. Setting Org B context returns ONLY Org B rows
    await rlsTenantContext.runInOrgContext(orgB, async (client) => {
      const visible = await client.query<{ org_id: string }>(
        `SELECT org_id FROM stack_atlas.workspaces WHERE org_id IN ($1, $2)`,
        [orgA, orgB],
      );
      expect(visible.rows).toHaveLength(1);
      expect(visible.rows[0]?.org_id).toBe(orgB);
    });

    // 5. Explicit audited system bypass works transaction-locally even for non-superuser role
    await rlsTenantContext.runWithSystemBypass(async (client) => {
      const allSeeded = await client.query<{ org_id: string }>(
        `SELECT org_id FROM stack_atlas.workspaces WHERE org_id IN ($1, $2)`,
        [orgA, orgB],
      );
      expect(allSeeded.rows).toHaveLength(2);
    });
  });

  it('enforces Dual-Principal FORCE RLS (app.current_account_id + app.current_org_id) across all v3 personal, hybrid outbox, invitation, checkpoint, and SAML tables', async () => {
    // 1. Account-scoped tables (account_profiles, bookmarks) isolate User A vs User B
    await rlsTenantContext.runInAccountContext(userA, async (client) => {
      await client.query(
        `INSERT INTO stack_atlas.account_profiles (account_id, display_name, timezone)
         VALUES ($1, 'Alice A', 'UTC')`,
        [userA],
      );
      await client.query(
        `INSERT INTO stack_atlas.bookmarks (id, account_id, target_type, target_slug, title_snapshot)
         VALUES ($1, $2, 'ARTICLE', 'articles/golang/timeout', 'Go Timeouts')`,
        [randomUUID(), userA],
      );
    });

    await rlsTenantContext.runInAccountContext(userB, async (client) => {
      const profiles = await client.query(
        `SELECT account_id FROM stack_atlas.account_profiles WHERE account_id = $1`,
        [userA],
      );
      expect(profiles.rowCount).toBe(0);

      const bookmarks = await client.query(
        `SELECT id FROM stack_atlas.bookmarks WHERE account_id = $1`,
        [userA],
      );
      expect(bookmarks.rowCount).toBe(0);
    });

    await expect(
      rlsTenantContext.runInAccountContext(userB, (client) =>
        client.query(
          `INSERT INTO stack_atlas.bookmarks (id, account_id, target_type, target_slug, title_snapshot)
           VALUES ($1, $2, 'ARTICLE', 'articles/golang/forged', 'Cross-account fail')`,
          [randomUUID(), userA],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 2. Hybrid domain_events_outbox: personal events (org_id IS NULL) require actor_account_id = current_account_id;
    //    org events require org_id = current_org_id; domain_event_deliveries is strictly relay-only.
    const personalEvtId = randomUUID();
    await rlsTenantContext.runInAccountContext(userA, async (client) => {
      await client.query(
        `INSERT INTO stack_atlas.domain_events_outbox (
           id, event_type, aggregate_type, aggregate_id, org_id, actor_account_id, correlation_id, payload_json
         )
         VALUES ($1, 'workspace.bookmark_toggled.v1', 'bookmark', $2, NULL, $3, 'corr-personal', '{}'::jsonb)`,
        [personalEvtId, personalEvtId, userA],
      );
    });

    await expect(
      rlsTenantContext.runInAccountContext(userB, (client) => {
        const spoofId = randomUUID();
        return client.query(
          `INSERT INTO stack_atlas.domain_events_outbox (
             id, event_type, aggregate_type, aggregate_id, org_id, actor_account_id, correlation_id, payload_json
           )
           VALUES ($1, 'workspace.bookmark_toggled.v1', 'bookmark', $2, NULL, $3, 'corr-spoof', '{}'::jsonb)`,
          [spoofId, spoofId, userA],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      rlsTenantContext.runInAccountContext(userA, (client) =>
        client.query(
          `INSERT INTO stack_atlas.domain_event_deliveries (event_id, consumer_name)
           VALUES ($1, 'forged-consumer')`,
          [personalEvtId],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 3. organization_invitations dual policy: Org A creates invite for User B -> User B can read it, Org B cannot
    const inviteId = randomUUID();
    await rlsTenantContext.runInOrgContext(orgA, async (client) => {
      await client.query(
        `INSERT INTO stack_atlas.organization_invitations (
           id, org_id, inviter_account_id, invitee_email, invitee_account_id, role, token_hash, expires_at
         )
         VALUES ($1, $2, $3, $4, $5, 'MEMBER', $6, now() + interval '7 days')`,
        [
          inviteId,
          orgA,
          userA,
          `invitee-${inviteId.slice(0, 8)}@beta.test`,
          userB,
          'a'.repeat(64),
        ],
      );
    });

    await rlsTenantContext.runInAccountContext(userB, async (client) => {
      const inbox = await client.query(
        `SELECT id FROM stack_atlas.organization_invitations WHERE id = $1`,
        [inviteId],
      );
      expect(inbox.rowCount).toBe(1);
    });

    await rlsTenantContext.runInOrgContext(orgB, async (client) => {
      const crossOrg = await client.query(
        `SELECT id FROM stack_atlas.organization_invitations WHERE id = $1`,
        [inviteId],
      );
      expect(crossOrg.rowCount).toBe(0);
    });

    // 4. checkpoints: Org A draft isolated from Org B, global published readable by all
    const orgDraftSlug = `articles/golang/org-draft-${orgA.slice(0, 8)}`;
    await rlsTenantContext.runInOrgContext(orgA, async (client) => {
      await client.query(
        `INSERT INTO stack_atlas.checkpoints (
           id, article_slug, title, passing_score, questions_json, org_id, version, status, source
         )
         VALUES ($1, $2, 'Org A Private Draft', 80, '[]'::jsonb, $3, 1, 'DRAFT', 'cms')`,
        [randomUUID(), orgDraftSlug, orgA],
      );
    });

    await rlsTenantContext.runInOrgContext(orgB, async (client) => {
      const leaked = await client.query(
        `SELECT id FROM stack_atlas.checkpoints WHERE article_slug = $1`,
        [orgDraftSlug],
      );
      expect(leaked.rowCount).toBe(0);
    });

    // 5. saml_consumed_assertions strictly tenant-scoped per org_id
    const hashA = 'b'.repeat(64);
    await rlsTenantContext.runInOrgContext(orgA, async (client) => {
      await client.query(
        `INSERT INTO stack_atlas.saml_consumed_assertions (assertion_id_hash, org_id, expires_at)
         VALUES ($1, $2, now() + interval '1 hour')`,
        [hashA, orgA],
      );
    });
    await rlsTenantContext.runInOrgContext(orgB, async (client) => {
      const visible = await client.query(
        `SELECT assertion_id_hash FROM stack_atlas.saml_consumed_assertions WHERE assertion_id_hash = $1`,
        [hashA],
      );
      expect(visible.rowCount).toBe(0);
    });

    // 6. P2-3 (Migration 070): notifications_account_isolation strictly isolates by account_id
    //    even when both callers share the EXACT same org_id!
    const orgNotifId = randomUUID();
    await rlsTenantContext.runInPrincipalContext(
      { accountId: userA, orgId: orgA },
      async (client) => {
        await client.query(
          `INSERT INTO stack_atlas.notifications (
             id, account_id, org_id, category, event_type, title, body
           )
           VALUES ($1, $2, $3, 'SECURITY', 'identity.password_changed.v1', 'Private Alert', 'Personal security alert')`,
          [orgNotifId, userA, orgA],
        );
      },
    );
    await rlsTenantContext.runInPrincipalContext(
      { accountId: userB, orgId: orgA },
      async (client) => {
        const leaked = await client.query(
          `SELECT id FROM stack_atlas.notifications WHERE id = $1`,
          [orgNotifId],
        );
        expect(leaked.rowCount).toBe(0);
      },
    );
    await rlsTenantContext.runInAccountContext(userA, async (client) => {
      const own = await client.query(
        `SELECT id FROM stack_atlas.notifications WHERE id = $1`,
        [orgNotifId],
      );
      expect(own.rowCount).toBe(1);
    });
  });

  it('maintains contiguous per-org audit_events org_seq hash chains across interleaved tenants and blocks UPDATE, DELETE, and TRUNCATE', async () => {
    // Interleave Org A -> Org B -> Org A -> Org B so global seq has cross-org gaps
    const a1 = await auditService.record({
      orgId: orgA,
      actorAccountId: userA,
      action: 'rls.test.a1',
      resourceType: 'organization',
      resourceId: orgA,
      outcome: 'succeeded',
      metadata: { step: 1 },
    });
    const b1 = await auditService.record({
      orgId: orgB,
      actorAccountId: userB,
      action: 'rls.test.b1',
      resourceType: 'organization',
      resourceId: orgB,
      outcome: 'succeeded',
      metadata: { step: 1 },
    });
    const a2 = await auditService.record({
      orgId: orgA,
      actorAccountId: userA,
      action: 'rls.test.a2',
      resourceType: 'organization',
      resourceId: orgA,
      outcome: 'succeeded',
      metadata: { step: 2 },
    });
    const b2 = await auditService.record({
      orgId: orgB,
      actorAccountId: userB,
      action: 'rls.test.b2',
      resourceType: 'organization',
      resourceId: orgB,
      outcome: 'succeeded',
      metadata: { step: 2 },
    });

    expect(a1?.orgSeq).toBe(1);
    expect(b1?.orgSeq).toBe(1);
    expect(a2?.orgSeq).toBe(2);
    expect(b2?.orgSeq).toBe(2);
    expect(a2?.prevHash).toBe(a1?.rowHash);
    expect(b2?.prevHash).toBe(b1?.rowHash);

    const listA = await auditService.listOrgAuditEvents(orgA, userA, {
      limit: 50,
      offset: 0,
      format: 'default',
    });
    expect(listA.items).toHaveLength(2);
    expect(listA.chainVerified).toBe(true);

    const listB = await auditService.listOrgAuditEvents(orgB, userB, {
      limit: 50,
      offset: 0,
      format: 'default',
    });
    expect(listB.items).toHaveLength(2);
    expect(listB.chainVerified).toBe(true);

    // Tamper prevention: UPDATE, DELETE, and TRUNCATE are all blocked by PostgreSQL triggers
    await expect(
      tenantContext.runInOrgContext(orgA, (client) =>
        client.query(
          `UPDATE stack_atlas.audit_events SET action = 'tampered' WHERE id = $1`,
          [a1!.id],
        ),
      ),
    ).rejects.toThrow(/immutable/i);

    await expect(
      tenantContext.runInOrgContext(orgA, (client) =>
        client.query(`DELETE FROM stack_atlas.audit_events WHERE id = $1`, [
          a1!.id,
        ]),
      ),
    ).rejects.toThrow(/immutable/i);

    await expect(
      tenantContext.runWithSystemBypass((client) =>
        client.query(`TRUNCATE TABLE stack_atlas.audit_events`),
      ),
    ).rejects.toThrow(/immutable/i);
  });
});
