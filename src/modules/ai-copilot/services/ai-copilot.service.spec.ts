import { describe, expect, it, vi } from 'vitest';
import { StructuredProblemException } from '../../../common/errors/problem-details';
import { ExercisesRepository } from '../../execution/exercises/repositories/exercises.repository';
import { ExercisesService } from '../../execution/exercises/services/exercises.service';
import type { OrganizationsService } from '../../organizations/services/organizations.service';
import type { AiCopilotRepository } from '../repositories/ai-copilot.repository';
import { AiCopilotService } from './ai-copilot.service';

describe('AiCopilotService', () => {
  it('scrubs PII/secrets, never accesses hidden tests, honors ZDR, and returns 3-tier hints & rubric review', async () => {
    const exercises = new ExercisesService(new ExercisesRepository());
    const findAuthSpy = vi.spyOn(exercises, 'findAuthoritativeDefinition');
    const repo = {
      recordInteraction: vi.fn().mockResolvedValue(undefined),
    } as unknown as AiCopilotRepository;
    const orgs = {
      findPrimaryOrgForUser: vi.fn().mockResolvedValue({
        id: 'org-1',
        aiEnabled: true,
        zeroDataRetention: true,
        byoLlmEndpoint: null,
      }),
    } as unknown as OrganizationsService;

    const service = new AiCopilotService(exercises, repo, orgs);
    const hint = await service.getHint('acc-1', {
      exerciseId: 'go-basics-sum',
      tier: 2,
      sourceFiles: [
        {
          path: 'solution.go',
          content:
            '// contact alice@secret.example key sa_live_1234567890abcdef\nfunc Sum(v []int) int { // TODO\nreturn 0 }',
        },
      ],
      stderr:
        'FAIL TestSum Bearer eyJhbGciOiJIUzI1NiJ9.abcdefghijkl.mnopqrstuvwx',
    });

    expect(findAuthSpy).not.toHaveBeenCalled();
    expect(hint.zeroDataRetention).toBe(true);
    expect(hint.piiRedactedCount).toBeGreaterThanOrEqual(3);
    expect(repo.recordInteraction).toHaveBeenCalledWith(
      expect.objectContaining({
        zeroDataRetention: true,
        interactionType: 'HINT',
      }),
    );

    const review = await service.reviewSolution('acc-1', {
      exerciseId: 'go-basics-sum',
      runtime: 'go',
      sourceFiles: [
        {
          path: 'solution.go',
          content:
            'package practice\nfunc Sum(v []int) int { t := 0; for _, x := range v { t += x }; return t }',
        },
      ],
    });
    expect(review.overallScore).toBeGreaterThan(80);
  });

  it('rejects requests with 403 ai_copilot_disabled when organization disables AI', async () => {
    const exercises = new ExercisesService(new ExercisesRepository());
    const repo = {
      recordInteraction: vi.fn(),
    } as unknown as AiCopilotRepository;
    const orgs = {
      findPrimaryOrgForUser: vi.fn().mockResolvedValue({
        id: 'org-disabled',
        aiEnabled: false,
        zeroDataRetention: false,
        byoLlmEndpoint: null,
      }),
    } as unknown as OrganizationsService;

    const service = new AiCopilotService(exercises, repo, orgs);
    await expect(
      service.getHint('acc-1', {
        exerciseId: 'go-basics-sum',
        tier: 1,
        sourceFiles: [{ path: 'solution.go', content: 'package practice' }],
      }),
    ).rejects.toMatchObject({
      code: 'ai_copilot_disabled',
    });

    await expect(
      service.reviewSolution('acc-1', {
        exerciseId: 'go-basics-sum',
        runtime: 'go',
        sourceFiles: [{ path: 'solution.go', content: 'package practice' }],
      }),
    ).rejects.toBeInstanceOf(StructuredProblemException);
  });
});
