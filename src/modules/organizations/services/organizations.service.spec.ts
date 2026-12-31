import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { OrganizationsRepository } from '../repositories/organizations.repository';
import {
  assertSafePublicHttpsUrl,
  OrganizationsService,
} from './organizations.service';

describe('OrganizationsService', () => {
  it('generates sa_live_ scoped API keys with SHA-256 hash and enforces admin role', async () => {
    const repo = {
      getUserOrgRole: vi
        .fn()
        .mockResolvedValueOnce('MEMBER')
        .mockResolvedValueOnce('ORG_ADMIN'),
      isPlatformAdmin: vi.fn().mockResolvedValue(false),
      createApiKey: vi.fn().mockImplementation(async (input) => ({
        id: 'key-1',
        orgId: input.orgId,
        name: input.name,
        keyPrefix: input.keyPrefix,
        scopes: input.scopes,
        expiresAt: input.expiresAt,
        revokedAt: null,
        lastUsedAt: null,
        createdAt: new Date(),
      })),
    } as unknown as OrganizationsRepository;

    const service = new OrganizationsService(repo);

    await expect(
      service.createApiKey('org-1', 'member-1', {
        name: 'Forbidden Key',
        scopes: ['content:read'],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const created = await service.createApiKey('org-1', 'admin-1', {
      name: 'CI Key',
      scopes: ['analytics:read'],
      expiresInDays: 30,
    });
    expect(created.rawKey.startsWith('sa_live_')).toBe(true);
    expect(repo.createApiKey).toHaveBeenCalledWith(
      expect.objectContaining({
        keyHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        keyPrefix: created.rawKey.slice(0, 16),
      }),
    );
  });

  it('blocks SSRF targets on byoLlmEndpoint and allows public HTTPS URLs', async () => {
    const repo = {
      getUserOrgRole: vi.fn().mockResolvedValue('ORG_OWNER'),
      isPlatformAdmin: vi.fn().mockResolvedValue(false),
      updateGovernance: vi.fn().mockResolvedValue({
        id: 'org-1',
        slug: 'acme',
        name: 'Acme',
        primaryDomain: 'acme.example',
        aiEnabled: true,
        zeroDataRetention: true,
        byoLlmEndpoint: 'https://llm.acme.example/v1',
        createdBy: 'owner-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    } as unknown as OrganizationsRepository;

    const service = new OrganizationsService(repo);

    for (const bad of [
      'http://llm.acme.example/v1',
      'https://169.254.169.254/latest/meta-data',
      'https://127.0.0.1:8080/v1',
      'https://10.0.0.5/v1',
      'https://[::1]/v1',
      'https://localhost/v1',
      'https://metadata.google.internal/computeMetadata/v1',
      'https://user:pass@llm.acme.example/v1',
    ]) {
      expect(() => assertSafePublicHttpsUrl(bad, 'byoLlmEndpoint')).toThrow(
        BadRequestException,
      );
      await expect(
        service.updateGovernance('org-1', 'owner-1', { byoLlmEndpoint: bad }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    const updated = await service.updateGovernance('org-1', 'owner-1', {
      byoLlmEndpoint: 'https://llm.acme.example/v1',
    });
    expect(updated.byoLlmEndpoint).toBe('https://llm.acme.example/v1');
  });

  it('prevents ORG_ADMIN from modifying/escalating ORG_OWNER and protects the last active ORG_OWNER', async () => {
    const ownerMember = {
      id: 'mem-1',
      orgId: 'org-1',
      userId: 'owner-1',
      email: 'owner@acme.example',
      teamId: null,
      role: 'ORG_OWNER' as const,
      status: 'ACTIVE' as const,
      createdAt: new Date(),
    };
    const regularMember = {
      ...ownerMember,
      id: 'mem-2',
      userId: 'user-2',
      email: 'dev@acme.example',
      role: 'MEMBER' as const,
    };

    const repo = {
      getUserOrgRole: vi.fn(),
      isPlatformAdmin: vi.fn().mockResolvedValue(false),
      findMember: vi.fn(),
      countActiveOwners: vi.fn().mockResolvedValue(1),
      updateMember: vi.fn(),
      removeMember: vi.fn(),
    } as unknown as OrganizationsRepository;

    const service = new OrganizationsService(repo);

    // ORG_ADMIN cannot escalate MEMBER to ORG_OWNER
    vi.mocked(repo.getUserOrgRole).mockResolvedValueOnce('ORG_ADMIN');
    vi.mocked(repo.findMember).mockResolvedValueOnce(regularMember);
    await expect(
      service.updateMember('org-1', 'user-2', 'admin-1', { role: 'ORG_OWNER' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // ORG_ADMIN cannot remove ORG_OWNER
    vi.mocked(repo.getUserOrgRole).mockResolvedValueOnce('ORG_ADMIN');
    vi.mocked(repo.findMember).mockResolvedValueOnce(ownerMember);
    await expect(
      service.removeMember('org-1', 'owner-1', 'admin-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // ORG_OWNER cannot demote or remove the last active ORG_OWNER
    vi.mocked(repo.getUserOrgRole).mockResolvedValueOnce('ORG_OWNER');
    vi.mocked(repo.findMember).mockResolvedValueOnce(ownerMember);
    await expect(
      service.updateMember('org-1', 'owner-1', 'owner-1', {
        role: 'ORG_ADMIN',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    vi.mocked(repo.getUserOrgRole).mockResolvedValueOnce('ORG_OWNER');
    vi.mocked(repo.findMember).mockResolvedValueOnce(ownerMember);
    await expect(
      service.removeMember('org-1', 'owner-1', 'owner-1'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('enforces strictest multi-org AI governance and rejects non-member requestedOrgId', async () => {
    const repo = {
      listActiveOrgAiPoliciesForUser: vi.fn().mockResolvedValue([
        {
          orgId: 'org-a',
          aiEnabled: true,
          zeroDataRetention: false,
          aiEntitlementEnabled: true,
        },
        {
          orgId: 'org-b',
          aiEnabled: false,
          zeroDataRetention: true,
          aiEntitlementEnabled: true,
        },
      ]),
      isPlatformAdmin: vi.fn().mockResolvedValue(false),
    } as unknown as OrganizationsRepository;

    const service = new OrganizationsService(repo);
    const effective = await service.resolveEffectiveAiGovernance('user-1');
    expect(effective.aiEnabled).toBe(false);
    expect(effective.zeroDataRetention).toBe(true);
    expect(effective.orgId).toBe('org-b');

    await expect(
      service.resolveEffectiveAiGovernance('user-1', 'org-foreign'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
