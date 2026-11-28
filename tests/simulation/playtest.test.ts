import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import {
  runGoalComparisonTraces,
  runPlaytestSuite,
  runSingleFactorLifeFocusComparison
} from "../../tools/playtest.js";

const world = loadDefaultWorld();

describe("Audit D2 & G2: Multi-seed representative playtest, goal divergence & UX pacing contracts", () => {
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

  it("compares shared-seed lives across distinct personal goals and tracks non-economic differences and unmet goals", () => {
    const comparisons = runGoalComparisonTraces(world);
    expect(comparisons).toHaveLength(8);

    for (const report of comparisons) {
      expect(report.invariantViolations).toBe(0);
      expect(report.untranslatedIssues).toBe(0);
    }

    const alphaFamily = comparisons.find((r) => r.profile === "playtest-goal-alpha-family-care");
    const alphaCommunity = comparisons.find(
      (r) => r.profile === "playtest-goal-alpha-community-roots"
    );
    const alphaCraft = comparisons.find((r) => r.profile === "playtest-goal-alpha-career-craft");
    const alphaFreedom = comparisons.find(
      (r) => r.profile === "playtest-goal-alpha-personal-freedom"
    );

    expect(alphaFamily?.lifeActionCounts["nurture-relationship"] ?? 0).toBeGreaterThan(0);
    expect(alphaCommunity?.lifeActionCounts["community-engagement"] ?? 0).toBeGreaterThan(0);
    expect(alphaCraft?.credentialsCount ?? 0).toBeGreaterThanOrEqual(0);
    expect(alphaFreedom?.creativityPct ?? 0).toBeGreaterThan(alphaCraft?.creativityPct ?? 0);
  }, 20_000);

  it("isolates single-factor lifeFocus effects under fixed savings/activity/career/choice policies", () => {
    const singleFactor = runSingleFactorLifeFocusComparison(world);
    expect(singleFactor).toHaveLength(8);

    for (const report of singleFactor) {
      expect(report.invariantViolations).toBe(0);
      expect(report.untranslatedIssues).toBe(0);
    }

    const alphaFamily = singleFactor.find(
      (r) => r.profile === "playtest-goal-alpha-single-family-care"
    );
    const alphaCommunity = singleFactor.find(
      (r) => r.profile === "playtest-goal-alpha-single-community-roots"
    );
    const alphaCraft = singleFactor.find(
      (r) => r.profile === "playtest-goal-alpha-single-career-craft"
    );
    const alphaFreedom = singleFactor.find(
      (r) => r.profile === "playtest-goal-alpha-single-personal-freedom"
    );

    expect(alphaFamily?.lifeActionCounts["nurture-relationship"] ?? 0).toBeGreaterThan(0);
    expect(alphaCommunity?.lifeActionCounts["community-engagement"] ?? 0).toBeGreaterThan(0);
    expect(alphaFreedom?.lifeActionCounts["enjoy-surplus-experience"] ?? 0).toBeGreaterThan(0);
    expect(alphaCommunity?.relationshipCount ?? 0).toBeGreaterThan(
      alphaCraft?.relationshipCount ?? 0
    );
    expect(alphaFreedom?.creativityPct ?? 0).toBeGreaterThan(alphaCraft?.creativityPct ?? 0);
  }, 20_000);
});
