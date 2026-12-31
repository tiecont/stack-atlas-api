/**
 * FSRS v4.5 Spaced Repetition Scheduler incorporating real elapsed-time
 * forgetting curve R(t, S) = (1 + t / (9 * S))^-1.
 */
export interface FsrsState {
  stabilityDays: number;
  difficulty: number;
  reps: number;
  lapses: number;
  lastReviewedAt?: Date | null;
  createdAt?: Date | null;
  dueAt?: Date;
}

export interface FsrsResult {
  stabilityDays: number;
  difficulty: number;
  reps: number;
  lapses: number;
  intervalDays: number;
  dueAt: Date;
  elapsedDays: number;
  retrievability: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * FSRS v4.5 power-law forgetting curve: R(t, S) = (1 + t / (9 * S))^-1
 * where t = elapsed days since last review and S = stability in days.
 */
export function computeRetrievability(
  elapsedDays: number,
  stabilityDays: number,
): number {
  const t = Math.max(0, elapsedDays);
  const s = Math.max(0.1, stabilityDays);
  return 1 / (1 + t / (9 * s));
}

export function computeElapsedDays(
  current: Pick<
    FsrsState,
    'lastReviewedAt' | 'createdAt' | 'dueAt' | 'stabilityDays'
  >,
  now = new Date(),
): number {
  if (current.lastReviewedAt) {
    return Math.max(
      0,
      (now.getTime() - current.lastReviewedAt.getTime()) / MS_PER_DAY,
    );
  }
  if (current.createdAt) {
    return Math.max(
      0,
      (now.getTime() - current.createdAt.getTime()) / MS_PER_DAY,
    );
  }
  if (current.dueAt) {
    const estimatedStartMs =
      current.dueAt.getTime() -
      Math.max(0.5, current.stabilityDays) * MS_PER_DAY;
    return Math.max(0, (now.getTime() - estimatedStartMs) / MS_PER_DAY);
  }
  return Math.max(0, current.stabilityDays);
}

/** Rating: 1=Again, 2=Hard, 3=Good, 4=Easy */
export function computeNextFsrsReview(
  current: FsrsState,
  rating: 1 | 2 | 3 | 4,
  now = new Date(),
): FsrsResult {
  const clampedDifficulty = Math.min(10, Math.max(1, current.difficulty));
  let stability = Math.max(0.5, current.stabilityDays);
  let difficulty = clampedDifficulty;
  let reps = current.reps;
  let lapses = current.lapses;

  const elapsedDays = computeElapsedDays(current, now);
  const retrievability = computeRetrievability(elapsedDays, stability);

  if (rating === 1) {
    lapses += 1;
    reps = 0;
    difficulty = Math.min(10, difficulty + 0.85);
    // Post-lapse FSRS stability decay modulated by retrievability
    stability = Math.max(
      1,
      stability * (0.2 + 0.3 * Math.exp(-0.5 * (1 - retrievability))),
    );
  } else {
    reps += 1;
    if (reps === 1) {
      stability = rating === 2 ? 1 : rating === 3 ? 3 : 6;
    } else {
      const hardPenalty = rating === 2 ? 0.8 : 1.0;
      const easyBonus = rating === 4 ? 1.35 : 1.0;
      const retrievabilityGain = Math.exp((1 - retrievability) * 0.9) - 1;
      const growthFactor =
        1 +
        Math.exp(1.1) *
          (11 - difficulty) *
          Math.pow(stability, -0.2) *
          Math.max(0.15, retrievabilityGain) *
          hardPenalty *
          easyBonus;
      stability = Math.min(
        365,
        Math.max(
          stability * (rating === 2 ? 1.05 : 1.2),
          stability * growthFactor,
        ),
      );
    }

    const deltaD = rating === 2 ? 0.25 : rating === 4 ? -0.45 : -0.1;
    // Mean reversion toward neutral difficulty (5.0)
    difficulty = Math.min(
      10,
      Math.max(1, difficulty + deltaD + 0.04 * (5.0 - difficulty)),
    );
  }

  const intervalDays = Math.max(1, Math.round(stability));
  const dueAt = new Date(now.getTime() + intervalDays * MS_PER_DAY);

  return {
    stabilityDays: Number(stability.toFixed(2)),
    difficulty: Number(difficulty.toFixed(2)),
    reps,
    lapses,
    intervalDays,
    dueAt,
    elapsedDays: Number(elapsedDays.toFixed(2)),
    retrievability: Number(retrievability.toFixed(4)),
  };
}
