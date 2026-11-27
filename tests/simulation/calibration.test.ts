import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import { generateCalibrationReport } from "../../tools/calibrate.js";

const world = loadDefaultWorld();

describe("Empirical calibration & cohort verification (M5 / A4)", () => {
  it("separates implementation survival checks, eligibility checks, paired single-factor policy checks, and age milestone quantiles", () => {
    const report = generateCalibrationReport(world, 60, "vitest-cal");
    expect(report.notRealWorldCausalEstimate).toBe(true);
    for (const check of report.validation.checks) {
      expect(check.passed, `Failed check: ${check.name} (${check.detail})`).toBe(true);
    }
    expect(report.validation.passed).toBe(true);
    expect(report.validation.implementationChecks.length).toBeGreaterThanOrEqual(6);
    expect(report.validation.eligibilityChecks.length).toBe(2);
    expect(report.validation.gameModelChecks.length).toBe(3);

    const baseline = report.policies[0];
    expect(baseline?.ineligibleFamilyStarts).toBe(0);
    expect(baseline?.fosterCareStarts).toBeGreaterThan(0);
    expect(baseline?.ageMilestones.map((m) => m.ageYears)).toEqual([18, 30, 50, 65]);
    expect(baseline?.survivalByAge.map((s) => s.ageYears)).toEqual([18, 30, 50, 65, 85]);

    for (const milestone of baseline?.ageMilestones ?? []) {
      expect(milestone.denominatorCount).toBe(60);
      expect(milestone.aliveCount).toBeLessThanOrEqual(milestone.denominatorCount);
      expect(milestone.netWorthDollars.p25).toBeLessThanOrEqual(milestone.netWorthDollars.median);
      expect(milestone.netWorthDollars.median).toBeLessThanOrEqual(milestone.netWorthDollars.p75);
    }

    expect(baseline?.outliers.earliestDeathSeed.length).toBeGreaterThan(0);
    expect(report.pairedSingleFactorExperiments).toHaveLength(3);
  }, 20_000);
});
