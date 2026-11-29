import type { GameState } from "../simulation/engine.js";

export type ProgressDurationMonths = 1 | 3 | 6 | 12 | 120;
export type ProgressStopReason = "choice" | "death" | "duration" | "limit";

export function getRecommendedProgressMonths(ageYears: number): Exclude<ProgressDurationMonths, 120> {
  if (ageYears <= 5) {
    return 12;
  }
  if (ageYears <= 11) {
    return 6;
  }
  if (ageYears <= 14) {
    return 3;
  }
  return 1;
}

export function getAdditionalProgressOptions(
  ageYears: number
): readonly ProgressDurationMonths[] {
  const recommendedMonths = getRecommendedProgressMonths(ageYears);
  const ageAppropriateDurations: readonly ProgressDurationMonths[] =
    ageYears <= 5
      ? [1, 6, 120]
      : ageYears <= 11
        ? [1, 3, 12, 120]
        : ageYears <= 14
          ? [1, 6, 120]
          : ageYears < 18
            ? [3, 120]
            : [3, 6, 12, 120];

  return ageAppropriateDurations.filter((months) => months !== recommendedMonths);
}

export function getProgressStopReason(
  phaseKind: GameState["phase"]["kind"],
  elapsedMonths: number,
  requestedMonths: number
): ProgressStopReason {
  if (phaseKind === "awaiting-choice") {
    return "choice";
  }
  if (phaseKind === "ended") {
    return "death";
  }
  if (requestedMonths === 120 && elapsedMonths === requestedMonths) {
    return "limit";
  }
  return "duration";
}
