import type { LoadedWorld } from "../content/worldLoader.js";
import type { Character } from "../domain/character.js";
import type { Organization, RegionState } from "../domain/world.js";
import { deriveAgeYears, type MonthIndex } from "../domain/types.js";
import { annualToMonthlyProbability, sampleBernoulli, type Pcg32State } from "./prng.js";

export function getTotalOccupiedSlots(org: Organization): number {
  return org.knownMemberIds.length + org.anonymousMemberCount;
}

/**
 * POP-01: Aggregate background population already represents both anonymous and
 * instantiated individuals in the region; instantiating an individual does NOT add to it.
 */
export function getRegionPopulationTotal(regionState: RegionState): number {
  return regionState.backgroundPopulation;
}

/**
 * ORG-01: Instantiates an existing anonymous employee slot into a known individual
 * without increasing total occupied slots (known + anonymous <= capacity).
 */
export function instantiateAnonymousEmployee(
  org: Organization,
  employeeId: Character["id"]
): Readonly<{ ok: true; organization: Organization } | { ok: false; reason: "no-anonymous-slot" | "already-known" }> {
  if (org.knownMemberIds.includes(employeeId)) {
    return { ok: false, reason: "already-known" };
  }
  if (org.anonymousMemberCount <= 0) {
    return { ok: false, reason: "no-anonymous-slot" };
  }
  const updated: Organization = {
    ...org,
    knownMemberIds: [...org.knownMemberIds, employeeId],
    anonymousMemberCount: org.anonymousMemberCount - 1
  };
  return { ok: true, organization: updated };
}

/**
 * Hires a new employee into an operating organization using a vacant slot
 * (known + anonymous < capacity), distinct from converting an anonymous slot.
 */
export function hireEmployeeIntoOrganization(
  org: Organization,
  employeeId: Character["id"]
): Readonly<
  | { ok: true; organization: Organization }
  | { ok: false; reason: "organization-closed" | "already-known" | "no-vacant-slot" }
> {
  if (org.status !== "operating") {
    return { ok: false, reason: "organization-closed" };
  }
  if (org.knownMemberIds.includes(employeeId)) {
    return { ok: false, reason: "already-known" };
  }
  if (getTotalOccupiedSlots(org) >= org.capacity) {
    return { ok: false, reason: "no-vacant-slot" };
  }
  return {
    ok: true,
    organization: {
      ...org,
      knownMemberIds: [...org.knownMemberIds, employeeId]
    }
  };
}

/**
 * Releases a known employee slot from an organization without creating an anonymous worker.
 */
export function releaseEmployeeFromOrganization(
  org: Organization,
  employeeId: Character["id"]
): Organization {
  if (!org.knownMemberIds.includes(employeeId)) {
    return org;
  }
  return {
    ...org,
    knownMemberIds: org.knownMemberIds.filter((id) => id !== employeeId)
  };
}

export function setNpcDormant(npc: Character, currentMonth: MonthIndex): Character {
  if (npc.survival.kind === "deceased") {
    return {
      ...npc,
      resolution: "archived",
      lastUpdatedMonth: currentMonth
    };
  }
  return {
    ...npc,
    resolution: "dormant",
    lastUpdatedMonth: currentMonth
  };
}

/**
 * NPC-01: Reactivates a dormant NPC at targetMonth, preserving ID, origin, and
 * established facts, advancing age consistently, and never resurrecting deceased NPCs.
 */
export function reactivateNpc(
  npc: Character,
  targetMonth: MonthIndex,
  world: LoadedWorld,
  rng: Pcg32State
): Readonly<{ character: Character; nextRng: Pcg32State }> {
  if (npc.survival.kind === "deceased") {
    return {
      character: { ...npc, resolution: "archived" },
      nextRng: rng
    };
  }
  if ((npc.lastUpdatedMonth as number) >= (targetMonth as number)) {
    return {
      character: { ...npc, resolution: "active" },
      nextRng: rng
    };
  }

  let currentRng = rng;
  const region = world.regionsById.get(npc.regionId);
  const startRaw = npc.lastUpdatedMonth as number;
  const endRaw = targetMonth as number;

  for (let m = startRaw + 1; m <= endRaw; m += 1) {
    const monthIdx = m as MonthIndex;
    const ageYears = deriveAgeYears(npc.birthMonth, monthIdx);
    const band =
      region?.annualMortalityByAgeBand.find(
        (b) => ageYears >= b.minAgeYears && ageYears <= b.maxAgeYearsInclusive
      ) ?? region?.annualMortalityByAgeBand[region.annualMortalityByAgeBand.length - 1];
    if (band !== undefined) {
      const monthlyProb = annualToMonthlyProbability(band.annualProbability);
      const roll = sampleBernoulli(currentRng, monthlyProb);
      currentRng = roll.next;
      if (roll.value) {
        return {
          character: {
            ...npc,
            resolution: "archived",
            lastUpdatedMonth: monthIdx,
            survival: {
              kind: "deceased",
              deathMonth: monthIdx,
              causeKey: band.causeKey
            }
          },
          nextRng: currentRng
        };
      }
    }
  }

  return {
    character: {
      ...npc,
      resolution: "active",
      lastUpdatedMonth: targetMonth
    },
    nextRng: currentRng
  };
}

export function closeOrganizationAndPropagate(
  org: Organization,
  characters: Readonly<Record<string, Character>>
): Readonly<{
  organization: Organization;
  characters: Readonly<Record<string, Character>>;
  affectedMemberIds: readonly Character["id"][];
}> {
  if (org.status === "closed") {
    return { organization: org, characters, affectedMemberIds: [] };
  }

  const nextCharacters: Record<string, Character> = { ...characters };
  const affectedMemberIds: Character["id"][] = [];

  for (const memberId of org.knownMemberIds) {
    const member = nextCharacters[memberId];
    if (
      member !== undefined &&
      member.employment.kind === "employed" &&
      member.employment.employerOrgId === org.id
    ) {
      nextCharacters[memberId] = {
        ...member,
        employment: { kind: "unemployed" }
      };
      affectedMemberIds.push(memberId);
    }
  }

  return {
    organization: {
      ...org,
      status: "closed",
      resolution: "archived",
      knownMemberIds: []
    },
    characters: nextCharacters,
    affectedMemberIds
  };
}
