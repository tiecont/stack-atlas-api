import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import type { AdminOpsRepository } from '../repositories/admin-ops.repository';
import { AdminOpsService } from './admin-ops.service';

describe('AdminOpsService', () => {
  it('blocks suspending or revoking the last active platform-admin with 409 last_platform_admin_protected', async () => {
    const repo = {
      updateUserStatus: vi
        .fn()
        .mockResolvedValue({ ok: false, reason: 'last_platform_admin' }),
      revokeUserRole: vi
        .fn()
        .mockResolvedValue({ ok: false, reason: 'last_platform_admin' }),
    } as unknown as AdminOpsRepository;

    const service = new AdminOpsService(repo);

    await expect(
      service.updateUserStatus('admin-1', 'admin-1', { status: 'SUSPENDED' }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof StructuredProblemException &&
        err.getStatus() === 409 &&
        err.code === 'last_platform_admin_protected',
    );

    await expect(
      service.revokeUserRole('admin-1', 'admin-1', 'platform-admin'),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof StructuredProblemException &&
        err.getStatus() === 409 &&
        err.code === 'last_platform_admin_protected',
    );
  });

  it('rejects unknown platform roles and out-of-bounds checkpoint correctIndex', async () => {
    const repo = {
      replayDeadLetterOrOutbox: vi
        .fn()
        .mockResolvedValue({ replayed: false, source: null }),
    } as unknown as AdminOpsRepository;
    const service = new AdminOpsService(repo);

    await expect(
      service.grantUserRole('admin-1', 'u-2', 'super-god'),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.createCheckpoint('admin-1', {
        articleSlug: 'articles/golang/timeout',
        title: 'Bad check',
        questions: [
          {
            id: 'q1',
            prompt: 'Q?',
            options: ['A', 'B'],
            correctIndex: 5,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.replayDeadLetter(
        'admin-1',
        '00000000-0000-4000-8000-000000000001',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
