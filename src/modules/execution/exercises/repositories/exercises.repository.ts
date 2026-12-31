import { Inject, Injectable, Optional } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../../database/database.service';
import type {
  ExecutionGraderModeV1,
  ExecutionLimitsV1,
  ExecutionRuntimeV1,
  ExecutionSourceFileV1,
} from '../../contracts/execution-contract-v1';
import {
  SERVER_EXERCISE_BY_ID,
  SERVER_EXERCISE_CATALOG,
} from '../data/exercises.catalog';
import type {
  ExerciseDefinition,
  ExerciseDifficulty,
} from '../types/exercises.types';

interface ExerciseRow extends QueryResultRow {
  id: string;
  version: string;
  title: string;
  track: string;
  difficulty: ExerciseDifficulty;
  estimated_minutes: number;
  summary: string;
  instructions: string;
  hints_json: string[];
  runtime: ExecutionRuntimeV1;
  grader_mode: ExecutionGraderModeV1;
  entry_package: string;
  starter_files_json: ExecutionSourceFileV1[];
  visible_tests_json: ExecutionSourceFileV1[];
  hidden_tests_json: ExecutionSourceFileV1[];
  limits_json: ExecutionLimitsV1;
}

@Injectable()
export class ExercisesRepository {
  private seeded = false;

  constructor(
    @Optional()
    @Inject(DatabaseService)
    private readonly database?: DatabaseService,
  ) {}

  async syncSeedCatalog(): Promise<void> {
    if (!this.database || this.seeded) return;
    try {
      for (const ex of SERVER_EXERCISE_CATALOG) {
        await this.database.query(
          `INSERT INTO stack_atlas.exercises (
             id, version, title, track, difficulty, estimated_minutes,
             summary, instructions, hints_json, runtime, grader_mode,
             entry_package, starter_files_json, visible_tests_json,
             hidden_tests_json, limits_json
           )
           VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9::jsonb, $10, $11,
             $12, $13::jsonb, $14::jsonb,
             $15::jsonb, $16::jsonb
           )
           ON CONFLICT (id) DO NOTHING`,
          [
            ex.exerciseId,
            ex.exerciseVersion,
            ex.title,
            ex.track,
            ex.difficulty,
            ex.estimatedMinutes,
            ex.summary,
            ex.instructions,
            JSON.stringify(ex.hints),
            ex.runtime,
            ex.graderMode,
            ex.entryPackage,
            JSON.stringify(ex.starterFiles),
            JSON.stringify(ex.visibleTestFiles),
            JSON.stringify(ex.hiddenTestFiles),
            JSON.stringify(ex.limits),
          ],
        );
      }
      this.seeded = true;
    } catch {
      // Table may not exist yet during unit tests or mocked DB runs; fallback catalog stays active.
    }
  }

  async findAll(filters: {
    runtime?: ExecutionRuntimeV1;
    track?: string;
    difficulty?: ExerciseDifficulty;
  }): Promise<ExerciseDefinition[]> {
    await this.syncSeedCatalog();
    if (this.database) {
      try {
        const params: string[] = [];
        const clauses: string[] = [];
        if (filters.runtime) {
          params.push(filters.runtime);
          clauses.push(`runtime = $${params.length}`);
        }
        if (filters.track) {
          params.push(filters.track);
          clauses.push(`track = $${params.length}`);
        }
        if (filters.difficulty) {
          params.push(filters.difficulty);
          clauses.push(`difficulty = $${params.length}`);
        }
        const where =
          clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const result = await this.database.query<ExerciseRow>(
          `SELECT id, version, title, track, difficulty, estimated_minutes,
                  summary, instructions, hints_json, runtime, grader_mode,
                  entry_package, starter_files_json, visible_tests_json,
                  hidden_tests_json, limits_json
           FROM stack_atlas.exercises
           ${where}
           ORDER BY runtime ASC, track ASC, id ASC`,
          params,
        );
        if (result.rows.length > 0) {
          return result.rows.map(mapExerciseRow);
        }
      } catch {
        // Fallback to built-in catalog when running without live DB.
      }
    }

    return SERVER_EXERCISE_CATALOG.filter((item) => {
      if (filters.runtime && item.runtime !== filters.runtime) return false;
      if (filters.track && item.track !== filters.track) return false;
      if (filters.difficulty && item.difficulty !== filters.difficulty) {
        return false;
      }
      return true;
    });
  }

  async findById(exerciseId: string): Promise<ExerciseDefinition | null> {
    await this.syncSeedCatalog();
    if (this.database) {
      try {
        const result = await this.database.query<ExerciseRow>(
          `SELECT id, version, title, track, difficulty, estimated_minutes,
                  summary, instructions, hints_json, runtime, grader_mode,
                  entry_package, starter_files_json, visible_tests_json,
                  hidden_tests_json, limits_json
           FROM stack_atlas.exercises
           WHERE id = $1`,
          [exerciseId],
        );
        if (result.rows[0]) {
          return mapExerciseRow(result.rows[0]);
        }
      } catch {
        // Fallback to built-in catalog.
      }
    }
    return SERVER_EXERCISE_BY_ID.get(exerciseId) ?? null;
  }
}

function mapExerciseRow(row: ExerciseRow): ExerciseDefinition {
  return {
    exerciseId: row.id,
    exerciseVersion: row.version,
    title: row.title,
    track: row.track,
    difficulty: row.difficulty,
    estimatedMinutes: row.estimated_minutes,
    summary: row.summary,
    instructions: row.instructions,
    hints: row.hints_json ?? [],
    runtime: row.runtime,
    graderMode: row.grader_mode,
    entryPackage: row.entry_package,
    starterFiles: row.starter_files_json ?? [],
    visibleTestFiles: row.visible_tests_json ?? [],
    hiddenTestFiles: row.hidden_tests_json ?? [],
    limits: row.limits_json,
  };
}
