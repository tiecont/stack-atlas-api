import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  ExecutionGraderSpecV1,
  ExecutionLimitsV1,
  ExecutionRuntimeV1,
} from '../../contracts/execution-contract-v1';
import { ExercisesRepository } from '../repositories/exercises.repository';
import {
  ExerciseNotFoundError,
  toPublicExerciseView,
  type ExerciseDefinition,
  type ExerciseDifficulty,
  type PublicExerciseView,
} from '../types/exercises.types';

/** Authoritative catalog service owning starter files, visible tests, and hidden grading suites. */
@Injectable()
export class ExercisesService {
  constructor(
    @Optional()
    @Inject(ExercisesRepository)
    private readonly repository: ExercisesRepository = new ExercisesRepository(),
  ) {}

  async listPublicExercises(
    filters: {
      runtime?: ExecutionRuntimeV1;
      track?: string;
      difficulty?: ExerciseDifficulty;
    } = {},
  ): Promise<PublicExerciseView[]> {
    const items = await this.repository.findAll(filters);
    return items.map(toPublicExerciseView);
  }

  async getPublicExercise(exerciseId: string): Promise<PublicExerciseView> {
    const exercise = await this.repository.findById(exerciseId);
    if (!exercise) {
      throw new ExerciseNotFoundError(exerciseId);
    }
    return toPublicExerciseView(exercise);
  }

  /** Internal grading lookup returning hidden tests — NEVER serialize directly to HTTP responses. */
  findAuthoritativeDefinition(
    exerciseId: string,
  ): Promise<ExerciseDefinition | null> {
    return this.repository.findById(exerciseId);
  }

  buildAuthoritativeGrader(exercise: ExerciseDefinition): {
    graderSpec: ExecutionGraderSpecV1;
    limits: ExecutionLimitsV1;
  } {
    return {
      graderSpec: {
        mode: exercise.graderMode,
        entry_package: exercise.entryPackage,
        test_files: [
          ...exercise.visibleTestFiles.map((file) => ({ ...file })),
          ...exercise.hiddenTestFiles.map((file) => ({ ...file })),
        ],
      },
      limits: { ...exercise.limits },
    };
  }
}
