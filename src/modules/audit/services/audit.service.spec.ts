import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  GENESIS_AUDIT_HASH,
  computeAuditRowHash,
  type AuditRepository,
} from '../repositories/audit.repository';
import type { AuditEventRecord } from '../types/audit.types';
import { AuditService, toOcsfEvent } from './audit.service';

function makeChainEvent(
  orgSeq: number,
  prevHash: string,
  action: string,
  globalSeq = orgSeq * 10,
): AuditEventRecord {
  const id = `10000000-0000-4000-8000-00000000000${orgSeq}`;
  const createdAt = new Date(`2026-12-30T10:00:0${orgSeq}.000Z`);
  const rowHash = computeAuditRowHash({
    id,
    orgSeq,
    prevHash,
    orgId: '20000000-0000-4000-8000-000000000001',
    actorAccountId: '30000000-0000-4000-8000-000000000001',
    actorSessionId: null,
    action,
    resourceType: 'organization',
    resourceId: '20000000-0000-4000-8000-000000000001',
    outcome: 'succeeded',
    metadata: { step: orgSeq },
    ipAddress: null,
    requestId: 'req-1',
    createdAtIso: createdAt.toISOString(),
  });
  return {
    id,
    seq: globalSeq,
    orgSeq,
    orgId: '20000000-0000-4000-8000-000000000001',
    actorAccountId: '30000000-0000-4000-8000-000000000001',
    actorSessionId: null,
    action,
    resourceType: 'organization',
    resourceId: '20000000-0000-4000-8000-000000000001',
    outcome: 'succeeded',
    metadata: { step: orgSeq },
    ipAddress: null,
    requestId: 'req-1',
    prevHash,
    rowHash,
    createdAt,
  };
}

describe('AuditService', () => {
  it('redacts sensitive fields before recording and verifies valid vs tampered hash chains', async () => {
    const first = makeChainEvent(1, GENESIS_AUDIT_HASH, 'org.created');
    const second = makeChainEvent(2, first.rowHash, 'org.member_added');
    const repo = {
      append: vi.fn().mockResolvedValue(first),
      listByOrg: vi.fn().mockResolvedValue([second, first]),
      isOrgMemberWithAuditRead: vi.fn().mockResolvedValue(true),
    } as unknown as AuditRepository;

    const service = new AuditService(repo);
    await service.record({
      orgId: first.orgId,
      actorAccountId: first.actorAccountId,
      action: 'auth.login',
      resourceType: 'session',
      outcome: 'succeeded',
      metadata: { password: 'secret-value', ok: true },
    });
    expect(repo.append).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { password: '[REDACTED]', ok: true },
      }),
    );

    const listed = await service.listOrgAuditEvents(
      first.orgId!,
      first.actorAccountId!,
      { limit: 20, offset: 0, format: 'ocsf' },
    );
    expect(listed.chainVerified).toBe(true);
    expect(listed.items).toHaveLength(2);
    expect(toOcsfEvent(first).metadata.version).toBe('1.1.0');

    const tampered: AuditEventRecord = {
      ...second,
      metadata: { step: 999 },
    };
    expect(service.verifyHashChain([tampered, first])).toBe(false);
  });

  it('forbids unauthorized users from listing organization audit events', async () => {
    const repo = {
      isOrgMemberWithAuditRead: vi.fn().mockResolvedValue(false),
    } as unknown as AuditRepository;
    const service = new AuditService(repo);

    await expect(
      service.listOrgAuditEvents('org-1', 'user-1', {
        limit: 10,
        offset: 0,
        format: 'default',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
