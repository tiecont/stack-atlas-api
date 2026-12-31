import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { AuditService } from '../../audit/services/audit.service';
import { AccountService } from '../../identity/account/services/account.service';
import { OrganizationsRepository } from '../repositories/organizations.repository';
import type {
  OrgMemberRecord,
  ScimTokenSummaryRecord,
} from '../types/organizations.types';
import { OrganizationsService } from './organizations.service';

export interface ScimUserResource {
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'];
  id: string;
  userName: string;
  active: boolean;
  emails: Array<{ value: string; primary: boolean }>;
  meta: { resourceType: 'User'; created: string };
}

export interface ScimGroupResource {
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'];
  id: string;
  displayName: string;
  externalId?: string | null;
  meta: { resourceType: 'Group'; created: string };
}

@Injectable()
export class ScimService {
  constructor(
    @Inject(OrganizationsRepository)
    private readonly repository: OrganizationsRepository,
    @Inject(OrganizationsService)
    private readonly organizations: OrganizationsService,
    @Optional()
    @Inject(AccountService)
    private readonly accounts?: AccountService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async listScimTokens(
    orgId: string,
    actorAccountId: string,
  ): Promise<ScimTokenSummaryRecord[]> {
    await this.organizations.requireAdmin(orgId, actorAccountId);
    return this.repository.listScimTokens(orgId);
  }

  async revokeScimToken(
    orgId: string,
    tokenId: string,
    actorAccountId: string,
  ): Promise<void> {
    await this.organizations.requireAdmin(orgId, actorAccountId);
    const revoked = await this.repository.revokeScimToken(orgId, tokenId);
    if (!revoked) throw new NotFoundException('SCIM token not found.');
    await this.audit?.record({
      orgId,
      actorAccountId,
      action: 'scim.token_revoked',
      resourceType: 'scim_token',
      resourceId: tokenId,
      outcome: 'succeeded',
    });
  }

  async createScimToken(
    orgId: string,
    actorAccountId: string,
    name: string,
  ): Promise<{ tokenRecord: ScimTokenSummaryRecord; bearerToken: string }> {
    await this.organizations.requireAdmin(orgId, actorAccountId);
    const bearerToken = `sa_scim_${randomBytes(24).toString('hex')}`;
    const tokenPrefix = bearerToken.slice(0, 16);
    const tokenHash = createHash('sha256').update(bearerToken).digest('hex');

    const tokenRecord = await this.repository.createScimToken({
      orgId,
      name,
      tokenPrefix,
      tokenHash,
      createdBy: actorAccountId,
    });
    await this.audit?.record({
      orgId,
      actorAccountId,
      action: 'scim.token_created',
      resourceType: 'scim_token',
      resourceId: tokenRecord.id,
      outcome: 'succeeded',
      metadata: { tokenPrefix },
    });
    return { tokenRecord, bearerToken };
  }

  async authenticateBearer(authHeader: string | undefined): Promise<string> {
    if (!authHeader) {
      throw new UnauthorizedException('SCIM Bearer token is required.');
    }
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (!match?.[1]) {
      throw new UnauthorizedException('Malformed SCIM Authorization header.');
    }
    const rawToken = match[1];
    const tokenPrefix = rawToken.slice(0, 16);
    const candidates =
      await this.repository.findActiveScimTokensByPrefix(tokenPrefix);
    const incomingDigest = createHash('sha256').update(rawToken).digest();
    const matched = candidates.find((candidate) => {
      if (!/^[a-f0-9]{64}$/i.test(candidate.tokenHash)) return false;
      const storedDigest = Buffer.from(candidate.tokenHash, 'hex');
      return (
        storedDigest.length === incomingDigest.length &&
        timingSafeEqual(storedDigest, incomingDigest)
      );
    });
    if (!matched) {
      throw new UnauthorizedException('Invalid or revoked SCIM Bearer token.');
    }
    void this.repository
      .touchScimTokenLastUsed(matched.orgId, matched.id)
      .catch(() => undefined);
    return matched.orgId;
  }

  async listUsers(orgId: string) {
    const members = await this.repository.listMembers(orgId);
    const Resources: ScimUserResource[] = members.map(toScimUser);
    return {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: Resources.length,
      startIndex: 1,
      itemsPerPage: Resources.length,
      Resources,
    };
  }

  async getUser(orgId: string, userId: string): Promise<ScimUserResource> {
    const member = await this.repository.findMember(orgId, userId);
    if (!member) {
      throw new NotFoundException('SCIM user not found.');
    }
    return toScimUser(member);
  }

  async provisionUser(
    orgId: string,
    payload: {
      userName?: string;
      emails?: Array<{ value: string }>;
      active?: boolean;
    },
  ): Promise<ScimUserResource> {
    const email = (payload.userName ?? payload.emails?.[0]?.value ?? '')
      .trim()
      .toLowerCase();
    if (!email || !email.includes('@')) {
      throw new BadRequestException(
        'SCIM User requires a valid userName or email.',
      );
    }

    const emailDomain = email.split('@')[1] ?? '';
    const verifiedDomains = await this.repository.listVerifiedOrgDomains(orgId);
    if (
      verifiedDomains.length === 0 ||
      !verifiedDomains.includes(emailDomain)
    ) {
      throw new ForbiddenException(
        `SCIM provisioning rejected: email domain '${emailDomain}' is not verified for this organization.`,
      );
    }

    if (!this.accounts) {
      throw new Error('AccountService unavailable.');
    }

    let account = (await this.accounts.findForAuthentication(email))?.account;
    if (!account) {
      account = await this.accounts.create({
        email,
        password: `scim-${randomBytes(24).toString('hex')}`,
      });
    }
    const member = await this.repository.ensureMemberPreservingRole(
      orgId,
      account.id,
      'MEMBER',
    );
    let active = member.status === 'ACTIVE';
    if (payload.active === false) {
      await this.repository.deactivateUserAtomically(orgId, account.id);
      active = false;
    }

    await this.audit?.record({
      orgId,
      action: 'scim.user_provisioned',
      resourceType: 'user',
      resourceId: account.id,
      outcome: 'succeeded',
      metadata: { active, domain: emailDomain },
    });

    return {
      ...toScimUser(member),
      active,
    };
  }

  async patchUser(
    orgId: string,
    userId: string,
    payload: {
      active?: boolean;
      Operations?: Array<{ op?: string; path?: string; value?: unknown }>;
    },
  ): Promise<ScimUserResource> {
    let activeTarget = payload.active;
    if (Array.isArray(payload.Operations)) {
      for (const op of payload.Operations) {
        if (
          op.path?.toLowerCase() === 'active' &&
          typeof op.value === 'boolean'
        ) {
          activeTarget = op.value;
        } else if (
          typeof op.value === 'object' &&
          op.value !== null &&
          'active' in op.value &&
          typeof (op.value as { active: unknown }).active === 'boolean'
        ) {
          activeTarget = (op.value as { active: boolean }).active;
        }
      }
    }

    if (activeTarget === false) {
      const deactivated = await this.repository.deactivateUserAtomically(
        orgId,
        userId,
      );
      if (!deactivated) throw new NotFoundException('SCIM user not found.');
      await this.audit?.record({
        orgId,
        action: 'scim.user_deactivated',
        resourceType: 'user',
        resourceId: deactivated.member.userId,
        outcome: 'succeeded',
        metadata: {
          membershipSuspended: true,
          sessionsRevoked: deactivated.globallySuspended,
        },
      });
      return toScimUser(deactivated.member);
    }

    const updated = await this.repository.updateMember(orgId, userId, {
      status: 'ACTIVE',
    });
    if (!updated) throw new NotFoundException('SCIM user not found.');
    return toScimUser(updated);
  }

  async listGroups(orgId: string) {
    const teams = await this.repository.listTeams(orgId);
    const Resources: ScimGroupResource[] = teams.map((t) => ({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
      id: t.id,
      displayName: t.name,
      externalId: t.externalId,
      meta: { resourceType: 'Group', created: t.createdAt.toISOString() },
    }));
    return {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: Resources.length,
      startIndex: 1,
      itemsPerPage: Resources.length,
      Resources,
    };
  }

  async createGroup(
    orgId: string,
    payload: { displayName?: string; externalId?: string },
  ): Promise<ScimGroupResource> {
    const name = payload.displayName?.trim();
    if (!name) {
      throw new BadRequestException('SCIM Group requires displayName.');
    }
    const team = await this.repository.createTeam(
      orgId,
      name,
      null,
      payload.externalId ?? null,
    );
    await this.audit?.record({
      orgId,
      action: 'scim.group_created',
      resourceType: 'team',
      resourceId: team.id,
      outcome: 'succeeded',
      metadata: { displayName: team.name },
    });
    return {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
      id: team.id,
      displayName: team.name,
      externalId: team.externalId,
      meta: { resourceType: 'Group', created: team.createdAt.toISOString() },
    };
  }
}

function toScimUser(member: OrgMemberRecord): ScimUserResource {
  return {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
    id: member.userId,
    userName: member.email,
    active: member.status === 'ACTIVE',
    emails: [{ value: member.email, primary: true }],
    meta: { resourceType: 'User', created: member.createdAt.toISOString() },
  };
}
