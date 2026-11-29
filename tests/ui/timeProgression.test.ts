import { describe, expect, it } from "vitest";
import {
  getAdditionalProgressOptions,
  getProgressStopReason,
  getRecommendedProgressMonths
} from "../../src/ui/timeProgression.js";

describe("age-aware time progression controls", () => {
  it.each([
    [0, 12],
    [2, 12],
    [3, 12],
    [5, 12],
    [6, 6],
    [11, 6],
    [12, 3],
    [14, 3],
    [15, 1],
    [18, 1]
  ])("uses the age-based default at age %i", (ageYears, months) => {
    expect(getRecommendedProgressMonths(ageYears)).toBe(months);
  });

  it("keeps detailed intervals age-appropriate and offers the long next-choice request at every age", () => {
    expect(getAdditionalProgressOptions(0)).toEqual([1, 6, 120]);
    expect(getAdditionalProgressOptions(8)).toEqual([1, 3, 12, 120]);
    expect(getAdditionalProgressOptions(13)).toEqual([1, 6, 120]);
    expect(getAdditionalProgressOptions(16)).toEqual([3, 120]);
    expect(getAdditionalProgressOptions(18)).toEqual([3, 6, 12, 120]);
  });
});

describe("time progression stop messages", () => {
  it.each([
    ["awaiting-choice", 8, 120, "choice"],
    ["ended", 1, 12, "death"],
    ["advancing", 120, 120, "limit"],
    ["advancing", 6, 6, "duration"]
  ] as const)("reports %s after %i of %i months", (phase, elapsed, requested, reason) => {
    expect(getProgressStopReason(phase, elapsed, requested)).toBe(reason);
  });
});
