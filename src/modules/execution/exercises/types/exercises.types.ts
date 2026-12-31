import type {
  ExecutionGraderModeV1,
  ExecutionLimitsV1,
  ExecutionRuntimeV1,
  ExecutionSourceFileV1,
} from '../../contracts/execution-contract-v1';

export type ExerciseDifficulty = 'Beginner' | 'Intermediate' | 'Advanced';

export interface ExerciseDefinition {
  exerciseId: string;
  exerciseVersion: string;
  title: string;
  track: string;
  difficulty: ExerciseDifficulty;
  estimatedMinutes: number;
  summary: string;
  instructions: string;
  hints: string[];
  runtime: ExecutionRuntimeV1;
  graderMode: ExecutionGraderModeV1;
  entryPackage: string;
  starterFiles: ExecutionSourceFileV1[];
  visibleTestFiles: ExecutionSourceFileV1[];
  hiddenTestFiles: ExecutionSourceFileV1[];
  limits: ExecutionLimitsV1;
}

/** Public learner-safe exercise projection — NEVER includes `hiddenTestFiles`. */
export interface PublicExerciseView {
  exerciseId: string;
  exerciseVersion: string;
  title: string;
  track: string;
  difficulty: ExerciseDifficulty;
  estimatedMinutes: number;
  summary: string;
  instructions: string;
  hints: string[];
  runtime: ExecutionRuntimeV1;
  graderMode: ExecutionGraderModeV1;
  entryPackage: string;
  starterFiles: ExecutionSourceFileV1[];
  visibleTestFiles: ExecutionSourceFileV1[];
  limits: {
    timeoutMs: number;
    memoryMb: number;
    cpuMillicores: number;
    pidsLimit: number;
    maxOutputBytes: number;
  };
}

export class ExerciseNotFoundError extends Error {
  constructor(exerciseId: string) {
    super(`Exercise "${exerciseId}" was not found.`);
    this.name = 'ExerciseNotFoundError';
  }
}

export function toPublicExerciseView(
  exercise: ExerciseDefinition,
): PublicExerciseView {
  return {
    exerciseId: exercise.exerciseId,
    exerciseVersion: exercise.exerciseVersion,
    title: exercise.title,
    track: exercise.track,
    difficulty: exercise.difficulty,
    estimatedMinutes: exercise.estimatedMinutes,
    summary: exercise.summary,
    instructions: exercise.instructions,
    hints: [...exercise.hints],
    runtime: exercise.runtime,
    graderMode: exercise.graderMode,
    entryPackage: exercise.entryPackage,
    starterFiles: exercise.starterFiles.map((file) => ({ ...file })),
    visibleTestFiles: exercise.visibleTestFiles.map((file) => ({ ...file })),
    limits: {
      timeoutMs: exercise.limits.timeout_ms,
      memoryMb: exercise.limits.memory_mb,
      cpuMillicores: exercise.limits.cpu_millicores,
      pidsLimit: exercise.limits.pids_limit,
      maxOutputBytes: exercise.limits.max_output_bytes,
    },
  };
}
