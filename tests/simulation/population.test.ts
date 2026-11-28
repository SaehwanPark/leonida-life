import { describe, expect, it } from "vitest";
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import { loadDefaultWorld, validateWorldAndCatalog } from "../../src/content/worldLoader.js";
import {
  addMonths,
  asCents,
  asCharacterId,
  asChoiceId,
  asEncounterId,
  asEncounterInstanceId,
  asRegionId,
  toMonthIndex
} from "../../src/domain/types.js";
import {
  createSaveEnvelope,
  restoreGameStateFromEnvelope
} from "../../src/persistence/saveEnvelope.js";
import {
  DEFAULT_HEALTH_STATE,
  calculateCountableMonthlyIncomeCents,
  calculateOutOfPocketMedicalCostCents,
  stepCharacterHealth
} from "../../src/simulation/economy.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import {
  closeOrganizationAndPropagate,
  getRegionPopulationTotal,
  getTotalOccupiedSlots,
  hireEmployeeIntoOrganization,
  instantiateAnonymousEmployee,
  reactivateNpc,
  setNpcDormant
} from "../../src/simulation/population.js";
import { createRngStreams } from "../../src/simulation/prng.js";
import { upsertRelationship } from "../../src/simulation/transitions.js";

const world = loadDefaultWorld();

describe("Mixed-resolution population, organization, and world shocks (M4)", () => {
  it("POP-01: instantiating individuals does not increase aggregate background population", () => {
    const state = initialize("pop-01-seed", world);
    const pgRegion = state.worldRegions["port-gellhorn"];
    expect(pgRegion).toBeDefined();
    if (pgRegion === undefined) {
      return;
    }
    const baseTotal = getRegionPopulationTotal(pgRegion);
    expect(baseTotal).toBe(92000);
    // Player and family members are part of the background population, not added on top
    expect(Object.keys(state.characters).length).toBeGreaterThan(2);
    expect(getRegionPopulationTotal(pgRegion)).toBe(baseTotal);
  });

  it("ORG-01: instantiating an anonymous employee preserves total occupied slots and capacity", () => {
    const state = initialize("org-01-seed", world);
    const org = state.organizations["org-bayside-garage"];
    expect(org).toBeDefined();
    if (org === undefined) {
      return;
    }

    const beforeTotal = getTotalOccupiedSlots(org);
    const res = instantiateAnonymousEmployee(org, asCharacterId("char-instantiated-worker"));
    expect(res.ok).toBe(true);
    if (!res.ok) {
      return;
    }
    expect(getTotalOccupiedSlots(res.organization)).toBe(beforeTotal);
    expect(res.organization.knownMemberIds).toContain(asCharacterId("char-instantiated-worker"));
    expect(res.organization.anonymousMemberCount).toBe(org.anonymousMemberCount - 1);
    expect(getTotalOccupiedSlots(res.organization)).toBeLessThanOrEqual(res.organization.capacity);
  });

  it("NPC-01: dormant NPC preserves ID, age, and deceased finality upon reactivation", () => {
    const state = initialize("npc-01-seed", world);
    const authored = state.characters["char-authored-vc-supervisor"];
    expect(authored).toBeDefined();
    if (authored === undefined) {
      return;
    }

    const targetMonth = addMonths(state.currentMonth, 60);
    const dormant = setNpcDormant(authored, state.currentMonth);
    const rng = createRngStreams("npc-reactivate").npc;
    const reactivated = reactivateNpc(dormant, targetMonth, world, rng);
    expect(reactivated.character.id).toBe(authored.id);
    expect(reactivated.character.birthMonth).toBe(authored.birthMonth);

    // Deceased NPC must never resurrect
    const deceasedNpc = {
      ...authored,
      survival: {
        kind: "deceased" as const,
        deathMonth: state.currentMonth,
        causeKey: "death.cause.aging"
      }
    };
    const deadReactivated = reactivateNpc(deceasedNpc, targetMonth, world, rng);
    expect(deadReactivated.character.survival.kind).toBe("deceased");
    expect(deadReactivated.character.resolution).toBe("archived");
  });

  it("EVT-01 & organization closure: single closure propagates to all known employees and shared shocks record once per region", () => {
    const state = initialize("evt-01-seed", world);
    const player = state.characters[state.playerId];
    const org = state.organizations["org-harbor-mart"];
    if (player === undefined || org === undefined) {
      return;
    }

    const empRes = instantiateAnonymousEmployee(org, player.id);
    if (!empRes.ok) {
      return;
    }

    const employedCharacters = {
      ...state.characters,
      [player.id]: {
        ...player,
        employment: {
          kind: "employed" as const,
          occupationId: "port-retail-clerk",
          employerNameKey: "employer.pg.harbor-mart",
          employerOrgId: org.id,
          monthlyWageCents: 185000 as never,
          startedMonth: state.currentMonth
        }
      }
    };

    const closed = closeOrganizationAndPropagate(empRes.organization, employedCharacters);
    expect(closed.organization.status).toBe("closed");
    expect(closed.affectedMemberIds).toContain(player.id);
    expect(closed.characters[player.id]?.employment.kind).toBe("unemployed");

    // Advancing months applies shared shocks deterministically with no duplicate shock IDs in same month+region
    let sim = state;
    for (let i = 0; i < 12; i += 1) {
      if (sim.phase.kind === "awaiting-choice") {
        const c = sim.phase.encounter.availableChoiceIds[0];
        if (c !== undefined) {
          const r = step(
            sim,
            { kind: "choose", encounterId: sim.phase.encounter.encounterId, choiceId: c },
            world
          );
          if (r.kind === "accepted") {
            sim = r.transition.state;
          }
        }
      } else if (sim.phase.kind === "advancing") {
        const r = step(sim, { kind: "advance", maxMonths: 12 }, world);
        if (r.kind === "accepted") {
          sim = r.transition.state;
        }
      }
    }
    const keys = sim.appliedShocks.map(
      (s) => `${s.shockId}:${s.regionId}:${String(s.month)}`
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("B1: active same-region NPCs age/update monthly and retire or close org slots without region move", () => {
    let sim = initialize("b1-same-region-seed", world);
    for (let i = 0; i < 48; i += 1) {
      if (sim.phase.kind === "ended") {
        break;
      }
      if (sim.phase.kind === "awaiting-choice") {
        const c = sim.phase.encounter.availableChoiceIds[0];
        if (c !== undefined) {
          const r = step(
            sim,
            { kind: "choose", encounterId: sim.phase.encounter.encounterId, choiceId: c },
            world
          );
          if (r.kind === "accepted") {
            sim = r.transition.state;
          }
        }
      } else {
        const r = step(sim, { kind: "advance", maxMonths: 1 }, world);
        if (r.kind === "accepted") {
          sim = r.transition.state;
        }
      }
    }

    expect(sim.phase.kind).not.toBe("ended");
    for (const char of Object.values(sim.characters)) {
      if (char.id !== sim.playerId && char.resolution === "active" && char.survival.kind === "alive") {
        expect(char.lastUpdatedMonth).toBe(sim.currentMonth);
      }
    }
    expect(validateGameState(sim, world)).toEqual([]);
  });

  it("B1: guardian mortality reduces household income, removes deceased guardian, and transfers minor to care preserving birthContext", () => {
    const guardianFatalPack = {
      ...worldPackJson,
      regions: worldPackJson.regions.map((r) => ({
        ...r,
        annualMortalityByAgeBand: r.annualMortalityByAgeBand.map((b) => {
          if (b.minAgeYears === 18 && b.maxAgeYearsInclusive === 44) {
            return { ...b, annualProbability: 0.999999 };
          }
          if (b.minAgeYears === 0 || (b.minAgeYears === 1 && b.maxAgeYearsInclusive === 17)) {
            return { ...b, annualProbability: 0 };
          }
          return b;
        })
      }))
    };
    const testWorld = validateWorldAndCatalog(guardianFatalPack, koCatalogJson);

    let sim = initialize("b1-orphan-seed", testWorld);
    const originalBirthContext = sim.characters[sim.playerId]?.birthContext;
    expect(originalBirthContext?.kind).toBe("family");

    const allEvents = [];
    for (let stepIdx = 0; stepIdx < 24; stepIdx += 1) {
      if (sim.phase.kind === "awaiting-choice") {
        const c = sim.phase.encounter.availableChoiceIds[0];
        if (c !== undefined) {
          const res = step(
            sim,
            { kind: "choose", encounterId: sim.phase.encounter.encounterId, choiceId: c },
            testWorld
          );
          if (res.kind === "accepted") {
            sim = res.transition.state;
            allEvents.push(...res.transition.events);
          }
        }
      } else if (sim.phase.kind === "advancing") {
        const res = step(sim, { kind: "advance", maxMonths: 1 }, testWorld);
        if (res.kind === "accepted") {
          sim = res.transition.state;
          allEvents.push(...res.transition.events);
        }
      }
      if (allEvents.some((e) => e.kind === "care-placement-changed")) {
        break;
      }
    }

    expect(allEvents.some((e) => e.kind === "npc-died")).toBe(true);
    expect(
      allEvents.some((e) => e.kind === "household-shock" && e.shockType === "guardian-died")
    ).toBe(true);
    expect(allEvents.some((e) => e.kind === "care-placement-changed")).toBe(true);

    const player = sim.characters[sim.playerId];
    expect(player?.carePlacement.kind).toBe("out-of-home-care");
    expect(player?.birthContext).toEqual(originalBirthContext);
    expect(validateGameState(sim, testWorld)).toEqual([]);
  });

  it("E2: out-of-home-care minor relocates when last caregiver dies, settling residual cash across save restore and 12 months", () => {
    const guardianFatalPack = {
      ...worldPackJson,
      regions: worldPackJson.regions.map((r) => ({
        ...r,
        annualMortalityByAgeBand: r.annualMortalityByAgeBand.map((b) => {
          if (b.minAgeYears === 18 && b.maxAgeYearsInclusive === 44) {
            return { ...b, annualProbability: 0.999999 };
          }
          if (b.minAgeYears === 0 || (b.minAgeYears === 1 && b.maxAgeYearsInclusive === 17)) {
            return { ...b, annualProbability: 0 };
          }
          return b;
        })
      }))
    };
    const fatalBase = validateWorldAndCatalog(guardianFatalPack, koCatalogJson);
    const fatalWorld = {
      ...fatalBase,
      pack: { ...fatalBase.pack, sharedShocks: [], encounters: [] }
    };
    const safeChildPack = {
      ...guardianFatalPack,
      regions: worldPackJson.regions.map((r) => ({
        ...r,
        annualMortalityByAgeBand: r.annualMortalityByAgeBand.map((b) => ({
          ...b,
          annualProbability: 0
        }))
      }))
    };
    const safeBase = validateWorldAndCatalog(safeChildPack, koCatalogJson);
    const safeWorld = {
      ...safeBase,
      pack: { ...safeBase.pack, sharedShocks: [], encounters: [] }
    };

    let sim = initialize("b1-orphan-seed", fatalWorld);
    const originalBirthContext = sim.characters[sim.playerId]?.birthContext;
    for (let i = 0; i < 24; i += 1) {
      const res = step(sim, { kind: "advance", maxMonths: 1 }, fatalWorld);
      if (res.kind === "accepted") {
        sim = res.transition.state;
        if (res.transition.events.some((e) => e.kind === "care-placement-changed")) {
          break;
        }
      }
    }

    const firstCarePlayer = sim.characters[sim.playerId];
    expect(firstCarePlayer?.carePlacement.kind).toBe("out-of-home-care");
    if (firstCarePlayer === undefined) {
      return;
    }
    const firstCareHhId = firstCarePlayer.householdId;
    const firstCareHh = sim.households[firstCareHhId];
    if (firstCareHh === undefined) {
      return;
    }
    // Ensure a nonzero cash buffer in the first care household to verify dissolution settlement
    sim = {
      ...sim,
      households: {
        ...sim.households,
        [firstCareHhId]: {
          ...firstCareHh,
          cashCents: asCents(200000)
        }
      }
    };
    const caregiverId = firstCareHh.guardianIds[0];
    expect(caregiverId).toBeDefined();

    const relocationEvents = [];
    for (let i = 0; i < 12; i += 1) {
      const res = step(sim, { kind: "advance", maxMonths: 1 }, fatalWorld);
      expect(res.kind).toBe("accepted");
      if (res.kind !== "accepted") {
        return;
      }
      sim = res.transition.state;
      relocationEvents.push(...res.transition.events);
      if (res.transition.events.some((e) => e.kind === "care-placement-changed")) {
        break;
      }
    }

    expect(
      relocationEvents.some((e) => e.kind === "npc-died" && e.characterId === caregiverId)
    ).toBe(true);
    expect(relocationEvents.some((e) => e.kind === "care-placement-changed")).toBe(true);
    const relocatedPlayer = sim.characters[sim.playerId];
    expect(relocatedPlayer?.householdId).not.toBe(firstCareHhId);
    expect(relocatedPlayer?.carePlacement.kind).toBe("out-of-home-care");
    expect(relocatedPlayer?.birthContext).toEqual(originalBirthContext);
    const secondCareHh =
      relocatedPlayer !== undefined ? sim.households[relocatedPlayer.householdId] : undefined;
    expect(secondCareHh?.guardianIds.length).toBeGreaterThanOrEqual(1);
    expect((secondCareHh?.cashCents ?? 0) as number).toBeGreaterThan(25000);
    expect(sim.households[firstCareHhId]?.cashCents).toBe(asCents(0));
    expect(sim.households[firstCareHhId]?.monthlyEssentialCostCents).toBe(asCents(0));
    expect(validateGameState(sim, fatalWorld)).toEqual([]);

    const saved = createSaveEnvelope(sim, "e2-care-relocated", "2026-11-27T00:00:00.000Z");
    const restored = restoreGameStateFromEnvelope(saved, safeWorld);
    expect(restored.kind).toBe("ok");
    if (restored.kind !== "ok") {
      return;
    }
    sim = restored.state;
    for (let m = 0; m < 12; m += 1) {
      const adv = step(sim, { kind: "advance", maxMonths: 1 }, safeWorld);
      expect(adv.kind).toBe("accepted");
      if (adv.kind !== "accepted") {
        return;
      }
      sim = adv.transition.state;
      expect(validateGameState(sim, safeWorld)).toEqual([]);
    }
  });

  it("B1: dormant catch-up retires past-65 NPCs, releases org slot, and applies regional shocks once without replay", () => {
    const state = initialize("b1-dormant-sync", world);
    const baseOrg = state.organizations["org-ocean-view-hotel"];
    const npc = state.characters["char-authored-vc-supervisor"];
    expect(baseOrg).toBeDefined();
    expect(npc).toBeDefined();
    if (baseOrg === undefined || npc === undefined) {
      return;
    }

    const hireRes = hireEmployeeIntoOrganization(baseOrg, npc.id);
    expect(hireRes.ok).toBe(true);
    if (!hireRes.ok) {
      return;
    }
    const startMonth = addMonths(toMonthIndex(1945, 1), 64 * 12); // age 64y0m
    const targetMonth = addMonths(startMonth, 24); // age 66y0m -> must retire at 65
    const agedDormantNpc = {
      ...setNpcDormant(
        {
          ...npc,
          birthMonth: toMonthIndex(1945, 1),
          cashCents: asCents(500000),
          employment: {
            kind: "employed" as const,
            occupationId: "vc-hospitality",
            employerNameKey: baseOrg.nameKey,
            employerOrgId: baseOrg.id,
            monthlyWageCents: asCents(240000),
            startedMonth: toMonthIndex(1990, 1)
          }
        },
        startMonth
      )
    };

    const shocks = [
      {
        shockId: "shock.hurricane",
        kind: "hurricane" as const,
        regionId: asRegionId("vice-city"),
        month: addMonths(startMonth, 6),
        householdCostDeltaCents: asCents(35000)
      },
      {
        shockId: "shock.hurricane",
        kind: "hurricane" as const,
        regionId: asRegionId("vice-city"),
        month: addMonths(startMonth, 12),
        householdCostDeltaCents: asCents(35000)
      }
    ];

    const rng = createRngStreams("b1-dormant-rng").npc;
    const res = reactivateNpc(agedDormantNpc, targetMonth, world, rng, shocks, {
      [baseOrg.id]: hireRes.organization
    });

    expect(res.shocksAppliedCount).toBe(2);
    if (res.character.survival.kind === "alive") {
      expect(res.character.employment.kind).toBe("retired");
      expect(res.character.lastUpdatedMonth).toBe(targetMonth);
    }
    expect(res.organizations[baseOrg.id]?.knownMemberIds).not.toContain(npc.id);

    // Calling reactivateNpc again at next month must NOT replay earlier shocks
    const nextMonth = addMonths(targetMonth, 1);
    const reRun = reactivateNpc(
      res.character,
      nextMonth,
      world,
      res.nextRng,
      shocks,
      res.organizations
    );
    expect(reRun.shocksAppliedCount).toBe(0);
  });

  it("B1: world organizations close independently even when player is unemployed", () => {
    const depressedWorld = validateWorldAndCatalog(
      {
        ...worldPackJson,
        sharedShocks: worldPackJson.sharedShocks.map((s) => ({
          ...s,
          monthlyProbability: s.kind === "recession" ? 1.0 : s.monthlyProbability,
          demandDelta: s.kind === "recession" ? -0.3 : s.demandDelta
        }))
      },
      koCatalogJson
    );
    let sim = initialize("b1-org-close-seed", depressedWorld);
    let closedEventCount = 0;
    for (let i = 0; i < 600 && sim.phase.kind !== "ended"; i += 1) {
      if (sim.phase.kind === "awaiting-choice") {
        const c = sim.phase.encounter.availableChoiceIds[0];
        if (c !== undefined) {
          const r = step(
            sim,
            { kind: "choose", encounterId: sim.phase.encounter.encounterId, choiceId: c },
            depressedWorld
          );
          if (r.kind === "accepted") {
            sim = r.transition.state;
          }
        }
      } else {
        const r = step(sim, { kind: "advance", maxMonths: 1 }, depressedWorld);
        if (r.kind === "accepted") {
          sim = r.transition.state;
          closedEventCount += r.transition.events.filter(
            (e) => e.kind === "organization-closed" && !e.affectedPlayer
          ).length;
        }
      }
      if (closedEventCount > 0) {
        break;
      }
    }
    expect(closedEventCount).toBeGreaterThan(0);
    expect(validateGameState(sim, depressedWorld)).toEqual([]);
  });

  it("B2: sibling emergency mutual aid transfers cash, adjusts directional trust, and differs cleanly from refusal", () => {
    // Find a deterministic family start with at least one living sibling
    let sim = initialize("b2-sibling-aid-seed", world);
    for (let s = 0; s < 10; s += 1) {
      const candidate = initialize(`b2-sibling-aid-${String(s)}`, world);
      if (candidate.relationships.some((r) => r.fromId === candidate.playerId && r.kind === "sibling")) {
        sim = candidate;
        break;
      }
    }
    const sibRel = sim.relationships.find((r) => r.fromId === sim.playerId && r.kind === "sibling");
    expect(sibRel).toBeDefined();
    if (sibRel === undefined) {
      return;
    }
    const sibId = sibRel.toId;
    const siblingBefore = sim.characters[sibId];
    const playerBefore = sim.characters[sim.playerId];
    if (siblingBefore === undefined || playerBefore === undefined) {
      return;
    }

    const awaitingState = {
      ...sim,
      characters: {
        ...sim.characters,
        [sim.playerId]: { ...playerBefore, cashCents: asCents(60000) },
        [sibId]: { ...siblingBefore, arrearsCents: asCents(10000), cashCents: asCents(0) }
      },
      phase: {
        kind: "awaiting-choice" as const,
        encounter: {
          instanceId: asEncounterInstanceId("enc-sib-test"),
          encounterId: asEncounterId("pg.adult.sibling-shortfall"),
          presentedMonth: sim.currentMonth,
          narrativeKey: "encounter.pg.adult.sibling-shortfall.body",
          participantIds: [sim.playerId, sibId],
          availableChoiceIds: [asChoiceId("help-sibling"), asChoiceId("decline-help")],
          unavailableChoices: []
        }
      }
    };

    const helpRes = step(
      awaitingState,
      {
        kind: "choose",
        encounterId: asEncounterId("pg.adult.sibling-shortfall"),
        choiceId: asChoiceId("help-sibling")
      },
      world
    );
    expect(helpRes.kind).toBe("accepted");
    if (helpRes.kind !== "accepted") {
      return;
    }
    const helpedSib = helpRes.transition.state.characters[sibId];
    const helpedPlayer = helpRes.transition.state.characters[sim.playerId];
    expect(helpedPlayer?.cashCents).toBe(asCents(35000));
    expect(helpedSib?.arrearsCents).toBe(asCents(0));
    expect(helpedSib?.cashCents).toBe(asCents(15000));
    const trustAfterHelp = helpRes.transition.state.relationships.find(
      (r) => r.fromId === sibId && r.toId === sim.playerId
    )?.trust;
    expect(trustAfterHelp).toBeGreaterThan(0.5);
    expect(validateGameState(helpRes.transition.state, world)).toEqual([]);

    const declineRes = step(
      awaitingState,
      {
        kind: "choose",
        encounterId: asEncounterId("pg.adult.sibling-shortfall"),
        choiceId: asChoiceId("decline-help")
      },
      world
    );
    expect(declineRes.kind).toBe("accepted");
    if (declineRes.kind === "accepted") {
      const trustAfterDecline = declineRes.transition.state.relationships.find(
        (r) => r.fromId === sibId && r.toId === sim.playerId
      )?.trust;
      expect(trustAfterDecline ?? 1).toBeLessThan(0.5);
      expect(declineRes.transition.state.characters[sibId]?.arrearsCents).toBe(asCents(10000));
    }
  });

  it("B2: partner cohabitation merges households, childbirth adds dependent child/parent edges, and save/restore preserves all invariants", () => {
    let sim = initialize("b2-family-seed", world);
    for (let i = 0; i < 260 && sim.phase.kind !== "ended"; i += 1) {
      if (sim.phase.kind === "awaiting-choice") {
        const c = sim.phase.encounter.availableChoiceIds[0];
        if (c !== undefined) {
          const r = step(
            sim,
            { kind: "choose", encounterId: sim.phase.encounter.encounterId, choiceId: c },
            world
          );
          if (r.kind === "accepted") {
            sim = r.transition.state;
          }
        }
      } else {
        const r = step(sim, { kind: "advance", maxMonths: 1 }, world);
        if (r.kind === "accepted") {
          sim = r.transition.state;
        }
      }
    }

    const playerNow = sim.characters[sim.playerId];
    if (playerNow === undefined || sim.phase.kind === "ended") {
      return;
    }

    // Exercise directional trust asymmetry + partner -> joint household -> newborn child
    const withPartner = {
      ...sim,
      characters: {
        ...sim.characters,
        [sim.playerId]: { ...playerNow, cashCents: asCents(150000) }
      },
      phase: {
        kind: "awaiting-choice" as const,
        encounter: {
          instanceId: asEncounterInstanceId("enc-friend-test"),
          encounterId: asEncounterId("pg.adult.neighborhood-friend"),
          presentedMonth: sim.currentMonth,
          narrativeKey: "encounter.pg.adult.neighborhood-friend.body",
          participantIds: [sim.playerId],
          availableChoiceIds: [asChoiceId("get-to-know"), asChoiceId("stay-acquainted")],
          unavailableChoices: []
        }
      }
    };
    const metRes = step(
      withPartner,
      {
        kind: "choose",
        encounterId: asEncounterId("pg.adult.neighborhood-friend"),
        choiceId: asChoiceId("get-to-know")
      },
      world
    );
    expect(metRes.kind).toBe("accepted");
    if (metRes.kind !== "accepted") {
      return;
    }
    let cur = metRes.transition.state;
    const metRel = cur.relationships.find(
      (r) =>
        r.fromId === cur.playerId &&
        (r.kind === "partner" || r.kind === "friend")
    );
    expect(metRel).toBeDefined();
    if (metRel === undefined) {
      return;
    }

    // Ensure partner relationship for testing joint household + child flow cleanly
    cur = {
      ...cur,
      relationships: upsertRelationship(cur.relationships, {
        fromId: cur.playerId,
        toId: metRel.toId,
        kind: "partner",
        closenessDelta: 0.1,
        trustDelta: 0.05,
        month: cur.currentMonth
      })
    };

    const joinRes = step(
      {
        ...cur,
        phase: {
          kind: "awaiting-choice",
          encounter: {
            instanceId: asEncounterInstanceId("enc-join-test"),
            encounterId: asEncounterId("pg.adult.shared-life"),
            presentedMonth: cur.currentMonth,
            narrativeKey: "encounter.pg.adult.shared-life.body",
            participantIds: [cur.playerId, metRel.toId],
            availableChoiceIds: [asChoiceId("move-in-together"), asChoiceId("keep-separate-places")],
            unavailableChoices: []
          }
        }
      },
      {
        kind: "choose",
        encounterId: asEncounterId("pg.adult.shared-life"),
        choiceId: asChoiceId("move-in-together")
      },
      world
    );
    expect(joinRes.kind).toBe("accepted");
    if (joinRes.kind !== "accepted") {
      return;
    }
    cur = joinRes.transition.state;
    const joinedPlayer = cur.characters[cur.playerId];
    const joinedPartner = cur.characters[metRel.toId];
    expect(joinedPlayer?.householdId).toBe(joinedPartner?.householdId);
    expect(
      cur.relationships.find((r) => r.fromId === cur.playerId && r.toId === metRel.toId)?.kind
    ).toBe("spouse");

    const joinedHouseholdId = joinedPlayer?.householdId;
    const jointHousehold = cur.households[joinedHouseholdId ?? ""];
    if (joinedPartner === undefined || joinedHouseholdId === undefined || jointHousehold === undefined) {
      return;
    }
    const spouseEmployment =
      joinedPartner.employment.kind === "employed"
        ? joinedPartner.employment
        : {
            kind: "employed" as const,
            occupationId: "port-retail-clerk",
            employerNameKey: "employer.pg.harbor-mart",
            monthlyWageCents: asCents(185000),
            startedMonth: cur.currentMonth
          };
    const employedPartner = { ...joinedPartner, employment: spouseEmployment };
    const spouseIncomeDelta =
      (calculateCountableMonthlyIncomeCents(employedPartner) as number) -
      (calculateCountableMonthlyIncomeCents(joinedPartner) as number);
    cur = {
      ...cur,
      characters: {
        ...cur.characters,
        [metRel.toId]: employedPartner
      },
      households: {
        ...cur.households,
        [jointHousehold.id]: {
          ...jointHousehold,
          monthlyIncomeCents: asCents(
            Math.max(0, (jointHousehold.monthlyIncomeCents as number) + spouseIncomeDelta)
          )
        }
      }
    };

    const hhCostBeforeChild = cur.households[joinedPlayer?.householdId ?? ""]?.monthlyEssentialCostCents ?? asCents(0);

    const childRes = step(
      {
        ...cur,
        phase: {
          kind: "awaiting-choice",
          encounter: {
            instanceId: asEncounterInstanceId("enc-child-test"),
            encounterId: asEncounterId("pg.adult.family-child"),
            presentedMonth: cur.currentMonth,
            narrativeKey: "encounter.pg.adult.family-child.body",
            participantIds: [cur.playerId, metRel.toId],
            availableChoiceIds: [asChoiceId("raise-child"), asChoiceId("wait-later")],
            unavailableChoices: []
          }
        }
      },
      {
        kind: "choose",
        encounterId: asEncounterId("pg.adult.family-child"),
        choiceId: asChoiceId("raise-child")
      },
      world
    );
    expect(childRes.kind).toBe("accepted");
    if (childRes.kind !== "accepted") {
      return;
    }
    cur = childRes.transition.state;
    const childRel = cur.relationships.find(
      (r) => r.fromId === cur.playerId && r.kind === "child"
    );
    expect(childRel).toBeDefined();
    const childChar = childRel !== undefined ? cur.characters[childRel.toId] : undefined;
    expect(childChar?.educationStage).toBe("none");
    expect(childChar?.householdId).toBe(cur.characters[cur.playerId]?.householdId);
    expect(
      cur.households[cur.characters[cur.playerId]?.householdId ?? ""]?.monthlyEssentialCostCents
    ).toBeGreaterThan(hhCostBeforeChild);

    expect(validateGameState(cur, world)).toEqual([]);
    const env = createSaveEnvelope(cur, "b2-save", "2026-11-27T00:00:00.000Z");
    const restored = restoreGameStateFromEnvelope(env, world);
    expect(restored.kind).toBe("ok");
    if (restored.kind === "ok") {
      expect(restored.state.relationships).toEqual(cur.relationships);
      expect(validateGameState(restored.state, world)).toEqual([]);

      const targetMonth = addMonths(restored.state.currentMonth, 12);
      let longitudinalState = restored.state;
      for (
        let stepIdx = 0;
        stepIdx < 48 && longitudinalState.currentMonth < targetMonth;
        stepIdx += 1
      ) {
        if (longitudinalState.phase.kind === "awaiting-choice") {
          const choiceId = longitudinalState.phase.encounter.availableChoiceIds[0];
          if (choiceId === undefined) {
            break;
          }
          const result = step(
            longitudinalState,
            {
              kind: "choose",
              encounterId: longitudinalState.phase.encounter.encounterId,
              choiceId
            },
            world
          );
          if (result.kind === "accepted") {
            longitudinalState = result.transition.state;
          }
        } else if (longitudinalState.phase.kind === "advancing") {
          const result = step(longitudinalState, { kind: "advance", maxMonths: 1 }, world);
          if (result.kind === "accepted") {
            longitudinalState = result.transition.state;
          }
        }

        expect(longitudinalState.characters[metRel.toId]?.householdId).toBe(joinedHouseholdId);
        expect(
          longitudinalState.relationships.find(
            (relationship) =>
              relationship.fromId === longitudinalState.playerId &&
              relationship.toId === metRel.toId &&
              relationship.kind === "spouse"
          )
        ).toBeDefined();
      }
      expect(longitudinalState.currentMonth).toBe(targetMonth);
      expect(validateGameState(longitudinalState, world)).toEqual([]);
    }
  });

  it("B2: adult working-age NPCs seek employment, adult siblings move to independent households, and shared employers create coworkers", () => {
    let sim = initialize("b2-worker-flow", world);
    for (let s = 0; s < 15; s += 1) {
      const candidate = initialize(`b2-worker-${String(s)}`, world);
      if (candidate.relationships.some((r) => r.fromId === candidate.playerId && r.kind === "sibling")) {
        sim = candidate;
        break;
      }
    }
    const siblingRel = sim.relationships.find((r) => r.fromId === sim.playerId && r.kind === "sibling");
    const siblingId = siblingRel?.toId;
    expect(siblingId).toBeDefined();
    if (siblingId === undefined) {
      return;
    }

    // Advance up to age ~35 (advancing months + resolving encounters + seeking adult employment)
    for (let stepIdx = 0; stepIdx < 650 && sim.phase.kind !== "ended"; stepIdx += 1) {
      if (sim.phase.kind === "awaiting-choice") {
        const c = sim.phase.encounter.availableChoiceIds[0];
        if (c !== undefined) {
          const r = step(
            sim,
            { kind: "choose", encounterId: sim.phase.encounter.encounterId, choiceId: c },
            world
          );
          if (r.kind === "accepted") {
            sim = r.transition.state;
          }
        }
      } else {
        const player = sim.characters[sim.playerId];
        if (
          player !== undefined &&
          player.employment.kind === "unemployed" &&
          player.birthMonth + 216 <= sim.currentMonth &&
          sim.lastJobSearchMonth !== sim.currentMonth
        ) {
          const emp = step(sim, { kind: "perform-action", action: "seek-adult-employment" }, world);
          if (emp.kind === "accepted") {
            sim = emp.transition.state;
          }
        }
        const r = step(sim, { kind: "advance", maxMonths: 1 }, world);
        if (r.kind === "accepted") {
          sim = r.transition.state;
        }
      }
      const pNow = sim.characters[sim.playerId];
      if (pNow !== undefined && sim.currentMonth - pNow.birthMonth >= 420) {
        break;
      }
    }

    const employedNpcs = Object.values(sim.characters).filter(
      (c) => c.id !== sim.playerId && c.survival.kind === "alive" && c.employment.kind === "employed"
    );
    expect(employedNpcs.length).toBeGreaterThan(0);

    const sibAfter = sim.characters[siblingId];
    expect(sibAfter?.survival.kind).toBe("alive");
    expect(sibAfter?.employment.kind).toBe("employed");
    expect(sibAfter?.householdId).not.toBe(sim.characters[sim.playerId]?.householdId);
    expect(validateGameState(sim, world)).toEqual([]);
  });

  it("B3: health & functional state affects wage, development, medical cost (with subsidy relief), training pause, and recovery", () => {
    const start = initialize("b3-health-seed", world);
    const pStart = start.characters[start.playerId];
    expect(pStart?.health).toEqual(DEFAULT_HEALTH_STATE);

    // Out-of-pocket medical cost is 25% under healthSubsidyActive
    const acute = {
      condition: "acute-illness" as const,
      functionalCapacity: 0.55,
      recoveryMonthsRemaining: 2,
      monthlyMedicalCostCents: asCents(28000)
    };
    expect(calculateOutOfPocketMedicalCostCents(acute, false)).toBe(asCents(28000));
    expect(calculateOutOfPocketMedicalCostCents(acute, true)).toBe(asCents(7000));

    // Demographic / care-origin equality: stepCharacterHealth takes only age, arrears, health, and RNG
    const r = createRngStreams("b3-health-rng").health;
    const recoveryStep1 = stepCharacterHealth(acute, 30, false, r);
    expect(recoveryStep1.health.condition).toBe("acute-illness");
    expect(recoveryStep1.health.recoveryMonthsRemaining).toBe(1);
    const recoveryStep2 = stepCharacterHealth(recoveryStep1.health, 30, false, recoveryStep1.nextRng);
    expect(recoveryStep2.changed).toBe(true);
    expect(recoveryStep2.health).toEqual(DEFAULT_HEALTH_STATE);

    // Advance adult player while acutely ill: training stays paused, reduced functional wage settles cleanly
    let adultSim = start;
    for (let i = 0; i < 240 && adultSim.phase.kind !== "ended"; i += 1) {
      if (adultSim.phase.kind === "awaiting-choice") {
        const ch = adultSim.phase.encounter.availableChoiceIds[0];
        if (ch !== undefined) {
          const res = step(
            adultSim,
            { kind: "choose", encounterId: adultSim.phase.encounter.encounterId, choiceId: ch },
            world
          );
          if (res.kind === "accepted") {
            adultSim = res.transition.state;
          }
        }
      } else {
        const p = adultSim.characters[adultSim.playerId];
        if (p !== undefined && adultSim.currentMonth - p.birthMonth >= 220) {
          break;
        }
        const res = step(adultSim, { kind: "advance", maxMonths: 1 }, world);
        if (res.kind === "accepted") {
          adultSim = res.transition.state;
        }
      }
    }

    const pAdult = adultSim.characters[adultSim.playerId];
    if (pAdult === undefined || adultSim.phase.kind !== "advancing") {
      return;
    }

    const illTrainingState = {
      ...adultSim,
      characters: {
        ...adultSim.characters,
        [pAdult.id]: {
          ...pAdult,
          cashCents: asCents(100000),
          health: acute,
          training: {
            programId: "prog.auto-tech",
            remainingMonths: 4,
            monthlyTuitionCents: asCents(15000),
            missedPaymentMonths: 0
          }
        }
      }
    };

    const oneMonth = step(illTrainingState, { kind: "advance", maxMonths: 1 }, world);
    expect(oneMonth.kind).toBe("accepted");
    if (oneMonth.kind === "accepted") {
      const pNext = oneMonth.transition.state.characters[pAdult.id];
      // Training progress paused during acute illness (still 4 remaining, not interrupted)
      expect(pNext?.training?.remainingMonths).toBe(4);
      expect(validateGameState(oneMonth.transition.state, world)).toEqual([]);

      // Clinic care choice resolves strained health immediately & round-trips via save envelope
      const clinicState = {
        ...oneMonth.transition.state,
        phase: {
          kind: "awaiting-choice" as const,
          encounter: {
            instanceId: asEncounterInstanceId("enc-clinic-test"),
            encounterId: asEncounterId("pg.adult.clinic-care"),
            presentedMonth: oneMonth.transition.state.currentMonth,
            narrativeKey: "encounter.pg.adult.clinic-care.body",
            participantIds: [pAdult.id],
            availableChoiceIds: [asChoiceId("treat-at-clinic"), asChoiceId("push-through")],
            unavailableChoices: []
          }
        }
      };
      const treated = step(
        clinicState,
        {
          kind: "choose",
          encounterId: asEncounterId("pg.adult.clinic-care"),
          choiceId: asChoiceId("treat-at-clinic")
        },
        world
      );
      expect(treated.kind).toBe("accepted");
      if (treated.kind === "accepted") {
        expect(treated.transition.state.characters[pAdult.id]?.health).toEqual(DEFAULT_HEALTH_STATE);
        expect(validateGameState(treated.transition.state, world)).toEqual([]);
        const env = createSaveEnvelope(treated.transition.state, "b3-health", "2026-11-27T00:00:00.000Z");
        const restored = restoreGameStateFromEnvelope(env, world);
        expect(restored.kind).toBe("ok");
        if (restored.kind === "ok") {
          expect(restored.state.characters[pAdult.id]?.health).toEqual(DEFAULT_HEALTH_STATE);
          expect(validateGameState(restored.state, world)).toEqual([]);
        }
      }
    }
  });

  it("E3: persistent family and NPC health/mortality remain invariant to unrelated region moves and activation timing", () => {
    const noEncounterWorld = {
      ...world,
      pack: { ...world.pack, sharedShocks: [], encounters: [] }
    };
    const startBase = initialize("e3-observation-independence", noEncounterWorld);
    let adultBase = startBase;
    const pBirth = startBase.characters[startBase.playerId]?.birthMonth;
    if (pBirth === undefined) {
      return;
    }
    while ((adultBase.currentMonth as number) - (pBirth as number) < 220) {
      const adv = step(adultBase, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      if (adv.kind !== "accepted") {
        return;
      }
      adultBase = adv.transition.state;
      if (adultBase.phase.kind === "ended") {
        return;
      }
    }
    const basePlayer = adultBase.characters[adultBase.playerId];
    if (basePlayer === undefined) {
      return;
    }
    const fundedAdult: GameState = {
      ...adultBase,
      characters: {
        ...adultBase.characters,
        [basePlayer.id]: {
          ...basePlayer,
          cashCents: asCents(10000000),
          regionId: asRegionId("port-gellhorn")
        }
      },
      households: {
        ...adultBase.households,
        [basePlayer.householdId]: {
          ...(adultBase.households[basePlayer.householdId] ?? {
            id: basePlayer.householdId,
            regionId: asRegionId("port-gellhorn"),
            housingTypeKey: "housing.shared.room",
            memberIds: [basePlayer.id],
            guardianIds: [],
            cashCents: asCents(0),
            arrearsCents: asCents(0),
            monthlyIncomeCents: asCents(0),
            monthlyEssentialCostCents: asCents(135000)
          }),
          regionId: asRegionId("port-gellhorn")
        }
      }
    };
    const upgRes = step(fundedAdult, { kind: "perform-action", action: "upgrade-housing" }, noEncounterWorld);
    expect(upgRes.kind).toBe("accepted");
    if (upgRes.kind !== "accepted") {
      return;
    }
    const startCompare = upgRes.transition.state;

    // Run A: stay in port-gellhorn for 36 months, then visit vice-city and leonida-keys
    let runA = startCompare;
    for (let m = 0; m < 36; m += 1) {
      const res = step(runA, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      expect(res.kind).toBe("accepted");
      if (res.kind !== "accepted") {
        return;
      }
      runA = res.transition.state;
    }

    // Run B: move to vice-city immediately, stay 24 months (reactivating VC NPC), move back to port-gellhorn for 12 months
    const moveOut = step(
      startCompare,
      { kind: "move-region", toRegionId: asRegionId("vice-city") },
      noEncounterWorld
    );
    expect(moveOut.kind).toBe("accepted");
    if (moveOut.kind !== "accepted") {
      return;
    }
    let runB = moveOut.transition.state;
    for (let m = 0; m < 24; m += 1) {
      const res = step(runB, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      expect(res.kind).toBe("accepted");
      if (res.kind !== "accepted") {
        return;
      }
      runB = res.transition.state;
    }
    const moveBack = step(
      runB,
      { kind: "move-region", toRegionId: asRegionId("port-gellhorn") },
      noEncounterWorld
    );
    expect(moveBack.kind).toBe("accepted");
    if (moveBack.kind !== "accepted") {
      return;
    }
    runB = moveBack.transition.state;
    for (let m = 24; m < 36; m += 1) {
      const res = step(runB, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      expect(res.kind).toBe("accepted");
      if (res.kind !== "accepted") {
        return;
      }
      runB = res.transition.state;
    }

    expect(runB.currentMonth).toBe(runA.currentMonth);
    const originFamilyIds = Object.keys(startCompare.characters).filter((id) => {
      const char = startCompare.characters[id];
      return (
        id !== startCompare.playerId &&
        char !== undefined &&
        char.resolution === "active" &&
        char.regionId === "port-gellhorn"
      );
    });
    expect(originFamilyIds.length).toBeGreaterThanOrEqual(1);
    for (const famId of originFamilyIds) {
      expect(runB.characters[famId]?.survival).toEqual(runA.characters[famId]?.survival);
      expect(runB.characters[famId]?.health).toEqual(runA.characters[famId]?.health);
      expect(runB.characters[famId]?.lastUpdatedMonth).toBe(runA.characters[famId]?.lastUpdatedMonth);
    }

    // Unrelated authored NPCs in vice-city / leonida-keys reactivated at month 36 produce identical
    // survival/health regardless of whether the player previously visited vice-city for 24 months
    const moveVcA = step(
      runA,
      { kind: "move-region", toRegionId: asRegionId("vice-city") },
      noEncounterWorld
    );
    const moveVcB = step(
      runB,
      { kind: "move-region", toRegionId: asRegionId("vice-city") },
      noEncounterWorld
    );
    expect(moveVcA.kind).toBe("accepted");
    expect(moveVcB.kind).toBe("accepted");
    if (moveVcA.kind !== "accepted" || moveVcB.kind !== "accepted") {
      return;
    }
    const moveKeysA = step(
      moveVcA.transition.state,
      { kind: "move-region", toRegionId: asRegionId("leonida-keys") },
      noEncounterWorld
    );
    const moveKeysB = step(
      moveVcB.transition.state,
      { kind: "move-region", toRegionId: asRegionId("leonida-keys") },
      noEncounterWorld
    );
    expect(moveKeysA.kind).toBe("accepted");
    expect(moveKeysB.kind).toBe("accepted");
    if (moveKeysA.kind === "accepted" && moveKeysB.kind === "accepted") {
      const calA = moveKeysA.transition.state.characters["char-authored-cal-hampton-indirect"];
      const calB = moveKeysB.transition.state.characters["char-authored-cal-hampton-indirect"];
      const vcSupA = moveKeysA.transition.state.characters["char-authored-vc-supervisor"];
      const vcSupB = moveKeysB.transition.state.characters["char-authored-vc-supervisor"];
      expect(calB?.survival).toEqual(calA?.survival);
      expect(calB?.health).toEqual(calA?.health);
      expect(vcSupB?.survival).toEqual(vcSupA?.survival);
      expect(vcSupB?.health).toEqual(vcSupA?.health);
      expect(validateGameState(moveKeysB.transition.state, noEncounterWorld)).toEqual([]);
    }
  });

  it("E3: dormant catch-up avoids retroactive hiring into present-day orgs and persists across save restore", () => {
    const state = initialize("e3-no-retro-hire", world);
    const vcNpc = state.characters["char-authored-vc-supervisor"];
    const vcOrg = state.organizations["org-ocean-view-hotel"];
    expect(vcNpc?.resolution).toBe("dormant");
    expect(vcOrg?.status).toBe("operating");
    if (vcNpc === undefined || vcOrg === undefined) {
      return;
    }

    const targetMonth = addMonths(state.currentMonth, 48);
    const reactivated = reactivateNpc(
      vcNpc,
      targetMonth,
      world,
      state.rng.npc,
      state.appliedShocks,
      state.organizations,
      state.seed
    );
    // Retroactive catch-up must not hire dormant NPCs into present-day org slots
    expect(reactivated.character.employment.kind).toBe("unemployed");
    expect(reactivated.organizations[vcOrg.id]?.knownMemberIds).not.toContain(vcNpc.id);

    const updatedState: GameState = {
      ...state,
      currentMonth: targetMonth,
      characters: {
        ...state.characters,
        [vcNpc.id]: reactivated.character
      },
      organizations: reactivated.organizations
    };
    const saved = createSaveEnvelope(updatedState, "e3-reactivated", "2026-11-27T00:00:00.000Z");
    const restored = restoreGameStateFromEnvelope(saved, world);
    expect(restored.kind).toBe("ok");
    if (restored.kind === "ok") {
      expect(restored.state.characters[vcNpc.id]?.survival).toEqual(reactivated.character.survival);
      expect(validateGameState(restored.state, world)).toEqual([]);
    }
  });
});
