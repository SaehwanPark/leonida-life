import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import {
  asCents,
  asChoiceId,
  asEncounterId,
  asEncounterInstanceId,
  asHouseholdId,
  asRegionId
} from "../../src/domain/types.js";
import { initialize, step, type Command, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import {
  closeOrganizationAndPropagate,
  getTotalOccupiedSlots,
  hireEmployeeIntoOrganization,
  instantiateAnonymousEmployee,
  releaseEmployeeFromOrganization
} from "../../src/simulation/population.js";
import {
  addChildToHousehold,
  assignCharacterEmployment,
  releaseCharacterOrganizationMembership,
  terminateCharacterEmployment
} from "../../src/simulation/transitions.js";

const world = loadDefaultWorld();

function advanceToAgeMonths(initial: GameState, targetMonths: number): GameState {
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

describe("Audit A1: state invariants, household/org membership, and command eligibility", () => {
  it("initializes NPCs in independent regional households without cloning player birthContext", () => {
    const state = initialize("a1-npc-isolation", world);
    expect(validateGameState(state, world)).toEqual([]);

    const player = state.characters[state.playerId];
    const marco = state.characters["char-authored-cal-hampton-indirect"];
    const nadia = state.characters["char-authored-vc-supervisor"];
    expect(player).toBeDefined();
    expect(marco).toBeDefined();
    expect(nadia).toBeDefined();

    if (player === undefined || marco === undefined || nadia === undefined) {
      return;
    }

    expect(marco.householdId).not.toBe(player.householdId);
    expect(nadia.householdId).not.toBe(player.householdId);
    expect(state.households[marco.householdId]?.regionId).toBe("leonida-keys");
    expect(state.households[marco.householdId]?.memberIds).toEqual([marco.id]);
    expect(marco.birthContext).toEqual({
      kind: "general-population",
      originRegionId: asRegionId("leonida-keys")
    });
    expect(nadia.birthContext).toEqual({
      kind: "general-population",
      originRegionId: asRegionId("vice-city")
    });

    const guardian = state.characters["char-guardian-1"];
    expect(guardian?.birthContext.kind).toBe("general-population");
  });

  it("removes player from prior household on care placement, housing independence, and same-month double move", () => {
    const base = advanceToAgeMonths(initialize("a1-household-moves", world), 100);
    if (base.phase.kind === "ended") {
      return;
    }
    const cleanChild: GameState =
      base.phase.kind === "awaiting-choice" ? { ...base, phase: { kind: "advancing" } } : base;
    const playerChild = cleanChild.characters[cleanChild.playerId];
    expect(playerChild).toBeDefined();
    if (playerChild === undefined) {
      return;
    }
    const originHhId = playerChild.householdId;

    // Care placement encounter removes player from origin household and creates clean caregiver
    const careState: GameState = {
      ...cleanChild,
      phase: {
        kind: "awaiting-choice",
        encounter: {
          instanceId: asEncounterInstanceId("enc-care-test"),
          encounterId: asEncounterId("pg.childhood.guardian-layoff-shock"),
          presentedMonth: cleanChild.currentMonth,
          narrativeKey: "encounter.pg.childhood.guardian-layoff-shock.body",
          participantIds: [playerChild.id],
          availableChoiceIds: [asChoiceId("stay-with-relative")],
          unavailableChoices: []
        }
      }
    };
    const careRes = step(
      careState,
      {
        kind: "choose",
        encounterId: asEncounterId("pg.childhood.guardian-layoff-shock"),
        choiceId: asChoiceId("stay-with-relative")
      },
      world
    );
    expect(careRes.kind).toBe("accepted");
    if (careRes.kind !== "accepted") {
      return;
    }
    const afterCare = careRes.transition.state;
    expect(validateGameState(afterCare, world)).toEqual([]);
    const afterCarePlayer = afterCare.characters[afterCare.playerId];
    expect(afterCarePlayer?.householdId).not.toBe(originHhId);
    expect(afterCare.households[originHhId]?.memberIds).not.toContain(afterCare.playerId);

    // Advance to adulthood and upgrade housing -> independent single-person household
    const adult = advanceToAgeMonths(afterCare, 220);
    if (adult.phase.kind === "ended") {
      return;
    }
    const adultClean: GameState =
      adult.phase.kind === "awaiting-choice" ? { ...adult, phase: { kind: "advancing" } } : adult;
    const adultPlayer = adultClean.characters[adultClean.playerId];
    if (adultPlayer === undefined) {
      return;
    }
    const careHhId = adultPlayer.householdId;
    const careHh = adultClean.households[careHhId];
    if (careHh === undefined) {
      return;
    }

    const fundedAdult: GameState = {
      ...adultClean,
      characters: {
        ...adultClean.characters,
        [adultPlayer.id]: {
          ...adultPlayer,
          regionId: asRegionId("port-gellhorn"),
          cashCents: asCents(500000)
        }
      },
      households: {
        ...adultClean.households,
        [careHhId]: {
          ...careHh,
          regionId: asRegionId("port-gellhorn")
        }
      }
    };

    const upgRes = step(fundedAdult, { kind: "perform-action", action: "upgrade-housing" }, world);
    expect(upgRes.kind).toBe("accepted");
    if (upgRes.kind !== "accepted") {
      return;
    }
    const afterUpgrade = upgRes.transition.state;
    expect(validateGameState(afterUpgrade, world)).toEqual([]);
    const upgPlayer = afterUpgrade.characters[afterUpgrade.playerId];
    expect(upgPlayer).toBeDefined();
    if (upgPlayer === undefined) {
      return;
    }
    expect(upgPlayer.householdId).not.toBe(careHhId);
    expect(afterUpgrade.households[careHhId]?.memberIds).not.toContain(afterUpgrade.playerId);
    expect(afterUpgrade.households[upgPlayer.householdId]?.memberIds).toEqual([
      afterUpgrade.playerId
    ]);
    expect(afterUpgrade.households[upgPlayer.householdId]?.housingTypeKey).toBe(
      "housingTier.studio-rental"
    );

    // Same-month move port-gellhorn -> vice-city -> port-gellhorn must not collide IDs or leave stale households
    const move1 = step(
      afterUpgrade,
      { kind: "move-region", toRegionId: asRegionId("vice-city") },
      world
    );
    expect(move1.kind).toBe("accepted");
    if (move1.kind !== "accepted") {
      return;
    }
    expect(validateGameState(move1.transition.state, world)).toEqual([]);

    const move2 = step(
      move1.transition.state,
      { kind: "move-region", toRegionId: asRegionId("port-gellhorn") },
      world
    );
    expect(move2.kind).toBe("accepted");
    if (move2.kind !== "accepted") {
      return;
    }
    const move3 = step(
      move2.transition.state,
      { kind: "move-region", toRegionId: asRegionId("vice-city") },
      world
    );
    expect(move3.kind).toBe("accepted");
    if (move3.kind !== "accepted") {
      return;
    }
    expect(validateGameState(move3.transition.state, world)).toEqual([]);
    const finalHhId = move3.transition.state.characters[move3.transition.state.playerId]?.householdId;
    expect(finalHhId).toContain("hh-move-vice-city");
    expect(finalHhId).not.toBe(
      move1.transition.state.characters[move1.transition.state.playerId]?.householdId
    );
  });

  it("distinguishes anonymous slot instantiation from new hires and releases org slots on exit/closure/death", () => {
    const state = initialize("a1-org-lifecycle", world);
    const garage = state.organizations["org-bayside-garage"];
    expect(garage).toBeDefined();
    if (garage === undefined) {
      return;
    }

    // Anonymous instantiation keeps occupied constant; new hire occupies a vacant slot
    const instRes = instantiateAnonymousEmployee(garage, asRegionId("npc-1") as never);
    expect(instRes.ok).toBe(true);
    if (!instRes.ok) {
      return;
    }
    expect(getTotalOccupiedSlots(instRes.organization)).toBe(getTotalOccupiedSlots(garage));

    const hireRes = hireEmployeeIntoOrganization(instRes.organization, asRegionId("npc-2") as never);
    expect(hireRes.ok).toBe(true);
    if (!hireRes.ok) {
      return;
    }
    expect(getTotalOccupiedSlots(hireRes.organization)).toBe(getTotalOccupiedSlots(garage) + 1);

    const released = releaseEmployeeFromOrganization(hireRes.organization, asRegionId("npc-2") as never);
    expect(getTotalOccupiedSlots(released)).toBe(getTotalOccupiedSlots(garage));

    // Full capacity blocks additional hire
    let fullOrg = garage;
    let idx = 0;
    while (getTotalOccupiedSlots(fullOrg) < fullOrg.capacity) {
      idx += 1;
      const r = hireEmployeeIntoOrganization(fullOrg, `worker-${String(idx)}` as never);
      expect(r.ok).toBe(true);
      if (r.ok) {
        fullOrg = r.organization;
      }
    }
    const overHire = hireEmployeeIntoOrganization(fullOrg, "worker-overflow" as never);
    expect(overHire).toEqual({ ok: false, reason: "no-vacant-slot" });

    // Closing org propagates unemployment and clears knownMemberIds
    const adult = advanceToAgeMonths(state, 220);
    if (adult.phase.kind === "ended") {
      return;
    }
    const cleanAdult: GameState =
      adult.phase.kind === "awaiting-choice" ? { ...adult, phase: { kind: "advancing" } } : adult;
    const player = cleanAdult.characters[cleanAdult.playerId];
    if (player === undefined) {
      return;
    }

    const cleanPlayer = {
      ...player,
      regionId: asRegionId("port-gellhorn"),
      employment: { kind: "unemployed" as const }
    };
    const releasedPrev = releaseCharacterOrganizationMembership(player, cleanAdult.organizations);
    const baseHarbor = releasedPrev["org-harbor-mart"];
    const harborOrgs =
      baseHarbor !== undefined
        ? {
            ...releasedPrev,
            "org-harbor-mart": {
              ...baseHarbor,
              status: "operating" as const,
              resolution: "active" as const,
              knownMemberIds: baseHarbor.knownMemberIds.filter((id) => id !== cleanPlayer.id)
            }
          }
        : releasedPrev;

    const hired = assignCharacterEmployment(
      cleanPlayer,
      {
        occupationId: "port-retail-clerk",
        employerNameKey: "employer.pg.harbor-mart",
        employerOrgId: "org-harbor-mart",
        monthlyWageCents: 185000
      },
      cleanAdult.currentMonth,
      world,
      harborOrgs
    );
    expect(hired.ok).toBe(true);
    if (!hired.ok) {
      return;
    }
    expect(hired.organizations["org-harbor-mart"]?.knownMemberIds).toContain(player.id);

    // Cross-region hiring fails cleanly
    const crossRegion = assignCharacterEmployment(
      { ...cleanPlayer, regionId: asRegionId("vice-city") },
      {
        occupationId: "port-retail-clerk",
        employerNameKey: "employer.pg.harbor-mart",
        employerOrgId: "org-harbor-mart",
        monthlyWageCents: 185000
      },
      cleanAdult.currentMonth,
      world,
      harborOrgs
    );
    expect(crossRegion).toEqual({ ok: false, reason: "region-mismatch" });

    // Moving regions terminates employment and releases org slot
    const employedState: GameState = {
      ...cleanAdult,
      characters: {
        ...cleanAdult.characters,
        [player.id]: { ...hired.character, cashCents: asCents(200000) }
      },
      organizations: hired.organizations
    };
    expect(validateGameState(employedState, world)).toEqual([]);

    const moved = step(
      employedState,
      { kind: "move-region", toRegionId: asRegionId("vice-city") },
      world
    );
    expect(moved.kind).toBe("accepted");
    if (moved.kind !== "accepted") {
      return;
    }
    expect(moved.transition.state.organizations["org-harbor-mart"]?.knownMemberIds).not.toContain(
      player.id
    );
    expect(moved.transition.state.characters[player.id]?.employment.kind).toBe("unemployed");
    expect(validateGameState(moved.transition.state, world)).toEqual([]);

    // Closing org releases knownMemberIds
    const harborMart = hired.organizations["org-harbor-mart"];
    expect(harborMart).toBeDefined();
    if (harborMart === undefined) {
      return;
    }
    const closedOut = closeOrganizationAndPropagate(harborMart, employedState.characters);
    expect(closedOut.organization.knownMemberIds).toEqual([]);
    expect(closedOut.affectedMemberIds).toContain(player.id);
  });

  it("enforces incarceration, retirement, and once-per-month job search restrictions consistently", () => {
    const base = advanceToAgeMonths(initialize("a1-command-eligibility", world), 230);
    if (base.phase.kind === "ended") {
      return;
    }
    const clean: GameState =
      base.phase.kind === "awaiting-choice" ? { ...base, phase: { kind: "advancing" } } : base;
    const player = clean.characters[clean.playerId];
    const playerHh = player !== undefined ? clean.households[player.householdId] : undefined;
    if (player === undefined || playerHh === undefined) {
      return;
    }

    // Incarcerated player cannot perform adult actions or move regions
    const terminated = terminateCharacterEmployment(
      player,
      clean.organizations,
      clean.currentMonth,
      { kind: "unemployed" }
    );
    const jailedState: GameState = {
      ...clean,
      organizations: terminated.organizations,
      characters: {
        ...clean.characters,
        [player.id]: {
          ...terminated.character,
          cashCents: asCents(300000),
          incarceratedMonthsRemaining: 3
        }
      }
    };
    expect(validateGameState(jailedState, world)).toEqual([]);
    expect(
      step(jailedState, { kind: "perform-action", action: "take-loan" }, world)
    ).toEqual({ kind: "rejected", reason: "incarcerated" });
    expect(
      step(jailedState, { kind: "move-region", toRegionId: asRegionId("vice-city") }, world)
    ).toEqual({ kind: "rejected", reason: "incarcerated" });

    // Same-month infinite job search blocked
    const unemployedAdult: GameState = {
      ...clean,
      lastJobSearchMonth: null,
      characters: {
        ...clean.characters,
        [player.id]: {
          ...player,
          regionId: asRegionId("port-gellhorn"),
          employment: { kind: "unemployed" }
        }
      },
      households: {
        ...clean.households,
        [player.householdId]: {
          ...playerHh,
          regionId: asRegionId("port-gellhorn")
        }
      }
    };
    const firstSearch = step(
      unemployedAdult,
      { kind: "perform-action", action: "seek-adult-employment" },
      world
    );
    expect(firstSearch.kind).toBe("accepted");
    if (firstSearch.kind !== "accepted") {
      return;
    }
    const afterFirst = firstSearch.transition.state;
    const secondSearchSameMonth = step(
      afterFirst,
      { kind: "perform-action", action: "seek-adult-employment" },
      world
    );
    expect(secondSearchSameMonth.kind).toBe("rejected");
    if (secondSearchSameMonth.kind === "rejected") {
      expect(["already-employed", "job-search-limit-reached"]).toContain(
        secondSearchSameMonth.reason
      );
    }

    // Retired / >= 65 player cannot seek employment
    const seniorState = advanceToAgeMonths(unemployedAdult, 65 * 12);
    if (seniorState.phase.kind !== "ended") {
      const seniorClean: GameState =
        seniorState.phase.kind === "awaiting-choice"
          ? { ...seniorState, phase: { kind: "advancing" } }
          : seniorState;
      const seniorPlayer = seniorClean.characters[seniorClean.playerId];
      if (seniorPlayer === undefined) {
        return;
      }
      const retiredUnemployed: GameState = {
        ...seniorClean,
        characters: {
          ...seniorClean.characters,
          [seniorPlayer.id]: {
            ...seniorPlayer,
            employment: {
              kind: "retired",
              retiredMonth: seniorClean.currentMonth,
              monthlyPensionCents: asCents(115000)
            }
          }
        }
      };
      expect(
        step(retiredUnemployed, { kind: "perform-action", action: "seek-adult-employment" }, world)
      ).toEqual({ kind: "rejected", reason: "retired" });
    }
  });

  it("maintains all invariants across arbitrary command sequences and keeps rejected commands pure", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }).filter((s) => s.trim().length > 0),
        fc.array(fc.integer({ min: 0, max: 12 }), { minLength: 20, maxLength: 50 }),
        (seed, opCodes) => {
          let state = initialize(seed, world);
          expect(validateGameState(state, world)).toEqual([]);

          for (const op of opCodes) {
            const player = state.characters[state.playerId];
            if (player === undefined) {
              throw new Error("Missing player");
            }
            const routes = world.routesFromRegion.get(player.regionId) ?? [];
            const cmd: Command = (() => {
              if (state.phase.kind === "awaiting-choice") {
                if (op % 4 === 0) {
                  return { kind: "advance", maxMonths: 1 };
                }
                const choiceId =
                  state.phase.encounter.availableChoiceIds[
                    op % state.phase.encounter.availableChoiceIds.length
                  ] ?? state.phase.encounter.availableChoiceIds[0];
                if (choiceId === undefined) {
                  throw new Error("Missing available choice");
                }
                return {
                  kind: "choose",
                  encounterId: state.phase.encounter.encounterId,
                  choiceId
                };
              }
              switch (op % 7) {
                case 0:
                case 1:
                  return { kind: "advance", maxMonths: 6 };
                case 2:
                  return { kind: "perform-action", action: "seek-adult-employment" };
                case 3:
                  return { kind: "perform-action", action: "take-loan" };
                case 4:
                  return { kind: "perform-action", action: "upgrade-housing" };
                case 5:
                  return { kind: "perform-action", action: "apply-benefits" };
                default:
                  return {
                    kind: "move-region",
                    toRegionId: asRegionId(routes[0]?.toRegionId ?? "vice-city")
                  };
              }
            })();

            const prevSnapshot = structuredClone(state);
            const res = step(state, cmd, world);
            if (res.kind === "rejected") {
              expect(state).toEqual(prevSnapshot);
            } else {
              state = res.transition.state;
              expect(validateGameState(state, world)).toEqual([]);
            }
          }
        }
      ),
      { numRuns: 15 }
    );
  });

  it("detects minor separation from living guardians and housing tier mismatches", () => {
    const adult = advanceToAgeMonths(initialize("inv-minor-guard-check", world), 220);
    if (adult.phase.kind === "ended") {
      return;
    }
    const cleanAdult: GameState =
      adult.phase.kind === "awaiting-choice" ? { ...adult, phase: { kind: "advancing" } } : adult;
    const player = cleanAdult.characters[cleanAdult.playerId];
    const hh = player !== undefined ? cleanAdult.households[player.householdId] : undefined;
    if (player === undefined || hh === undefined) {
      return;
    }

    const withChild = addChildToHousehold({
      characters: cleanAdult.characters,
      households: cleanAdult.households,
      relationships: cleanAdult.relationships,
      player,
      childName: "검증 자녀",
      month: cleanAdult.currentMonth
    });
    const separateHhId = asHouseholdId("hh-inv-separated-parent");
    const separatedState: GameState = {
      ...cleanAdult,
      characters: {
        ...withChild.characters,
        [player.id]: {
          ...player,
          householdId: separateHhId,
          housingTier: "one-bedroom"
        }
      },
      households: {
        ...withChild.households,
        [hh.id]: {
          ...hh,
          memberIds: hh.memberIds.filter((id) => id !== player.id).concat(withChild.child.id),
          guardianIds: hh.guardianIds.filter((id) => id !== player.id)
        },
        [separateHhId]: {
          id: separateHhId,
          regionId: player.regionId,
          housingTypeKey: "housingTier.studio-rental",
          memberIds: [player.id],
          guardianIds: [],
          cashCents: asCents(0),
          arrearsCents: asCents(0),
          monthlyIncomeCents: asCents(0),
          monthlyEssentialCostCents: asCents(135000)
        }
      }
    };
    const violations = validateGameState(separatedState, world).map((v) => v.code);
    expect(violations).toContain("minor-separated-from-living-guardian");
    expect(violations).toContain("household-housing-tier-mismatch");

    const minorOrigin = initialize("inv-minor-no-adult", world);
    const minorPlayer = minorOrigin.characters[minorOrigin.playerId];
    const minorHh = minorPlayer !== undefined ? minorOrigin.households[minorPlayer.householdId] : undefined;
    if (minorPlayer !== undefined && minorHh !== undefined) {
      const archivedGuardians = Object.fromEntries(
        Object.entries(minorOrigin.characters).map(([id, char]) => {
          if (minorHh.guardianIds.includes(char.id)) {
            return [
              id,
              {
                ...char,
                resolution: "archived" as const,
                survival: {
                  kind: "deceased" as const,
                  deathMonth: minorOrigin.currentMonth,
                  causeKey: "death.cause.aging"
                }
              }
            ];
          }
          return [id, char];
        })
      );
      const strandedMinorState: GameState = {
        ...minorOrigin,
        characters: archivedGuardians,
        households: {
          ...minorOrigin.households,
          [minorHh.id]: {
            ...minorHh,
            guardianIds: []
          }
        }
      };
      const strandedViolations = validateGameState(strandedMinorState, world).map((v) => v.code);
      expect(strandedViolations).toContain("minor-without-household-adult");
      expect(strandedViolations).toContain("minor-player-without-household-guardian");
    }
  });
});
