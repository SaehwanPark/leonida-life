import type { LoadedWorld } from "../content/worldLoader.js";
import type {
  BirthContext,
  CarePlacement,
  CareType,
  Character,
  CharacterAttributes,
  EmploymentStatus,
  Household,
  HousingTier,
  Relationship,
  RelationshipKind
} from "../domain/character.js";
import type { DomainEvent } from "../domain/events.js";
import {
  addCents,
  asCents,
  asCharacterId,
  asHouseholdId,
  clampUnit,
  deriveAgeMonths,
  deriveAgeYears,
  toMonthIndex,
  type Cents,
  type CharacterId,
  type HouseholdId,
  type MonthIndex,
  type Origin,
  type RegionId,
  type Resolution
} from "../domain/types.js";
import {
  DEFAULT_HEALTH_STATE,
  calculateCountableMonthlyIncomeCents,
  calculateSingleAdultBaselineCostCents,
  getOccupationQualificationFailure,
  hasOutOfHomeCareHistory
} from "./economy.js";
import type { Organization } from "../domain/world.js";
import {
  hireEmployeeIntoOrganization,
  releaseEmployeeFromOrganization
} from "./population.js";

export const RETIREMENT_AGE_YEARS = 65;

export type EmploymentTarget = Readonly<{
  occupationId: string;
  employerNameKey: string;
  employerOrgId?: string;
  monthlyWageCents: number;
}>;

export type EmploymentFailureReason =
  | "not-alive"
  | "incarcerated"
  | "underage"
  | "retired"
  | "missing-occupation"
  | "missing-education"
  | "missing-credential"
  | "missing-skill"
  | "barred-by-legal-record"
  | "organization-mismatch"
  | "missing-organization"
  | "organization-closed"
  | "region-mismatch"
  | "no-vacant-slot";

/**
 * Generates a deterministic collision-free ID by appending an incremental suffix
 * when the preferred prefix already exists in the map.
 */
export function allocateUniqueId<T extends string>(
  prefix: string,
  existing: Readonly<Record<string, unknown>>,
  wrap: (raw: string) => T
): T {
  if (!(prefix in existing)) {
    return wrap(prefix);
  }
  let suffix = 2;
  while (`${prefix}-${String(suffix)}` in existing) {
    suffix += 1;
  }
  return wrap(`${prefix}-${String(suffix)}`);
}

/**
 * Removes a character from their previous household (pruning the household if empty)
 * and places them into the target household, keeping bidirectional membership consistent.
 */
export function moveCharacterToHousehold(
  households: Readonly<Record<string, Household>>,
  characterId: CharacterId,
  fromHouseholdId: HouseholdId,
  nextHousehold: Household
): Readonly<Record<string, Household>> {
  let nextHouseholds: Record<string, Household> = { ...households };

  if (fromHouseholdId !== nextHousehold.id) {
    const oldHousehold = nextHouseholds[fromHouseholdId];
    if (oldHousehold !== undefined) {
      const remainingMembers = oldHousehold.memberIds.filter((id) => id !== characterId);
      const remainingGuardians = oldHousehold.guardianIds.filter((id) => id !== characterId);
      if (remainingMembers.length === 0) {
        nextHouseholds = Object.fromEntries(
          Object.entries(nextHouseholds).filter(([id]) => id !== fromHouseholdId)
        );
      } else {
        nextHouseholds[fromHouseholdId] = {
          ...oldHousehold,
          memberIds: remainingMembers,
          guardianIds: remainingGuardians
        };
      }
    }
  }

  const targetMembers = nextHousehold.memberIds.includes(characterId)
    ? nextHousehold.memberIds
    : [...nextHousehold.memberIds, characterId];

  nextHouseholds[nextHousehold.id] = {
    ...nextHousehold,
    memberIds: targetMembers
  };

  return nextHouseholds;
}

/**
 * Creates a single-person independent adult household for housing upgrades or migration.
 */
export function buildIndependentAdultHousehold(
  householdId: HouseholdId,
  playerId: CharacterId,
  regionId: RegionId,
  housingTier: HousingTier,
  monthlyEssentialCostCents: Cents
): Household {
  return {
    id: householdId,
    regionId,
    housingTypeKey: `housingTier.${housingTier}`,
    memberIds: [playerId],
    guardianIds: [],
    cashCents: asCents(0),
    arrearsCents: asCents(0),
    monthlyIncomeCents: asCents(0),
    monthlyEssentialCostCents
  };
}

/**
 * Constructs an independent NPC character without inheriting player birth context or state.
 */
export function createNpcCharacter(params: Readonly<{
  id: CharacterId;
  name: string;
  birthMonth: MonthIndex;
  origin: Origin;
  resolution: Resolution;
  lastUpdatedMonth: MonthIndex;
  regionId: RegionId;
  householdId: HouseholdId;
  birthContext?: BirthContext;
  carePlacement?: CarePlacement;
  housingTier?: HousingTier;
  attributes: CharacterAttributes;
  skills?: Readonly<Record<string, number>>;
  guardianIds?: readonly CharacterId[];
}>): Character {
  return {
    id: params.id,
    name: params.name,
    birthMonth: params.birthMonth,
    origin: params.origin,
    resolution: params.resolution,
    lastUpdatedMonth: params.lastUpdatedMonth,
    survival: { kind: "alive" },
    health: { ...DEFAULT_HEALTH_STATE },
    regionId: params.regionId,
    householdId: params.householdId,
    birthContext: params.birthContext ?? {
      kind: "general-population",
      originRegionId: params.regionId
    },
    carePlacement: params.carePlacement ?? { kind: "family" },
    educationStage: "graduated",
    housingTier: params.housingTier ?? "studio-rental",
    employment: { kind: "unemployed" },
    cashCents: asCents(0),
    savingsAssetsCents: asCents(0),
    arrearsCents: asCents(0),
    debts: [],
    credentials: [],
    training: null,
    business: null,
    benefits: {
      foodAssistanceActive: false,
      healthSubsidyActive: false,
      independentLivingSupportActive: false
    },
    legalRecordCount: 0,
    incarceratedMonthsRemaining: 0,
    attributes: params.attributes,
    skills: params.skills ?? {},
    guardianIds: params.guardianIds ?? []
  };
}

/**
 * Ensures an independent NPC has a valid single-member household in their region.
 */
export function ensureNpcIndependentHousehold(
  households: Readonly<Record<string, Household>>,
  npcId: CharacterId,
  regionId: RegionId,
  monthlyEssentialCostCents: Cents
): Readonly<{ householdId: HouseholdId; households: Readonly<Record<string, Household>> }> {
  const householdId = allocateUniqueId(`hh-npc-${npcId}`, households, asHouseholdId);
  const household: Household = {
    id: householdId,
    regionId,
    housingTypeKey: "housing.rental.small",
    memberIds: [npcId],
    guardianIds: [],
    cashCents: asCents(0),
    arrearsCents: asCents(0),
    monthlyIncomeCents: asCents(0),
    monthlyEssentialCostCents
  };
  return {
    householdId,
    households: {
      ...households,
      [householdId]: household
    }
  };
}

/**
 * Transitions a minor (and optional co-resident minor dependents) into an out-of-home care
 * household with a living caregiver while preserving original BirthContext facts.
 */
export function transitionMinorToCareHousehold(params: Readonly<{
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  relationships: readonly Relationship[];
  player: Character;
  fromHousehold: Household;
  coResidentMinorIds?: readonly CharacterId[];
  careType: CareType;
  housingTypeKey: string;
  monthlySupportCents: number;
  caregiverName: string;
  caregiverBirthYear: number;
  caregiverBirthMonth: number;
  month: MonthIndex;
  hhIdPrefix: string;
  caregiverIdPrefix: string;
}>): Readonly<{
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  relationships: readonly Relationship[];
  carePlacement: CarePlacement;
  careHouseholdId: HouseholdId;
  careGuardianId: CharacterId;
  event: DomainEvent;
}> {
  const {
    player,
    fromHousehold,
    careType,
    housingTypeKey,
    monthlySupportCents,
    caregiverName,
    caregiverBirthYear,
    caregiverBirthMonth,
    month
  } = params;

  const careHhId = allocateUniqueId(params.hhIdPrefix, params.households, asHouseholdId);
  const careGuardianId = allocateUniqueId(params.caregiverIdPrefix, params.characters, asCharacterId);
  const carePlacement: CarePlacement = {
    kind: "out-of-home-care",
    careType,
    enteredMonth: month
  };

  const nextCharacters: Record<string, Character> = { ...params.characters };
  nextCharacters[careGuardianId] = createNpcCharacter({
    id: careGuardianId,
    name: caregiverName,
    birthMonth: toMonthIndex(caregiverBirthYear, caregiverBirthMonth),
    origin: "procedural",
    resolution: "active",
    lastUpdatedMonth: month,
    regionId: player.regionId,
    householdId: careHhId,
    carePlacement: { kind: "family" },
    attributes: {
      problemSolving: 0.45,
      practical: 0.5,
      social: 0.48,
      selfRegulation: 0.52,
      physical: 0.48,
      creativity: 0.42
    }
  });

  const minorIdsToMove = [player.id, ...(params.coResidentMinorIds ?? [])];
  const memberIds: CharacterId[] = [...minorIdsToMove, careGuardianId];

  const careHousehold: Household = {
    id: careHhId,
    regionId: player.regionId,
    housingTypeKey,
    memberIds,
    guardianIds: [careGuardianId],
    cashCents: asCents(25000),
    arrearsCents: asCents(0),
    monthlyIncomeCents: asCents(monthlySupportCents),
    monthlyEssentialCostCents: fromHousehold.monthlyEssentialCostCents
  };

  let nextHouseholds = moveCharacterToHousehold(
    params.households,
    player.id,
    fromHousehold.id,
    careHousehold
  );
  for (const minorId of params.coResidentMinorIds ?? []) {
    const existingMinor = nextCharacters[minorId];
    if (existingMinor !== undefined) {
      nextHouseholds = moveCharacterToHousehold(
        nextHouseholds,
        minorId,
        existingMinor.householdId,
        careHousehold
      );
      nextCharacters[minorId] = {
        ...existingMinor,
        householdId: careHhId,
        carePlacement,
        guardianIds: [careGuardianId]
      };
    }
  }

  nextCharacters[player.id] = {
    ...player,
    householdId: careHhId,
    carePlacement,
    guardianIds: [careGuardianId]
  };

  const remainingFromHh = nextHouseholds[fromHousehold.id];
  const fromHasLivingMember =
    remainingFromHh !== undefined &&
    remainingFromHh.memberIds.some((mid) => nextCharacters[mid]?.survival.kind === "alive");
  const residualCashCents = (remainingFromHh?.cashCents ?? fromHousehold.cashCents) as number;
  if (!fromHasLivingMember && residualCashCents > 0) {
    const currentCareHh = nextHouseholds[careHhId] ?? careHousehold;
    nextHouseholds = {
      ...nextHouseholds,
      [careHhId]: {
        ...currentCareHh,
        cashCents: asCents((currentCareHh.cashCents as number) + residualCashCents)
      }
    };
  }
  if (remainingFromHh !== undefined && !fromHasLivingMember) {
    nextHouseholds = {
      ...nextHouseholds,
      [remainingFromHh.id]: {
        ...remainingFromHh,
        cashCents: asCents(0),
        arrearsCents: asCents(0),
        monthlyIncomeCents: asCents(0),
        monthlyEssentialCostCents: asCents(0)
      }
    };
  }

  let nextRelationships = upsertRelationship(params.relationships, {
    fromId: player.id,
    toId: careGuardianId,
    kind: "guardian",
    closenessDelta: 0.12,
    trustDelta: 0.18,
    month
  });
  for (const minorId of params.coResidentMinorIds ?? []) {
    nextRelationships = upsertRelationship(nextRelationships, {
      fromId: minorId,
      toId: careGuardianId,
      kind: "guardian",
      closenessDelta: 0.12,
      trustDelta: 0.18,
      month
    });
  }

  return {
    characters: nextCharacters,
    households: nextHouseholds,
    relationships: nextRelationships,
    carePlacement,
    careHouseholdId: careHhId,
    careGuardianId,
    event: {
      kind: "care-placement-changed",
      month,
      carePlacement,
      newHouseholdId: careHhId
    }
  };
}

/**
 * Releases any organization employee slot held by a character without changing employment status
 * (used e.g. upon death where finalEmployment is preserved for LifeSummary).
 */
export function releaseCharacterOrganizationMembership(
  character: Character,
  organizations: Readonly<Record<string, Organization>>
): Readonly<Record<string, Organization>> {
  let nextOrgs = organizations;
  if (
    character.employment.kind === "employed" &&
    character.employment.employerOrgId !== undefined
  ) {
    const org = nextOrgs[character.employment.employerOrgId];
    if (org !== undefined) {
      const updatedOrg = releaseEmployeeFromOrganization(org, character.id);
      if (updatedOrg !== org) {
        nextOrgs = {
          ...nextOrgs,
          [org.id]: updatedOrg
        };
      }
    }
  }
  return nextOrgs;
}

/**
 * Unified domain transition for ending active employment (unemployment, incarceration,
 * region migration, or retirement), cleaning up organization slot membership.
 */
export function terminateCharacterEmployment(
  character: Character,
  organizations: Readonly<Record<string, Organization>>,
  month: MonthIndex,
  nextStatus:
    | Readonly<{ kind: "unemployed" }>
    | Readonly<{ kind: "retired"; retiredMonth: MonthIndex; monthlyPensionCents: Cents }>
): Readonly<{
  character: Character;
  organizations: Readonly<Record<string, Organization>>;
  event: DomainEvent | null;
}> {
  const nextOrganizations = releaseCharacterOrganizationMembership(character, organizations);
  if (character.employment.kind === nextStatus.kind) {
    return { character, organizations: nextOrganizations, event: null };
  }
  const updatedCharacter: Character = {
    ...character,
    employment: nextStatus
  };
  return {
    character: updatedCharacter,
    organizations: nextOrganizations,
    event: {
      kind: "employment-changed",
      month,
      status: nextStatus
    }
  };
}

/**
 * Validates whether a character can accept an employment target in their current state.
 */
export function checkEmploymentEligibility(
  character: Character,
  target: EmploymentTarget,
  month: MonthIndex,
  world: LoadedWorld,
  organizations: Readonly<Record<string, Organization>>
): Readonly<{ ok: true } | { ok: false; reason: EmploymentFailureReason }> {
  if (character.survival.kind !== "alive") {
    return { ok: false, reason: "not-alive" };
  }
  if (character.incarceratedMonthsRemaining > 0) {
    return { ok: false, reason: "incarcerated" };
  }
  const ageYears = deriveAgeYears(character.birthMonth, month);
  if (ageYears < 18) {
    return { ok: false, reason: "underage" };
  }
  if (ageYears >= RETIREMENT_AGE_YEARS || character.employment.kind === "retired") {
    return { ok: false, reason: "retired" };
  }
  const occDef = world.occupationsById.get(target.occupationId);
  if (occDef === undefined) {
    return { ok: false, reason: "missing-occupation" };
  }
  const qualFailure = getOccupationQualificationFailure(occDef, character);
  if (qualFailure !== null) {
    return { ok: false, reason: qualFailure };
  }
  if (occDef.employerOrgId !== undefined && target.employerOrgId !== occDef.employerOrgId) {
    return { ok: false, reason: "organization-mismatch" };
  }

  if (target.employerOrgId !== undefined) {
    const org = organizations[target.employerOrgId];
    if (org === undefined) {
      return { ok: false, reason: "missing-organization" };
    }
    if (org.status !== "operating") {
      return { ok: false, reason: "organization-closed" };
    }
    if (org.regionId !== character.regionId) {
      return { ok: false, reason: "region-mismatch" };
    }
    const alreadyMemberOfTarget =
      character.employment.kind === "employed" &&
      character.employment.employerOrgId === org.id &&
      org.knownMemberIds.includes(character.id);
    if (!alreadyMemberOfTarget && org.knownMemberIds.length + org.anonymousMemberCount >= org.capacity) {
      return { ok: false, reason: "no-vacant-slot" };
    }
  }

  return { ok: true };
}

/**
 * Unified domain transition for starting or switching employment.
 * Validates eligibility/region/status/capacity and releases any prior organization slot.
 */
export function assignCharacterEmployment(
  character: Character,
  target: EmploymentTarget,
  month: MonthIndex,
  world: LoadedWorld,
  organizations: Readonly<Record<string, Organization>>
): Readonly<
  | {
      ok: true;
      character: Character;
      organizations: Readonly<Record<string, Organization>>;
      event: DomainEvent;
    }
  | {
      ok: false;
      reason: EmploymentFailureReason;
    }
> {
  const eligibility = checkEmploymentEligibility(character, target, month, world, organizations);
  if (!eligibility.ok) {
    return eligibility;
  }

  let nextOrganizations = organizations;
  const previousOrgId =
    character.employment.kind === "employed" ? character.employment.employerOrgId : undefined;
  const keepingSameOrgSlot =
    previousOrgId !== undefined &&
    previousOrgId === target.employerOrgId &&
    nextOrganizations[previousOrgId]?.knownMemberIds.includes(character.id) === true;

  if (previousOrgId !== undefined && !keepingSameOrgSlot) {
    nextOrganizations = releaseCharacterOrganizationMembership(character, nextOrganizations);
  }

  if (target.employerOrgId !== undefined && !keepingSameOrgSlot) {
    const targetOrg = nextOrganizations[target.employerOrgId];
    if (targetOrg === undefined) {
      return { ok: false, reason: "missing-organization" };
    }
    const hireResult = hireEmployeeIntoOrganization(targetOrg, character.id);
    if (!hireResult.ok) {
      return {
        ok: false,
        reason:
          hireResult.reason === "organization-closed"
            ? "organization-closed"
            : "no-vacant-slot"
      };
    }
    nextOrganizations = {
      ...nextOrganizations,
      [targetOrg.id]: hireResult.organization
    };
  }

  const nextStatus: EmploymentStatus = {
    kind: "employed",
    occupationId: target.occupationId,
    employerNameKey: target.employerNameKey,
    ...(target.employerOrgId !== undefined ? { employerOrgId: target.employerOrgId } : {}),
    monthlyWageCents: asCents(target.monthlyWageCents),
    startedMonth: month
  };

  return {
    ok: true,
    character: {
      ...character,
      employment: nextStatus
    },
    organizations: nextOrganizations,
    event: {
      kind: "employment-changed",
      month,
      status: nextStatus
    }
  };
}

/**
 * Updates or inserts a directional relationship (`fromId -> toId`), clamping closeness and trust in [0, 1].
 */
export type RelationshipObservationState = Readonly<{
  isLocallyObservable: boolean;
  isRemoteUnobserved: boolean;
  knownAlive: boolean;
  knownDeceased: boolean;
}>;

/**
 * Returns true when a character shares the player's household or active region.
 */
export function isLocallyObservableTarget(player: Character, target: Character): boolean {
  return (
    target.householdId === player.householdId ||
    (target.regionId === player.regionId && target.resolution !== "dormant")
  );
}

/**
 * Evaluates what the player currently knows about a relationship target's survival and details
 * without leaking unobserved remote deaths or status transitions.
 */
export function getRelationshipObservationState(
  player: Character,
  rel: Relationship,
  characters: Readonly<Record<string, Character>>
): RelationshipObservationState {
  const target = characters[rel.toId];
  if (target === undefined) {
    return {
      isLocallyObservable: false,
      isRemoteUnobserved: false,
      knownAlive: false,
      knownDeceased: rel.knownSurvival === "deceased"
    };
  }
  const locallyObservable = isLocallyObservableTarget(player, target);
  if (locallyObservable) {
    const knownDeceased = target.survival.kind === "deceased";
    return {
      isLocallyObservable: true,
      isRemoteUnobserved: false,
      knownAlive: !knownDeceased,
      knownDeceased
    };
  }
  const knownDeceased = rel.knownSurvival === "deceased";
  return {
    isLocallyObservable: false,
    isRemoteUnobserved: !knownDeceased,
    knownAlive: !knownDeceased,
    knownDeceased
  };
}

/**
 * Returns true when the player knows (or believes based on last observation) the target is alive.
 */
export function isRelationshipTargetKnownAlive(
  player: Character,
  rel: Relationship,
  characters: Readonly<Record<string, Character>>
): boolean {
  return getRelationshipObservationState(player, rel, characters).knownAlive;
}

/**
 * Records explicit player observation of a relationship target's survival at observedMonth.
 */
export function recordRelationshipObservation(
  relationships: readonly Relationship[],
  params: Readonly<{
    playerId: CharacterId;
    targetId: CharacterId;
    knownSurvival: "alive" | "deceased";
    observedMonth: MonthIndex;
  }>
): readonly Relationship[] {
  return relationships.map((rel) => {
    const isDirect = rel.fromId === params.playerId && rel.toId === params.targetId;
    const isReciprocal = rel.fromId === params.targetId && rel.toId === params.playerId;
    if (!isDirect && !isReciprocal) {
      return rel;
    }
    if (
      rel.knownSurvival === params.knownSurvival &&
      rel.lastObservedMonth === params.observedMonth
    ) {
      return rel;
    }
    return {
      ...rel,
      knownSurvival: params.knownSurvival,
      lastObservedMonth: params.observedMonth
    };
  });
}

export function upsertRelationship(
  relationships: readonly Relationship[],
  params: Readonly<{
    fromId: CharacterId;
    toId: CharacterId;
    kind?: RelationshipKind;
    closenessDelta?: number;
    trustDelta?: number;
    month: MonthIndex;
    knownSurvival?: "alive" | "deceased";
    lastObservedMonth?: MonthIndex;
  }>
): readonly Relationship[] {
  if (params.fromId === params.toId) {
    return relationships;
  }
  const existingIdx = relationships.findIndex(
    (r) => r.fromId === params.fromId && r.toId === params.toId
  );
  if (existingIdx >= 0) {
    const prev = relationships[existingIdx];
    if (prev === undefined) {
      return relationships;
    }
    const nextKnownSurvival = params.knownSurvival ?? prev.knownSurvival;
    const nextObservedMonth = params.lastObservedMonth ?? prev.lastObservedMonth;
    const updated: Relationship = {
      ...prev,
      kind: params.kind ?? prev.kind,
      closeness: clampUnit(prev.closeness + (params.closenessDelta ?? 0)),
      trust: clampUnit(prev.trust + (params.trustDelta ?? 0)),
      lastInteractionMonth: params.month,
      ...(nextKnownSurvival !== undefined ? { knownSurvival: nextKnownSurvival } : {}),
      ...(nextObservedMonth !== undefined ? { lastObservedMonth: nextObservedMonth } : {})
    };
    return relationships.map((r, idx) => (idx === existingIdx ? updated : r));
  }

  let relId = `rel-${params.fromId}-${params.toId}`;
  let suffix = 2;
  while (relationships.some((r) => r.id === relId)) {
    relId = `rel-${params.fromId}-${params.toId}-${String(suffix)}`;
    suffix += 1;
  }

  return [
    ...relationships,
    {
      id: relId,
      fromId: params.fromId,
      toId: params.toId,
      kind: params.kind ?? "acquaintance",
      closeness: clampUnit(0.5 + (params.closenessDelta ?? 0)),
      trust: clampUnit(0.5 + (params.trustDelta ?? 0)),
      lastInteractionMonth: params.month,
      ...(params.knownSurvival !== undefined ? { knownSurvival: params.knownSurvival } : {}),
      ...(params.lastObservedMonth !== undefined
        ? { lastObservedMonth: params.lastObservedMonth }
        : {})
    }
  ];
}

/**
 * Returns true when a household is a childhood origin or out-of-home care household
 * rather than an independent or joint adult household.
 */
export function isOriginOrCareHousehold(household: Household): boolean {
  return household.guardianIds.length > 0 || household.id === "hh-origin";
}

/**
 * Transitions a character's CarePlacement into independent-adult status once leaving
 * childhood origin/care households while preserving out-of-home care history.
 */
export function deriveIndependentCarePlacement(
  player: Character,
  month: MonthIndex
): CarePlacement {
  if (player.carePlacement.kind === "independent-adult") {
    return player.carePlacement;
  }
  return {
    kind: "independent-adult",
    exitedMonth: month,
    hadOutOfHomeCare: hasOutOfHomeCareHistory(player.carePlacement, player.birthContext)
  };
}

/**
 * Transfers residual shared household cash and arrears onto the departing character
 * when a source household becomes empty of living members, without double-counting
 * legacy mirrored 1-person NPC household display balances.
 */
export function settleDissolvedHouseholdResources(params: Readonly<{
  households: Readonly<Record<string, Household>>;
  characters: Readonly<Record<string, Character>>;
  fromHousehold: Household;
  player: Character;
}>): Readonly<{
  households: Readonly<Record<string, Household>>;
  player: Character;
}> {
  const remaining = params.households[params.fromHousehold.id];
  const isLegacyNpcMirror =
    !isOriginOrCareHousehold(params.fromHousehold) &&
    params.fromHousehold.id.startsWith("hh-npc-") &&
    params.fromHousehold.memberIds.length === 1 &&
    params.fromHousehold.cashCents === params.player.cashCents &&
    params.fromHousehold.arrearsCents === params.player.arrearsCents;

  if (remaining === undefined) {
    if (isLegacyNpcMirror) {
      return {
        households: params.households,
        player: params.player
      };
    }
    return {
      households: params.households,
      player: {
        ...params.player,
        cashCents: addCents(params.player.cashCents, params.fromHousehold.cashCents),
        arrearsCents: addCents(params.player.arrearsCents, params.fromHousehold.arrearsCents)
      }
    };
  }

  const hasLivingMember = remaining.memberIds.some(
    (memberId) => params.characters[memberId]?.survival.kind === "alive"
  );
  if (hasLivingMember) {
    return {
      households: params.households,
      player: params.player
    };
  }

  return {
    households: {
      ...params.households,
      [remaining.id]: {
        ...remaining,
        cashCents: asCents(0),
        arrearsCents: asCents(0),
        monthlyIncomeCents: asCents(0),
        monthlyEssentialCostCents: asCents(0)
      }
    },
    player: isLegacyNpcMirror
      ? params.player
      : {
          ...params.player,
          cashCents: addCents(params.player.cashCents, remaining.cashCents),
          arrearsCents: addCents(params.player.arrearsCents, remaining.arrearsCents)
        }
  };
}

/**
 * Forms or updates a joint household containing both player and partner cleanly via moveCharacterToHousehold,
 * conserving dissolved household resources without double-counting personal balances.
 */
export function mergeIntoJointHousehold(params: Readonly<{
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  player: Character;
  partner: Character;
  adultBaseCostCents: number;
  month: MonthIndex;
}>): Readonly<{
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  jointHouseholdId: HouseholdId;
}> {
  const { player, partner, adultBaseCostCents, month } = params;
  const currentHh = params.households[player.householdId];
  const partnerHh = params.households[partner.householdId];
  const needsNewHh = currentHh === undefined || isOriginOrCareHousehold(currentHh);
  const jointHhId = needsNewHh
    ? allocateUniqueId(`hh-joint-${String(month)}`, params.households, asHouseholdId)
    : player.householdId;

  const existingMembers = needsNewHh ? [] : currentHh.memberIds;
  const memberIds = Array.from(new Set([...existingMembers, player.id, partner.id]));
  const baseJointHh: Household = {
    id: jointHhId,
    regionId: player.regionId,
    housingTypeKey: `housingTier.${player.housingTier}`,
    memberIds,
    guardianIds: [],
    cashCents: needsNewHh ? asCents(0) : currentHh.cashCents,
    arrearsCents: needsNewHh ? asCents(0) : currentHh.arrearsCents,
    monthlyIncomeCents: asCents(0),
    monthlyEssentialCostCents: asCents(0)
  };

  let nextHouseholds = moveCharacterToHousehold(
    params.households,
    player.id,
    player.householdId,
    baseJointHh
  );
  nextHouseholds = moveCharacterToHousehold(
    nextHouseholds,
    partner.id,
    partner.householdId,
    nextHouseholds[jointHhId] ?? baseJointHh
  );

  let updatedPlayer: Character = {
    ...player,
    householdId: jointHhId,
    carePlacement: deriveIndependentCarePlacement(player, month)
  };
  let updatedPartner: Character = {
    ...partner,
    householdId: jointHhId,
    regionId: player.regionId,
    housingTier: player.housingTier
  };

  const nextCharacters: Record<string, Character> = {
    ...params.characters,
    [player.id]: updatedPlayer,
    [partner.id]: updatedPartner
  };

  if (currentHh !== undefined && needsNewHh) {
    const settledOrigin = settleDissolvedHouseholdResources({
      households: nextHouseholds,
      characters: nextCharacters,
      fromHousehold: currentHh,
      player: updatedPlayer
    });
    nextHouseholds = settledOrigin.households;
    updatedPlayer = settledOrigin.player;
    nextCharacters[player.id] = updatedPlayer;
  }

  if (partnerHh !== undefined && partnerHh.id !== jointHhId) {
    const settledPartner = settleDissolvedHouseholdResources({
      households: nextHouseholds,
      characters: nextCharacters,
      fromHousehold: partnerHh,
      player: updatedPartner
    });
    nextHouseholds = settledPartner.households;
    updatedPartner = settledPartner.player;
    nextCharacters[partner.id] = updatedPartner;
  }

  const finalJointHh = nextHouseholds[jointHhId] ?? baseJointHh;
  let combinedIncome = 0;
  let livingAdultCount = 0;
  let livingMinorCount = 0;
  for (const mid of finalJointHh.memberIds) {
    const member = nextCharacters[mid];
    if (member === undefined || member.survival.kind !== "alive") {
      continue;
    }
    combinedIncome += calculateCountableMonthlyIncomeCents(member) as number;
    if (deriveAgeMonths(member.birthMonth, month) >= 216) {
      livingAdultCount += 1;
    } else {
      livingMinorCount += 1;
    }
  }
  const baseline = calculateSingleAdultBaselineCostCents(
    updatedPlayer.housingTier,
    adultBaseCostCents
  ) as number;
  const extraAdults = Math.max(0, livingAdultCount - 1);
  const jointCost = asCents(
    baseline + extraAdults * Math.round(adultBaseCostCents * 0.25) + livingMinorCount * 35000
  );

  nextHouseholds = {
    ...nextHouseholds,
    [jointHhId]: {
      ...finalJointHh,
      monthlyIncomeCents: asCents(combinedIncome),
      monthlyEssentialCostCents: jointCost
    }
  };

  return {
    characters: nextCharacters,
    households: nextHouseholds,
    jointHouseholdId: jointHhId
  };
}

/**
 * Adds a newborn dependent child to the player's household and creates parent/child relationships.
 */
export function addChildToHousehold(params: Readonly<{
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  relationships: readonly Relationship[];
  player: Character;
  coParent?: Character;
  childName: string;
  month: MonthIndex;
}>): Readonly<{
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  relationships: readonly Relationship[];
  child: Character;
}> {
  const { player, coParent, childName, month } = params;
  const hh = params.households[player.householdId];
  if (hh === undefined) {
    throw new Error(`Missing household ${player.householdId}`);
  }
  const childId = allocateUniqueId(`char-child-${String(month)}`, params.characters, asCharacterId);
  const guardianIds = [
    player.id,
    ...(coParent !== undefined && coParent.householdId === hh.id ? [coParent.id] : [])
  ];
  const child = createNpcCharacter({
    id: childId,
    name: childName,
    birthMonth: month,
    origin: "procedural",
    resolution: "active",
    lastUpdatedMonth: month,
    regionId: player.regionId,
    householdId: hh.id,
    carePlacement: { kind: "family" },
    housingTier: player.housingTier,
    attributes: {
      problemSolving: 0.25,
      practical: 0.25,
      social: 0.28,
      selfRegulation: 0.26,
      physical: 0.26,
      creativity: 0.25
    },
    guardianIds
  });
  const newborn: Character = {
    ...child,
    educationStage: "none"
  };

  const nextCharacters: Record<string, Character> = {
    ...params.characters,
    [childId]: newborn
  };
  const nextHouseholds: Record<string, Household> = {
    ...params.households,
    [hh.id]: {
      ...hh,
      memberIds: [...hh.memberIds, childId],
      monthlyEssentialCostCents: asCents((hh.monthlyEssentialCostCents as number) + 35000)
    }
  };

  let nextRelationships = upsertRelationship(params.relationships, {
    fromId: player.id,
    toId: childId,
    kind: "child",
    closenessDelta: 0.35,
    trustDelta: 0.3,
    month
  });
  nextRelationships = upsertRelationship(nextRelationships, {
    fromId: childId,
    toId: player.id,
    kind: "parent",
    closenessDelta: 0.4,
    trustDelta: 0.4,
    month
  });

  if (coParent !== undefined && coParent.householdId === hh.id) {
    nextRelationships = upsertRelationship(nextRelationships, {
      fromId: coParent.id,
      toId: childId,
      kind: "child",
      closenessDelta: 0.35,
      trustDelta: 0.3,
      month
    });
    nextRelationships = upsertRelationship(nextRelationships, {
      fromId: childId,
      toId: coParent.id,
      kind: "parent",
      closenessDelta: 0.4,
      trustDelta: 0.4,
      month
    });
  }

  return {
    characters: nextCharacters,
    households: nextHouseholds,
    relationships: nextRelationships,
    child: newborn
  };
}
