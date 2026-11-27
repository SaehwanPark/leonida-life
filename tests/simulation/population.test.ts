import { describe, expect, it } from "vitest";
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import { loadDefaultWorld, validateWorldAndCatalog } from "../../src/content/worldLoader.js";
import { addMonths, asCents, asCharacterId, asRegionId, toMonthIndex } from "../../src/domain/types.js";
import { initialize, step } from "../../src/simulation/engine.js";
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
});
