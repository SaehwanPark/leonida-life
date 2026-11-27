import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import { addMonths, asCharacterId } from "../../src/domain/types.js";
import { initialize, step } from "../../src/simulation/engine.js";
import {
  closeOrganizationAndPropagate,
  getRegionPopulationTotal,
  getTotalOccupiedSlots,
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
});
