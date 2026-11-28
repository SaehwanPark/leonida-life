import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import { SAVE_SCHEMA_VERSION } from "../../src/persistence/saveEnvelope.js";
import { ENGINE_VERSION } from "../../src/simulation/engine.js";
import { generateCalibrationReport } from "../../tools/calibrate.js";

const world = loadDefaultWorld();

describe("Empirical calibration & cohort verification (M5 / A4)", () => {
  it("separates implementation survival checks, eligibility checks, paired single-factor policy checks, and age milestone quantiles", () => {
    const report = generateCalibrationReport(world, 60, "vitest-cal");
    expect(report.notRealWorldCausalEstimate).toBe(true);
    expect(report.productVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(report.engineVersion).toBe(ENGINE_VERSION);
    expect(report.worldPackVersion).toBe(world.pack.version);
    expect(report.calibrationVersion).toBe(world.calibration.calibrationVersion);
    expect(report.saveSchemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(report.sourceCommit).toMatch(/^(?:[0-9a-f]{40}|unknown)$/);
    expect(report.officialPublishedLifeExpectancyYears).toBe(78.7);
    expect(report.empiricalSingleYearLifeExpectancyYears).toBeCloseTo(78.66, 2);
    expect(report.baseMortalitySampler.sampleCount).toBe(60);
    expect(report.baseMortalitySampler.survivalByAge.map((s) => s.ageYears)).toEqual([
      18, 30, 50, 65, 85
    ]);
    for (const check of report.validation.checks) {
      expect(check.passed, `Failed check: ${check.name} (${check.detail})`).toBe(true);
    }
    expect(report.validation.passed).toBe(true);
    expect(report.validation.implementationChecks.length).toBeGreaterThanOrEqual(6);
    expect(report.validation.eligibilityChecks.length).toBe(2);
    expect(report.validation.gameModelChecks.length).toBe(5);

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
      expect(milestone.arrearsDollars.p25).toBeLessThanOrEqual(milestone.arrearsDollars.max);
      expect(milestone.debtDollars.p25).toBeLessThanOrEqual(milestone.debtDollars.max);
      expect(milestone.meanHouseholdSize).toBeGreaterThanOrEqual(1);
      const housingSum =
        milestone.housingShares.sharedRoom +
        milestone.housingShares.studioRental +
        milestone.housingShares.oneBedroom +
        milestone.housingShares.ownedHome;
      expect(housingSum).toBeCloseTo(1, 2);
      const healthSum =
        milestone.healthShares.healthy +
        milestone.healthShares.chronicStrain +
        milestone.healthShares.acuteIllness;
      expect(healthSum).toBeCloseTo(1, 2);
    }

    const workshopPolicy = report.policies.find((p) => p.policy === "workshop-focused");
    expect(workshopPolicy?.everOwnedHomeRate ?? 0).toBeGreaterThan(0);
    expect(
      (workshopPolicy?.educationDistribution.graduated ?? 0) +
        (workshopPolicy?.educationDistribution.leftEarly ?? 0)
    ).toBeGreaterThan(0);
    expect(Object.keys(workshopPolicy?.peakOccupationCounts ?? {}).length).toBeGreaterThan(0);

    expect(baseline?.outliers.earliestDeathSeed.length).toBeGreaterThan(0);
    expect(report.pairedSingleFactorExperiments).toHaveLength(4);
  }, 60_000);
});
