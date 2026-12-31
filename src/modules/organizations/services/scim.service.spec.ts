import { createHash } from 'node:crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AccountService } from '../../identity/account/services/account.service';
import type { OrganizationsRepository } from '../repositories/organizations.repository';
import type { OrganizationsService } from './organizations.service';
import { ScimService } from './scim.service';

describe('ScimService', () => {
  it('authenticates SCIM bearer tokens with constant-time hash check, enforces verified domain, and returns SCIM 2.0 resources', async () => {
    const rawToken = 'sa_scim_0123456789abcdef0123456789abcdef01234567';
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const createdAt = new Date('2026-12-30T00:00:00.000Z');

    const repo = {
      findActiveScimTokensByPrefix: vi.fn().mockResolvedValue([
        {
          id: 'tok-1',
          orgId: 'org-1',
          name: 'Okta',
          tokenPrefix: rawToken.slice(0, 16),
          tokenHash,
          revokedAt: null,
          lastUsedAt: null,
          createdAt,
        },
      ]),
      touchScimTokenLastUsed: vi.fn().mockResolvedValue(undefined),
      listVerifiedOrgDomains: vi.fn().mockResolvedValue(['acme.example']),
      ensureMemberPreservingRole: vi.fn().mockResolvedValue({
        id: 'mem-1',
        orgId: 'org-1',
        userId: 'user-1',
        email: 'alice@acme.example',
        teamId: null,
        role: 'MEMBER',
        status: 'ACTIVE',
        createdAt,
      }),
      deactivateUserAtomically: vi.fn().mockResolvedValue({
        member: {
          id: 'mem-1',
          orgId: 'org-1',
          userId: 'user-1',
          email: 'alice@acme.example',
          teamId: null,
          role: 'MEMBER',
          status: 'SUSPENDED',
          createdAt,
        },
        globallySuspended: false,
      }),
    } as unknown as OrganizationsRepository;

    const accounts = {
      findForAuthentication: vi.fn().mockResolvedValue({
        account: { id: 'user-1', email: 'alice@acme.example' },
      }),
    } as unknown as AccountService;

    const service = new ScimService(repo, {} as OrganizationsService, accounts);

    await expect(service.authenticateBearer(undefined)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      service.authenticateBearer('Bearer sa_scim_wrongtokenvalue'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const orgId = await service.authenticateBearer(`Bearer ${rawToken}`);
    expect(orgId).toBe('org-1');

    // Cross-domain provisioning MUST be rejected with 403
    await expect(
      service.provisionUser('org-1', { userName: 'victim@competitor.example' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Same-domain provisioning succeeds and preserves existing roles
    const provisioned = await service.provisionUser('org-1', {
      userName: 'alice@acme.example',
    });
    expect(provisioned.schemas).toEqual([
      'urn:ietf:params:scim:schemas:core:2.0:User',
    ]);
    expect(provisioned.id).toBe('user-1');
    expect(provisioned.active).toBe(true);

    const patched = await service.patchUser('org-1', 'user-1', {
      Operations: [{ op: 'replace', path: 'active', value: false }],
    });
    expect(patched.schemas).toEqual([
      'urn:ietf:params:scim:schemas:core:2.0:User',
    ]);
    expect(patched.id).toBe('user-1');
    expect(patched.active).toBe(false);
    expect(repo.deactivateUserAtomically).toHaveBeenCalledWith(
      'org-1',
      'user-1',
    );
  });
});
