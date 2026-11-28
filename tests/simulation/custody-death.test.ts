import { describe, expect, it } from "vitest";
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import { validateWorldAndCatalog, type LoadedWorld } from "../../src/content/worldLoader.js";
import { createSaveEnvelope, restoreGameStateFromEnvelope } from "../../src/persistence/saveEnvelope.js";
import { addMonths, asCents, asCharacterId, deriveAgeMonths } from "../../src/domain/types.js";
import {
  calculateCoResidentSupportTransfers,
  calculateCountableMonthlyIncomeCents,
  calculateMonthlyTimeBudget
} from "../../src/simulation/economy.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import {
  addChildToHousehold,
  createNpcCharacter,
  mergeIntoJointHousehold,
  terminateCharacterEmployment,
  upsertRelationship
} from "../../src/simulation/transitions.js";

function requireDefined<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function buildCustomWorld(options: Readonly<{
  childAnnualMortality?: number;
  adultAnnualMortality?: number;
  elderAnnualMortality?: number;
}>): LoadedWorld {
  const customPack = {
    ...worldPackJson,
    regions: worldPackJson.regions.map((region) => ({
      ...region,
      annualMortalityByAgeBand: region.annualMortalityByAgeBand.map((band) => {
        if (band.maxAgeYearsInclusive <= 17 && options.childAnnualMortality !== undefined) {
          return { ...band, annualProbability: options.childAnnualMortality };
        }
        if (
          band.minAgeYears >= 18 &&
          band.maxAgeYearsInclusive <= 64 &&
          options.adultAnnualMortality !== undefined
        ) {
          return { ...band, annualProbability: options.adultAnnualMortality };
        }
        if (band.minAgeYears >= 65 && options.elderAnnualMortality !== undefined) {
          return { ...band, annualProbability: options.elderAnnualMortality };
        }
        return band;
      })
    }))
  };
  const validated = validateWorldAndCatalog(customPack, koCatalogJson);
  return {
    ...validated,
    pack: {
      ...validated.pack,
      sharedShocks: [],
      encounters: []
    }
  };
}

function advanceMonthsClean(start: GameState, months: number, world: LoadedWorld): GameState {
  let current = start;
  for (let i = 0; i < months; i += 1) {
    if (current.phase.kind === "ended") {
      break;
    }
    if (current.phase.kind === "awaiting-choice") {
      const choiceId = current.phase.encounter.availableChoiceIds[0];
      if (choiceId === undefined) {
        break;
      }
      const chosen = step(
        current,
        { kind: "choose", encounterId: current.phase.encounter.encounterId, choiceId },
        world
      );
      if (chosen.kind !== "accepted") {
        break;
      }
      current = chosen.transition.state;
      continue;
    }
    const res = step(current, { kind: "advance", maxMonths: 1 }, world);
    if (res.kind !== "accepted") {
      break;
    }
    current = res.transition.state;
  }
  return current;
}

function moveAdultToIndependentHousehold(state: GameState, world: LoadedWorld): GameState {
  const player = state.characters[state.playerId];
  if (player === undefined) {
    return state;
  }
  const funded: GameState = {
    ...state,
    characters: {
      ...state.characters,
      [player.id]: {
        ...player,
        cashCents: asCents(Math.max(player.cashCents, 500000))
      }
    }
  };
  const upgraded = step(funded, { kind: "perform-action", action: "upgrade-housing" }, world);
  return upgraded.kind === "accepted" ? upgraded.transition.state : funded;
}

describe("Final-month death settlement, cross-household custody, and adult-child transition (#52)", () => {
  it.each([
    { seed: "ux-audit-10", careType: "foster", housingTypeKey: "housing.foster.home" },
    { seed: "ux-audit-110", careType: "kinship", housingTypeKey: "housing.kinship.home" }
  ] as const)("preserves custody invariants after audited protection transition: $seed", ({
    seed,
    careType,
    housingTypeKey
  }) => {
    const world = validateWorldAndCatalog(worldPackJson, koCatalogJson);
    const result = step(initialize(seed, world), { kind: "advance", maxMonths: 120 }, world);
    expect(result.kind).toBe("accepted");
    if (result.kind !== "accepted") {
      return;
    }

    const state = result.transition.state;
    const player = requireDefined(state.characters[state.playerId], "player");
    expect(player.carePlacement.kind).toBe("out-of-home-care");
    if (player.carePlacement.kind !== "out-of-home-care") {
      return;
    }
    expect(player.carePlacement.careType).toBe(careType);
    expect(player.guardianIds).toHaveLength(1);

    const household = requireDefined(state.households[player.householdId], "care household");
    expect(household.housingTypeKey).toBe(housingTypeKey);
    expect(household.guardianIds).toEqual(player.guardianIds);
    expect(household.memberIds).toContain(player.id);
    for (const guardianId of player.guardianIds) {
      expect(household.memberIds).toContain(guardianId);
      expect(state.characters[guardianId]?.survival.kind).toBe("alive");
    }
    expect(state.lifeLog.filter((event) => event.kind === "care-placement-changed")).toHaveLength(1);
    expect(validateGameState(state, world)).toEqual([]);
  });

  it("settles co-resident transfers, NPC monthly updates, and saves validly when player dies with a co-resident spouse", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const playerFatalWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 1.0,
      elderAnnualMortality: 0
    });

    const adultStart = advanceMonthsClean(initialize("h1-coresident-death", safeWorld), 220, safeWorld);
    expect(adultStart.phase.kind).toBe("advancing");
    const player = requireDefined(adultStart.characters[adultStart.playerId], "player");
    const term = terminateCharacterEmployment(player, adultStart.organizations, adultStart.currentMonth, {
      kind: "unemployed"
    });
    const cleanPlayer = {
      ...term.character,
      cashCents: asCents(500000),
      savingsAssetsCents: asCents(0),
      arrearsCents: asCents(0)
    };

    const spouseId = asCharacterId("char-spouse-h1");
    const elderSpouse = {
      ...createNpcCharacter({
        id: spouseId,
        name: "마리아 테스트",
        birthMonth: addMonths(adultStart.currentMonth, -68 * 12),
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: adultStart.currentMonth,
        regionId: player.regionId,
        householdId: player.householdId,
        attributes: player.attributes
      }),
      cashCents: asCents(10000),
      employment: {
        kind: "employed" as const,
        occupationId: "occ.retail-clerk",
        employerNameKey: "org.bayside-garage",
        monthlyWageCents: asCents(200000),
        startedMonth: adultStart.currentMonth
      }
    };

    const merged = mergeIntoJointHousehold({
      characters: {
        ...adultStart.characters,
        [cleanPlayer.id]: cleanPlayer,
        [spouseId]: elderSpouse
      },
      households: adultStart.households,
      player: cleanPlayer,
      partner: elderSpouse,
      adultBaseCostCents:
        safeWorld.regionsById.get(cleanPlayer.regionId)?.adultMonthlyEssentialCostCents ?? 135000,
      month: adultStart.currentMonth
    });
    const rels = upsertRelationship(
      upsertRelationship(adultStart.relationships, {
        fromId: cleanPlayer.id,
        toId: spouseId,
        kind: "spouse",
        closenessDelta: 0.4,
        trustDelta: 0.4,
        month: adultStart.currentMonth
      }),
      {
        fromId: spouseId,
        toId: cleanPlayer.id,
        kind: "spouse",
        closenessDelta: 0.4,
        trustDelta: 0.4,
        month: adultStart.currentMonth
      }
    );

    const beforeState: GameState = {
      ...adultStart,
      policy: { ...adultStart.policy, savingsFocus: "balanced", careerFocus: "steady" },
      characters: merged.characters,
      households: merged.households,
      organizations: term.organizations,
      relationships: rels
    };

    const res = step(beforeState, { kind: "advance", maxMonths: 1 }, playerFatalWorld);
    expect(res.kind).toBe("accepted");
    if (res.kind !== "accepted") {
      return;
    }

    const endedState = res.transition.state;
    expect(endedState.phase.kind).toBe("ended");
    const endedPlayer = endedState.characters[endedState.playerId];
    const endedSpouse = endedState.characters[spouseId];
    expect(endedPlayer?.survival.kind).toBe("deceased");
    expect(endedSpouse?.survival.kind).toBe("alive");

    // World must be settled at currentMonth, NOT left half-advanced at previous month
    expect(endedSpouse?.lastUpdatedMonth).toBe(endedState.currentMonth);

    // Co-resident cash conservation: spouse earned 200000 and paid supportCents to player's budget
    const jointHhBefore = requireDefined(merged.households[merged.jointHouseholdId], "joint household");
    const expectedTransfers = calculateCoResidentSupportTransfers(
      cleanPlayer,
      jointHhBefore,
      merged.characters,
      200000,
      endedState.currentMonth
    );
    expect(expectedTransfers).toHaveLength(1);
    const spouseBeforeCash = elderSpouse.cashCents as number;
    expect(endedSpouse?.cashCents as number).toBeGreaterThan(spouseBeforeCash);
    expect(endedSpouse?.cashCents as number).toBeLessThan(spouseBeforeCash + 200000);

    // Final household & summary consistency (elder spouse retired at 68 -> 115000 pension)
    if (endedState.phase.kind === "ended" && endedPlayer !== undefined && endedSpouse !== undefined) {
      const endedHh = endedState.households[endedPlayer.householdId];
      expect(endedState.phase.summary.finalCashCents).toBe(endedPlayer.cashCents);
      expect(endedState.phase.summary.finalHouseholdCashCents).toBe(endedHh?.cashCents);
      expect(endedHh?.monthlyIncomeCents).toBe(calculateCountableMonthlyIncomeCents(endedSpouse));
    }

    expect(validateGameState(endedState, playerFatalWorld)).toEqual([]);
    const envelope = createSaveEnvelope(endedState, "h1-ended", "2026-11-28T00:00:00.000Z");
    const restored = restoreGameStateFromEnvelope(envelope, playerFatalWorld);
    expect(restored.kind).toBe("ok");
  });

  it("relocates minor child to care when single-parent player dies and preserves save validity", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const playerFatalWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 1.0,
      elderAnnualMortality: 0
    });

    const adultStart = moveAdultToIndependentHousehold(
      advanceMonthsClean(initialize("h1-single-parent-death", safeWorld), 220, safeWorld),
      safeWorld
    );
    const player = requireDefined(adultStart.characters[adultStart.playerId], "player");
    const withChild = addChildToHousehold({
      characters: adultStart.characters,
      households: adultStart.households,
      relationships: adultStart.relationships,
      player,
      childName: "루카 테스트",
      month: adultStart.currentMonth
    });
    const parentHhBefore = requireDefined(withChild.households[player.householdId], "parent household");
    const readyState: GameState = {
      ...adultStart,
      characters: withChild.characters,
      households: {
        ...withChild.households,
        [parentHhBefore.id]: {
          ...parentHhBefore,
          cashCents: asCents(120000)
        }
      },
      relationships: withChild.relationships
    };

    const res = step(readyState, { kind: "advance", maxMonths: 1 }, playerFatalWorld);
    expect(res.kind).toBe("accepted");
    if (res.kind !== "accepted") {
      return;
    }

    const ended = res.transition.state;
    expect(ended.phase.kind).toBe("ended");
    const childAfter = ended.characters[withChild.child.id];
    expect(childAfter?.survival.kind).toBe("alive");
    expect(childAfter?.householdId).not.toBe(player.householdId);
    expect(childAfter?.carePlacement.kind).toBe("out-of-home-care");
    expect(childAfter?.guardianIds).toHaveLength(1);

    const careHh = childAfter !== undefined ? ended.households[childAfter.householdId] : undefined;
    expect(careHh).toBeDefined();
    expect(careHh?.guardianIds).toEqual(childAfter?.guardianIds);
    expect((careHh?.cashCents ?? 0) as number).toBeGreaterThanOrEqual(120000 + 25000);
    expect(ended.households[player.householdId]?.cashCents).toBe(asCents(0));

    // Must NOT emit misleading player care-placement-changed after player died
    expect(ended.lifeLog.some((ev) => ev.kind === "care-placement-changed")).toBe(false);
    expect(validateGameState(ended, playerFatalWorld)).toEqual([]);

    const saved = createSaveEnvelope(ended, "h1-single-parent-ended", "2026-11-28T00:00:00.000Z");
    const restored = restoreGameStateFromEnvelope(saved, playerFatalWorld);
    expect(restored.kind).toBe("ok");
  });

  it("retains existing co-parent custody when player dies and surviving spouse remains in household", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const playerOnlyFatalWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 1.0,
      elderAnnualMortality: 0
    });

    const adultStart = moveAdultToIndependentHousehold(
      advanceMonthsClean(initialize("h1-coparent-survives", safeWorld), 220, safeWorld),
      safeWorld
    );
    const player = requireDefined(adultStart.characters[adultStart.playerId], "player");
    const spouseId = asCharacterId("char-coparent-survives");
    const spouse = {
      ...createNpcCharacter({
        id: spouseId,
        name: "수잔 공동보호",
        birthMonth: addMonths(adultStart.currentMonth, -67 * 12),
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: adultStart.currentMonth,
        regionId: player.regionId,
        householdId: player.householdId,
        attributes: player.attributes
      }),
      employment: {
        kind: "employed" as const,
        occupationId: "occ.retail-clerk",
        employerNameKey: "org.bayside-garage",
        monthlyWageCents: asCents(180000),
        startedMonth: adultStart.currentMonth
      }
    };
    const merged = mergeIntoJointHousehold({
      characters: { ...adultStart.characters, [spouseId]: spouse },
      households: adultStart.households,
      player,
      partner: spouse,
      adultBaseCostCents:
        safeWorld.regionsById.get(player.regionId)?.adultMonthlyEssentialCostCents ?? 135000,
      month: adultStart.currentMonth
    });
    const withChild = addChildToHousehold({
      characters: merged.characters,
      households: merged.households,
      relationships: adultStart.relationships,
      player: requireDefined(merged.characters[player.id], "merged player"),
      coParent: merged.characters[spouseId],
      childName: "보존 자녀",
      month: adultStart.currentMonth
    });

    const readyState: GameState = {
      ...adultStart,
      characters: withChild.characters,
      households: withChild.households,
      relationships: withChild.relationships
    };

    const res = step(readyState, { kind: "advance", maxMonths: 1 }, playerOnlyFatalWorld);
    expect(res.kind).toBe("accepted");
    if (res.kind !== "accepted") {
      return;
    }

    const ended = res.transition.state;
    expect(ended.phase.kind).toBe("ended");
    const childAfter = ended.characters[withChild.child.id];
    expect(childAfter?.householdId).toBe(merged.jointHouseholdId);
    expect(childAfter?.carePlacement.kind).toBe("family");
    expect(ended.characters[spouseId]?.survival.kind).toBe("alive");
    expect(validateGameState(ended, playerOnlyFatalWorld)).toEqual([]);

    const saved = createSaveEnvelope(ended, "h1-coparent-saved", "2026-11-28T00:00:00.000Z");
    expect(restoreGameStateFromEnvelope(saved, playerOnlyFatalWorld).kind).toBe("ok");
  });

  it("relocates minor sibling in remote origin household when all origin guardians die in the same month after player moved away", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const elderOnlyFatalWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 1.0
    });

    const adultStart = advanceMonthsClean(initialize("h1-remote-origin-sibling", safeWorld), 220, safeWorld);
    const player = requireDefined(adultStart.characters[adultStart.playerId], "player");
    const fundedAdult: GameState = {
      ...adultStart,
      characters: {
        ...adultStart.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(1500000)
        }
      }
    };
    const otherRegion = requireDefined(
      safeWorld.pack.regions.find((r) => r.id !== player.regionId),
      "remote region"
    );
    const movedRes = step(
      fundedAdult,
      { kind: "move-region", toRegionId: otherRegion.id as typeof player.regionId },
      safeWorld
    );
    expect(movedRes.kind).toBe("accepted");
    if (movedRes.kind !== "accepted") {
      return;
    }
    let state = movedRes.transition.state;

    const originHh = state.households["hh-origin"];
    expect(originHh).toBeDefined();
    if (originHh === undefined) {
      return;
    }
    const minorSibId = asCharacterId("char-minor-sibling-origin");
    const originGuardianIds = [...originHh.guardianIds];
    expect(originGuardianIds.length).toBeGreaterThanOrEqual(1);

    const nextChars: Record<string, (typeof state.characters)[string]> = { ...state.characters };
    for (const gid of originGuardianIds) {
      const g = nextChars[gid];
      if (g !== undefined) {
        nextChars[gid] = {
          ...g,
          birthMonth: addMonths(state.currentMonth, -70 * 12)
        };
      }
    }
    nextChars[minorSibId] = {
      ...createNpcCharacter({
        id: minorSibId,
        name: "동생 테스트",
        birthMonth: addMonths(state.currentMonth, -10 * 12),
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: state.currentMonth,
        regionId: originHh.regionId,
        householdId: originHh.id,
        carePlacement: { kind: "family" },
        attributes: player.attributes,
        guardianIds: originGuardianIds
      }),
      educationStage: "elementary" as const
    };

    state = {
      ...state,
      characters: nextChars,
      households: {
        ...state.households,
        [originHh.id]: {
          ...originHh,
          memberIds: [...originHh.memberIds, minorSibId]
        }
      }
    };

    const advRes = step(state, { kind: "advance", maxMonths: 1 }, elderOnlyFatalWorld);
    expect(advRes.kind).toBe("accepted");
    if (advRes.kind !== "accepted") {
      return;
    }
    const nextState = advRes.transition.state;
    expect(nextState.phase.kind).toBe("advancing");
    for (const gid of originGuardianIds) {
      expect(nextState.characters[gid]?.survival.kind).toBe("deceased");
    }
    const updatedMinorSib = nextState.characters[minorSibId];
    expect(updatedMinorSib?.survival.kind).toBe("alive");
    expect(updatedMinorSib?.householdId).not.toBe(originHh.id);
    expect(updatedMinorSib?.carePlacement.kind).toBe("out-of-home-care");
    expect(updatedMinorSib?.regionId).toBe(originHh.regionId);
    expect(nextState.lifeLog.some((e) => e.kind === "care-placement-changed")).toBe(false);
    expect(validateGameState(nextState, elderOnlyFatalWorld)).toEqual([]);
  });

  it("relocates minor child when both player and co-parent die in the same month", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const allAdultFatalWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 1.0,
      elderAnnualMortality: 1.0
    });

    const adultStart = moveAdultToIndependentHousehold(
      advanceMonthsClean(initialize("h1-both-parents-die", safeWorld), 220, safeWorld),
      safeWorld
    );
    const player = requireDefined(adultStart.characters[adultStart.playerId], "player");
    const spouseId = asCharacterId("char-coparent-dies");
    const spouse = {
      ...createNpcCharacter({
        id: spouseId,
        name: "동시 사망 배우자",
        birthMonth: player.birthMonth,
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: adultStart.currentMonth,
        regionId: player.regionId,
        householdId: player.householdId,
        attributes: player.attributes
      }),
      cashCents: asCents(45000)
    };
    const merged = mergeIntoJointHousehold({
      characters: { ...adultStart.characters, [spouseId]: spouse },
      households: adultStart.households,
      player,
      partner: spouse,
      adultBaseCostCents:
        safeWorld.regionsById.get(player.regionId)?.adultMonthlyEssentialCostCents ?? 135000,
      month: adultStart.currentMonth
    });
    const withChild = addChildToHousehold({
      characters: merged.characters,
      households: merged.households,
      relationships: adultStart.relationships,
      player: requireDefined(merged.characters[player.id], "merged player"),
      coParent: merged.characters[spouseId],
      childName: "공동 양육 자녀",
      month: adultStart.currentMonth
    });
    const readyState: GameState = {
      ...adultStart,
      characters: withChild.characters,
      households: withChild.households,
      relationships: withChild.relationships
    };

    const res = step(readyState, { kind: "advance", maxMonths: 1 }, allAdultFatalWorld);
    expect(res.kind).toBe("accepted");
    if (res.kind !== "accepted") {
      return;
    }

    const ended = res.transition.state;
    expect(ended.phase.kind).toBe("ended");
    expect(ended.characters[player.id]?.survival.kind).toBe("deceased");
    expect(ended.characters[spouseId]?.survival.kind).toBe("deceased");
    const childAfter = ended.characters[withChild.child.id];
    expect(childAfter?.survival.kind).toBe("alive");
    expect(childAfter?.carePlacement.kind).toBe("out-of-home-care");
    const careHh = childAfter !== undefined ? ended.households[childAfter.householdId] : undefined;
    // Spouse's residual cash preserved into care household upon dissolution
    expect((careHh?.cashCents ?? 0) as number).toBeGreaterThanOrEqual(25000 + 45000);
    expect(validateGameState(ended, allAdultFatalWorld)).toEqual([]);

    const saved = createSaveEnvelope(ended, "h1-both-died", "2026-11-28T00:00:00.000Z");
    expect(restoreGameStateFromEnvelope(saved, allAdultFatalWorld).kind).toBe("ok");
  });

  it("handles child 18th-birthday boundary (cost, carePlacement, co-residence, childcare hours) and multi-month relocation", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const adultStart = moveAdultToIndependentHousehold(
      advanceMonthsClean(initialize("h1-child-18-boundary", safeWorld), 220, safeWorld),
      safeWorld
    );
    const player = requireDefined(adultStart.characters[adultStart.playerId], "player");
    const withChild = addChildToHousehold({
      characters: adultStart.characters,
      households: adultStart.households,
      relationships: adultStart.relationships,
      player,
      childName: "성년직전 자녀",
      month: adultStart.currentMonth
    });
    const almostAdultChild = {
      ...withChild.child,
      birthMonth: addMonths(adultStart.currentMonth, -215),
      educationStage: "high" as const
    };
    const hhBefore = requireDefined(withChild.households[player.householdId], "household before");
    const costBefore = hhBefore.monthlyEssentialCostCents as number;
    const region = requireDefined(safeWorld.regionsById.get(player.regionId), "player region");
    const expectedAdultShare = Math.round(region.adultMonthlyEssentialCostCents * 0.25);

    let state: GameState = {
      ...adultStart,
      characters: {
        ...withChild.characters,
        [almostAdultChild.id]: almostAdultChild
      },
      households: withChild.households,
      relationships: withChild.relationships
    };
    const playerBefore = requireDefined(state.characters[player.id], "player before");
    const hhStateBefore = requireDefined(state.households[player.householdId], "hh before");
    const budgetBefore = calculateMonthlyTimeBudget(
      playerBefore,
      hhStateBefore,
      state.characters,
      state.currentMonth
    );
    expect(budgetBefore.childcareHours).toBe(45);

    const adv = step(state, { kind: "advance", maxMonths: 1 }, safeWorld);
    expect(adv.kind).toBe("accepted");
    if (adv.kind !== "accepted") {
      return;
    }
    state = adv.transition.state;
    const turnedAdultChild = requireDefined(state.characters[almostAdultChild.id], "adult child");
    expect(deriveAgeMonths(turnedAdultChild.birthMonth, state.currentMonth)).toBe(216);
    expect(turnedAdultChild.carePlacement.kind).toBe("independent-adult");
    // Child continues co-residing validly in parent household
    expect(turnedAdultChild.householdId).toBe(player.householdId);
    const hhAfter = requireDefined(state.households[player.householdId], "household after");
    expect(hhAfter.monthlyEssentialCostCents).toBe(
      asCents(costBefore - 35000 + expectedAdultShare)
    );
    const playerAfter = requireDefined(state.characters[player.id], "player after");
    const budgetAfter = calculateMonthlyTimeBudget(
      playerAfter,
      hhAfter,
      state.characters,
      state.currentMonth
    );
    expect(budgetAfter.childcareHours).toBe(0);
    expect(validateGameState(state, safeWorld)).toEqual([]);

    // Multi-month advance after child turns 18 remains valid and deterministic
    const stateA = advanceMonthsClean(state, 6, safeWorld);
    const stateB = advanceMonthsClean(state, 6, safeWorld);
    expect(stateA).toEqual(stateB);
    expect(validateGameState(stateA, safeWorld)).toEqual([]);
  });

  it("preserves LIFE-04 on exact 18th-birthday fatal month and enforces END-01 & determinism", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const fatalAt18World = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 1.0,
      elderAnnualMortality: 1.0
    });

    const at17y11m = advanceMonthsClean(initialize("h1-life04-boundary", safeWorld), 215, safeWorld);
    expect(at17y11m.phase.kind).toBe("advancing");
    expect(at17y11m.adulthoodSummaryEmitted).toBe(false);

    const resA = step(at17y11m, { kind: "advance", maxMonths: 1 }, fatalAt18World);
    const resB = step(at17y11m, { kind: "advance", maxMonths: 1 }, fatalAt18World);
    expect(resA).toEqual(resB);
    expect(resA.kind).toBe("accepted");
    if (resA.kind !== "accepted") {
      return;
    }

    const ended = resA.transition.state;
    expect(ended.phase.kind).toBe("ended");
    expect(ended.adulthoodSummaryEmitted).toBe(false);
    expect(ended.lifeLog.some((ev) => ev.kind === "adulthood-reached")).toBe(false);
    expect(ended.lifeLog.some((ev) => ev.kind === "encounter-presented")).toBe(false);
    if (ended.phase.kind === "ended") {
      expect(ended.phase.summary.reachedAdulthood).toBe(false);
    }

    // END-01: further advance rejected with zero state/RNG mutation
    const snapshot = structuredClone(ended);
    const afterEnd = step(ended, { kind: "advance", maxMonths: 1 }, fatalAt18World);
    expect(afterEnd).toEqual({ kind: "rejected", reason: "ended" });
    expect(ended).toEqual(snapshot);
    expect(validateGameState(ended, fatalAt18World)).toEqual([]);
  });

  it("detects minor-without-living-guardian, duplicate/underage guardian refs, and summary mismatches in invariants & restore", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const adultStart = moveAdultToIndependentHousehold(
      advanceMonthsClean(initialize("h1-inv-checks", safeWorld), 220, safeWorld),
      safeWorld
    );
    const player = requireDefined(adultStart.characters[adultStart.playerId], "player");
    const playerHh = requireDefined(adultStart.households[player.householdId], "player household");
    const adultCoResidentId = asCharacterId("char-unrelated-adult");
    const unrelatedAdult = createNpcCharacter({
      id: adultCoResidentId,
      name: "동거 성인",
      birthMonth: player.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: adultStart.currentMonth,
      regionId: player.regionId,
      householdId: player.householdId,
      attributes: player.attributes
    });
    const withChild = addChildToHousehold({
      characters: { ...adultStart.characters, [adultCoResidentId]: unrelatedAdult },
      households: {
        ...adultStart.households,
        [player.householdId]: {
          ...playerHh,
          memberIds: [...playerHh.memberIds, adultCoResidentId]
        }
      },
      relationships: adultStart.relationships,
      player,
      childName: "고립 위험 자녀",
      month: adultStart.currentMonth
    });
    const hhWithChild = requireDefined(withChild.households[player.householdId], "hh with child");

    // Even when an unrelated adult lives in the household, a minor whose guardians are all dead violates custody
    const brokenMinorState: GameState = {
      ...adultStart,
      characters: {
        ...withChild.characters,
        [withChild.child.id]: {
          ...withChild.child,
          guardianIds: [player.id, player.id]
        },
        [player.id]: {
          ...player,
          resolution: "archived",
          survival: {
            kind: "deceased",
            deathMonth: adultStart.currentMonth,
            causeKey: "death.cause.accident"
          }
        }
      },
      households: {
        ...withChild.households,
        [player.householdId]: {
          ...hhWithChild,
          guardianIds: [withChild.child.id]
        }
      }
    };
    const codes = validateGameState(brokenMinorState, safeWorld).map((v) => v.code);
    expect(codes).toContain("duplicate-guardian-ref");
    expect(codes).toContain("minor-without-living-guardian");
    expect(codes).toContain("underage-household-guardian");

    // Summary tampering on ended state must fail validateGameState and restoreGameStateFromEnvelope
    const fatalWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 1.0,
      elderAnnualMortality: 1.0
    });
    const endedRes = step(adultStart, { kind: "advance", maxMonths: 1 }, fatalWorld);
    expect(endedRes.kind).toBe("accepted");
    if (endedRes.kind !== "accepted" || endedRes.transition.state.phase.kind !== "ended") {
      return;
    }
    const tamperedEnded: GameState = {
      ...endedRes.transition.state,
      phase: {
        kind: "ended",
        summary: {
          ...endedRes.transition.state.phase.summary,
          finalCashCents: asCents((endedRes.transition.state.phase.summary.finalCashCents as number) + 100)
        }
      }
    };
    expect(validateGameState(tamperedEnded, fatalWorld).map((v) => v.code)).toContain(
      "summary-cash-mismatch"
    );
    const tamperedEnvelope = createSaveEnvelope(
      tamperedEnded,
      "tampered-ended",
      "2026-11-28T00:00:00.000Z"
    );
    expect(restoreGameStateFromEnvelope(tamperedEnvelope, fatalWorld)).toEqual({
      kind: "error",
      reason: "invalid-format"
    });
  });
});
