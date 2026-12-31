import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import type { LearnerWorkspaceRepository } from '../repositories/learner-workspace.repository';
import { LearnerWorkspaceService } from './learner-workspace.service';

describe('LearnerWorkspaceService', () => {
  it('throws 409 note_version_conflict when optimistic version mismatches', async () => {
    const repo = {
      upsertNote: vi.fn().mockResolvedValue({
        conflict: true,
        currentVersion: 3,
        note: {
          id: 'note-1',
          accountId: 'acc-1',
          targetType: 'ARTICLE',
          targetSlug: 'articles/golang/timeout',
          markdownBody: 'server version',
          pinned: false,
          version: 3,
          createdAt: '2026-12-31T00:00:00.000Z',
          updatedAt: '2026-12-31T00:00:00.000Z',
        },
      }),
    } as unknown as LearnerWorkspaceRepository;

    const service = new LearnerWorkspaceService(repo);
    await expect(
      service.upsertNote('acc-1', {
        targetType: 'ARTICLE',
        targetSlug: 'articles/golang/timeout',
        markdownBody: 'stale edit',
        expectedVersion: 1,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof StructuredProblemException &&
        err.getStatus() === 409 &&
        err.code === 'note_version_conflict',
    );
  });

  it('requires id or targetType+targetSlug when deleting bookmarks or notes', async () => {
    const repo = {
      deleteBookmark: vi.fn().mockResolvedValue(true),
      deleteNote: vi.fn().mockResolvedValue(true),
    } as unknown as LearnerWorkspaceRepository;
    const service = new LearnerWorkspaceService(repo);

    await expect(service.deleteBookmark('acc-1', {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.deleteNote('acc-1', {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.deleteBookmark('acc-1', { id: 'bm-1' }),
    ).resolves.toEqual({ deleted: true });
  });
});
