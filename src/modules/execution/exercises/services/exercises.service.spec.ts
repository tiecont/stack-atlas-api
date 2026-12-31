import { describe, expect, it } from 'vitest';
import { SERVER_EXERCISE_CATALOG } from '../data/exercises.catalog';
import { ExercisesRepository } from '../repositories/exercises.repository';
import { ExerciseNotFoundError } from '../types/exercises.types';
import { ExercisesService } from './exercises.service';

describe('ExercisesService', () => {
  it('exposes 52 multi-runtime exercises and never leaks hiddenTestFiles in public views', async () => {
    const service = new ExercisesService(new ExercisesRepository());
    const all = await service.listPublicExercises();
    expect(all.length).toBe(52);
    expect(SERVER_EXERCISE_CATALOG.length).toBe(52);
    expect(new Set(SERVER_EXERCISE_CATALOG.map((e) => e.exerciseId)).size).toBe(
      52,
    );
    for (const ex of SERVER_EXERCISE_CATALOG) {
      expect(ex.hiddenTestFiles.length).toBeGreaterThan(0);
    }

    const runtimes = new Set(all.map((e) => e.runtime));
    expect(runtimes).toEqual(new Set(['go', 'python', 'javascript', 'sql']));

    const sum = await service.getPublicExercise('go-basics-sum');
    expect('hiddenTestFiles' in sum).toBe(false);
    expect(
      sum.starterFiles.find((f) => f.path === 'solution.go')?.content,
    ).toContain('TODO');

    const wordCount = await service.getPublicExercise('go-basics-word-count');
    expect(
      wordCount.starterFiles.find((f) => f.path === 'solution.go')?.content,
    ).toContain('TODO');

    const authoritative =
      await service.findAuthoritativeDefinition('go-basics-sum');
    expect(authoritative?.hiddenTestFiles.length).toBeGreaterThan(0);
    const grader = service.buildAuthoritativeGrader(authoritative!);
    expect(grader.graderSpec.test_files.length).toBe(
      authoritative!.visibleTestFiles.length +
        authoritative!.hiddenTestFiles.length,
    );
  });

  it('filters by runtime and throws ExerciseNotFoundError for unknown IDs', async () => {
    const service = new ExercisesService(new ExercisesRepository());
    const go = await service.listPublicExercises({ runtime: 'go' });
    expect(go).toHaveLength(24);
    expect(go.every((e) => e.runtime === 'go')).toBe(true);

    const py = await service.listPublicExercises({ runtime: 'python' });
    expect(py).toHaveLength(8);
    expect(py.every((e) => e.runtime === 'python')).toBe(true);

    const js = await service.listPublicExercises({ runtime: 'javascript' });
    expect(js).toHaveLength(10);

    const sql = await service.listPublicExercises({ runtime: 'sql' });
    expect(sql).toHaveLength(10);
    for (const item of sql) {
      expect('hiddenTestFiles' in item).toBe(false);
      const def = await service.findAuthoritativeDefinition(item.exerciseId);
      // Visible files provide schema + sample assertions preview (never full grading assertions)
      expect(def?.visibleTestFiles.some((f) => f.path === 'schema.sql')).toBe(
        true,
      );
      expect(
        def?.visibleTestFiles.some((f) => f.path === 'sample_assertions.json'),
      ).toBe(true);
      // Hidden anti-cheat suite holds hidden seed.sql + authoritative assertions.json
      expect(def?.hiddenTestFiles.some((f) => f.path === 'seed.sql')).toBe(
        true,
      );
      const assertionsFile = def?.hiddenTestFiles.find(
        (f) => f.path === 'assertions.json',
      );
      expect(assertionsFile).toBeDefined();
      const parsed = JSON.parse(assertionsFile!.content) as {
        assertions: Array<{
          name: string;
          expected_columns: string[];
          expected_rows: Array<Record<string, unknown>>;
        }>;
      };
      expect(Array.isArray(parsed.assertions)).toBe(true);
      expect(parsed.assertions.length).toBeGreaterThan(0);
      for (const assertion of parsed.assertions) {
        expect(typeof assertion.name).toBe('string');
        expect(Array.isArray(assertion.expected_columns)).toBe(true);
        expect(Array.isArray(assertion.expected_rows)).toBe(true);
      }
    }

    await expect(
      service.getPublicExercise('does-not-exist'),
    ).rejects.toBeInstanceOf(ExerciseNotFoundError);
  });
});
