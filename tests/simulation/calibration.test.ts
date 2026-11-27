import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import { generateCalibrationReport } from "../../tools/calibrate.js";

const world = loadDefaultWorld();

describe("Empirical calibration & cohort verification (M5)", () => {
  it("meets starting eligibility, lifespan tolerance, and policy divergence targets on holdout seeds", () => {
    const report = generateCalibrationReport(world, 60, "vitest-cal");
    expect(report.validation.passed).toBe(true);
    for (const check of report.validation.checks) {
      expect(check.passed).toBe(true);
    }
    const baseline = report.policies[0];
    expect(baseline?.ineligibleFamilyStarts).toBe(0);
    expect(baseline?.fosterCareStarts).toBeGreaterThan(0);
  });
});
