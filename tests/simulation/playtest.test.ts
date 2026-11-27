import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import { runPlaytestSuite } from "../../tools/playtest.js";

const world = loadDefaultWorld();

describe("Audit D2: Multi-seed representative playtest & UX pacing contracts", () => {
  it("completes 8 diverse life trajectories with zero invariant/Korean issues and healthy encounter pacing", () => {
    const reports = runPlaytestSuite(world);
    expect(reports).toHaveLength(8);

    const finalRegions = new Set(reports.map((r) => r.finalRegion));
    expect(finalRegions.size).toBeGreaterThanOrEqual(4);

    for (const report of reports) {
      expect(report.invariantViolations, `Invariant issues in ${report.profile}`).toBe(0);
      expect(report.untranslatedIssues, `Korean issues in ${report.profile}`).toBe(0);
      expect(report.totalEncounters, `Too few encounters in ${report.profile}`).toBeGreaterThanOrEqual(3);
      expect(report.milestoneLogEvents).toBeLessThanOrEqual(report.totalLogEvents);
      expect(report.milestoneLogEvents).toBeGreaterThanOrEqual(2);
    }

    const trainingProfile = reports.find((r) => r.profile === "study-and-training-climb");
    expect(trainingProfile?.credentialsCount ?? 0).toBeGreaterThanOrEqual(1);
  }, 15_000);
});
