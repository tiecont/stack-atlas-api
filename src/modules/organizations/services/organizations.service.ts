import { createHash, randomBytes } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { assertSafePublicHttpsUrl } from '../../../common/security/safe-outbound-http';

export { assertSafePublicHttpsUrl };
import { AuditService } from '../../audit/services/audit.service';
import { AccountService } from '../../identity/account/services/account.service';
import { OutboxRelayRepository } from '../../notifications/repositories/outbox-relay.repository';
import { OrganizationsRepository } from '../repositories/organizations.repository';
import type {
  ApiKeySummaryRecord,
  OrgAnalyticsOverview,
  OrgMemberRecord,
  OrgMemberStatus,
  OrgRole,
  OrganizationRecord,
  TeamRecord,
  WorkspaceRecord,
} from '../types/organizations.types';

const ADMIN_ROLES = new Set<OrgRole>(['ORG_OWNER', 'ORG_ADMIN']);
const MANAGER_ROLES = new Set<OrgRole>([
  'ORG_OWNER',
  'ORG_ADMIN',
  'TEAM_MANAGER',
]);

@Injectable()
export class OrganizationsService {
  constructor(
    @Inject(OrganizationsRepository)
    private readonly repository: OrganizationsRepository,
    @Optional()
    @Inject(AccountService)
    private readonly accounts?: AccountService,
    @Optional() private readonly audit?: AuditService,
    @Optional()
    @Inject(OutboxRelayRepository)
    private readonly outboxRelay?: OutboxRelayRepository,
  ) {}

  listForUser(accountId: string) {
    return this.repository.listOrgsForUser(accountId);
  }

  findPrimaryOrgForUser(accountId: string): Promise<OrganizationRecord | null> {
    return this.repository.findPrimaryOrgForUser(accountId);
  }

  /**
   * Computes effective AI governance for an account across either an explicitly
   * requested organization (membership verified) or the strictest policy across
   * ALL active organization memberships (preventing multi-org ZDR/AI bypass).
   */
  async resolveEffectiveAiGovernance(
    accountId: string,
    requestedOrgId?: string,
  ): Promise<{
    orgId: string | null;
    aiEnabled: boolean;
    zeroDataRetention: boolean;
    provider: string;
  }> {
    const policies =
      await this.repository.listActiveOrgAiPoliciesForUser(accountId);

    if (requestedOrgId) {
      const matched = policies.find((p) => p.orgId === requestedOrgId);
      if (matched) {
        return {
          orgId: matched.orgId,
          aiEnabled: matched.aiEnabled && matched.aiEntitlementEnabled,
          zeroDataRetention: matched.zeroDataRetention,
          provider: 'deterministic-offline',
        };
      }
      if (await this.repository.isPlatformAdmin(accountId)) {
        const org = await this.repository.findOrgById(requestedOrgId);
        if (!org) {
          throw new NotFoundException('Organization not found.');
        }
        return {
          orgId: org.id,
          aiEnabled: org.aiEnabled,
          zeroDataRetention: org.zeroDataRetention,
          provider: 'deterministic-offline',
        };
      }
      throw new ForbiddenException(
        'Organization membership is required for the requested organization.',
      );
    }

    if (policies.length === 0) {
      return {
        orgId: null,
        aiEnabled: true,
        zeroDataRetention: false,
        provider: 'deterministic-offline',
      };
    }

    const blockingOrg = policies.find(
      (p) => !p.aiEnabled || !p.aiEntitlementEnabled,
    );
    const zdrEnabled = policies.some((p) => p.zeroDataRetention);
    return {
      orgId: blockingOrg?.orgId ?? policies[0]!.orgId,
      aiEnabled: !blockingOrg,
      zeroDataRetention: zdrEnabled,
      provider: 'deterministic-offline',
    };
  }

  async createOrganization(
    accountId: string,
    input: {
      slug: string;
      name: string;
      primaryDomain?: string;
      aiEnabled?: boolean;
      zeroDataRetention?: boolean;
    },
  ): Promise<OrganizationRecord> {
    try {
      const org = await this.repository.createOrganization({
        ...input,
        primaryDomain: input.primaryDomain?.trim().toLowerCase() ?? null,
        ownerAccountId: accountId,
      });
      await this.audit?.record({
        orgId: org.id,
        actorAccountId: accountId,
        action: 'org.created',
        resourceType: 'organization',
        resourceId: org.id,
        outcome: 'succeeded',
        metadata: { slug: org.slug, name: org.name },
      });
      return org;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          'Organization slug or primary domain already exists.',
        );
      }
      throw error;
    }
  }

  async getOrganization(
    orgId: string,
    accountId: string,
  ): Promise<OrganizationRecord> {
    await this.requireMembership(orgId, accountId);
    const org = await this.repository.findOrgById(orgId);
    if (!org) throw new NotFoundException('Organization not found.');
    return org;
  }

  async updateGovernance(
    orgId: string,
    accountId: string,
    input: {
      aiEnabled?: boolean;
      zeroDataRetention?: boolean;
      byoLlmEndpoint?: string | null;
    },
  ): Promise<OrganizationRecord> {
    await this.requireAdmin(orgId, accountId);
    let normalizedEndpoint = input.byoLlmEndpoint;
    if (typeof input.byoLlmEndpoint === 'string') {
      const trimmed = input.byoLlmEndpoint.trim();
      if (trimmed.length === 0) {
        normalizedEndpoint = null;
      } else {
        const validated = assertSafePublicHttpsUrl(trimmed, 'byoLlmEndpoint');
        normalizedEndpoint = validated.toString();
      }
    }
    const updated = await this.repository.updateGovernance(orgId, {
      ...input,
      ...(input.byoLlmEndpoint !== undefined
        ? { byoLlmEndpoint: normalizedEndpoint }
        : {}),
    });
    if (!updated) throw new NotFoundException('Organization not found.');
    await this.audit?.record({
      orgId,
      actorAccountId: accountId,
      action: 'org.governance_updated',
      resourceType: 'organization',
      resourceId: orgId,
      outcome: 'succeeded',
      metadata: {
        aiEnabled: updated.aiEnabled,
        zeroDataRetention: updated.zeroDataRetention,
        byoLlmConfigured: Boolean(updated.byoLlmEndpoint),
      },
    });
    return updated;
  }

  async listWorkspaces(
    orgId: string,
    accountId: string,
  ): Promise<WorkspaceRecord[]> {
    await this.requireMembership(orgId, accountId);
    return this.repository.listWorkspaces(orgId);
  }

  async createWorkspace(
    orgId: string,
    accountId: string,
    input: { slug: string; name: string },
  ): Promise<WorkspaceRecord> {
    await this.requireAdmin(orgId, accountId);
    try {
      const workspace = await this.repository.createWorkspace(
        orgId,
        input.slug,
        input.name,
      );
      await this.audit?.record({
        orgId,
        actorAccountId: accountId,
        action: 'org.workspace_created',
        resourceType: 'workspace',
        resourceId: workspace.id,
        outcome: 'succeeded',
        metadata: { slug: workspace.slug },
      });
      return workspace;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          'Workspace slug already exists in organization.',
        );
      }
      throw error;
    }
  }

  async listTeams(orgId: string, accountId: string): Promise<TeamRecord[]> {
    await this.requireMembership(orgId, accountId);
    return this.repository.listTeams(orgId);
  }

  async createTeam(
    orgId: string,
    accountId: string,
    input: { name: string; workspaceId?: string },
  ): Promise<TeamRecord> {
    await this.requireManager(orgId, accountId);
    try {
      const team = await this.repository.createTeam(
        orgId,
        input.name,
        input.workspaceId ?? null,
      );
      await this.audit?.record({
        orgId,
        actorAccountId: accountId,
        action: 'org.team_created',
        resourceType: 'team',
        resourceId: team.id,
        outcome: 'succeeded',
        metadata: { name: team.name },
      });
      return team;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          'Team name already exists in organization.',
        );
      }
      throw error;
    }
  }

  async listMembers(
    orgId: string,
    accountId: string,
  ): Promise<OrgMemberRecord[]> {
    await this.requireMembership(orgId, accountId);
    return this.repository.listMembers(orgId);
  }

  async addMemberByEmail(
    orgId: string,
    accountId: string,
    input: { email: string; role?: OrgRole; teamId?: string },
  ): Promise<OrgMemberRecord> {
    const privilege = await this.requireAdminPrivilege(orgId, accountId);
    const targetRole = input.role ?? 'MEMBER';
    if (targetRole === 'ORG_OWNER' && !privilege.isOwnerOrPlatformAdmin) {
      throw new ForbiddenException(
        'Only an organization owner or platform administrator can assign the ORG_OWNER role.',
      );
    }

    const creds = await this.accounts?.findForAuthentication(input.email);
    if (!creds) {
      throw new NotFoundException('Target user account was not found.');
    }

    const existing = await this.repository.findMember(orgId, creds.account.id);
    if (existing?.role === 'ORG_OWNER' && !privilege.isOwnerOrPlatformAdmin) {
      throw new ForbiddenException(
        'Only an organization owner or platform administrator can modify an ORG_OWNER.',
      );
    }
    if (
      existing?.role === 'ORG_OWNER' &&
      existing.status === 'ACTIVE' &&
      targetRole !== 'ORG_OWNER'
    ) {
      const owners = await this.repository.countActiveOwners(orgId);
      if (owners <= 1) {
        throw new ConflictException(
          'Cannot demote the last active organization owner.',
        );
      }
    }

    const member = await this.repository.addOrUpdateMember(
      orgId,
      creds.account.id,
      targetRole,
      input.teamId ?? null,
    );
    await this.audit?.record({
      orgId,
      actorAccountId: accountId,
      action: 'org.member_added',
      resourceType: 'org_membership',
      resourceId: member.userId,
      outcome: 'succeeded',
      metadata: { role: member.role },
    });
    return member;
  }

  async updateMember(
    orgId: string,
    memberUserId: string,
    accountId: string,
    patch: { role?: OrgRole; status?: OrgMemberStatus; teamId?: string | null },
  ): Promise<OrgMemberRecord> {
    const privilege = await this.requireAdminPrivilege(orgId, accountId);
    const existing = await this.repository.findMember(orgId, memberUserId);
    if (!existing) {
      throw new NotFoundException('Organization member not found.');
    }

    if (
      (patch.role === 'ORG_OWNER' || existing.role === 'ORG_OWNER') &&
      !privilege.isOwnerOrPlatformAdmin
    ) {
      throw new ForbiddenException(
        'Only an organization owner or platform administrator can manage the ORG_OWNER role.',
      );
    }

    const demotingOwner =
      existing.role === 'ORG_OWNER' &&
      existing.status === 'ACTIVE' &&
      ((patch.role !== undefined && patch.role !== 'ORG_OWNER') ||
        (patch.status !== undefined && patch.status !== 'ACTIVE'));
    if (demotingOwner) {
      const activeOwners = await this.repository.countActiveOwners(orgId);
      if (activeOwners <= 1) {
        throw new ConflictException(
          'Cannot demote or suspend the last active organization owner.',
        );
      }
    }

    const updated = await this.repository.updateMember(
      orgId,
      memberUserId,
      patch,
    );
    if (!updated) throw new NotFoundException('Organization member not found.');
    await this.audit?.record({
      orgId,
      actorAccountId: accountId,
      action: 'org.member_updated',
      resourceType: 'org_membership',
      resourceId: updated.userId,
      outcome: 'succeeded',
      metadata: { role: updated.role, status: updated.status },
    });
    return updated;
  }

  async removeMember(
    orgId: string,
    memberUserId: string,
    accountId: string,
  ): Promise<void> {
    const privilege = await this.requireAdminPrivilege(orgId, accountId);
    const existing = await this.repository.findMember(orgId, memberUserId);
    if (!existing) {
      throw new NotFoundException('Organization member not found.');
    }
    if (existing.role === 'ORG_OWNER' && !privilege.isOwnerOrPlatformAdmin) {
      throw new ForbiddenException(
        'Only an organization owner or platform administrator can remove an ORG_OWNER.',
      );
    }
    if (existing.role === 'ORG_OWNER' && existing.status === 'ACTIVE') {
      const activeOwners = await this.repository.countActiveOwners(orgId);
      if (activeOwners <= 1) {
        throw new ConflictException(
          'Cannot remove the last active organization owner.',
        );
      }
    }

    const removed = await this.repository.removeMember(orgId, memberUserId);
    if (!removed) throw new NotFoundException('Organization member not found.');
    await this.audit?.record({
      orgId,
      actorAccountId: accountId,
      action: 'org.member_removed',
      resourceType: 'org_membership',
      resourceId: existing.userId,
      outcome: 'succeeded',
    });
  }

  async listApiKeys(
    orgId: string,
    accountId: string,
  ): Promise<ApiKeySummaryRecord[]> {
    await this.requireAdmin(orgId, accountId);
    return this.repository.listApiKeys(orgId);
  }

  async createApiKey(
    orgId: string,
    accountId: string,
    input: { name: string; scopes: string[]; expiresInDays?: number },
  ): Promise<{ apiKey: ApiKeySummaryRecord; rawKey: string }> {
    await this.requireAdmin(orgId, accountId);
    const rawKey = `sa_live_${randomBytes(24).toString('hex')}`;
    const keyPrefix = rawKey.slice(0, 16);
    const keyHash = createHash('sha256').update(rawKey).digest('hex');
    const expiresAt = input.expiresInDays
      ? new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    const apiKey = await this.repository.createApiKey({
      orgId,
      name: input.name,
      keyPrefix,
      keyHash,
      scopes: input.scopes,
      expiresAt,
      createdBy: accountId,
    });
    await this.audit?.record({
      orgId,
      actorAccountId: accountId,
      action: 'org.api_key_created',
      resourceType: 'api_key',
      resourceId: apiKey.id,
      outcome: 'succeeded',
      metadata: { keyPrefix, scopes: input.scopes },
    });
    return { apiKey, rawKey };
  }

  async revokeApiKey(
    orgId: string,
    keyId: string,
    accountId: string,
  ): Promise<void> {
    await this.requireAdmin(orgId, accountId);
    const revoked = await this.repository.revokeApiKey(orgId, keyId);
    if (!revoked) throw new NotFoundException('API key not found.');
    await this.audit?.record({
      orgId,
      actorAccountId: accountId,
      action: 'org.api_key_revoked',
      resourceType: 'api_key',
      resourceId: keyId,
      outcome: 'succeeded',
    });
  }

  async listInvitations(orgId: string, accountId: string) {
    await this.requireAdmin(orgId, accountId);
    return this.repository.listInvitations(orgId);
  }

  async createInvitation(
    orgId: string,
    accountId: string,
    input: { email: string; role?: OrgRole; teamId?: string },
  ) {
    const priv = await this.requireAdminPrivilege(orgId, accountId);
    const targetRole: OrgRole = input.role ?? 'MEMBER';
    if (targetRole === 'ORG_OWNER' && !priv.isOwnerOrPlatformAdmin) {
      throw new ForbiddenException(
        'Only an organization owner or platform admin can invite ORG_OWNER.',
      );
    }

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    try {
      const invitation = await this.repository.createInvitation({
        orgId,
        inviterAccountId: accountId,
        inviteeEmail: input.email.trim().toLowerCase(),
        role: targetRole,
        teamId: input.teamId ?? null,
        tokenHash,
        expiresAt,
      });

      await this.outboxRelay?.enqueueEmail({
        orgId,
        accountId: invitation.inviteeAccountId,
        recipientEmail: invitation.inviteeEmail,
        templateKey: 'org_invitation',
        dedupeKey: `org-invite:${invitation.id}`,
        subject: `You are invited to join ${invitation.orgName} on Stack Atlas`,
        payload: {
          textBody: `You have been invited to join ${invitation.orgName} as ${invitation.role}. Sign in to Stack Atlas to accept or decline this invitation.`,
          variables: {
            invitationId: invitation.id,
            orgId,
            orgName: invitation.orgName,
            role: invitation.role,
          },
        },
      });

      await this.audit?.record({
        orgId,
        actorAccountId: accountId,
        action: 'org.invitation_created',
        resourceType: 'organization_invitation',
        resourceId: invitation.id,
        outcome: 'succeeded',
        metadata: {
          inviteeEmail: invitation.inviteeEmail,
          role: invitation.role,
        },
      });

      return invitation;
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'ORGANIZATION_NOT_FOUND'
      ) {
        throw new NotFoundException('Organization not found.');
      }
      if (error instanceof Error && error.message === 'SEAT_LIMIT_EXCEEDED') {
        throw new ConflictException(
          'Organization seat limit reached. Upgrade seats before inviting more members.',
        );
      }
      if (error instanceof Error && error.message === 'ALREADY_ACTIVE_MEMBER') {
        throw new ConflictException(
          'This email already belongs to an active member of the organization.',
        );
      }
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          'A pending invitation already exists for this email in this organization.',
        );
      }
      throw error;
    }
  }

  async revokeInvitation(
    orgId: string,
    invitationId: string,
    accountId: string,
  ): Promise<void> {
    await this.requireAdmin(orgId, accountId);
    const revoked = await this.repository.revokeInvitation(orgId, invitationId);
    if (!revoked) {
      throw new NotFoundException('Pending invitation not found.');
    }
    await this.audit?.record({
      orgId,
      actorAccountId: accountId,
      action: 'org.invitation_revoked',
      resourceType: 'organization_invitation',
      resourceId: invitationId,
      outcome: 'succeeded',
    });
  }

  async getAnalyticsOverview(
    orgId: string,
    accountId: string | null,
    options?: { apiKeyVerified?: boolean },
  ): Promise<OrgAnalyticsOverview> {
    if (!options?.apiKeyVerified) {
      if (!accountId) {
        throw new ForbiddenException('Authentication is required.');
      }
      await this.requireManager(orgId, accountId);
    }
    return this.repository.getAnalyticsOverview(orgId);
  }

  async requireAdmin(orgId: string, accountId: string): Promise<void> {
    await this.requireAdminPrivilege(orgId, accountId);
  }

  private async requireAdminPrivilege(
    orgId: string,
    accountId: string,
  ): Promise<{ orgRole: OrgRole | null; isOwnerOrPlatformAdmin: boolean }> {
    const role = await this.repository.getUserOrgRole(orgId, accountId);
    if (role && ADMIN_ROLES.has(role)) {
      const isPlatformAdmin =
        role === 'ORG_OWNER'
          ? false
          : await this.repository.isPlatformAdmin(accountId);
      return {
        orgRole: role,
        isOwnerOrPlatformAdmin: role === 'ORG_OWNER' || isPlatformAdmin,
      };
    }
    if (await this.repository.isPlatformAdmin(accountId)) {
      return { orgRole: role, isOwnerOrPlatformAdmin: true };
    }
    throw new ForbiddenException('Organization admin role is required.');
  }

  private async requireManager(
    orgId: string,
    accountId: string,
  ): Promise<void> {
    const role = await this.repository.getUserOrgRole(orgId, accountId);
    if (role && MANAGER_ROLES.has(role)) return;
    if (await this.repository.isPlatformAdmin(accountId)) return;
    throw new ForbiddenException('Team manager or admin role is required.');
  }

  private async requireMembership(
    orgId: string,
    accountId: string,
  ): Promise<void> {
    const role = await this.repository.getUserOrgRole(orgId, accountId);
    if (role) return;
    if (await this.repository.isPlatformAdmin(accountId)) return;
    throw new ForbiddenException('Organization membership is required.');
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505'
  );
}
