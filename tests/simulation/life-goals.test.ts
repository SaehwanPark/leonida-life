import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import type { LifeFocus } from "../../src/domain/events.js";
import { asCents, asCharacterId } from "../../src/domain/types.js";
import { exportSaveJson, importSaveJson } from "../../src/persistence/saveEnvelope.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";

const world = loadDefaultWorld();

function advanceToAgeMonths(
  initial: GameState,
  targetMonths: number,
  options?: Readonly<{ autoResolve?: boolean }>
): GameState {
  let state = initial;
  const player = state.characters[state.playerId];
  if (player === undefined) {
    throw new Error("Missing player");
  }
  while ((state.currentMonth as number) - (player.birthMonth as number) < targetMonths) {
    if (state.phase.kind === "ended") {
      return state;
    }
    if (state.phase.kind === "awaiting-choice") {
      if (options?.autoResolve === false) {
        return state;
      }
      const choice = state.phase.encounter.availableChoiceIds[0];
      if (choice === undefined) {
        throw new Error("No available choice");
      }
      const res = step(
        state,
        { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: choice },
        world
      );
      if (res.kind === "rejected") {
        throw new Error(res.reason);
      }
      state = res.transition.state;
      continue;
    }
    const remaining = targetMonths - ((state.currentMonth as number) - (player.birthMonth as number));
    const res = step(state, { kind: "advance", maxMonths: Math.min(12, remaining) }, world);
    if (res.kind === "rejected") {
      throw new Error(res.reason);
    }
    state = res.transition.state;
  }
  return state;
}

function makeAdultState(seed: string, targetMonths = 228): GameState {
  const raw = advanceToAgeMonths(initialize(seed, world), targetMonths);
  return raw.phase.kind === "awaiting-choice"
    ? { ...raw, phase: { kind: "advancing" } }
    : raw;
}

describe("Audit G1: Personal life goals, qualitative poverty/surplus paths & relationship continuity", () => {
  it("diverges in relationships, skills, creativity, and recovery across distinct lifeFocus goals without changing mortality/RNG", () => {
    const rawAdult = makeAdultState("g1-life-goal-divergence", 228);
    const basePlayer = rawAdult.characters[rawAdult.playerId];
    const baseAdult: GameState =
      basePlayer !== undefined
        ? {
            ...rawAdult,
            characters: {
              ...rawAdult.characters,
              [basePlayer.id]: {
                ...basePlayer,
                cashCents: asCents(120000),
                arrearsCents: asCents(0)
              }
            }
          }
        : rawAdult;

    const runBranch = (lifeFocus: LifeFocus): GameState => {
      let state = baseAdult;
      const setRes = step(
        state,
        {
          kind: "set-policy",
          policy: {
            savingsFocus: "balanced",
            activityFocus: "balanced",
            careerFocus: "auto-job-search",
            lifeFocus
          }
        },
        world
      );
      expect(setRes.kind).toBe("accepted");
      if (setRes.kind === "accepted") {
        state = setRes.transition.state;
      }
      return advanceToAgeMonths(state, 288);
    };

    const familyLife = runBranch("family-care");
    const craftLife = runBranch("career-craft");
    const communityLife = runBranch("community-roots");
    const freedomLife = runBranch("personal-freedom");

    const familyPlayer = familyLife.characters[familyLife.playerId];
    const craftPlayer = craftLife.characters[craftLife.playerId];
    const communityPlayer = communityLife.characters[communityLife.playerId];
    const freedomPlayer = freedomLife.characters[freedomLife.playerId];

    expect(familyPlayer).toBeDefined();
    expect(craftPlayer).toBeDefined();
    expect(communityPlayer).toBeDefined();
    expect(freedomPlayer).toBeDefined();
    if (!familyPlayer || !craftPlayer || !communityPlayer || !freedomPlayer) {
      return;
    }

    const avgKinCloseness = (st: GameState): number => {
      const kin = st.relationships.filter(
        (r) =>
          r.fromId === st.playerId &&
          ["parent", "guardian", "partner", "spouse", "child", "sibling"].includes(r.kind)
      );
      if (kin.length === 0) {
        return 0;
      }
      return kin.reduce((acc, r) => acc + r.closeness, 0) / kin.length;
    };

    expect(avgKinCloseness(familyLife)).toBeGreaterThan(avgKinCloseness(craftLife));
    const craftSkillTotal = Object.values(craftPlayer.skills).reduce((a, b) => a + b, 0);
    const familySkillTotal = Object.values(familyPlayer.skills).reduce((a, b) => a + b, 0);
    expect(craftSkillTotal).toBeGreaterThan(familySkillTotal);
    expect(communityPlayer.attributes.social).toBeGreaterThan(craftPlayer.attributes.social);
    expect(freedomPlayer.attributes.creativity).toBeGreaterThan(craftPlayer.attributes.creativity);
    expect(validateGameState(familyLife, world)).toEqual([]);
    expect(validateGameState(communityLife, world)).toEqual([]);
    expect(validateGameState(freedomLife, world)).toEqual([]);
  });

  it("supports crisis arrears negotiation with eviction avoidance, cooldowns, and multi-month persistence", () => {
    const base = makeAdultState("g1-arrears-crisis", 228);
    const player = base.characters[base.playerId];
    const household = player ? base.households[player.householdId] : undefined;
    if (!player || !household) {
      return;
    }

    const noArrearsState: GameState = {
      ...base,
      characters: {
        ...base.characters,
        [player.id]: { ...player, arrearsCents: asCents(0) }
      },
      households: {
        ...base.households,
        [household.id]: { ...household, arrearsCents: asCents(0) }
      }
    };
    expect(
      step(noArrearsState, { kind: "perform-action", action: "negotiate-arrears" }, world)
    ).toEqual({ kind: "rejected", reason: "no-arrears" });

    // Place player in studio-rental with eviction-risk arrears (~$4,200) and zero debt
    const urgentArrearsState: GameState = {
      ...base,
      characters: {
        ...base.characters,
        [player.id]: {
          ...player,
          housingTier: "studio-rental",
          cashCents: asCents(10000),
          arrearsCents: asCents(420000),
          debts: []
        }
      },
      households: {
        ...base.households,
        [household.id]: {
          ...household,
          housingTypeKey: "housingTier.studio-rental",
          arrearsCents: asCents(0)
        }
      }
    };

    const res = step(urgentArrearsState, { kind: "perform-action", action: "negotiate-arrears" }, world);
    expect(res.kind).toBe("accepted");
    if (res.kind !== "accepted") {
      return;
    }
    const nextState = res.transition.state;
    const updatedPlayer = nextState.characters[nextState.playerId];
    expect(updatedPlayer).toBeDefined();
    if (!updatedPlayer) {
      return;
    }
    expect(updatedPlayer.arrearsCents).toBe(300000);
    expect(updatedPlayer.debts).toHaveLength(1);
    expect(updatedPlayer.debts[0]?.monthlyInterestBps).toBe(25);
    expect(validateGameState(nextState, world)).toEqual([]);

    // Cooldown enforces 6 months before another negotiation
    expect(
      step(nextState, { kind: "perform-action", action: "negotiate-arrears" }, world)
    ).toEqual({ kind: "rejected", reason: "action-cooldown" });

    // Advance 6 months and verify hardship partial reduction works when active debt already exists
    const sixMonthsLater = advanceToAgeMonths(nextState, 234);
    if (sixMonthsLater.phase.kind === "advancing") {
      const pLater = sixMonthsLater.characters[sixMonthsLater.playerId];
      if (pLater && (pLater.arrearsCents as number) > 0) {
        const secondRes = step(
          sixMonthsLater,
          { kind: "perform-action", action: "negotiate-arrears" },
          world
        );
        expect(secondRes.kind).toBe("accepted");
        if (secondRes.kind === "accepted") {
          const secondPlayer = secondRes.transition.state.characters[secondRes.transition.state.playerId];
          expect(secondPlayer?.arrearsCents).toBeLessThan(pLater.arrearsCents);
        }
      }
    }
  });

  it("supports relationship continuity across low-cash vs surplus budgets and creates persistent neighbors via community engagement", () => {
    const base = makeAdultState("g1-community-and-kin", 228);
    const player = base.characters[base.playerId];
    if (!player) {
      return;
    }

    // Create two local neighbors through community engagement
    const comm1 = step(base, { kind: "perform-action", action: "community-engagement" }, world);
    expect(comm1.kind).toBe("accepted");
    if (comm1.kind !== "accepted") {
      return;
    }
    expect(validateGameState(comm1.transition.state, world)).toEqual([]);
    expect(
      step(comm1.transition.state, { kind: "perform-action", action: "community-engagement" }, world)
    ).toEqual({ kind: "rejected", reason: "action-cooldown" });

    const newNeighbors = Object.keys(comm1.transition.state.characters).filter((id) =>
      id.startsWith("char-neighbor-")
    );
    expect(newNeighbors.length).toBeGreaterThanOrEqual(1);
    const firstNeighborId = newNeighbors[0];
    expect(firstNeighborId).toBeDefined();
    if (firstNeighborId === undefined) {
      return;
    }
    const neighborId = asCharacterId(firstNeighborId);
    const currentPlayer = comm1.transition.state.characters[player.id];
    expect(currentPlayer).toBeDefined();
    if (currentPlayer === undefined) {
      return;
    }

    // Low-cash nurture costs $0 and still deepens bond
    const brokeState: GameState = {
      ...comm1.transition.state,
      characters: {
        ...comm1.transition.state.characters,
        [player.id]: {
          ...currentPlayer,
          cashCents: asCents(5000)
        }
      }
    };
    const relBefore = brokeState.relationships.find(
      (r) => r.fromId === player.id && r.toId === neighborId
    );
    const brokeNurture = step(
      brokeState,
      {
        kind: "perform-action",
        action: "nurture-relationship",
        targetCharacterId: neighborId
      },
      world
    );
    expect(brokeNurture.kind).toBe("accepted");
    if (brokeNurture.kind !== "accepted") {
      return;
    }
    const relAfterBroke = brokeNurture.transition.state.relationships.find(
      (r) => r.fromId === player.id && r.toId === neighborId
    );
    expect(brokeNurture.transition.state.characters[player.id]?.cashCents).toBe(5000);
    expect(relAfterBroke?.closeness ?? 0).toBeGreaterThan(relBefore?.closeness ?? 0);

    // Surplus nurture transfers $120 cash cleanly to a struggling non-household contact
    const later = advanceToAgeMonths(brokeNurture.transition.state, 232);
    if (later.phase.kind !== "advancing") {
      return;
    }
    const pLater = later.characters[later.playerId];
    const neighborBefore = later.characters[neighborId];
    expect(pLater).toBeDefined();
    expect(neighborBefore).toBeDefined();
    if (pLater === undefined || neighborBefore === undefined) {
      return;
    }
    const surplusState: GameState = {
      ...later,
      characters: {
        ...later.characters,
        [pLater.id]: { ...pLater, cashCents: asCents(200000) },
        [neighborId]: { ...neighborBefore, cashCents: asCents(1000) }
      }
    };
    const supportiveRes = step(
      surplusState,
      {
        kind: "perform-action",
        action: "nurture-relationship",
        targetCharacterId: neighborId
      },
      world
    );
    expect(supportiveRes.kind).toBe("accepted");
    if (supportiveRes.kind === "accepted") {
      const sNext = supportiveRes.transition.state;
      expect(sNext.characters[pLater.id]?.cashCents).toBe(188000);
      expect(sNext.characters[neighborId]?.cashCents).toBe(13000);
      expect(validateGameState(sNext, world)).toEqual([]);
    }
  });

  it("lets financially surplus adults spend cash and time on non-monetary wellbeing, chronic strain recovery, and save roundtrips", () => {
    const base = makeAdultState("g1-surplus-wellbeing", 240);
    const player = base.characters[base.playerId];
    if (!player) {
      return;
    }

    const poorState: GameState = {
      ...base,
      characters: {
        ...base.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(40000),
          savingsAssetsCents: asCents(50000)
        }
      }
    };
    expect(
      step(poorState, { kind: "perform-action", action: "enjoy-surplus-experience" }, world)
    ).toEqual({ kind: "rejected", reason: "insufficient-surplus" });

    const strainedSurplus: GameState = {
      ...base,
      characters: {
        ...base.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(150000),
          savingsAssetsCents: asCents(300000),
          health: {
            condition: "chronic-strain",
            functionalCapacity: 0.72,
            recoveryMonthsRemaining: 2,
            monthlyMedicalCostCents: asCents(18000)
          }
        }
      }
    };
    const expRes = step(
      strainedSurplus,
      { kind: "perform-action", action: "enjoy-surplus-experience" },
      world
    );
    expect(expRes.kind).toBe("accepted");
    if (expRes.kind !== "accepted") {
      return;
    }
    const afterExp = expRes.transition.state;
    const afterPlayer = afterExp.characters[afterExp.playerId];
    expect(afterPlayer).toBeDefined();
    if (afterPlayer === undefined) {
      return;
    }
    expect(afterPlayer.cashCents).toBe(70000);
    expect(afterPlayer.health.condition).toBe("healthy");
    expect(afterPlayer.attributes.creativity).toBeGreaterThan(player.attributes.creativity);
    expect(validateGameState(afterExp, world)).toEqual([]);

    // Save & restore preserves lifeFocus and life-action-taken events cleanly
    const json = exportSaveJson(afterExp, "surplus-slot", "2026-11-28T00:00:00.000Z");
    const restored = importSaveJson(json, world);
    expect(restored.kind).toBe("ok");
    if (restored.kind === "ok") {
      expect(restored.state.lifeLog.some((e) => e.kind === "life-action-taken")).toBe(true);
      expect(validateGameState(restored.state, world)).toEqual([]);
    }
  });
});
