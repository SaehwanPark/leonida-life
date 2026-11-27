import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import { asChoiceId } from "../../src/domain/types.js";
import { exportSaveJson, importSaveJson } from "../../src/persistence/saveEnvelope.js";
import { initialize, step } from "../../src/simulation/engine.js";
import { runHeadlessLife } from "../../tools/simulate.js";

const world = loadDefaultWorld();

describe("Simulation engine contracts (M0)", () => {
  it("LIFE-01: deterministic initialization with FPG < 100% family or out-of-home care", () => {
    const first = initialize("life-01-seed", world);
    const second = initialize("life-01-seed", world);
    expect(first).toEqual(second);

    let sawFamily = false;
    let sawCare = false;
    for (let i = 0; i < 60; i += 1) {
      const state = initialize(`life-01-cohort-${String(i)}`, world);
      const player = state.characters[state.playerId];
      expect(player).toBeDefined();
      if (player?.birthContext.kind === "family") {
        sawFamily = true;
        expect(player.birthContext.annualHouseholdIncomeCents).toBeLessThan(
          player.birthContext.fpgThresholdCents
        );
      } else if (player?.birthContext.kind === "out-of-home-care") {
        sawCare = true;
        expect(["not-orphan", "single-parent-deceased", "both-parents-deceased"]).toContain(
          player.birthContext.orphanStatus
        );
      }
    }
    expect(sawFamily).toBe(true);
    expect(sawCare).toBe(true);
  });

  it("LIFE-02: child attempting forbidden adult action is rejected with zero time/RNG change", () => {
    const initial = initialize("child-action-seed", world);
    const rejected = step(
      initial,
      { kind: "perform-action", action: "seek-adult-employment" },
      world
    );
    expect(rejected).toEqual({ kind: "rejected", reason: "forbidden-for-age" });
  });

  it("EVT-03 & EVT-02: batch advance stops at choice and save/restore preserves choice outcome", () => {
    let state = initialize("encounter-stop-seed", world);
    let reachedChoice = false;

    for (let i = 0; i < 40; i += 1) {
      const res = step(state, { kind: "advance", maxMonths: 24 }, world);
      if (res.kind === "rejected") {
        break;
      }
      state = res.transition.state;
      if (state.phase.kind === "awaiting-choice") {
        reachedChoice = true;
        break;
      }
      if (state.phase.kind === "ended") {
        break;
      }
    }

    expect(reachedChoice).toBe(true);
    if (state.phase.kind !== "awaiting-choice") {
      return;
    }

    const active = state.phase.encounter;
    const chosenId = active.availableChoiceIds[0] ?? asChoiceId("help-garage");

    // Advance while awaiting-choice must be rejected without changing state
    const blockedAdvance = step(state, { kind: "advance", maxMonths: 1 }, world);
    expect(blockedAdvance).toEqual({ kind: "rejected", reason: "awaiting-choice" });

    // Save mid-encounter and restore
    const rawJson = exportSaveJson(state, "mid-choice", "2026-11-27T00:00:00.000Z");
    const restored = importSaveJson(rawJson, world);
    expect(restored.kind).toBe("ok");
    if (restored.kind !== "ok") {
      return;
    }

    expect(restored.state.phase).toEqual(state.phase);
    expect(restored.state.rng).toEqual(state.rng);

    const directResolve = step(
      state,
      { kind: "choose", encounterId: active.encounterId, choiceId: chosenId },
      world
    );
    const restoredResolve = step(
      restored.state,
      { kind: "choose", encounterId: active.encounterId, choiceId: chosenId },
      world
    );
    expect(directResolve).toEqual(restoredResolve);
  });

  it("END-01 & DET-01: terminal state blocks further advance and matches headless CLI deterministically", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0),
        (seed) => {
          const cliRunA = runHeadlessLife(seed, "first-choice", world);
          const cliRunB = runHeadlessLife(seed, "first-choice", world);
          expect(cliRunA).toEqual(cliRunB);
          expect(cliRunA.phase.kind).toBe("ended");

          const postDeathAdvance = step(cliRunA, { kind: "advance", maxMonths: 1 }, world);
          expect(postDeathAdvance).toEqual({ kind: "rejected", reason: "ended" });

          const postDeathPolicy = step(
            cliRunA,
            { kind: "set-policy", policy: { savingsFocus: "frugal" } },
            world
          );
          expect(postDeathPolicy).toEqual({ kind: "rejected", reason: "ended" });
        }
      ),
      { numRuns: 15 }
    );
  });
});
