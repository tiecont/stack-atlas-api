import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import { insertDomainEventOutbox } from '../../../database/unit-of-work.service';
import { TenantContextService } from '../services/tenant-context.service';
import type {
  ApiKeyAuthRecord,
  ApiKeySummaryRecord,
  OrgAnalyticsOverview,
  OrgMemberRecord,
  OrgMemberStatus,
  OrgRole,
  OrganizationRecord,
  ScimTokenAuthRecord,
  ScimTokenSummaryRecord,
  SsoAuthStateRecord,
  SsoProviderRecord,
  TeamRecord,
  WorkspaceRecord,
} from '../types/organizations.types';

interface OrgRow extends QueryResultRow {
  id: string;
  slug: string;
  name: string;
  primary_domain: string | null;
  ai_enabled: boolean;
  zero_data_retention: boolean;
  byo_llm_endpoint: string | null;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface WorkspaceRow extends QueryResultRow {
  id: string;
  org_id: string;
  slug: string;
  name: string;
  created_at: Date | string;
}

interface TeamRow extends QueryResultRow {
  id: string;
  org_id: string;
  workspace_id: string | null;
  name: string;
  external_id: string | null;
  member_count?: number;
  created_at: Date | string;
}

interface MemberRow extends QueryResultRow {
  id: string;
  org_id: string;
  user_id: string;
  email: string;
  team_id: string | null;
  role: OrgRole;
  status: OrgMemberStatus;
  created_at: Date | string;
}

interface SsoProviderRow extends QueryResultRow {
  id: string;
  org_id: string;
  protocol: 'OIDC' | 'SAML';
  domain: string;
  domains: string[] | null;
  issuer_url: string;
  client_id: string;
  client_secret_encrypted?: string | null;
  authorization_endpoint: string | null;
  token_endpoint: string | null;
  enabled: boolean;
  enforced: boolean;
  jit_provisioning: boolean;
  idp_entity_id?: string | null;
  idp_sso_url?: string | null;
  idp_x509_cert_pem?: string | null;
  sp_entity_id?: string | null;
  saml_name_id_format?: string | null;
  updated_at: Date | string;
}

interface ApiKeyRow extends QueryResultRow {
  id: string;
  org_id: string;
  name: string;
  key_prefix: string;
  key_hash?: string;
  scopes: string[];
  expires_at: Date | string | null;
  revoked_at: Date | string | null;
  last_used_at: Date | string | null;
  created_by?: string | null;
  created_at: Date | string;
}

interface ScimTokenRow extends QueryResultRow {
  id: string;
  org_id: string;
  name: string;
  token_prefix: string;
  token_hash?: string;
  revoked_at: Date | string | null;
  last_used_at: Date | string | null;
  created_at: Date | string;
}

@Injectable()
export class OrganizationsRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
  ) {}

  listOrgsForUser(
    accountId: string,
  ): Promise<Array<OrganizationRecord & { role: OrgRole }>> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<OrgRow & { role: OrgRole }>(
        `SELECT o.id, o.slug, o.name, o.primary_domain, o.ai_enabled,
                o.zero_data_retention, o.byo_llm_endpoint, o.created_by,
                o.created_at, o.updated_at, m.role
         FROM stack_atlas.organizations AS o
         JOIN stack_atlas.org_memberships AS m
           ON m.org_id = o.id
         WHERE m.user_id = $1 AND m.status = 'ACTIVE'
         ORDER BY o.created_at DESC`,
        [accountId],
      );
      return result.rows.map((row) => ({
        ...mapOrg(row),
        role: row.role,
      }));
    });
  }

  /** Lists all active organizations and their AI entitlement for multi-org governance evaluation. */
  listActiveOrgAiPoliciesForUser(accountId: string): Promise<
    Array<{
      orgId: string;
      aiEnabled: boolean;
      zeroDataRetention: boolean;
      aiEntitlementEnabled: boolean;
    }>
  > {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<{
        org_id: string;
        ai_enabled: boolean;
        zero_data_retention: boolean;
        ai_entitlement_enabled: boolean | null;
      }>(
        `SELECT o.id AS org_id,
                o.ai_enabled,
                o.zero_data_retention,
                e.enabled AS ai_entitlement_enabled
         FROM stack_atlas.org_memberships AS m
         JOIN stack_atlas.organizations AS o ON o.id = m.org_id
         LEFT JOIN stack_atlas.entitlements AS e
           ON e.org_id = o.id AND e.feature_key = 'ai_copilot'
         WHERE m.user_id = $1 AND m.status = 'ACTIVE'
         ORDER BY m.created_at ASC`,
        [accountId],
      );
      return result.rows.map((row) => ({
        orgId: row.org_id,
        aiEnabled: row.ai_enabled,
        zeroDataRetention: row.zero_data_retention,
        aiEntitlementEnabled: row.ai_entitlement_enabled ?? true,
      }));
    });
  }

  async findOrgById(orgId: string): Promise<OrganizationRecord | null> {
    const result = await this.database.query<OrgRow>(
      `SELECT id, slug, name, primary_domain, ai_enabled, zero_data_retention,
              byo_llm_endpoint, created_by, created_at, updated_at
       FROM stack_atlas.organizations
       WHERE id = $1`,
      [orgId],
    );
    return result.rows[0] ? mapOrg(result.rows[0]) : null;
  }

  findPrimaryOrgForUser(accountId: string): Promise<OrganizationRecord | null> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<OrgRow>(
        `SELECT o.id, o.slug, o.name, o.primary_domain, o.ai_enabled,
                o.zero_data_retention, o.byo_llm_endpoint, o.created_by,
                o.created_at, o.updated_at
         FROM stack_atlas.organizations AS o
         JOIN stack_atlas.org_memberships AS m ON m.org_id = o.id
         WHERE m.user_id = $1 AND m.status = 'ACTIVE'
         ORDER BY m.created_at ASC
         LIMIT 1`,
        [accountId],
      );
      return result.rows[0] ? mapOrg(result.rows[0]) : null;
    });
  }

  async createOrganization(input: {
    slug: string;
    name: string;
    primaryDomain?: string | null;
    aiEnabled?: boolean;
    zeroDataRetention?: boolean;
    ownerAccountId: string;
  }): Promise<OrganizationRecord> {
    const orgId = randomUUID();
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const inserted = await client.query<OrgRow>(
        `INSERT INTO stack_atlas.organizations (
           id, slug, name, primary_domain, ai_enabled, zero_data_retention, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, slug, name, primary_domain, ai_enabled, zero_data_retention,
                   byo_llm_endpoint, created_by, created_at, updated_at`,
        [
          orgId,
          input.slug,
          input.name,
          input.primaryDomain ?? null,
          input.aiEnabled ?? true,
          input.zeroDataRetention ?? false,
          input.ownerAccountId,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('Organization insert returned no row.');

      await client.query(
        `INSERT INTO stack_atlas.workspaces (id, org_id, slug, name)
         VALUES ($1, $2, 'default', 'Default Workspace')`,
        [randomUUID(), orgId],
      );
      await client.query(
        `INSERT INTO stack_atlas.org_memberships (id, org_id, user_id, role, status)
         VALUES ($1, $2, $3, 'ORG_OWNER', 'ACTIVE')`,
        [randomUUID(), orgId, input.ownerAccountId],
      );
      return mapOrg(row);
    });
  }

  async updateGovernance(
    orgId: string,
    input: {
      aiEnabled?: boolean;
      zeroDataRetention?: boolean;
      byoLlmEndpoint?: string | null;
    },
  ): Promise<OrganizationRecord | null> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<OrgRow>(
        `UPDATE stack_atlas.organizations
         SET ai_enabled = COALESCE($2, ai_enabled),
             zero_data_retention = COALESCE($3, zero_data_retention),
             byo_llm_endpoint = CASE WHEN $4::boolean THEN $5 ELSE byo_llm_endpoint END,
             updated_at = now()
         WHERE id = $1
         RETURNING id, slug, name, primary_domain, ai_enabled, zero_data_retention,
                   byo_llm_endpoint, created_by, created_at, updated_at`,
        [
          orgId,
          input.aiEnabled ?? null,
          input.zeroDataRetention ?? null,
          input.byoLlmEndpoint !== undefined,
          input.byoLlmEndpoint ?? null,
        ],
      );
      if (input.aiEnabled !== undefined) {
        await client.query(
          `INSERT INTO stack_atlas.entitlements (id, org_id, feature_key, enabled)
           VALUES ($1, $2, 'ai_copilot', $3)
           ON CONFLICT (org_id, feature_key) DO UPDATE
             SET enabled = EXCLUDED.enabled, updated_at = now()`,
          [randomUUID(), orgId, input.aiEnabled],
        );
      }
      return result.rows[0] ? mapOrg(result.rows[0]) : null;
    });
  }

  getUserOrgRole(orgId: string, accountId: string): Promise<OrgRole | null> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<{ role: OrgRole }>(
        `SELECT role
         FROM stack_atlas.org_memberships
         WHERE org_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
        [orgId, accountId],
      );
      return result.rows[0]?.role ?? null;
    });
  }

  async isPlatformAdmin(accountId: string): Promise<boolean> {
    const result = await this.database.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM stack_atlas.user_platform_roles
         WHERE user_id = $1 AND role_key = 'platform-admin'
       ) AS ok`,
      [accountId],
    );
    return Boolean(result.rows[0]?.ok);
  }

  listWorkspaces(orgId: string): Promise<WorkspaceRecord[]> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<WorkspaceRow>(
        `SELECT id, org_id, slug, name, created_at
         FROM stack_atlas.workspaces
         WHERE org_id = $1
         ORDER BY created_at ASC`,
        [orgId],
      );
      return result.rows.map((r) => ({
        id: r.id,
        orgId: r.org_id,
        slug: r.slug,
        name: r.name,
        createdAt: new Date(r.created_at),
      }));
    });
  }

  createWorkspace(
    orgId: string,
    slug: string,
    name: string,
  ): Promise<WorkspaceRecord> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<WorkspaceRow>(
        `INSERT INTO stack_atlas.workspaces (id, org_id, slug, name)
         VALUES ($1, $2, $3, $4)
         RETURNING id, org_id, slug, name, created_at`,
        [randomUUID(), orgId, slug, name],
      );
      const r = result.rows[0]!;
      return {
        id: r.id,
        orgId: r.org_id,
        slug: r.slug,
        name: r.name,
        createdAt: new Date(r.created_at),
      };
    });
  }

  listTeams(orgId: string): Promise<TeamRecord[]> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<TeamRow>(
        `SELECT t.id, t.org_id, t.workspace_id, t.name, t.external_id, t.created_at,
                COUNT(m.id) FILTER (WHERE m.status = 'ACTIVE')::int AS member_count
         FROM stack_atlas.teams AS t
         LEFT JOIN stack_atlas.org_memberships AS m
           ON m.team_id = t.id AND m.org_id = t.org_id
         WHERE t.org_id = $1
         GROUP BY t.id
         ORDER BY t.name ASC`,
        [orgId],
      );
      return result.rows.map((r) => ({
        id: r.id,
        orgId: r.org_id,
        workspaceId: r.workspace_id,
        name: r.name,
        externalId: r.external_id,
        memberCount: Number(r.member_count ?? 0),
        createdAt: new Date(r.created_at),
      }));
    });
  }

  createTeam(
    orgId: string,
    name: string,
    workspaceId?: string | null,
    externalId?: string | null,
  ): Promise<TeamRecord> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<TeamRow>(
        `INSERT INTO stack_atlas.teams (id, org_id, workspace_id, name, external_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, org_id, workspace_id, name, external_id, created_at`,
        [randomUUID(), orgId, workspaceId ?? null, name, externalId ?? null],
      );
      const r = result.rows[0]!;
      return {
        id: r.id,
        orgId: r.org_id,
        workspaceId: r.workspace_id,
        name: r.name,
        externalId: r.external_id,
        memberCount: 0,
        createdAt: new Date(r.created_at),
      };
    });
  }

  listMembers(orgId: string): Promise<OrgMemberRecord[]> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<MemberRow>(
        `SELECT m.id, m.org_id, m.user_id, u.email, m.team_id, m.role, m.status, m.created_at
         FROM stack_atlas.org_memberships AS m
         JOIN stack_atlas.users AS u ON u.id = m.user_id
         WHERE m.org_id = $1
         ORDER BY m.created_at ASC`,
        [orgId],
      );
      return result.rows.map(mapMember);
    });
  }

  findMember(
    orgId: string,
    userIdOrMemberId: string,
  ): Promise<OrgMemberRecord | null> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<MemberRow>(
        `SELECT m.id, m.org_id, m.user_id, u.email, m.team_id, m.role, m.status, m.created_at
         FROM stack_atlas.org_memberships AS m
         JOIN stack_atlas.users AS u ON u.id = m.user_id
         WHERE m.org_id = $1 AND (m.user_id = $2 OR m.id = $2)
         LIMIT 1`,
        [orgId, userIdOrMemberId],
      );
      return result.rows[0] ? mapMember(result.rows[0]) : null;
    });
  }

  countActiveOwners(orgId: string): Promise<number> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
         FROM stack_atlas.org_memberships
         WHERE org_id = $1 AND role = 'ORG_OWNER' AND status = 'ACTIVE'`,
        [orgId],
      );
      return result.rows[0]?.count ?? 0;
    });
  }

  addOrUpdateMember(
    orgId: string,
    userId: string,
    role: OrgRole,
    teamId?: string | null,
  ): Promise<OrgMemberRecord> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<MemberRow>(
        `WITH upserted AS (
           INSERT INTO stack_atlas.org_memberships (id, org_id, user_id, team_id, role, status)
           VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
           ON CONFLICT (org_id, user_id) DO UPDATE
             SET role = EXCLUDED.role,
                 team_id = COALESCE(EXCLUDED.team_id, stack_atlas.org_memberships.team_id),
                 status = 'ACTIVE',
                 updated_at = now()
           RETURNING id, org_id, user_id, team_id, role, status, created_at
         )
         SELECT up.id, up.org_id, up.user_id, u.email, up.team_id, up.role, up.status, up.created_at
         FROM upserted AS up
         JOIN stack_atlas.users AS u ON u.id = up.user_id`,
        [randomUUID(), orgId, userId, teamId ?? null, role],
      );
      return mapMember(result.rows[0]!);
    });
  }

  /** Ensures org membership on SSO/SCIM login WITHOUT ever demoting an existing role (e.g., ORG_OWNER). */
  ensureMemberPreservingRole(
    orgId: string,
    userId: string,
    defaultRole: OrgRole = 'MEMBER',
  ): Promise<OrgMemberRecord> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<MemberRow>(
        `WITH upserted AS (
           INSERT INTO stack_atlas.org_memberships (id, org_id, user_id, role, status)
           VALUES ($1, $2, $3, $4, 'ACTIVE')
           ON CONFLICT (org_id, user_id) DO UPDATE
             SET status = CASE
                   WHEN stack_atlas.org_memberships.status = 'INVITED' THEN 'ACTIVE'
                   ELSE stack_atlas.org_memberships.status
                 END,
                 updated_at = now()
           RETURNING id, org_id, user_id, team_id, role, status, created_at
         )
         SELECT up.id, up.org_id, up.user_id, u.email, up.team_id, up.role, up.status, up.created_at
         FROM upserted AS up
         JOIN stack_atlas.users AS u ON u.id = up.user_id`,
        [randomUUID(), orgId, userId, defaultRole],
      );
      return mapMember(result.rows[0]!);
    });
  }

  updateMember(
    orgId: string,
    userId: string,
    patch: { role?: OrgRole; status?: OrgMemberStatus; teamId?: string | null },
  ): Promise<OrgMemberRecord | null> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<MemberRow>(
        `WITH updated AS (
           UPDATE stack_atlas.org_memberships
           SET role = COALESCE($3, role),
               status = COALESCE($4, status),
               team_id = CASE WHEN $5::boolean THEN $6 ELSE team_id END,
               updated_at = now()
           WHERE org_id = $1 AND (user_id = $2 OR id = $2)
           RETURNING id, org_id, user_id, team_id, role, status, created_at
         )
         SELECT up.id, up.org_id, up.user_id, u.email, up.team_id, up.role, up.status, up.created_at
         FROM updated AS up
         JOIN stack_atlas.users AS u ON u.id = up.user_id`,
        [
          orgId,
          userId,
          patch.role ?? null,
          patch.status ?? null,
          patch.teamId !== undefined,
          patch.teamId ?? null,
        ],
      );
      return result.rows[0] ? mapMember(result.rows[0]) : null;
    });
  }

  removeMember(orgId: string, userId: string): Promise<boolean> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query(
        `DELETE FROM stack_atlas.org_memberships
         WHERE org_id = $1 AND (user_id = $2 OR id = $2)`,
        [orgId, userId],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  listApiKeys(orgId: string): Promise<ApiKeySummaryRecord[]> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<ApiKeyRow>(
        `SELECT id, org_id, name, key_prefix, scopes, expires_at, revoked_at, last_used_at, created_at
         FROM stack_atlas.api_keys
         WHERE org_id = $1
         ORDER BY created_at DESC`,
        [orgId],
      );
      return result.rows.map(mapApiKey);
    });
  }

  findActiveApiKeysByPrefix(keyPrefix: string): Promise<ApiKeyAuthRecord[]> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<ApiKeyRow>(
        `SELECT k.id, k.org_id, k.name, k.key_prefix, k.key_hash, k.scopes,
                k.expires_at, k.revoked_at, k.last_used_at, k.created_at,
                COALESCE(
                  k.created_by,
                  (SELECT m.user_id FROM stack_atlas.org_memberships AS m
                   WHERE m.org_id = k.org_id AND m.status = 'ACTIVE'
                   ORDER BY CASE WHEN m.role = 'ORG_OWNER' THEN 0 ELSE 1 END, m.created_at ASC
                   LIMIT 1)
                ) AS created_by
         FROM stack_atlas.api_keys AS k
         WHERE k.key_prefix = $1
           AND k.revoked_at IS NULL
           AND (k.expires_at IS NULL OR k.expires_at > now())`,
        [keyPrefix],
      );
      return result.rows.map((r) => ({
        ...mapApiKey(r),
        keyHash: r.key_hash ?? '',
        createdBy: r.created_by ?? null,
      }));
    });
  }

  touchApiKeyLastUsed(orgId: string, keyId: string): Promise<void> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      await client.query(
        `UPDATE stack_atlas.api_keys SET last_used_at = now() WHERE id = $1 AND org_id = $2`,
        [keyId, orgId],
      );
    });
  }

  createApiKey(input: {
    orgId: string;
    name: string;
    keyPrefix: string;
    keyHash: string;
    scopes: string[];
    expiresAt: Date | null;
    createdBy: string;
  }): Promise<ApiKeySummaryRecord> {
    return this.tenantContext.runInOrgContext(input.orgId, async (client) => {
      const result = await client.query<ApiKeyRow>(
        `INSERT INTO stack_atlas.api_keys (
           id, org_id, name, key_prefix, key_hash, scopes, expires_at, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
         RETURNING id, org_id, name, key_prefix, scopes, expires_at, revoked_at, last_used_at, created_at`,
        [
          randomUUID(),
          input.orgId,
          input.name,
          input.keyPrefix,
          input.keyHash,
          JSON.stringify(input.scopes),
          input.expiresAt,
          input.createdBy,
        ],
      );
      return mapApiKey(result.rows[0]!);
    });
  }

  revokeApiKey(orgId: string, keyId: string): Promise<boolean> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query(
        `UPDATE stack_atlas.api_keys
         SET revoked_at = now()
         WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL`,
        [keyId, orgId],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  findSsoByDomain(domain: string): Promise<SsoProviderRecord | null> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<SsoProviderRow>(
        `SELECT id, org_id, protocol, domain, domains, issuer_url, client_id,
                client_secret_encrypted, authorization_endpoint, token_endpoint,
                enabled, enforced, jit_provisioning,
                idp_entity_id, idp_sso_url, idp_x509_cert_pem, sp_entity_id, saml_name_id_format,
                updated_at
         FROM stack_atlas.sso_providers
         WHERE enabled = true
           AND (lower(domain) = lower($1) OR lower($1) = ANY(domains))
         LIMIT 1`,
        [domain],
      );
      return result.rows[0] ? mapSso(result.rows[0]) : null;
    });
  }

  findSsoByOrgId(orgId: string): Promise<SsoProviderRecord | null> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<SsoProviderRow>(
        `SELECT id, org_id, protocol, domain, domains, issuer_url, client_id,
                client_secret_encrypted, authorization_endpoint, token_endpoint,
                enabled, enforced, jit_provisioning,
                idp_entity_id, idp_sso_url, idp_x509_cert_pem, sp_entity_id, saml_name_id_format,
                updated_at
         FROM stack_atlas.sso_providers
         WHERE org_id = $1`,
        [orgId],
      );
      return result.rows[0] ? mapSso(result.rows[0]) : null;
    });
  }

  upsertSsoProvider(input: {
    orgId: string;
    protocol: 'OIDC' | 'SAML';
    domain: string;
    domains: string[];
    issuerUrl: string;
    clientId: string;
    clientSecretEncrypted?: string | null;
    authorizationEndpoint?: string | null;
    tokenEndpoint?: string | null;
    enabled: boolean;
    enforced: boolean;
    jitProvisioning: boolean;
    idpEntityId?: string | null;
    idpSsoUrl?: string | null;
    idpX509CertPem?: string | null;
    spEntityId?: string | null;
    samlNameIdFormat?: string | null;
  }): Promise<SsoProviderRecord> {
    return this.tenantContext.runInOrgContext(input.orgId, async (client) => {
      const result = await client.query<SsoProviderRow>(
        `INSERT INTO stack_atlas.sso_providers (
           id, org_id, protocol, domain, domains, issuer_url, client_id,
           client_secret_encrypted, authorization_endpoint, token_endpoint,
           enabled, enforced, jit_provisioning,
           idp_entity_id, idp_sso_url, idp_x509_cert_pem, sp_entity_id, saml_name_id_format
         )
         VALUES ($1, $2, $3, lower($4), $5::text[], $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
         ON CONFLICT (org_id) DO UPDATE
           SET protocol = EXCLUDED.protocol,
               domain = EXCLUDED.domain,
               domains = EXCLUDED.domains,
               issuer_url = EXCLUDED.issuer_url,
               client_id = EXCLUDED.client_id,
               client_secret_encrypted = COALESCE(EXCLUDED.client_secret_encrypted, stack_atlas.sso_providers.client_secret_encrypted),
               authorization_endpoint = EXCLUDED.authorization_endpoint,
               token_endpoint = EXCLUDED.token_endpoint,
               enabled = EXCLUDED.enabled,
               enforced = EXCLUDED.enforced,
               jit_provisioning = EXCLUDED.jit_provisioning,
               idp_entity_id = COALESCE(EXCLUDED.idp_entity_id, stack_atlas.sso_providers.idp_entity_id),
               idp_sso_url = COALESCE(EXCLUDED.idp_sso_url, stack_atlas.sso_providers.idp_sso_url),
               idp_x509_cert_pem = COALESCE(EXCLUDED.idp_x509_cert_pem, stack_atlas.sso_providers.idp_x509_cert_pem),
               sp_entity_id = COALESCE(EXCLUDED.sp_entity_id, stack_atlas.sso_providers.sp_entity_id),
               saml_name_id_format = COALESCE(EXCLUDED.saml_name_id_format, stack_atlas.sso_providers.saml_name_id_format),
               updated_at = now()
         RETURNING id, org_id, protocol, domain, domains, issuer_url, client_id,
                   client_secret_encrypted, authorization_endpoint, token_endpoint,
                   enabled, enforced, jit_provisioning,
                   idp_entity_id, idp_sso_url, idp_x509_cert_pem, sp_entity_id, saml_name_id_format,
                   updated_at`,
        [
          randomUUID(),
          input.orgId,
          input.protocol,
          input.domain,
          input.domains.map((d) => d.trim().toLowerCase()),
          input.issuerUrl,
          input.clientId,
          input.clientSecretEncrypted ?? null,
          input.authorizationEndpoint ?? null,
          input.tokenEndpoint ?? null,
          input.enabled,
          input.enforced,
          input.jitProvisioning,
          input.idpEntityId ?? null,
          input.idpSsoUrl ?? null,
          input.idpX509CertPem ?? null,
          input.spEntityId ?? null,
          input.samlNameIdFormat ??
            'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        ],
      );
      return mapSso(result.rows[0]!);
    });
  }

  /**
   * Atomically records a consumed SAML Assertion ID hash under org FORCE RLS.
   * Returns true if newly recorded, or false if the assertion was already consumed (replay).
   */
  consumeSamlAssertion(
    orgId: string,
    assertionIdHash: string,
    expiresAt: Date,
  ): Promise<boolean> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const res = await client.query<{ assertion_id_hash: string }>(
        `INSERT INTO stack_atlas.saml_consumed_assertions (
           assertion_id_hash, org_id, expires_at
         )
         VALUES ($1, $2, $3)
         ON CONFLICT (assertion_id_hash) DO NOTHING
         RETURNING assertion_id_hash`,
        [assertionIdHash, orgId, expiresAt],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  async createSsoAuthState(input: {
    stateHash: string;
    orgId: string;
    codeVerifier: string;
    nonce: string;
    redirectUri: string;
    ttlSeconds?: number;
  }): Promise<void> {
    await this.database.query(
      `INSERT INTO stack_atlas.sso_auth_states (
         state_hash, org_id, code_verifier, nonce, redirect_uri, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, now() + ($6 * interval '1 second'))`,
      [
        input.stateHash,
        input.orgId,
        input.codeVerifier,
        input.nonce,
        input.redirectUri,
        input.ttlSeconds ?? 600,
      ],
    );
  }

  async consumeSsoAuthState(
    orgId: string,
    stateHash: string,
  ): Promise<SsoAuthStateRecord | null> {
    const res = await this.database.query<{
      state_hash: string;
      org_id: string;
      code_verifier: string;
      nonce: string;
      redirect_uri: string;
      expires_at: Date | string;
    }>(
      `DELETE FROM stack_atlas.sso_auth_states
       WHERE state_hash = $1
         AND org_id = $2
         AND expires_at > now()
       RETURNING state_hash, org_id, code_verifier, nonce, redirect_uri, expires_at`,
      [stateHash, orgId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      stateHash: r.state_hash,
      orgId: r.org_id,
      codeVerifier: r.code_verifier,
      nonce: r.nonce,
      redirectUri: r.redirect_uri,
      expiresAt: new Date(r.expires_at),
    };
  }

  /** Returns all verified domains owned by an org (primary_domain + sso_providers.domains). */
  async listVerifiedOrgDomains(orgId: string): Promise<string[]> {
    const [org, sso] = await Promise.all([
      this.findOrgById(orgId),
      this.findSsoByOrgId(orgId),
    ]);
    const domains = new Set<string>();
    if (org?.primaryDomain) {
      domains.add(org.primaryDomain.trim().toLowerCase());
    }
    if (sso) {
      for (const d of sso.domains) {
        if (d.trim()) domains.add(d.trim().toLowerCase());
      }
      if (sso.domain.trim()) {
        domains.add(sso.domain.trim().toLowerCase());
      }
    }
    return [...domains];
  }

  listScimTokens(orgId: string): Promise<ScimTokenSummaryRecord[]> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query<ScimTokenRow>(
        `SELECT id, org_id, name, token_prefix, revoked_at, last_used_at, created_at
         FROM stack_atlas.scim_tokens
         WHERE org_id = $1
         ORDER BY created_at DESC`,
        [orgId],
      );
      return result.rows.map((r) => ({
        id: r.id,
        orgId: r.org_id,
        name: r.name,
        tokenPrefix: r.token_prefix,
        revokedAt: r.revoked_at ? new Date(r.revoked_at) : null,
        lastUsedAt: r.last_used_at ? new Date(r.last_used_at) : null,
        createdAt: new Date(r.created_at),
      }));
    });
  }

  revokeScimToken(orgId: string, tokenId: string): Promise<boolean> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const result = await client.query(
        `UPDATE stack_atlas.scim_tokens
         SET revoked_at = now()
         WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL`,
        [tokenId, orgId],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  createScimToken(input: {
    orgId: string;
    name: string;
    tokenPrefix: string;
    tokenHash: string;
    createdBy: string;
  }): Promise<ScimTokenSummaryRecord> {
    return this.tenantContext.runInOrgContext(input.orgId, async (client) => {
      const result = await client.query<ScimTokenRow>(
        `INSERT INTO stack_atlas.scim_tokens (
           id, org_id, name, token_prefix, token_hash, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, org_id, name, token_prefix, revoked_at, last_used_at, created_at`,
        [
          randomUUID(),
          input.orgId,
          input.name,
          input.tokenPrefix,
          input.tokenHash,
          input.createdBy,
        ],
      );
      const r = result.rows[0]!;
      return {
        id: r.id,
        orgId: r.org_id,
        name: r.name,
        tokenPrefix: r.token_prefix,
        revokedAt: r.revoked_at ? new Date(r.revoked_at) : null,
        lastUsedAt: r.last_used_at ? new Date(r.last_used_at) : null,
        createdAt: new Date(r.created_at),
      };
    });
  }

  findActiveScimTokensByPrefix(
    tokenPrefix: string,
  ): Promise<ScimTokenAuthRecord[]> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const result = await client.query<ScimTokenRow>(
        `SELECT id, org_id, name, token_prefix, token_hash, revoked_at, last_used_at, created_at
         FROM stack_atlas.scim_tokens
         WHERE token_prefix = $1 AND revoked_at IS NULL`,
        [tokenPrefix],
      );
      return result.rows.map((r) => ({
        id: r.id,
        orgId: r.org_id,
        name: r.name,
        tokenPrefix: r.token_prefix,
        tokenHash: r.token_hash ?? '',
        revokedAt: null,
        lastUsedAt: r.last_used_at ? new Date(r.last_used_at) : null,
        createdAt: new Date(r.created_at),
      }));
    });
  }

  touchScimTokenLastUsed(orgId: string, tokenId: string): Promise<void> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      await client.query(
        `UPDATE stack_atlas.scim_tokens SET last_used_at = now() WHERE id = $1 AND org_id = $2`,
        [tokenId, orgId],
      );
    });
  }

  /**
   * Atomically deactivates a SCIM user in `orgId`: suspends ONLY the calling org's
   * `org_memberships`, and suspends global `users.status` + revokes global sessions ONLY
   * when the user has zero remaining active memberships in other organizations.
   */
  deactivateUserAtomically(
    orgId: string,
    userId: string,
  ): Promise<{ member: OrgMemberRecord; globallySuspended: boolean } | null> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const memberRes = await client.query<MemberRow>(
        `WITH updated AS (
           UPDATE stack_atlas.org_memberships
           SET status = 'SUSPENDED', updated_at = now()
           WHERE org_id = $1 AND user_id = $2
           RETURNING id, org_id, user_id, team_id, role, status, created_at
         )
         SELECT up.id, up.org_id, up.user_id, u.email, up.team_id, up.role, up.status, up.created_at
         FROM updated AS up
         JOIN stack_atlas.users AS u ON u.id = up.user_id`,
        [orgId, userId],
      );
      const memberRow = memberRes.rows[0];
      if (!memberRow) return null;

      const otherOrgsRes = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
         FROM stack_atlas.org_memberships
         WHERE user_id = $1 AND org_id <> $2 AND status = 'ACTIVE'`,
        [userId, orgId],
      );
      const otherActiveOrgs = otherOrgsRes.rows[0]?.count ?? 0;

      let globallySuspended = false;
      if (otherActiveOrgs === 0) {
        await client.query(
          `UPDATE stack_atlas.users
           SET status = 'SUSPENDED', updated_at = now()
           WHERE id = $1`,
          [userId],
        );
        await client.query(
          `UPDATE stack_atlas.sessions
           SET revoked_at = now()
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId],
        );
        globallySuspended = true;
      }

      return { member: mapMember(memberRow), globallySuspended };
    });
  }

  getAnalyticsOverview(orgId: string): Promise<OrgAnalyticsOverview> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const [
        membersRes,
        submissionsRes,
        evidenceRes,
        reviewsRes,
        skillMatrixRes,
        teamRes,
      ] = await Promise.all([
        client.query<{ total_members: number; active_learners: number }>(
          `SELECT
             COUNT(DISTINCT m.user_id)::int AS total_members,
             COUNT(DISTINCT e.account_id)::int AS active_learners
           FROM stack_atlas.org_memberships AS m
           LEFT JOIN stack_atlas.learning_evidence AS e
             ON e.account_id = m.user_id
           WHERE m.org_id = $1 AND m.status = 'ACTIVE'`,
          [orgId],
        ),
        client.query<{
          total_submissions: number;
          passed_submissions: number;
        }>(
          `SELECT
             COUNT(s.id)::int AS total_submissions,
             COUNT(s.id) FILTER (WHERE s.status = 'PASSED')::int AS passed_submissions
           FROM stack_atlas.org_memberships AS m
           JOIN stack_atlas.submissions AS s ON s.account_id = m.user_id
           WHERE m.org_id = $1 AND m.status = 'ACTIVE'`,
          [orgId],
        ),
        client.query<{ tier: string; count: number }>(
          `SELECT e.tier, COUNT(*)::int AS count
           FROM stack_atlas.org_memberships AS m
           JOIN stack_atlas.learning_evidence AS e ON e.account_id = m.user_id
           WHERE m.org_id = $1 AND m.status = 'ACTIVE'
           GROUP BY e.tier`,
          [orgId],
        ),
        client.query<{ due_reviews: number }>(
          `SELECT COUNT(r.id)::int AS due_reviews
           FROM stack_atlas.org_memberships AS m
           JOIN stack_atlas.review_schedules AS r ON r.account_id = m.user_id
           WHERE m.org_id = $1 AND m.status = 'ACTIVE' AND r.due_at <= now()`,
          [orgId],
        ),
        client.query<{
          domain: string;
          learners_started: number;
          learners_practiced: number;
          learners_verified: number;
          avg_score_pct: number;
        }>(
          `WITH scoped AS (
             SELECT e.account_id,
                    CASE
                      WHEN e.topic_key LIKE 'articles/%' THEN split_part(e.topic_key, '/', 2)
                      WHEN e.topic_key LIKE 'exercise:go-%' THEN 'golang'
                      WHEN e.topic_key LIKE 'exercise:py-%' THEN 'python'
                      WHEN e.topic_key LIKE 'exercise:js-%' THEN 'javascript'
                      WHEN e.topic_key LIKE 'exercise:sql-%' THEN 'databases'
                      ELSE split_part(e.topic_key, ':', 1)
                    END AS domain,
                    e.tier,
                    COALESCE(e.score, 0.5) AS score
             FROM stack_atlas.org_memberships AS m
             JOIN stack_atlas.learning_evidence AS e ON e.account_id = m.user_id
             WHERE m.org_id = $1 AND m.status = 'ACTIVE'
           )
           SELECT domain,
                  COUNT(DISTINCT account_id)::int AS learners_started,
                  COUNT(DISTINCT account_id) FILTER (
                    WHERE tier IN ('PRACTICED', 'APPLIED', 'VERIFIED_LATER')
                  )::int AS learners_practiced,
                  COUNT(DISTINCT account_id) FILTER (
                    WHERE tier = 'VERIFIED_LATER'
                  )::int AS learners_verified,
                  ROUND(AVG(score) * 100)::int AS avg_score_pct
           FROM scoped
           WHERE domain <> ''
           GROUP BY domain
           ORDER BY learners_started DESC, domain ASC`,
          [orgId],
        ),
        client.query<{
          team_id: string;
          team_name: string;
          member_count: number;
          total_submissions: number;
          passed_submissions: number;
          learners_with_evidence: number;
        }>(
          `SELECT t.id AS team_id,
                  t.name AS team_name,
                  COUNT(DISTINCT m.user_id)::int AS member_count,
                  COUNT(DISTINCT s.id)::int AS total_submissions,
                  COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'PASSED')::int AS passed_submissions,
                  COUNT(DISTINCT e.account_id)::int AS learners_with_evidence
           FROM stack_atlas.teams AS t
           LEFT JOIN stack_atlas.org_memberships AS m
             ON m.team_id = t.id AND m.org_id = t.org_id AND m.status = 'ACTIVE'
           LEFT JOIN stack_atlas.submissions AS s
             ON s.account_id = m.user_id
           LEFT JOIN stack_atlas.learning_evidence AS e
             ON e.account_id = m.user_id
           WHERE t.org_id = $1
           GROUP BY t.id, t.name
           ORDER BY t.name ASC`,
          [orgId],
        ),
      ]);

      const totalMembers = membersRes.rows[0]?.total_members ?? 0;
      const activeLearners = membersRes.rows[0]?.active_learners ?? 0;
      const totalSubmissions = submissionsRes.rows[0]?.total_submissions ?? 0;
      const passedSubmissions = submissionsRes.rows[0]?.passed_submissions ?? 0;
      const dueReviewsCount = reviewsRes.rows[0]?.due_reviews ?? 0;
      const passRatePercent =
        totalSubmissions > 0
          ? Math.round((passedSubmissions / totalSubmissions) * 100)
          : 0;

      const evidenceByTier: Record<string, number> = {};
      for (const row of evidenceRes.rows) {
        evidenceByTier[row.tier] = row.count;
      }

      const skillMatrix = skillMatrixRes.rows.map((row) => ({
        domain: row.domain,
        learnersStarted: row.learners_started,
        learnersPracticed: row.learners_practiced,
        learnersVerified: row.learners_verified,
        avgScore: row.avg_score_pct,
      }));

      const avgMasteryRate =
        skillMatrix.length > 0
          ? Math.round(
              skillMatrix.reduce((sum, r) => sum + r.avgScore, 0) /
                skillMatrix.length,
            )
          : passRatePercent;

      return {
        orgId,
        totalMembers,
        activeLearners,
        totalSubmissions,
        passedSubmissions,
        passRatePercent,
        avgMasteryRate,
        dueReviewsCount,
        evidenceByTier,
        skillMatrix,
        teamBreakdown: teamRes.rows.map((row) => ({
          teamId: row.team_id,
          teamName: row.team_name,
          memberCount: row.member_count,
          totalSubmissions: row.total_submissions,
          passedSubmissions: row.passed_submissions,
          passRatePercent:
            row.total_submissions > 0
              ? Math.round(
                  (row.passed_submissions / row.total_submissions) * 100,
                )
              : 0,
          completionRatePercent:
            row.member_count > 0
              ? Math.min(
                  100,
                  Math.round(
                    (row.learners_with_evidence / row.member_count) * 100,
                  ),
                )
              : 0,
        })),
      };
    });
  }

  listInvitations(orgId: string): Promise<
    Array<{
      id: string;
      orgId: string;
      inviterAccountId: string | null;
      inviteeEmail: string;
      inviteeAccountId: string | null;
      teamId: string | null;
      role: OrgRole;
      status: string;
      expiresAt: Date;
      respondedAt: Date | null;
      createdAt: Date;
    }>
  > {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const res = await client.query<{
        id: string;
        org_id: string;
        inviter_account_id: string | null;
        invitee_email: string;
        invitee_account_id: string | null;
        team_id: string | null;
        role: OrgRole;
        status: string;
        expires_at: Date | string;
        responded_at: Date | string | null;
        created_at: Date | string;
      }>(
        `SELECT id, org_id, inviter_account_id, invitee_email, invitee_account_id,
                team_id, role, status, expires_at, responded_at, created_at
         FROM stack_atlas.organization_invitations
         WHERE org_id = $1
         ORDER BY created_at DESC`,
        [orgId],
      );
      return res.rows.map((r) => ({
        id: r.id,
        orgId: r.org_id,
        inviterAccountId: r.inviter_account_id,
        inviteeEmail: r.invitee_email,
        inviteeAccountId: r.invitee_account_id,
        teamId: r.team_id,
        role: r.role,
        status: r.status,
        expiresAt: new Date(r.expires_at),
        respondedAt: r.responded_at ? new Date(r.responded_at) : null,
        createdAt: new Date(r.created_at),
      }));
    });
  }

  async createInvitation(input: {
    orgId: string;
    inviterAccountId: string;
    inviteeEmail: string;
    role: OrgRole;
    teamId?: string | null;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<{
    id: string;
    orgId: string;
    orgName: string;
    inviteeEmail: string;
    inviteeAccountId: string | null;
    teamId: string | null;
    role: OrgRole;
    status: string;
    expiresAt: Date;
    createdAt: Date;
  }> {
    return this.tenantContext.runWithSystemBypass(async (client) => {
      const normalizedEmail = input.inviteeEmail.trim().toLowerCase();
      const orgRes = await client.query<{ name: string; seat_limit: number }>(
        `SELECT o.name, COALESCE(s.seat_limit, 5) AS seat_limit
         FROM stack_atlas.organizations o
         LEFT JOIN stack_atlas.subscriptions s ON s.org_id = o.id
         WHERE o.id = $1
         FOR UPDATE OF o`,
        [input.orgId],
      );
      const orgRow = orgRes.rows[0];
      if (!orgRow) {
        throw new Error('ORGANIZATION_NOT_FOUND');
      }

      const activeSeatsRes = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
         FROM stack_atlas.org_memberships
         WHERE org_id = $1 AND status = 'ACTIVE'`,
        [input.orgId],
      );
      if ((activeSeatsRes.rows[0]?.count ?? 0) >= orgRow.seat_limit) {
        throw new Error('SEAT_LIMIT_EXCEEDED');
      }

      const userRes = await client.query<{ id: string }>(
        `SELECT id FROM stack_atlas.users WHERE lower(email) = $1 LIMIT 1`,
        [normalizedEmail],
      );
      const inviteeAccountId = userRes.rows[0]?.id ?? null;

      if (inviteeAccountId) {
        const alreadyMember = await client.query<{ id: string }>(
          `SELECT id FROM stack_atlas.org_memberships
           WHERE org_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
          [input.orgId, inviteeAccountId],
        );
        if ((alreadyMember.rowCount ?? 0) > 0) {
          throw new Error('ALREADY_ACTIVE_MEMBER');
        }
      }

      const id = randomUUID();
      const inserted = await client.query<{
        id: string;
        org_id: string;
        invitee_email: string;
        invitee_account_id: string | null;
        team_id: string | null;
        role: OrgRole;
        status: string;
        expires_at: Date | string;
        created_at: Date | string;
      }>(
        `INSERT INTO stack_atlas.organization_invitations (
           id, org_id, inviter_account_id, invitee_email, invitee_account_id,
           team_id, role, token_hash, status, expires_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9)
         RETURNING id, org_id, invitee_email, invitee_account_id, team_id,
                   role, status, expires_at, created_at`,
        [
          id,
          input.orgId,
          input.inviterAccountId,
          normalizedEmail,
          inviteeAccountId,
          input.teamId ?? null,
          input.role,
          input.tokenHash,
          input.expiresAt,
        ],
      );
      const row = inserted.rows[0]!;

      await insertDomainEventOutbox(client, {
        eventType: 'tenant.organization_invitation_created.v1',
        aggregateType: 'organization_invitation',
        aggregateId: row.id,
        orgId: input.orgId,
        actorAccountId: input.inviterAccountId,
        payload: {
          invitationId: row.id,
          orgId: input.orgId,
          orgName: orgRow.name,
          inviteeEmail: normalizedEmail,
          inviteeAccountId,
          role: row.role,
        },
      });

      return {
        id: row.id,
        orgId: row.org_id,
        orgName: orgRow.name,
        inviteeEmail: row.invitee_email,
        inviteeAccountId: row.invitee_account_id,
        teamId: row.team_id,
        role: row.role,
        status: row.status,
        expiresAt: new Date(row.expires_at),
        createdAt: new Date(row.created_at),
      };
    });
  }

  revokeInvitation(orgId: string, invitationId: string): Promise<boolean> {
    return this.tenantContext.runInOrgContext(orgId, async (client) => {
      const res = await client.query(
        `UPDATE stack_atlas.organization_invitations
         SET status = 'REVOKED', responded_at = now()
         WHERE id = $1 AND org_id = $2 AND status = 'PENDING'`,
        [invitationId, orgId],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }
}

function mapOrg(row: OrgRow): OrganizationRecord {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    primaryDomain: row.primary_domain,
    aiEnabled: row.ai_enabled,
    zeroDataRetention: row.zero_data_retention,
    byoLlmEndpoint: row.byo_llm_endpoint,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapMember(row: MemberRow): OrgMemberRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    userId: row.user_id,
    email: row.email,
    teamId: row.team_id,
    role: row.role,
    status: row.status,
    createdAt: new Date(row.created_at),
  };
}

function mapSso(row: SsoProviderRow): SsoProviderRecord {
  const domains =
    Array.isArray(row.domains) && row.domains.length > 0
      ? row.domains
      : [row.domain];
  return {
    id: row.id,
    orgId: row.org_id,
    protocol: row.protocol,
    domain: row.domain,
    domains,
    issuerUrl: row.issuer_url,
    clientId: row.client_id,
    clientSecretEncrypted: row.client_secret_encrypted ?? null,
    authorizationEndpoint: row.authorization_endpoint,
    tokenEndpoint: row.token_endpoint,
    enabled: row.enabled,
    enforced: Boolean(row.enforced),
    jitProvisioning: row.jit_provisioning,
    ...(row.idp_entity_id !== undefined
      ? { idpEntityId: row.idp_entity_id }
      : {}),
    ...(row.idp_sso_url !== undefined ? { idpSsoUrl: row.idp_sso_url } : {}),
    ...(row.idp_x509_cert_pem !== undefined
      ? { idpX509CertPem: row.idp_x509_cert_pem }
      : {}),
    ...(row.sp_entity_id !== undefined ? { spEntityId: row.sp_entity_id } : {}),
    ...(row.saml_name_id_format !== undefined
      ? { samlNameIdFormat: row.saml_name_id_format }
      : {}),
    updatedAt: new Date(row.updated_at),
  };
}

function mapApiKey(row: ApiKeyRow): ApiKeySummaryRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    keyPrefix: row.key_prefix,
    scopes: row.scopes ?? [],
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at) : null,
    createdAt: new Date(row.created_at),
  };
}
