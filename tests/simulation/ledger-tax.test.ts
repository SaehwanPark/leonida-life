import { describe, expect, it } from "vitest";
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import { validateWorldAndCatalog, type LoadedWorld } from "../../src/content/worldLoader.js";
import { asCents, asCharacterId, asHouseholdId } from "../../src/domain/types.js";
import {
  calculateCoResidentSupportTransfers,
  calculateMonthlyIncomeTaxCents,
  calculateSingleAdultBaselineCostCents
} from "../../src/simulation/economy.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import { stepNpcSingleMonth } from "../../src/simulation/population.js";
import { createRngStreams } from "../../src/simulation/prng.js";
import {
  addChildToHousehold,
  createNpcCharacter,
  ensureNpcIndependentHousehold,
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

function buildSafeWorld(): LoadedWorld {
  const customPack = {
    ...worldPackJson,
    regions: worldPackJson.regions.map((region) => ({
      ...region,
      annualMortalityByAgeBand: region.annualMortalityByAgeBand.map((band) => ({
        ...band,
        annualProbability: 0
      }))
    }))
  };
  const validated = validateWorldAndCatalog(customPack, koCatalogJson);
  return {
    ...validated,
    pack: {
      ...validated.pack,
      sharedShocks: [],
      encounters: [],
      regions: validated.pack.regions.map((r) => ({ ...r }))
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

describe("Household ledger, NPC income tax, and resource conservation (#53)", () => {
  it("applies identical income tax and baseline living cost rules to independent NPCs and single adults", () => {
    const safeWorld = buildSafeWorld();
    const adultStart = advanceMonthsClean(initialize("h2-tax-parity", safeWorld), 220, safeWorld);
    const pBase = requireDefined(adultStart.characters[adultStart.playerId], "player");
    const funded = {
      ...adultStart,
      policy: { ...adultStart.policy, savingsFocus: "balanced" as const, careerFocus: "steady" as const },
      characters: {
        ...adultStart.characters,
        [pBase.id]: {
          ...pBase,
          cashCents: asCents(500000),
          savingsAssetsCents: asCents(0),
          arrearsCents: asCents(0),
          debts: [],
          training: null,
          business: null,
          benefits: {
            foodAssistanceActive: false,
            healthSubsidyActive: false,
            independentLivingSupportActive: false
          }
        }
      }
    };
    const upg = step(funded, { kind: "perform-action", action: "upgrade-housing" }, safeWorld);
    expect(upg.kind).toBe("accepted");
    if (upg.kind !== "accepted") {
      return;
    }
    const pAdult = requireDefined(upg.transition.state.characters[pBase.id], "upgraded player");
    const empStatus = {
      kind: "employed" as const,
      occupationId: "occ.retail-clerk",
      employerNameKey: "org.bayside-garage",
      monthlyWageCents: asCents(300000),
      startedMonth: upg.transition.state.currentMonth
    };
    const playerState: GameState = {
      ...upg.transition.state,
      characters: {
        ...upg.transition.state.characters,
        [pAdult.id]: {
          ...pAdult,
          cashCents: asCents(100000),
          employment: empStatus
        }
      }
    };

    const npcId = asCharacterId("char-parity-npc");
    const npc = {
      ...createNpcCharacter({
        id: npcId,
        name: "동일조건 엔피씨",
        birthMonth: pAdult.birthMonth,
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: playerState.currentMonth,
        regionId: pAdult.regionId,
        householdId: asHouseholdId("hh-npc-parity"),
        housingTier: pAdult.housingTier,
        attributes: pAdult.attributes
      }),
      cashCents: asCents(100000),
      employment: empStatus
    };

    const playerStep = step(playerState, { kind: "advance", maxMonths: 1 }, safeWorld);
    expect(playerStep.kind).toBe("accepted");
    if (playerStep.kind !== "accepted") {
      return;
    }
    const playerAfter = requireDefined(playerStep.transition.state.characters[pAdult.id], "player after");

    const npcStep = stepNpcSingleMonth(
      npc,
      playerStep.transition.state.currentMonth,
      safeWorld,
      createRngStreams("h2-tax-parity").npc,
      playerState.organizations,
      0,
      true,
      1.0,
      false,
      "h2-tax-parity"
    );

    expect(npcStep.character.cashCents).toBe(playerAfter.cashCents);
    expect(npcStep.character.arrearsCents).toBe(playerAfter.arrearsCents);
  });

  it("computes co-resident support transfers from post-tax net income", () => {
    const safeWorld = buildSafeWorld();
    const state = advanceMonthsClean(initialize("h2-coresident-tax", safeWorld), 220, safeWorld);
    const player = requireDefined(state.characters[state.playerId], "player");
    const partnerId = asCharacterId("char-tax-partner");
    const partner = {
      ...createNpcCharacter({
        id: partnerId,
        name: "순소득 배우자",
        birthMonth: player.birthMonth,
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: state.currentMonth,
        regionId: player.regionId,
        householdId: player.householdId,
        attributes: player.attributes
      }),
      employment: {
        kind: "employed" as const,
        occupationId: "occ.retail-clerk",
        employerNameKey: "org.bayside-garage",
        monthlyWageCents: asCents(200000),
        startedMonth: state.currentMonth
      }
    };
    const sharedHh = {
      ...requireDefined(state.households[player.householdId], "hh"),
      memberIds: [player.id, partnerId],
      guardianIds: []
    };
    const transfers = calculateCoResidentSupportTransfers(
      player,
      sharedHh,
      { ...state.characters, [partnerId]: partner },
      140000,
      state.currentMonth
    );
    const expectedTax = calculateMonthlyIncomeTaxCents(asCents(200000), asCents(0)) as number;
    const expectedNet = 200000 - expectedTax;
    expect(transfers).toEqual([
      {
        characterId: partnerId,
        incomeCents: asCents(expectedNet),
        supportCents: asCents(Math.round(expectedNet * 0.3))
      }
    ]);
  });

  it("keeps single source of truth for independent NPC cash and preserves balances across merge, legacy mirror fixture, and nurture", () => {
    const safeWorld = buildSafeWorld();
    const state = advanceMonthsClean(initialize("h2-merge-conservation", safeWorld), 220, safeWorld);
    const player = requireDefined(state.characters[state.playerId], "player");
    const region = requireDefined(safeWorld.regionsById.get(player.regionId), "region");

    // 1. Origin household with cash and no other living members preserves residual cash on mergeIntoJointHousehold
    const originHh = requireDefined(state.households[player.householdId], "origin hh");
    const onlyPlayerChars = Object.fromEntries(
      Object.entries(state.characters).filter(([id]) => !originHh.memberIds.includes(id as typeof player.id) || id === player.id)
    );
    const soloOriginHh = {
      ...originHh,
      memberIds: [player.id],
      guardianIds: [],
      cashCents: asCents(42000),
      arrearsCents: asCents(5000)
    };
    const partnerId = asCharacterId("char-legacy-mirrored-partner");
    const partnerHhRes = ensureNpcIndependentHousehold(
      { ...state.households, [soloOriginHh.id]: soloOriginHh },
      partnerId,
      player.regionId,
      asCents(region.adultMonthlyEssentialCostCents)
    );
    // Simulate legacy mirrored 1-person npc household fixture where npcHh mirrored partner.cashCents
    const partnerHhMirrored = {
      ...requireDefined(partnerHhRes.households[partnerHhRes.householdId], "partner hh"),
      cashCents: asCents(85000),
      arrearsCents: asCents(3000)
    };
    const partner = {
      ...createNpcCharacter({
        id: partnerId,
        name: "복제유산 배우자",
        birthMonth: player.birthMonth,
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: state.currentMonth,
        regionId: player.regionId,
        householdId: partnerHhRes.householdId,
        attributes: player.attributes
      }),
      cashCents: asCents(85000),
      arrearsCents: asCents(3000)
    };
    const merged = mergeIntoJointHousehold({
      characters: { ...onlyPlayerChars, [partnerId]: partner },
      households: {
        ...partnerHhRes.households,
        [partnerHhRes.householdId]: partnerHhMirrored
      },
      player,
      partner,
      adultBaseCostCents: region.adultMonthlyEssentialCostCents,
      month: state.currentMonth
    });

    const mergedPlayer = requireDefined(merged.characters[player.id], "merged player");
    const mergedPartner = requireDefined(merged.characters[partnerId], "merged partner");
    // Dissolved origin household cash/arrears conserved onto player
    expect(mergedPlayer.cashCents).toBe(asCents((player.cashCents as number) + 42000));
    expect(mergedPlayer.arrearsCents).toBe(asCents((player.arrearsCents as number) + 5000));
    // Legacy mirrored 1-person npc household NOT double-counted onto partner
    expect(mergedPartner.cashCents).toBe(asCents(85000));
    expect(mergedPartner.arrearsCents).toBe(asCents(3000));
    expect(merged.households[partnerHhRes.householdId]).toBeUndefined();

    // 2. Merging a partner into a household that ALREADY has a child preserves child essential cost (+35000)
    const withChild = addChildToHousehold({
      characters: state.characters,
      households: state.households,
      relationships: state.relationships,
      player,
      childName: "합가전 자녀",
      month: state.currentMonth
    });
    const cleanIndHhId = asHouseholdId("hh-ind-prechild");
    const baseline = calculateSingleAdultBaselineCostCents(
      player.housingTier,
      region.adultMonthlyEssentialCostCents
    ) as number;
    const preChildHh = {
      ...requireDefined(withChild.households[player.householdId], "hh"),
      id: cleanIndHhId,
      guardianIds: [],
      memberIds: [player.id, withChild.child.id],
      monthlyEssentialCostCents: asCents(baseline + 35000)
    };
    const mergedWithChild = mergeIntoJointHousehold({
      characters: {
        ...withChild.characters,
        [player.id]: { ...player, householdId: cleanIndHhId },
        [withChild.child.id]: { ...withChild.child, householdId: cleanIndHhId },
        [partnerId]: partner
      },
      households: {
        ...partnerHhRes.households,
        [cleanIndHhId]: preChildHh
      },
      player: { ...player, householdId: cleanIndHhId },
      partner,
      adultBaseCostCents: region.adultMonthlyEssentialCostCents,
      month: state.currentMonth
    });
    expect(mergedWithChild.households[cleanIndHhId]?.monthlyEssentialCostCents).toBe(
      asCents(baseline + Math.round(region.adultMonthlyEssentialCostCents * 0.25) + 35000)
    );
  });

  it("updates origin household income when an employed adult sibling leaves and keeps single-member npcHh cash at 0", () => {
    const safeWorld = buildSafeWorld();
    const adultStart = advanceMonthsClean(initialize("h2-sibling-leave", safeWorld), 220, safeWorld);
    const player = requireDefined(adultStart.characters[adultStart.playerId], "player");
    const originHh = requireDefined(adultStart.households["hh-origin"], "origin hh");
    const sibId = asCharacterId("char-sib-leave-test");
    const sibling = {
      ...createNpcCharacter({
        id: sibId,
        name: "독립 형제",
        birthMonth: player.birthMonth,
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: adultStart.currentMonth,
        regionId: originHh.regionId,
        householdId: originHh.id,
        attributes: player.attributes
      }),
      employment: {
        kind: "employed" as const,
        occupationId: "occ.retail-clerk",
        employerNameKey: "org.bayside-garage",
        monthlyWageCents: asCents(160000),
        startedMonth: adultStart.currentMonth
      }
    };
    const rels = upsertRelationship(adultStart.relationships, {
      fromId: player.id,
      toId: sibId,
      kind: "sibling",
      closenessDelta: 0.2,
      trustDelta: 0.2,
      month: adultStart.currentMonth
    });
    const baseOriginIncome = originHh.monthlyIncomeCents as number;
    const state: GameState = {
      ...adultStart,
      characters: { ...adultStart.characters, [sibId]: sibling },
      households: {
        ...adultStart.households,
        [originHh.id]: {
          ...originHh,
          memberIds: [...originHh.memberIds, sibId],
          monthlyIncomeCents: asCents(baseOriginIncome + 160000)
        }
      },
      relationships: rels
    };

    const adv = step(state, { kind: "advance", maxMonths: 1 }, safeWorld);
    expect(adv.kind).toBe("accepted");
    if (adv.kind !== "accepted") {
      return;
    }
    const nextState = adv.transition.state;
    const sibAfter = requireDefined(nextState.characters[sibId], "sibling after");
    expect(sibAfter.householdId).not.toBe(originHh.id);
    // Origin household no longer counts the departed sibling's wage
    expect(nextState.households[originHh.id]?.monthlyIncomeCents).toBe(asCents(baseOriginIncome));
    // Independent NPC household does not mirror personal cash/arrears
    const sibHh = requireDefined(nextState.households[sibAfter.householdId], "sibling hh");
    expect(sibHh.cashCents).toBe(asCents(0));
    expect(sibHh.arrearsCents).toBe(asCents(0));
    expect(validateGameState(nextState, safeWorld)).toEqual([]);
  });
});
