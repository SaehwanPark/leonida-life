import type { LoadedWorld } from "../content/worldLoader.js";
import type { Character } from "../domain/character.js";
import type { Organization, RegionState, SharedShockRecord } from "../domain/world.js";
import { asCents, clampUnit, deriveAgeMonths, deriveAgeYears, type MonthIndex } from "../domain/types.js";
import { deriveEducationStageForAge } from "./development.js";
import {
  DEFAULT_HEALTH_STATE,
  DEFAULT_RETIREMENT_PENSION_CENTS,
  applyBudgetSettlement,
  calculateCountableMonthlyIncomeCents,
  calculateOutOfPocketMedicalCostCents,
  healthMortalityMultiplier,
  selectEligibleOccupations,
  stepCharacterHealth
} from "./economy.js";
import {
  annualToMonthlyProbability,
  deriveScopedRng,
  sampleBernoulli,
  type Pcg32State
} from "./prng.js";

const NPC_RETIREMENT_AGE_YEARS = 65;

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
): Readonly<
  { ok: true; organization: Organization } | { ok: false; reason: "no-anonymous-slot" | "already-known" }
> {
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

function releaseNpcOrgSlot(
  character: Character,
  organizations: Readonly<Record<string, Organization>>
): Readonly<Record<string, Organization>> {
  if (
    character.employment.kind !== "employed" ||
    character.employment.employerOrgId === undefined
  ) {
    return organizations;
  }
  const org = organizations[character.employment.employerOrgId];
  if (org === undefined) {
    return organizations;
  }
  const released = releaseEmployeeFromOrganization(org, character.id);
  if (released === org) {
    return organizations;
  }
  return {
    ...organizations,
    [org.id]: released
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

export type NpcMonthlyStepResult = Readonly<{
  character: Character;
  nextRng: Pcg32State;
  organizations: Readonly<Record<string, Organization>>;
  diedThisMonth: boolean;
  retiredThisMonth: boolean;
  healthChangedThisMonth: boolean;
  causeKey: string | null;
}>;

/**
 * Shared single-month transition for both active NPCs and dormant NPC catch-up:
 * advances age/education stage, handles retirement at 65, updates health &
 * medical costs, applies independent living costs + shared shocks, and
 * evaluates regional mortality.
 */
export function stepNpcSingleMonth(
  npc: Character,
  monthIdx: MonthIndex,
  world: LoadedWorld,
  rng: Pcg32State,
  organizations: Readonly<Record<string, Organization>> = {},
  sharedShockCostDeltaCents: number = 0,
  settleIndependentFinances: boolean = true,
  regionDemandIndex: number = 1.0,
  allowEmploymentSearch: boolean = settleIndependentFinances,
  scopedSeed?: string
): NpcMonthlyStepResult {
  if (npc.survival.kind === "deceased") {
    return {
      character: { ...npc, resolution: "archived" },
      nextRng: rng,
      organizations,
      diedThisMonth: false,
      retiredThisMonth: false,
      healthChangedThisMonth: false,
      causeKey: null
    };
  }

  let nextOrgs = organizations;
  let updatedNpc = npc;
  let nextRng = rng;
  const ageMonths = deriveAgeMonths(npc.birthMonth, monthIdx);
  const ageYears = deriveAgeYears(npc.birthMonth, monthIdx);
  const nextEducation = deriveEducationStageForAge(npc.educationStage, ageMonths);
  let retiredThisMonth = false;

  const healthRng =
    scopedSeed !== undefined && updatedNpc.health.condition === "healthy"
      ? deriveScopedRng(scopedSeed, `npc:${npc.id}:health`, monthIdx)
      : nextRng;
  const healthStep = stepCharacterHealth(
    updatedNpc.health,
    ageYears,
    (updatedNpc.arrearsCents as number) > 0,
    healthRng
  );
  if (scopedSeed === undefined) {
    nextRng = healthStep.nextRng;
  }
  updatedNpc = {
    ...updatedNpc,
    health: healthStep.health
  };

  if (ageYears >= NPC_RETIREMENT_AGE_YEARS && updatedNpc.employment.kind === "employed") {
    nextOrgs = releaseNpcOrgSlot(updatedNpc, nextOrgs);
    updatedNpc = {
      ...updatedNpc,
      employment: {
        kind: "retired",
        retiredMonth: monthIdx,
        monthlyPensionCents: asCents(DEFAULT_RETIREMENT_PENSION_CENTS)
      }
    };
    retiredThisMonth = true;
  } else if (
    ageYears >= 18 &&
    ageYears < NPC_RETIREMENT_AGE_YEARS &&
    updatedNpc.employment.kind === "unemployed" &&
    updatedNpc.incarceratedMonthsRemaining === 0 &&
    allowEmploymentSearch
  ) {
    const hireProb = clampUnit(0.06 * Math.max(0.5, regionDemandIndex) * updatedNpc.health.functionalCapacity);
    const empRng =
      scopedSeed !== undefined
        ? deriveScopedRng(scopedSeed, `npc:${npc.id}:employment`, monthIdx)
        : nextRng;
    const jobRoll = sampleBernoulli(empRng, hireProb);
    if (scopedSeed === undefined) {
      nextRng = jobRoll.next;
    }
    if (jobRoll.value) {
      const regionOccs = world.pack.occupations.filter((o) => {
        if (o.employerOrgId === undefined) {
          return true;
        }
        const empOrg = nextOrgs[o.employerOrgId];
        return (
          empOrg !== undefined &&
          empOrg.status === "operating" &&
          empOrg.regionId === updatedNpc.regionId &&
          getTotalOccupiedSlots(empOrg) < empOrg.capacity
        );
      });
      const eligible = selectEligibleOccupations(regionOccs, updatedNpc);
      const targetOcc = eligible[0];
      if (targetOcc !== undefined) {
        const specificOrg =
          targetOcc.employerOrgId !== undefined ? nextOrgs[targetOcc.employerOrgId] : undefined;
        const candidateOrgId =
          specificOrg !== undefined
            ? specificOrg.id
            : Object.keys(nextOrgs)
                .sort()
                .find((oid) => {
                  const o = nextOrgs[oid];
                  return (
                    o !== undefined &&
                    o.status === "operating" &&
                    o.regionId === updatedNpc.regionId &&
                    getTotalOccupiedSlots(o) < o.capacity
                  );
                });
        const targetOrg = candidateOrgId !== undefined ? nextOrgs[candidateOrgId] : undefined;
        if (targetOrg !== undefined) {
          const hireRes = hireEmployeeIntoOrganization(targetOrg, updatedNpc.id);
          if (hireRes.ok) {
            nextOrgs = { ...nextOrgs, [targetOrg.id]: hireRes.organization };
            updatedNpc = {
              ...updatedNpc,
              employment: {
                kind: "employed",
                occupationId: targetOcc.id,
                employerNameKey: targetOrg.nameKey,
                employerOrgId: targetOrg.id,
                monthlyWageCents: asCents(targetOcc.monthlyWageCents),
                startedMonth: monthIdx
              }
            };
          }
        } else if (targetOcc.employerOrgId === undefined) {
          updatedNpc = {
            ...updatedNpc,
            employment: {
              kind: "employed",
              occupationId: targetOcc.id,
              employerNameKey: targetOcc.employerNameKey,
              monthlyWageCents: asCents(targetOcc.monthlyWageCents),
              startedMonth: monthIdx
            }
          };
        }
      }
    }
  }

  const region = world.regionsById.get(updatedNpc.regionId);
  if (settleIndependentFinances && ageMonths >= 216) {
    const baseCost = region?.adultMonthlyEssentialCostCents ?? 135000;
    const medCost = calculateOutOfPocketMedicalCostCents(
      updatedNpc.health,
      updatedNpc.benefits.healthSubsidyActive
    ) as number;
    const totalCost = Math.max(0, baseCost + medCost + sharedShockCostDeltaCents);
    const baseIncome = calculateCountableMonthlyIncomeCents(updatedNpc) as number;
    const effectiveIncome =
      updatedNpc.employment.kind === "employed" && updatedNpc.health.functionalCapacity < 0.7
        ? Math.round(baseIncome * updatedNpc.health.functionalCapacity)
        : baseIncome;
    const settled = applyBudgetSettlement(
      updatedNpc.cashCents,
      asCents(effectiveIncome),
      asCents(totalCost),
      updatedNpc.arrearsCents
    );
    updatedNpc = {
      ...updatedNpc,
      cashCents: settled.nextCashCents,
      arrearsCents: settled.nextArrearsCents
    };
  }

  const band =
    region?.annualMortalityByAgeBand.find(
      (b) => ageYears >= b.minAgeYears && ageYears <= b.maxAgeYearsInclusive
    ) ?? region?.annualMortalityByAgeBand[region.annualMortalityByAgeBand.length - 1];

  if (band !== undefined) {
    const baseMonthlyProb = annualToMonthlyProbability(band.annualProbability);
    const monthlyProb = clampUnit(baseMonthlyProb * healthMortalityMultiplier(updatedNpc.health));
    const mortalityRng =
      scopedSeed !== undefined
        ? deriveScopedRng(scopedSeed, `npc:${npc.id}:mortality`, monthIdx)
        : nextRng;
    const roll = sampleBernoulli(mortalityRng, monthlyProb);
    if (scopedSeed === undefined) {
      nextRng = roll.next;
    }
    if (roll.value) {
      nextOrgs = releaseNpcOrgSlot(updatedNpc, nextOrgs);
      return {
        character: {
          ...updatedNpc,
          educationStage: nextEducation,
          resolution: "archived",
          health: { ...DEFAULT_HEALTH_STATE },
          incarceratedMonthsRemaining: 0,
          lastUpdatedMonth: monthIdx,
          survival: {
            kind: "deceased",
            deathMonth: monthIdx,
            causeKey: band.causeKey
          }
        },
        nextRng,
        organizations: nextOrgs,
        diedThisMonth: true,
        retiredThisMonth,
        healthChangedThisMonth: healthStep.changed,
        causeKey: band.causeKey
      };
    }
  }

  return {
    character: {
      ...updatedNpc,
      educationStage: nextEducation,
      lastUpdatedMonth: monthIdx
    },
    nextRng,
    organizations: nextOrgs,
    diedThisMonth: false,
    retiredThisMonth,
    healthChangedThisMonth: healthStep.changed,
    causeKey: null
  };
}

/**
 * NPC-01: Reactivates a dormant NPC at targetMonth using the same monthly
 * survival/retirement/shock rules as active NPCs, advancing from
 * lastUpdatedMonth + 1 to avoid duplicate shocks and never resurrecting deceased NPCs.
 */
export function reactivateNpc(
  npc: Character,
  targetMonth: MonthIndex,
  world: LoadedWorld,
  rng: Pcg32State,
  appliedShocks: readonly SharedShockRecord[] = [],
  organizations: Readonly<Record<string, Organization>> = {},
  scopedSeed?: string
): Readonly<{
  character: Character;
  nextRng: Pcg32State;
  organizations: Readonly<Record<string, Organization>>;
  shocksAppliedCount: number;
}> {
  if (npc.survival.kind === "deceased") {
    return {
      character: { ...npc, resolution: "archived" },
      nextRng: rng,
      organizations,
      shocksAppliedCount: 0
    };
  }
  const startRaw = npc.lastUpdatedMonth as number;
  const endRaw = targetMonth as number;
  if (startRaw >= endRaw) {
    return {
      character: { ...npc, resolution: "active" },
      nextRng: rng,
      organizations,
      shocksAppliedCount: 0
    };
  }

  const shockCostByMonth = new Map<number, number>();
  for (const shock of appliedShocks) {
    const mRaw = shock.month as number;
    if (shock.regionId === npc.regionId && mRaw > startRaw && mRaw <= endRaw) {
      shockCostByMonth.set(
        mRaw,
        (shockCostByMonth.get(mRaw) ?? 0) + (shock.householdCostDeltaCents as number)
      );
    }
  }

  let currentNpc = npc;
  let currentRng = rng;
  let currentOrgs = organizations;
  let shocksAppliedCount = 0;

  for (let m = startRaw + 1; m <= endRaw; m += 1) {
    const shockDelta = shockCostByMonth.get(m) ?? 0;
    if (shockDelta !== 0) {
      shocksAppliedCount += 1;
    }
    // Retroactive catch-up must not hire into present-day organizations out of historical order.
    const stepRes = stepNpcSingleMonth(
      currentNpc,
      m as MonthIndex,
      world,
      currentRng,
      currentOrgs,
      shockDelta,
      true,
      1.0,
      false,
      scopedSeed
    );
    currentNpc = stepRes.character;
    currentRng = stepRes.nextRng;
    currentOrgs = stepRes.organizations;
    if (stepRes.diedThisMonth) {
      return {
        character: currentNpc,
        nextRng: currentRng,
        organizations: currentOrgs,
        shocksAppliedCount
      };
    }
  }

  return {
    character: {
      ...currentNpc,
      resolution: "active",
      lastUpdatedMonth: targetMonth
    },
    nextRng: currentRng,
    organizations: currentOrgs,
    shocksAppliedCount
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

/**
 * Updates non-player operating staffing and closed organization recovery
 * in response to regional economic demand without breaking slot capacity invariants.
 */
export function stepNonPlayerOrganizationLifecycle(
  org: Organization,
  regionalDemandIndex: number,
  rngState: Pcg32State
): Readonly<{
  organization: Organization;
  reopenedThisMonth: boolean;
  nextRng: Pcg32State;
}> {
  if (org.status === "closed") {
    if (regionalDemandIndex < 0.96) {
      return { organization: org, reopenedThisMonth: false, nextRng: rngState };
    }
    const reopenRoll = sampleBernoulli(rngState, 0.015);
    if (!reopenRoll.value) {
      return { organization: org, reopenedThisMonth: false, nextRng: reopenRoll.next };
    }
    const starterStaff = Math.max(0, Math.min(org.capacity, Math.floor(org.capacity * 0.4)));
    return {
      organization: {
        ...org,
        status: "operating",
        resolution: "active",
        anonymousMemberCount: starterStaff
      },
      reopenedThisMonth: true,
      nextRng: reopenRoll.next
    };
  }

  const maxAnonymous = Math.max(0, org.capacity - org.knownMemberIds.length);
  const targetUtilization = Math.max(0.45, Math.min(0.92, 0.65 + (regionalDemandIndex - 1.0) * 0.6));
  const targetAnonymous = Math.max(
    0,
    Math.min(maxAnonymous, Math.floor(org.capacity * targetUtilization) - org.knownMemberIds.length)
  );
  if (org.anonymousMemberCount < targetAnonymous) {
    const hireRoll = sampleBernoulli(rngState, 0.15);
    return {
      organization: hireRoll.value
        ? { ...org, anonymousMemberCount: Math.min(maxAnonymous, org.anonymousMemberCount + 1) }
        : org,
      reopenedThisMonth: false,
      nextRng: hireRoll.next
    };
  }
  if (org.anonymousMemberCount > targetAnonymous) {
    const layOffRoll = sampleBernoulli(rngState, 0.15);
    return {
      organization: layOffRoll.value
        ? { ...org, anonymousMemberCount: Math.max(0, org.anonymousMemberCount - 1) }
        : org,
      reopenedThisMonth: false,
      nextRng: layOffRoll.next
    };
  }
  return { organization: org, reopenedThisMonth: false, nextRng: rngState };
}
