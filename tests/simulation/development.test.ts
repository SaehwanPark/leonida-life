import { describe, expect, it } from "vitest";
import {
  applyDiminishingGrowth,
  applyMonthlyActivityDevelopment
} from "../../src/simulation/development.js";

describe("Diminishing-returns development model (CHARACTER.md)", () => {
  it("exhibits diminishing marginal gains as level approaches 1 and stays bounded in [0, 1]", () => {
    const lowGain = applyDiminishingGrowth(0.1, 1.0, 0.1) - 0.1;
    const highGain = applyDiminishingGrowth(0.8, 1.0, 0.1) - 0.8;
    expect(lowGain).toBeGreaterThan(highGain);
    expect(highGain).toBeGreaterThan(0);

    expect(applyDiminishingGrowth(0.99, 5.0, 0.5)).toBeLessThanOrEqual(1);
    expect(applyDiminishingGrowth(0.01, 0, 0, 0.5, -0.5)).toBeGreaterThanOrEqual(0);
  });

  it("grows distinct skill domains depending on single active focus", () => {
    const baseAttrs = {
      problemSolving: 0.25,
      practical: 0.25,
      social: 0.25,
      selfRegulation: 0.25,
      physical: 0.25,
      creativity: 0.25
    };
    const studyOut = applyMonthlyActivityDevelopment(baseAttrs, {}, "study", 120);
    const workshopOut = applyMonthlyActivityDevelopment(baseAttrs, {}, "workshop", 120);

    expect(studyOut.skills["literacy"] ?? 0).toBeGreaterThan(0);
    expect(studyOut.skills["mechanics"] ?? 0).toBe(0);
    expect(workshopOut.skills["mechanics"] ?? 0).toBeGreaterThan(0);
    expect(workshopOut.skills["literacy"] ?? 0).toBe(0);
  });
});
