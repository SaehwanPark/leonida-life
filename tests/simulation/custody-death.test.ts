import { describe, expect, it } from "vitest";
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import { validateWorldAndCatalog, type LoadedWorld } from "../../src/content/worldLoader.js";
import { createSaveEnvelope, restoreGameStateFromEnvelope } from "../../src/persistence/saveEnvelope.js";
import { asCents, asCharacterId, asHouseholdId, deriveAgeMonths } from "../../src/domain/types.js";
import { calculateCoResidentSupportTransfers } from "../../src/simulation/economy.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import {
  addChildToHousehold,
  createNpcCharacter,
  mergeIntoJointHousehold,
  terminateCharacterEmployment,
  upsertRelationship
} from "../../src/simulation/transitions.js";

const baseWorld = validateWorldAndCatalog(worldPackJson, koCatalogJson);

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

describe("Final-month death settlement, cross-household custody, and adult-child transition (#52)", () => {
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
    const player = adultStart.characters[adultStart.playerId];
    if (player === undefined) {
      throw new Error("missing player");
    }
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
    const spouse = {
      ...createNpcCharacter({
        id: spouseId,
        name: "마리아 테스트",
        birthMonth: player.birthMonth,
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: adultStart.currentMonth,
        regionId: player.regionId,
        householdId: player.householdId,
        attributes: player.attributes
      }),
      birthMonth: player.birthMonth - 12 * 50, // age ~68 so adultAnnualMortality doesn't kill spouse
      cashCents: asCents(10000),
      employment: {
        kind: "employed" as const,
        occupationId: "occ.retail-clerk",
        employerNameKey: "org.bayside-garage",
        monthlyWageCents: asCents(200000),
        startedMonth: adultStart.currentMonth
      }
    };
    // Make spouse age 68 (elder band) so only player is in adultFatal band
    const elderSpouse = {
      ...spouse,
      birthMonth: adultStart.currentMonth - 68 * 12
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

    // World should be settled at currentMonth, NOT left half-advanced at previous month
    expect(endedSpouse?.lastUpdatedMonth).toBe(endedState.currentMonth);

    // Verify co-resident cash conservation in final month
    const expectedTransfers = calculateCoResidentSupportTransfers(
      cleanPlayer,
      merged.households[merged.jointHouseholdId]!,
      merged.characters,
      // compute with any base cost >= 150000; let's check support > 0 and net income - support
      200000,
      endedState.currentMonth
    );
    expect(expectedTransfers.length).toBe(1);
    const spouseBeforeCash = elderSpouse.cashCents as number;
    expect(endedSpouse?.cashCents as number).toBeGreaterThan(spouseBeforeCash);
    // Spouse earned 200000 (or capacity-scaled), transferred supportCents to player's living cost,
    // so spouse ending cash must be strictly less than spouseBeforeCash + 200000
    expect(endedSpouse?.cashCents as number).toBeLessThan(spouseBeforeCash + 200000);

    // Final household & summary consistency
    if (endedState.phase.kind === "ended" && endedPlayer !== undefined) {
      const endedHh = endedState.households[endedPlayer.householdId];
      expect(endedState.phase.summary.finalCashCents).toBe(endedPlayer.cashCents);
      expect(endedState.phase.summary.finalHouseholdCashCents).toBe(endedHh?.cashCents);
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

    const adultStart = advanceMonthsClean(initialize("h1-single-parent-death", safeWorld), 220, safeWorld);
    const player = adultStart.characters[adultStart.playerId]!;
    const withChild = addChildToHousehold({
      characters: adultStart.characters,
      households: adultStart.households,
      relationships: adultStart.relationships,
      player,
      childName: "루카 테스트",
      month: adultStart.currentMonth
    });
    const parentHhBefore = withChild.households[player.householdId]!;
    const fundedHh = {
      ...parentHhBefore,
      cashCents: asCents(120000)
    };
    const readyState: GameState = {
      ...adultStart,
      characters: withChild.characters,
      households: {
        ...withChild.households,
        [fundedHh.id]: fundedHh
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
    expect(childAfter?.guardianIds.length).toBe(1);

    const careHh = childAfter !== undefined ? ended.households[childAfter.householdId] : undefined;
    expect(careHh).toBeDefined();
    expect(careHh?.guardianIds).toEqual(childAfter?.guardianIds);
    // Dissolved parent household cash transferred to care household
    expect((careHh?.cashCents ?? 0) as number).toBeGreaterThanOrEqual(120000 + 25000);
    expect(ended.households[player.householdId]?.cashCents).toBe(asCents(0));

    // Must NOT emit misleading player carePlacement-changed log after player died
    expect(ended.lifeLog.some((ev) => ev.kind === "care-placement-changed")).toBe(false);
    expect(validateGameState(ended, playerFatalWorld)).toEqual([]);

    const saved = createSaveEnvelope(ended, "h1-single-parent-ended", "2026-11-28T00:00:00.000Z");
    const restored = restoreGameStateFromEnvelope(saved, playerFatalWorld);
    expect(restored.kind).toBe("ok");
  });

  it("relocates minor sibling in remote origin household when last origin guardian dies after player moved away", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const adultFatalWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0.999999,
      elderAnnualMortality: 0.999999
    });

    const adultStart = advanceMonthsClean(initialize("h1-remote-origin-sibling", safeWorld), 220, safeWorld);
    const player = adultStart.characters[adultStart.playerId]!;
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
    const otherRegion = safeWorld.pack.regions.find((r) => r.id !== player.regionId)!;
    const movedRes = step(fundedAdult, { kind: "move-region", toRegionId: otherRegion.id as typeof player.regionId }, safeWorld);
    expect(movedRes.kind).toBe("accepted");
    if (movedRes.kind !== "accepted") {
      return;
    }
    let state = movedRes.transition.state;

    // Ensure hh-origin has a living minor sibling and one remaining guardian
    const originHh = state.households["hh-origin"];
    expect(originHh).toBeDefined();
    if (originHh === undefined) {
      return;
    }
    const minorSibId = asCharacterId("char-minor-sibling-origin");
    const originGuardianId = originHh.guardianIds[0]!;
    const minorSibling = {
      ...createNpcCharacter({
        id: minorSibId,
        name: "동생 테스트",
        birthMonth: state.currentMonth - 10 * 12,
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: state.currentMonth,
        regionId: originHh.regionId,
        householdId: originHh.id,
        carePlacement: { kind: "family" },
        attributes: player.attributes,
        guardianIds: [originGuardianId]
      }),
      educationStage: "elementary" as const
    };
    // Make player immortal (in elder-free custom state? Instead, keep player in a separate state or age player? Wait: player is adult; let's set adultAnnualMortality 0.999999 -> player might die too unless we test guardian death when player survives!)
    // Use elder mortality for origin guardian by making origin guardian age 70!
    const elderOnlyFatalWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 1.0
    });
    const agedGuardian = {
      ...state.characters[originGuardianId]!,
      birthMonth: state.currentMonth - 70 * 12
    };
    state = {
      ...state,
      characters: {
        ...state.characters,
        [originGuardianId]: agedGuardian,
        [minorSibId]: minorSibling
      },
      households: {
        ...state.households,
        [originHh.id]: {
          ...originHh,
          memberIds: [originGuardianId, minorSibId],
          guardianIds: [originGuardianId]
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
    expect(nextState.characters[originGuardianId]?.survival.kind).toBe("deceased");
    const updatedMinorSib = nextState.characters[minorSibId];
    expect(updatedMinorSib?.survival.kind).toBe("alive");
    expect(updatedMinorSib?.householdId).not.toBe(originHh.id);
    expect(updatedMinorSib?.carePlacement.kind).toBe("out-of-home-care");
    expect(updatedMinorSib?.regionId).toBe(originHh.regionId);
    expect(nextState.lifeLog.some((e) => e.kind === "care-placement-changed")).toBe(false);
    expect(validateGameState(nextState, elderOnlyFatalWorld)).toEqual([]);
  });

  it("handles child 18th-birthday boundary (cost, carePlacement, co-residence) and multi-month relocation", () => {
    const safeWorld = buildCustomWorld({
      childAnnualMortality: 0,
      adultAnnualMortality: 0,
      elderAnnualMortality: 0
    });
    const adultStart = advanceMonthsClean(initialize("h1-child-18-boundary", safeWorld), 220, safeWorld);
    const player = adultStart.characters[adultStart.playerId]!;
    const withChild = addChildToHousehold({
      characters: adultStart.characters,
      households: adultStart.households,
      relationships: adultStart.relationships,
      player,
      childName: "성년직전 자녀",
      month: adultStart.currentMonth
    });
    // Set child to 17y11m (215 months old)
    const almostAdultChild = {
      ...withChild.child,
      birthMonth: adultStart.currentMonth - 215,
      educationStage: "high" as const
    };
    const hhBefore = withChild.households[player.householdId]!;
    const costBefore = hhBefore.monthlyEssentialCostCents as number;
    const region = safeWorld.regionsById.get(player.regionId)!;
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

    const adv = step(state, { kind: "advance", maxMonths: 1 }, safeWorld);
    expect(adv.kind).toBe("accepted");
    if (adv.kind !== "accepted") {
      return;
    }
    state = adv.transition.state;
    const turnedAdultChild = state.characters[almostAdultChild.id]!;
    expect(deriveAgeMonths(turnedAdultChild.birthMonth, state.currentMonth)).toBe(216);
    expect(turnedAdultChild.carePlacement.kind).toBe("independent-adult");
    // Child continues co-residing validly in parent household
    expect(turnedAdultChild.householdId).toBe(player.householdId);
    const hhAfter = state.households[player.householdId]!;
    expect(hhAfter.monthlyEssentialCostCents).toBe(
      asCents(costBefore - 35000 + expectedAdultShare)
    );
    expect(validateGameState(state, safeWorld)).toEqual([]);
  });
});
