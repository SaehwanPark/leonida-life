import type { LoadedWorld } from "../content/worldLoader.js";
import { computeFpgThresholdCents, type BirthStratum } from "../content/worldSchema.js";
import type {
  BirthContext,
  CarePlacement,
  Character,
  DebtContract,
  Household,
  HousingTier,
  Relationship
} from "../domain/character.js";
import type {
  ActiveEncounter,
  CareerFocus,
  DomainEvent,
  LifeActionKind,
  LifeFocus,
  LifeSummary,
  SavingsFocus
} from "../domain/events.js";
import type { Organization, RegionState, SharedShockRecord } from "../domain/world.js";
import {
  addCents,
  addMonths,
  asCents,
  asCharacterId,
  asHouseholdId,
  asRegionId,
  clampUnit,
  deriveAgeMonths,
  deriveAgeYears,
  subtractCents,
  toMonthIndex,
  type Cents,
  type CharacterId,
  type ChoiceId,
  type EncounterId,
  type MonthIndex,
  type RegionId
} from "../domain/types.js";
import {
  applyDiminishingGrowth,
  applyMonthlyActivityDevelopment,
  evaluateYouthHighSchoolRetention,
  type ChildhoodActivityFocus
} from "./development.js";
import {
  DEFAULT_HEALTH_STATE,
  DEFAULT_RETIREMENT_PENSION_CENTS,
  applyBudgetSettlement,
  calculateAdultEssentialCostBeforeSupportCents,
  calculateAdultNetMonthlyIncomeSettlement,
  calculateCoResidentSupportTransfers,
  calculateCountableMonthlyIncomeCents,
  calculateDynamicOccupationWageCents,
  calculateMonthlyTimeBudget,
  calculateOutOfPocketMedicalCostCents,
  calculateSavingsYieldCents,
  evaluateBenefitsEligibility,
  hasOutOfHomeCareHistory,
  healthMortalityMultiplier,
  selectEligibleOccupations,
  stepCharacterHealth,
  stepDebtContract,
  stepSmallBusinessCashflow,
  sumOutstandingDebtCents,
  type CoResidentSupportTransfer
} from "./economy.js";
import {
  advanceActiveNpcsAndGuardians,
  applyFamilyRegionMigration,
  applyHouseholdHousingTierChange
} from "./household.js";
import {
  closeOrganizationAndPropagate,
  stepNonPlayerOrganizationLifecycle
} from "./population.js";
import {
  RETIREMENT_AGE_YEARS,
  allocateUniqueId,
  assignCharacterEmployment,
  checkEmploymentEligibility,
  createNpcCharacter,
  ensureNpcIndependentHousehold,
  isLocallyObservableTarget,
  isRelationshipTargetKnownAlive,
  recordRelationshipObservation,
  releaseCharacterOrganizationMembership,
  terminateCharacterEmployment,
  upsertRelationship
} from "./transitions.js";
import {
  applyEncounterOutcomeTransition,
  buildActiveEncounter,
  compareEncounterPoolExpansion,
  computeEncounterPoolProfile,
  selectFairWeightedEncounter,
  selectMonthlyEncounter,
  type ScheduledEncounter,
  type ScheduledParticipantPolicy
} from "./encounters.js";
import {
  annualToMonthlyProbability,
  createRngStreams,
  nextFloat,
  sampleBernoulli,
  sampleIntRange,
  sampleWeighted,
  type RngStreams
} from "./prng.js";

export {
  compareEncounterPoolExpansion,
  computeEncounterPoolProfile,
  selectFairWeightedEncounter,
  type ScheduledEncounter,
  type ScheduledParticipantPolicy
};

export const ENGINE_VERSION = "0.5.14" as const;

export type NurtureMode = "contact" | "gift-support" | "shared-outing";

export const LIFE_ACTION_HOURS = {
  "negotiate-arrears": 0,
  "nurture-relationship": 10,
  "community-engagement": 15,
  "enjoy-surplus-experience": 15
} as const;

export const LIFE_FOCUS_QUARTERLY_HOURS: Readonly<Record<LifeFocus, number>> = {
  balanced: 0,
  "career-craft": 15,
  "family-care": 10,
  "community-roots": 15,
  "personal-freedom": 25
};

export type AdultLifeActionKind = keyof typeof LIFE_ACTION_HOURS;

export type AdultActionAvailabilityItem = Readonly<{
  action: AdultLifeActionKind;
  available: boolean;
  reason?: CommandError;
  hoursRequired: number;
  remainingHours: number;
  cashCostCents: Cents;
  cooldownMonthsRemaining: number;
  minimumCashRequiredCents?: Cents;
  minimumLiquidAssetsCents?: Cents;
  upcomingEssentialCostCents?: Cents;
  outstandingArrearsAndDebtCents?: Cents;
  opportunityCostWarning: boolean;
  resolvedTargetId?: CharacterId;
  resolvedTargetName?: string;
  recipientCashGainCents?: Cents;
}>;

export type AdultActionAvailabilitySnapshot = Readonly<{
  remainingHours: number;
  usedHours: number;
  totalHours: number;
  discretionaryHoursUsed: number;
  actions: Readonly<Record<AdultLifeActionKind, AdultActionAvailabilityItem>>;
}>;

export type PlayerPolicy = Readonly<{
  savingsFocus: SavingsFocus;
  activityFocus: ChildhoodActivityFocus;
  careerFocus: CareerFocus;
  lifeFocus?: LifeFocus;
}>;

export type GamePhase =
  | Readonly<{ kind: "advancing" }>
  | Readonly<{ kind: "awaiting-choice"; encounter: ActiveEncounter }>
  | Readonly<{ kind: "ended"; summary: LifeSummary }>;

export type GameState = Readonly<{
  engineVersion: string;
  worldPackVersion: string;
  migratedFromEngineVersion?: string;
  seed: string;
  currentMonth: MonthIndex;
  phase: GamePhase;
  policy: PlayerPolicy;
  playerId: Character["id"];
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  worldRegions: Readonly<Record<string, RegionState>>;
  organizations: Readonly<Record<string, Organization>>;
  appliedShocks: readonly SharedShockRecord[];
  relationships: readonly Relationship[];
  adulthoodSummaryEmitted: boolean;
  lastJobSearchMonth: MonthIndex | null;
  discretionaryHoursUsedThisMonth?: number;
  triggeredEncounterIds: readonly string[];
  encounterCooldownUntilMonth: Readonly<Record<string, MonthIndex>>;
  scheduledEncounters: readonly ScheduledEncounter[];
  nextEncounterSeq: number;
  notableChoices: LifeSummary["notableChoices"];
  lifeLog: readonly DomainEvent[];
  rng: RngStreams;
}>;

export type PerformableAction =
  | "seek-adult-employment"
  | "pay-arrears"
  | "take-loan"
  | "apply-benefits"
  | "upgrade-housing"
  | "downgrade-housing"
  | "deposit-savings"
  | "withdraw-savings"
  | "negotiate-arrears"
  | "nurture-relationship"
  | "community-engagement"
  | "enjoy-surplus-experience";

export type Command =
  | Readonly<{ kind: "advance"; maxMonths: number }>
  | Readonly<{ kind: "choose"; encounterId: EncounterId; choiceId: ChoiceId }>
  | Readonly<{ kind: "set-policy"; policy: PlayerPolicy }>
  | Readonly<{
      kind: "perform-action";
      action: PerformableAction;
      occupationId?: string;
      targetCharacterId?: CharacterId;
      nurtureMode?: NurtureMode;
    }>
  | Readonly<{ kind: "move-region"; toRegionId: RegionId }>;

export type CommandError =
  | "ended"
  | "awaiting-choice"
  | "no-active-encounter"
  | "invalid-choice"
  | "invalid-advance-months"
  | "forbidden-for-age"
  | "insufficient-cash"
  | "insufficient-savings"
  | "no-arrears"
  | "already-employed"
  | "loan-limit-reached"
  | "max-housing-reached"
  | "min-housing-reached"
  | "invalid-route"
  | "incarcerated"
  | "retired"
  | "job-search-limit-reached"
  | "ineligible-occupation"
  | "insufficient-time"
  | "no-living-relationship"
  | "action-cooldown"
  | "insufficient-surplus"
  | "invalid-target";

export type Transition = Readonly<{
  state: GameState;
  events: readonly DomainEvent[];
}>;

export type StepResult =
  | Readonly<{ kind: "accepted"; transition: Transition }>
  | Readonly<{ kind: "rejected"; reason: CommandError }>;

const ADULTHOOD_MONTHS = 216;
const OWNED_HOME_SALE_PROCEEDS_CENTS = 1200000;

function requirePlayer(state: GameState): Character {
  const player = state.characters[state.playerId];
  if (player === undefined) {
    throw new Error(`Missing player character: ${state.playerId}`);
  }
  return player;
}

function requireHousehold(state: GameState, householdId: Household["id"]): Household {
  const household = state.households[householdId];
  if (household === undefined) {
    throw new Error(`Missing household: ${householdId}`);
  }
  return household;
}

function buildBirthContext(
  stratum: BirthStratum,
  world: LoadedWorld,
  actualFamilySize: number
): BirthContext {
  if (stratum.originKind === "family") {
    const fpgThreshold = computeFpgThresholdCents(world.pack.fpgGuidelines, actualFamilySize);
    const annualIncome = stratum.guardianMonthlyIncomeCents * 12;
    return {
      kind: "family",
      stratumId: stratum.id,
      fpgYear: world.pack.fpgGuidelines.year,
      familySize: actualFamilySize,
      fpgThresholdCents: asCents(fpgThreshold),
      annualHouseholdIncomeCents: asCents(annualIncome)
    };
  }
  return {
    kind: "out-of-home-care",
    stratumId: stratum.id,
    careType: stratum.careType,
    orphanStatus: stratum.orphanStatus
  };
}

function buildLifeSummary(
  state: GameState,
  player: Character,
  household: Household,
  deathMonth: MonthIndex,
  causeKey: string
): LifeSummary {
  const ageMonths = deriveAgeMonths(player.birthMonth, deathMonth);
  const ageYears = deriveAgeYears(player.birthMonth, deathMonth);
  const lifeActionCounts: Record<LifeActionKind, number> = {
    "negotiate-arrears": 0,
    "nurture-relationship": 0,
    "community-engagement": 0,
    "enjoy-surplus-experience": 0
  };
  for (const ev of state.lifeLog) {
    if (ev.kind === "life-action-taken") {
      lifeActionCounts[ev.actionKind] += 1;
    }
  }
  const playerUniqueRelationships = new Map<Character["id"], Relationship>();
  for (const rel of state.relationships) {
    if (rel.fromId !== player.id) {
      continue;
    }
    const prev = playerUniqueRelationships.get(rel.toId);
    if (prev === undefined || rel.closeness > prev.closeness || rel.trust > prev.trust) {
      playerUniqueRelationships.set(rel.toId, rel);
    }
  }
  const uniqueTargets = [...playerUniqueRelationships.values()];
  const relationshipCount = uniqueTargets.length;
  const livingRelationshipCount = uniqueTargets.filter(
    (rel) => state.characters[rel.toId]?.survival.kind === "alive"
  ).length;
  const closeRelationshipCount = uniqueTargets.filter(
    (rel) => rel.closeness >= 0.7 && rel.trust >= 0.65
  ).length;
  return {
    playerName: player.name,
    birthMonth: player.birthMonth,
    deathMonth,
    ageYearsAtDeath: ageYears,
    ageMonthsAtDeath: ageMonths,
    causeKey,
    regionId: player.regionId,
    birthContext: player.birthContext,
    reachedAdulthood: state.adulthoodSummaryEmitted,
    finalEducationStage: player.educationStage,
    finalHousingTier: player.housingTier,
    finalEmployment: player.employment,
    finalCashCents: player.cashCents,
    finalSavingsAssetsCents: player.savingsAssetsCents,
    finalDebtRemainingCents: sumOutstandingDebtCents(player.debts),
    finalHouseholdCashCents: household.cashCents,
    finalArrearsCents: addCents(player.arrearsCents, household.arrearsCents),
    credentialsCount: player.credentials.length,
    legalRecordCount: player.legalRecordCount,
    relationshipCount,
    livingRelationshipCount,
    resolvedEncounterCount: state.notableChoices.length,
    finalLifeFocus: state.policy.lifeFocus ?? "balanced",
    closeRelationshipCount,
    lifeActionCounts,
    notableChoices: state.notableChoices
  };
}

function findMortalityBand(
  world: LoadedWorld,
  regionId: string,
  ageYears: number
): Readonly<{ annualProbability: number; causeKey: string }> {
  const region = world.regionsById.get(regionId);
  if (region === undefined) {
    throw new Error(`Unknown region: ${regionId}`);
  }
  for (const band of region.annualMortalityByAgeBand) {
    if (ageYears >= band.minAgeYears && ageYears <= band.maxAgeYearsInclusive) {
      return { annualProbability: band.annualProbability, causeKey: band.causeKey };
    }
  }
  const fallback = region.annualMortalityByAgeBand[region.annualMortalityByAgeBand.length - 1];
  if (fallback === undefined) {
    throw new Error(`Region ${regionId} has no mortality bands`);
  }
  return { annualProbability: fallback.annualProbability, causeKey: fallback.causeKey };
}

function computeUnlockedOpportunities(player: Character): readonly string[] {
  const unlocked: string[] = [];
  if ((player.skills["mechanics"] ?? 0) >= 0.14) {
    unlocked.push("apprenticeship");
  }
  if ((player.skills["literacy"] ?? 0) >= 0.14) {
    unlocked.push("academic-track");
  }
  if (player.attributes.social >= 0.35) {
    unlocked.push("community-network");
  }
  return unlocked;
}

function attemptAdultJobSearch(
  player: Character,
  month: MonthIndex,
  rng: RngStreams,
  world: LoadedWorld,
  organizations: Readonly<Record<string, Organization>>,
  regionalDemandIndex: number = 1.0,
  options?: Readonly<{
    requireCredentialUpgradeFromWageCents?: number;
    preferredOccupationId?: string;
  }>
): Readonly<{
  rejected?: boolean;
  updatedPlayer: Character;
  organizations: Readonly<Record<string, Organization>>;
  event: DomainEvent;
  nextRng: RngStreams;
}> {
  const upgradeBaselineWage = options?.requireCredentialUpgradeFromWageCents;
  const eligibilityProbePlayer =
    upgradeBaselineWage !== undefined && player.employment.kind === "employed"
      ? { ...player, employment: { kind: "unemployed" as const } }
      : player;

  let targetOcc = undefined;
  if (options?.preferredOccupationId !== undefined) {
    const requestedOcc = world.occupationsById.get(options.preferredOccupationId);
    if (requestedOcc === undefined) {
      return {
        rejected: true,
        updatedPlayer: player,
        organizations,
        event: { kind: "job-search-failed", month },
        nextRng: rng
      };
    }
    const check = checkEmploymentEligibility(
      eligibilityProbePlayer,
      {
        occupationId: requestedOcc.id,
        employerNameKey: requestedOcc.employerNameKey,
        ...(requestedOcc.employerOrgId !== undefined
          ? { employerOrgId: requestedOcc.employerOrgId }
          : {}),
        monthlyWageCents: requestedOcc.monthlyWageCents
      },
      month,
      world,
      organizations
    );
    if (!check.ok) {
      return {
        rejected: true,
        updatedPlayer: player,
        organizations,
        event: { kind: "job-search-failed", month },
        nextRng: rng
      };
    }
    targetOcc = requestedOcc;
  } else {
    const eligible = selectEligibleOccupations(
      world.pack.occupations,
      player,
      regionalDemandIndex
    ).filter((occ) => {
      if (upgradeBaselineWage !== undefined) {
        if (occ.requiredCredential === undefined) {
          return false;
        }
        const dynWage = calculateDynamicOccupationWageCents(
          occ.monthlyWageCents,
          regionalDemandIndex,
          player
        );
        if ((dynWage as number) < Math.round(upgradeBaselineWage * 1.25)) {
          return false;
        }
      }
      return checkEmploymentEligibility(
        eligibilityProbePlayer,
        {
          occupationId: occ.id,
          employerNameKey: occ.employerNameKey,
          ...(occ.employerOrgId !== undefined ? { employerOrgId: occ.employerOrgId } : {}),
          monthlyWageCents: occ.monthlyWageCents
        },
        month,
        world,
        organizations
      ).ok;
    });
    targetOcc = eligible[0];
  }
  if (targetOcc === undefined) {
    return {
      updatedPlayer: player,
      organizations,
      event: { kind: "job-search-failed", month },
      nextRng: rng
    };
  }

  const skillBonus =
    ((player.skills["mechanics"] ?? 0) +
      (player.skills["retail"] ?? 0) +
      (player.skills["literacy"] ?? 0)) *
    0.2;
  const demandHireDelta = (regionalDemandIndex - 1.0) * 0.2;
  const eduBonus =
    player.educationStage === "graduated" || player.credentials.includes("cred.ged") ? 0.04 : -0.05;
  const recordPenalty = player.legalRecordCount > 0 ? 0.15 : 0;
  const hireProb = Math.max(
    0.2,
    Math.min(0.9, 0.5 + skillBonus + demandHireDelta + eduBonus - recordPenalty)
  );
  const roll = sampleBernoulli(rng.economy, hireProb);
  const nextRng: RngStreams = { ...rng, economy: roll.next };

  if (!roll.value) {
    return {
      updatedPlayer: player,
      organizations,
      event: { kind: "job-search-failed", month },
      nextRng
    };
  }

  const dynamicWageCents = calculateDynamicOccupationWageCents(
    targetOcc.monthlyWageCents,
    regionalDemandIndex,
    player
  );
  const basePlayerAndOrgs =
    player.employment.kind === "employed"
      ? terminateCharacterEmployment(player, organizations, month, { kind: "unemployed" })
      : { character: player, organizations };
  const hired = assignCharacterEmployment(
    basePlayerAndOrgs.character,
    {
      occupationId: targetOcc.id,
      employerNameKey: targetOcc.employerNameKey,
      ...(targetOcc.employerOrgId !== undefined ? { employerOrgId: targetOcc.employerOrgId } : {}),
      monthlyWageCents: dynamicWageCents
    },
    month,
    world,
    basePlayerAndOrgs.organizations
  );
  if (!hired.ok) {
    return {
      updatedPlayer: player,
      organizations,
      event: { kind: "job-search-failed", month },
      nextRng
    };
  }
  return {
    updatedPlayer: hired.character,
    organizations: hired.organizations,
    event: hired.event,
    nextRng
  };
}

export function initialize(seed: string, world: LoadedWorld): GameState {
  const trimmedSeed = seed.trim();
  if (trimmedSeed.length === 0) {
    throw new Error("Seed cannot be empty");
  }

  let rng = createRngStreams(trimmedSeed);
  const weightedStrata = [...world.pack.birthStrata]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((stratum) => ({ item: stratum, weight: stratum.weight }));

  const stratumSample = sampleWeighted(rng.population, weightedStrata);
  rng = { ...rng, population: stratumSample.next };
  const stratum = stratumSample.value;

  const givenSample = sampleIntRange(rng.population, 0, world.pack.namePool.givenNames.length - 1);
  rng = { ...rng, population: givenSample.next };
  const familySample = sampleIntRange(rng.population, 0, world.pack.namePool.familyNames.length - 1);
  rng = { ...rng, population: familySample.next };

  const givenName = world.pack.namePool.givenNames[givenSample.value] ?? "알렉스";
  const familyName = world.pack.namePool.familyNames[familySample.value] ?? "모건";
  const playerName = `${givenName} ${familyName}`;

  const birthMonth = toMonthIndex(world.pack.baseBirthYear, world.pack.baseBirthMonth);
  const region = world.regionsById.get(stratum.regionId);
  if (region === undefined) {
    throw new Error(`Unknown birth stratum region: ${stratum.regionId}`);
  }

  const playerId = asCharacterId("char-player");
  const householdId = asHouseholdId("hh-origin");
  const regionId = asRegionId(region.id);
  const carePlacement: CarePlacement =
    stratum.originKind === "family"
      ? { kind: "family" }
      : { kind: "out-of-home-care", careType: stratum.careType, enteredMonth: birthMonth };

  const characters: Record<string, Character> = {};
  const relationships: Relationship[] = [];
  const memberIds: Character["id"][] = [playerId];
  const guardianIds: Character["id"][] = [];

  const defaultAdultFields = {
    lastUpdatedMonth: birthMonth,
    health: { ...DEFAULT_HEALTH_STATE },
    housingTier: "shared-room" as HousingTier,
    savingsAssetsCents: asCents(0),
    debts: [] as readonly DebtContract[],
    credentials: [] as readonly string[],
    training: null,
    business: null,
    benefits: {
      foodAssistanceActive: false,
      healthSubsidyActive: false,
      independentLivingSupportActive: false
    },
    legalRecordCount: 0,
    incarceratedMonthsRemaining: 0
  };

  let birthContext: BirthContext;
  if (stratum.originKind === "family") {
    for (let g = 1; g <= stratum.guardianCount; g += 1) {
      const gid = asCharacterId(`char-guardian-${String(g)}`);
      const gGivenSample = sampleIntRange(
        rng.population,
        0,
        world.pack.namePool.givenNames.length - 1
      );
      rng = { ...rng, population: gGivenSample.next };
      const gGiven = world.pack.namePool.givenNames[gGivenSample.value] ?? "다니엘";
      const guardian = createNpcCharacter({
        id: gid,
        name: `${gGiven} ${familyName}`,
        birthMonth: toMonthIndex(world.pack.baseBirthYear - 24 - g * 2, world.pack.baseBirthMonth),
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: birthMonth,
        regionId,
        householdId,
        carePlacement: { kind: "family" },
        attributes: {
          problemSolving: 0.45,
          practical: 0.5,
          social: 0.48,
          selfRegulation: 0.5,
          physical: 0.5,
          creativity: 0.42
        }
      });
      characters[gid] = guardian;
      memberIds.push(gid);
      guardianIds.push(gid);
      relationships.push({
        id: `rel-player-${gid}`,
        fromId: playerId,
        toId: gid,
        kind: "parent",
        closeness: 0.72,
        trust: 0.75,
        lastInteractionMonth: birthMonth
      });
    }

    const siblingCountSample = sampleIntRange(
      rng.population,
      stratum.siblingCountMin,
      stratum.siblingCountMax
    );
    rng = { ...rng, population: siblingCountSample.next };
    const actualFamilySize = 1 + stratum.guardianCount + siblingCountSample.value;
    birthContext = buildBirthContext(stratum, world, actualFamilySize);
    for (let s = 1; s <= siblingCountSample.value; s += 1) {
      const sid = asCharacterId(`char-sibling-${String(s)}`);
      const sGivenSample = sampleIntRange(
        rng.population,
        0,
        world.pack.namePool.givenNames.length - 1
      );
      rng = { ...rng, population: sGivenSample.next };
      const sGiven = world.pack.namePool.givenNames[sGivenSample.value] ?? "조던";
      const sibling: Character = {
        ...defaultAdultFields,
        id: sid,
        name: `${sGiven} ${familyName}`,
        birthMonth: toMonthIndex(world.pack.baseBirthYear - 3 - s, world.pack.baseBirthMonth),
        origin: "procedural",
        resolution: "active",
        survival: { kind: "alive" },
        regionId,
        householdId,
        birthContext,
        carePlacement: { kind: "family" },
        educationStage: "elementary",
        employment: { kind: "unemployed" },
        cashCents: asCents(0),
        arrearsCents: asCents(0),
        attributes: {
          problemSolving: 0.3,
          practical: 0.3,
          social: 0.32,
          selfRegulation: 0.28,
          physical: 0.32,
          creativity: 0.3
        },
        skills: {},
        guardianIds: [...guardianIds]
      };
      characters[sid] = sibling;
      memberIds.push(sid);
      relationships.push({
        id: `rel-player-${sid}`,
        fromId: playerId,
        toId: sid,
        kind: "sibling",
        closeness: 0.65,
        trust: 0.62,
        lastInteractionMonth: birthMonth
      });
    }
  } else {
    birthContext = buildBirthContext(stratum, world, 2);
    const gid = asCharacterId("char-guardian-1");
    const caregiver = createNpcCharacter({
      id: gid,
      name: "위탁 보호자",
      birthMonth: toMonthIndex(world.pack.baseBirthYear - 34, world.pack.baseBirthMonth),
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: birthMonth,
      regionId,
      householdId,
      carePlacement,
      attributes: {
        problemSolving: 0.5,
        practical: 0.52,
        social: 0.5,
        selfRegulation: 0.55,
        physical: 0.48,
        creativity: 0.45
      }
    });
    characters[gid] = caregiver;
    memberIds.push(gid);
    guardianIds.push(gid);
    relationships.push({
      id: `rel-player-${gid}`,
      fromId: playerId,
      toId: gid,
      kind: "guardian",
      closeness: 0.58,
      trust: 0.62,
      lastInteractionMonth: birthMonth
    });
  }

  const player: Character = {
    ...defaultAdultFields,
    id: playerId,
    name: playerName,
    birthMonth,
    origin: "procedural",
    resolution: "active",
    survival: { kind: "alive" },
    regionId,
    householdId,
    birthContext,
    carePlacement,
    educationStage: "none",
    employment: { kind: "unemployed" },
    cashCents: asCents(0),
    arrearsCents: asCents(0),
    attributes: {
      problemSolving: 0.25,
      practical: 0.25,
      social: 0.25,
      selfRegulation: 0.25,
      physical: 0.25,
      creativity: 0.25
    },
    skills: {},
    guardianIds
  };
  characters[playerId] = player;

  let households: Record<string, Household> = {};
  const monthlyIncome =
    stratum.originKind === "family"
      ? stratum.guardianMonthlyIncomeCents
      : stratum.monthlySupportCents;

  households[householdId] = {
    id: householdId,
    regionId,
    housingTypeKey: stratum.housingTypeKey,
    memberIds,
    guardianIds,
    cashCents: asCents(stratum.initialHouseholdCashCents),
    arrearsCents: asCents(0),
    monthlyIncomeCents: asCents(monthlyIncome),
    monthlyEssentialCostCents: asCents(region.monthlyEssentialCostCents)
  };

  // Reserve authored/canonical NPCs as dormant in their own regional households
  for (const npcDef of world.pack.authoredNpcs) {
    const npcId = asCharacterId(npcDef.id);
    const npcRegionId = asRegionId(npcDef.regionId);
    const npcRegion = world.regionsById.get(npcDef.regionId);
    const npcHouseholdRes = ensureNpcIndependentHousehold(
      households,
      npcId,
      npcRegionId,
      asCents(npcRegion?.adultMonthlyEssentialCostCents ?? region.adultMonthlyEssentialCostCents)
    );
    households = { ...npcHouseholdRes.households };
    characters[npcId] = createNpcCharacter({
      id: npcId,
      name: npcDef.name,
      birthMonth: toMonthIndex(npcDef.birthYear, npcDef.birthMonth),
      origin: npcDef.origin,
      resolution: "dormant",
      lastUpdatedMonth: birthMonth,
      regionId: npcRegionId,
      householdId: npcHouseholdRes.householdId,
      attributes: {
        problemSolving: 0.52,
        practical: 0.58,
        social: 0.55,
        selfRegulation: 0.54,
        physical: 0.5,
        creativity: 0.45
      }
    });
  }

  const worldRegions: Record<string, RegionState> = {};
  for (const reg of world.pack.regions) {
    worldRegions[reg.id] = {
      regionId: asRegionId(reg.id),
      backgroundPopulation: reg.backgroundPopulation,
      economyDemandIndex: 1.0
    };
  }

  const organizations: Record<string, Organization> = {};
  for (const orgDef of world.pack.organizations) {
    organizations[orgDef.id] = {
      id: orgDef.id,
      nameKey: orgDef.nameKey,
      regionId: asRegionId(orgDef.regionId),
      origin: orgDef.origin,
      resolution: "active",
      status: "operating",
      capacity: orgDef.capacity,
      knownMemberIds: [],
      anonymousMemberCount: orgDef.initialAnonymousCount,
      classification: orgDef.classification
    };
  }

  const bornEvent: DomainEvent = {
    kind: "born",
    month: birthMonth,
    characterId: playerId,
    householdId,
    regionId,
    birthContext
  };

  return {
    engineVersion: ENGINE_VERSION,
    worldPackVersion: world.pack.version,
    seed: trimmedSeed,
    currentMonth: birthMonth,
    phase: { kind: "advancing" },
    policy: {
      savingsFocus: "balanced",
      activityFocus: "balanced",
      careerFocus: "steady",
      lifeFocus: "balanced"
    },
    playerId,
    characters,
    households,
    worldRegions,
    organizations,
    appliedShocks: [],
    relationships,
    adulthoodSummaryEmitted: false,
    lastJobSearchMonth: null,
    discretionaryHoursUsedThisMonth: 0,
    triggeredEncounterIds: [],
    encounterCooldownUntilMonth: {},
    scheduledEncounters: [],
    nextEncounterSeq: 1,
    notableChoices: [],
    lifeLog: [bornEvent],
    rng
  };
}

function applyQuarterlyLifeFocusEffects(params: Readonly<{
  lifeFocus: LifeFocus;
  player: Character;
  household: Household;
  characters: Readonly<Record<string, Character>>;
  relationships: readonly Relationship[];
  ageMonths: number;
  isIncarcerated: boolean;
  nextMonth: MonthIndex;
  remainingHours: number;
  world: LoadedWorld;
}>): Readonly<{
  player: Character;
  relationships: readonly Relationship[];
  hoursConsumed: number;
  events: readonly DomainEvent[];
}> {
  const {
    lifeFocus,
    player,
    household,
    characters,
    relationships,
    ageMonths,
    isIncarcerated,
    nextMonth,
    remainingHours,
    world
  } = params;
  if (
    lifeFocus === "balanced" ||
    isIncarcerated ||
    ageMonths < ADULTHOOD_MONTHS ||
    ageMonths % 3 !== 0
  ) {
    return { player, relationships, hoursConsumed: 0, events: [] };
  }

  switch (lifeFocus) {
    case "career-craft": {
      const requiredHours = LIFE_FOCUS_QUARTERLY_HOURS["career-craft"];
      if ((player.employment.kind !== "employed" && player.training === null) || remainingHours < requiredHours) {
        return { player, relationships, hoursConsumed: 0, events: [] };
      }
      const trainingSkill =
        player.training !== null
          ? world.trainingProgramsById.get(player.training.programId)?.skillId
          : undefined;
      const skillId =
        trainingSkill ??
        (player.employment.kind === "employed" &&
        (player.employment.occupationId.includes("mechanic") ||
          player.employment.occupationId.includes("mill") ||
          player.employment.occupationId.includes("marina"))
          ? "mechanics"
          : (player.skills["mechanics"] ?? 0) > (player.skills["literacy"] ?? 0)
            ? "mechanics"
            : "literacy");
      const currentSkill = player.skills[skillId] ?? 0;
      return {
        player: {
          ...player,
          skills: {
            ...player.skills,
            [skillId]: applyDiminishingGrowth(currentSkill, 0.85, 0.015)
          },
          attributes: {
            ...player.attributes,
            practical: applyDiminishingGrowth(player.attributes.practical, 0.9, 0.004)
          }
        },
        relationships,
        hoursConsumed: requiredHours,
        events: []
      };
    }

    case "family-care": {
      const requiredHours = LIFE_FOCUS_QUARTERLY_HOURS["family-care"];
      if (remainingHours < requiredHours) {
        return { player, relationships, hoursConsumed: 0, events: [] };
      }
      const kinKinds = new Set<Relationship["kind"]>([
        "parent",
        "guardian",
        "partner",
        "spouse",
        "child",
        "sibling"
      ]);
      const knownLivingKin = relationships
        .filter(
          (r) =>
            r.fromId === player.id &&
            kinKinds.has(r.kind) &&
            isRelationshipTargetKnownAlive(player, r, characters)
        )
        .sort((a, b) => b.closeness - a.closeness || a.toId.localeCompare(b.toId))[0];
      let nextRelationships = relationships;
      const focusEvents: DomainEvent[] = [];
      if (knownLivingKin !== undefined) {
        const targetChar = characters[knownLivingKin.toId];
        if (targetChar !== undefined && targetChar.survival.kind === "deceased") {
          nextRelationships = recordRelationshipObservation(relationships, {
            playerId: player.id,
            targetId: targetChar.id,
            knownSurvival: "deceased",
            observedMonth: nextMonth
          });
          focusEvents.push({
            kind: "npc-died",
            month: nextMonth,
            characterId: targetChar.id,
            name: targetChar.name,
            causeKey: targetChar.survival.causeKey
          });
        } else if (targetChar !== undefined) {
          nextRelationships = upsertRelationship(relationships, {
            fromId: player.id,
            toId: knownLivingKin.toId,
            closenessDelta: 0.02,
            trustDelta: 0.015,
            month: nextMonth,
            knownSurvival: "alive",
            lastObservedMonth: nextMonth
          });
        }
      }
      const hasCoResident = household.memberIds.some(
        (mid) => mid !== player.id && characters[mid]?.survival.kind === "alive"
      );
      if (knownLivingKin === undefined && !hasCoResident) {
        return { player, relationships, hoursConsumed: 0, events: [] };
      }
      return {
        player: hasCoResident
          ? {
              ...player,
              attributes: {
                ...player.attributes,
                social: applyDiminishingGrowth(player.attributes.social, 0.9, 0.004)
              }
            }
          : player,
        relationships: nextRelationships,
        hoursConsumed: requiredHours,
        events: focusEvents
      };
    }

    case "community-roots": {
      const requiredHours = LIFE_FOCUS_QUARTERLY_HOURS["community-roots"];
      if (remainingHours < requiredHours) {
        return { player, relationships, hoursConsumed: 0, events: [] };
      }
      const communityKinds = new Set<Relationship["kind"]>([
        "friend",
        "acquaintance",
        "mentor",
        "coworker"
      ]);
      const localContact = relationships
        .filter((r) => {
          if (r.fromId !== player.id || !communityKinds.has(r.kind)) {
            return false;
          }
          const target = characters[r.toId];
          return (
            target !== undefined &&
            target.survival.kind === "alive" &&
            isLocallyObservableTarget(player, target) &&
            target.regionId === player.regionId
          );
        })
        .sort((a, b) => b.closeness - a.closeness || a.toId.localeCompare(b.toId))[0];
      const nextRelationships =
        localContact !== undefined
          ? upsertRelationship(relationships, {
              fromId: player.id,
              toId: localContact.toId,
              closenessDelta: 0.025,
              trustDelta: 0.02,
              month: nextMonth,
              knownSurvival: "alive",
              lastObservedMonth: nextMonth
            })
          : relationships;
      return {
        player: {
          ...player,
          attributes: {
            ...player.attributes,
            social: applyDiminishingGrowth(player.attributes.social, 0.9, 0.006),
            selfRegulation: applyDiminishingGrowth(player.attributes.selfRegulation, 0.9, 0.003)
          }
        },
        relationships: nextRelationships,
        hoursConsumed: requiredHours,
        events: []
      };
    }

    case "personal-freedom": {
      const requiredHours = LIFE_FOCUS_QUARTERLY_HOURS["personal-freedom"];
      if (remainingHours < requiredHours || (player.arrearsCents as number) > 0) {
        return { player, relationships, hoursConsumed: 0, events: [] };
      }
      const nextHealth =
        player.health.condition === "chronic-strain" && player.health.recoveryMonthsRemaining >= 2
          ? {
              ...player.health,
              recoveryMonthsRemaining: player.health.recoveryMonthsRemaining - 1
            }
          : player.health;
      return {
        player: {
          ...player,
          health: nextHealth,
          attributes: {
            ...player.attributes,
            creativity: applyDiminishingGrowth(player.attributes.creativity, 0.9, 0.006),
            physical: applyDiminishingGrowth(player.attributes.physical, 0.9, 0.004)
          }
        },
        relationships,
        hoursConsumed: requiredHours,
        events: []
      };
    }
  }
}

function advanceSingleMonth(
  state: GameState,
  world: LoadedWorld
): Readonly<{ state: GameState; events: readonly DomainEvent[] }> {
  const nextMonth = addMonths(state.currentMonth, 1);
  const player = requirePlayer(state);
  let household = requireHousehold(state, player.householdId);
  const region = world.regionsById.get(player.regionId);
  if (region === undefined) {
    throw new Error(`Unknown region: ${player.regionId}`);
  }

  const ageMonths = deriveAgeMonths(player.birthMonth, nextMonth);
  const ageYears = deriveAgeYears(player.birthMonth, nextMonth);
  const costFactor = state.policy.savingsFocus === "frugal" ? 0.92 : 1.0;

  let rng = state.rng;
  let nextWorldRegions = { ...state.worldRegions };
  let nextOrganizations = { ...state.organizations };
  let nextCharacters = { ...state.characters };
  let coResidentTransfers: readonly CoResidentSupportTransfer[] = [];
  const nextShocks = [...state.appliedShocks];
  const events: DomainEvent[] = [];
  const logAdditions: DomainEvent[] = [];

  // 0. Shared regional shocks (EVT-01: rolled once per scope/month, never duplicated per person)
  let sharedPlayerShockCostCents = 0;
  let sharedHouseholdShockCostCents = 0;
  const regionShockCostThisMonth = new Map<RegionId, number>();
  for (const shockDef of world.pack.sharedShocks) {
    const roll = sampleBernoulli(rng.economy, shockDef.monthlyProbability);
    rng = { ...rng, economy: roll.next };
    if (roll.value) {
      for (const rid of shockDef.regionIds) {
        const regId = asRegionId(rid);
        regionShockCostThisMonth.set(
          regId,
          (regionShockCostThisMonth.get(regId) ?? 0) + shockDef.householdCostDeltaCents
        );
        const regState = nextWorldRegions[rid];
        if (regState !== undefined) {
          nextWorldRegions = {
            ...nextWorldRegions,
            [rid]: {
              ...regState,
              economyDemandIndex: Math.max(
                0.7,
                Math.min(1.3, regState.economyDemandIndex + shockDef.demandDelta)
              )
            }
          };
        }
        nextShocks.push({
          shockId: shockDef.id,
          kind: shockDef.kind,
          regionId: regId,
          month: nextMonth,
          householdCostDeltaCents: asCents(shockDef.householdCostDeltaCents)
        });
      }
      if (shockDef.regionIds.includes(player.regionId)) {
        const shockEv: DomainEvent = {
          kind: "shared-shock",
          month: nextMonth,
          shockId: shockDef.id,
          shockKind: shockDef.kind,
          regionId: player.regionId,
          householdCostDeltaCents: asCents(shockDef.householdCostDeltaCents)
        };
        events.push(shockEv);
        logAdditions.push(shockEv);
        if (ageMonths < ADULTHOOD_MONTHS) {
          sharedHouseholdShockCostCents += shockDef.householdCostDeltaCents;
        } else {
          sharedPlayerShockCostCents += shockDef.householdCostDeltaCents;
        }
      }
    }
  }
  // Gently mean-revert regional economyDemandIndex toward 1.0 (~2-year half-life)
  for (const rid of Object.keys(nextWorldRegions)) {
    const regState = nextWorldRegions[rid];
    if (regState !== undefined && Math.abs(regState.economyDemandIndex - 1.0) > 1e-6) {
      nextWorldRegions[rid] = {
        ...regState,
        economyDemandIndex: regState.economyDemandIndex + 0.03 * (1.0 - regState.economyDemandIndex)
      };
    }
  }

  // 1. Childhood & Adult diminishing-returns activity development (scaled by functional capacity & free hours)
  const initialTimeBudget = calculateMonthlyTimeBudget(player, household, state.characters, nextMonth);
  const activityCapacity = Math.min(
    player.health.functionalCapacity,
    0.25 + 0.75 * initialTimeBudget.discretionaryFactor
  );
  const developed = applyMonthlyActivityDevelopment(
    player.attributes,
    player.skills,
    state.policy.activityFocus,
    ageMonths,
    activityCapacity
  );
  const eduRetention = evaluateYouthHighSchoolRetention(
    player.educationStage,
    ageMonths,
    household.arrearsCents,
    player.health.condition,
    rng.economy
  );
  rng = { ...rng, economy: eduRetention.nextRng };
  const nextEducationStage = eduRetention.nextStage;
  if (nextEducationStage !== player.educationStage && eduRetention.reason !== null) {
    const eduEv: DomainEvent = {
      kind: "education-changed",
      month: nextMonth,
      stage: nextEducationStage,
      reason: eduRetention.reason
    };
    events.push(eduEv);
    logAdditions.push(eduEv);
  }

  // 2. Household economic fluctuations during childhood (family care only)
  if (ageMonths < ADULTHOOD_MONTHS && player.carePlacement.kind === "family") {
    const shockRoll = sampleBernoulli(rng.economy, 0.015);
    rng = { ...rng, economy: shockRoll.next };
    if (shockRoll.value) {
      if ((household.monthlyIncomeCents as number) >= 110000) {
        const drop = 15000;
        household = {
          ...household,
          monthlyIncomeCents: asCents(Math.max(0, (household.monthlyIncomeCents as number) - drop))
        };
        const ev: DomainEvent = {
          kind: "household-shock",
          month: nextMonth,
          shockType: "guardian-job-loss",
          incomeDeltaCents: asCents(-drop),
          costDeltaCents: asCents(0)
        };
        events.push(ev);
        logAdditions.push(ev);
      } else {
        const gain = 18000;
        household = {
          ...household,
          monthlyIncomeCents: asCents((household.monthlyIncomeCents as number) + gain)
        };
        const ev: DomainEvent = {
          kind: "household-shock",
          month: nextMonth,
          shockType: "guardian-rehired",
          incomeDeltaCents: asCents(gain),
          costDeltaCents: asCents(0)
        };
        events.push(ev);
        logAdditions.push(ev);
      }
    }
  }

  let updatedPlayer: Character = {
    ...player,
    lastUpdatedMonth: nextMonth,
    attributes: developed.attributes,
    skills: developed.skills,
    educationStage: nextEducationStage,
    carePlacement:
      ageMonths >= ADULTHOOD_MONTHS && player.carePlacement.kind !== "independent-adult"
        ? {
            kind: "independent-adult",
            exitedMonth: nextMonth,
            hadOutOfHomeCare: hasOutOfHomeCareHistory(player.carePlacement, player.birthContext)
          }
        : player.carePlacement
  };

  // 3. Incarceration handling (terminates active employment, training, and benefits)
  const isIncarcerated = updatedPlayer.incarceratedMonthsRemaining > 0;
  if (isIncarcerated) {
    const termRes = terminateCharacterEmployment(
      updatedPlayer,
      nextOrganizations,
      nextMonth,
      { kind: "unemployed" }
    );
    const prevTraining = termRes.character.training;
    const hadBenefits =
      termRes.character.benefits.foodAssistanceActive ||
      termRes.character.benefits.healthSubsidyActive ||
      termRes.character.benefits.independentLivingSupportActive;
    const nextBenefits = {
      foodAssistanceActive: false,
      healthSubsidyActive: false,
      independentLivingSupportActive: false
    };
    updatedPlayer = {
      ...termRes.character,
      incarceratedMonthsRemaining: updatedPlayer.incarceratedMonthsRemaining - 1,
      training: null,
      benefits: nextBenefits
    };
    nextOrganizations = termRes.organizations;
    if (termRes.event !== null) {
      events.push(termRes.event);
      logAdditions.push(termRes.event);
    }
    if (prevTraining !== null) {
      const intEv: DomainEvent = {
        kind: "training-interrupted",
        month: nextMonth,
        programId: prevTraining.programId,
        reason: "incarcerated"
      };
      events.push(intEv);
      logAdditions.push(intEv);
    }
    if (hadBenefits) {
      const benEv: DomainEvent = {
        kind: "benefits-updated",
        month: nextMonth,
        benefits: nextBenefits
      };
      events.push(benEv);
      logAdditions.push(benEv);
    }
  }

  // 4. Training progress for minors (adult training tuition & progress runs in budget step 9)
  if (!isIncarcerated && ageMonths < ADULTHOOD_MONTHS && updatedPlayer.training !== null) {
    const prog = world.trainingProgramsById.get(updatedPlayer.training.programId);
    const remaining = updatedPlayer.training.remainingMonths - 1;
    if (remaining <= 0 && prog !== undefined) {
      const nextCreds = updatedPlayer.credentials.includes(prog.grantedCredential)
        ? updatedPlayer.credentials
        : [...updatedPlayer.credentials, prog.grantedCredential];
      const currentSkill = updatedPlayer.skills[prog.skillId] ?? 0;
      const nextSkill = applyDiminishingGrowth(currentSkill, 1.0, prog.skillGain);
      updatedPlayer = {
        ...updatedPlayer,
        training: null,
        credentials: nextCreds,
        skills: {
          ...updatedPlayer.skills,
          [prog.skillId]: nextSkill
        }
      };
      const compEv: DomainEvent = {
        kind: "training-completed",
        month: nextMonth,
        programId: prog.id,
        credentialId: prog.grantedCredential
      };
      events.push(compEv);
      logAdditions.push(compEv);
      if (prog.grantedCredential === "cred.ged" && updatedPlayer.educationStage === "left-early") {
        updatedPlayer = {
          ...updatedPlayer,
          educationStage: "graduated"
        };
        const gedEv: DomainEvent = {
          kind: "education-changed",
          month: nextMonth,
          stage: "graduated",
          reason: "ged-completed"
        };
        events.push(gedEv);
        logAdditions.push(gedEv);
      }
    } else {
      updatedPlayer = {
        ...updatedPlayer,
        training: {
          ...updatedPlayer.training,
          remainingMonths: remaining
        }
      };
    }
  }

  // 5. Small business cashflow conditioned on regional demand index & available business hours
  let businessDrawCents = asCents(0);
  if (!isIncarcerated && updatedPlayer.business !== null && updatedPlayer.business.active) {
    const demandBase = nextWorldRegions[updatedPlayer.regionId]?.economyDemandIndex ?? 1.0;
    const demandRoll = nextFloat(rng.economy);
    rng = { ...rng, economy: demandRoll.next };
    const demandFactor =
      demandBase *
      (0.85 + demandRoll.value * 0.35) *
      Math.max(0.4, initialTimeBudget.businessCapacityFactor);
    const bizRes = stepSmallBusinessCashflow(updatedPlayer.business, demandFactor);
    businessDrawCents = bizRes.ownerDrawCents;
    updatedPlayer = {
      ...updatedPlayer,
      business: bizRes.updatedBusiness
    };
    if (bizRes.closedThisMonth) {
      const closeEv: DomainEvent = {
        kind: "business-closed",
        month: nextMonth,
        nameKey: bizRes.updatedBusiness.nameKey
      };
      events.push(closeEv);
      logAdditions.push(closeEv);
    }
  }

  // 6. Auto job search or training-first policy for unemployed adults
  let nextLastJobSearchMonth = state.lastJobSearchMonth;
  if (
    !isIncarcerated &&
    ageMonths >= ADULTHOOD_MONTHS &&
    ageYears < RETIREMENT_AGE_YEARS &&
    updatedPlayer.employment.kind === "unemployed"
  ) {
    if (state.policy.careerFocus === "prioritize-training" && updatedPlayer.training === null) {
      const needsGed =
        updatedPlayer.educationStage === "left-early" &&
        !updatedPlayer.credentials.includes("cred.ged");
      const preferredProgId = needsGed
        ? "prog.ged"
        : (updatedPlayer.skills["mechanics"] ?? 0) >= (updatedPlayer.skills["literacy"] ?? 0)
          ? "prog.auto-tech"
          : "prog.office-admin";
      const minCashThreshold = needsGed ? 15000 : 40000;
      if (
        updatedPlayer.health.condition !== "acute-illness" &&
        (updatedPlayer.cashCents as number) >= minCashThreshold
      ) {
        const candidateProg =
          world.trainingProgramsById.get(preferredProgId) ?? world.pack.trainingPrograms[0];
        if (
          candidateProg !== undefined &&
          !updatedPlayer.credentials.includes(candidateProg.grantedCredential)
        ) {
          updatedPlayer = {
            ...updatedPlayer,
            training: {
              programId: candidateProg.id,
              remainingMonths: candidateProg.durationMonths,
              monthlyTuitionCents: asCents(candidateProg.monthlyTuitionCents),
              missedPaymentMonths: 0
            }
          };
          const trainEv: DomainEvent = {
            kind: "training-started",
            month: nextMonth,
            programId: candidateProg.id
          };
          events.push(trainEv);
          logAdditions.push(trainEv);
        }
      }
    }

    if (
      state.policy.careerFocus === "auto-job-search" ||
      (state.policy.careerFocus === "prioritize-training" &&
        updatedPlayer.training === null &&
        updatedPlayer.credentials.length > 0)
    ) {
      const currentDemand = nextWorldRegions[updatedPlayer.regionId]?.economyDemandIndex ?? 1.0;
      const jobRes = attemptAdultJobSearch(
        updatedPlayer,
        nextMonth,
        rng,
        world,
        nextOrganizations,
        currentDemand
      );
      updatedPlayer = jobRes.updatedPlayer;
      nextOrganizations = jobRes.organizations;
      rng = jobRes.nextRng;
      nextLastJobSearchMonth = nextMonth;
      if (jobRes.event.kind === "employment-changed") {
        events.push(jobRes.event);
        logAdditions.push(jobRes.event);
      }
    }
  } else if (
    !isIncarcerated &&
    ageMonths >= ADULTHOOD_MONTHS &&
    ageYears < RETIREMENT_AGE_YEARS &&
    state.policy.careerFocus === "prioritize-training" &&
    updatedPlayer.employment.kind === "employed" &&
    updatedPlayer.training === null &&
    updatedPlayer.credentials.length > 0 &&
    updatedPlayer.health.condition !== "acute-illness"
  ) {
    const currentDemand = nextWorldRegions[updatedPlayer.regionId]?.economyDemandIndex ?? 1.0;
    const upgradeRes = attemptAdultJobSearch(
      updatedPlayer,
      nextMonth,
      rng,
      world,
      nextOrganizations,
      currentDemand,
      { requireCredentialUpgradeFromWageCents: updatedPlayer.employment.monthlyWageCents }
    );
    rng = upgradeRes.nextRng;
    if (upgradeRes.event.kind === "employment-changed") {
      updatedPlayer = upgradeRes.updatedPlayer;
      nextOrganizations = upgradeRes.organizations;
      nextLastJobSearchMonth = nextMonth;
      events.push(upgradeRes.event);
      logAdditions.push(upgradeRes.event);
    }
  }

  // 7. Organization closure, reopening, and non-player staffing fluctuation across all world orgs
  for (const orgId of Object.keys(nextOrganizations).sort()) {
    const empOrg = nextOrganizations[orgId];
    if (empOrg === undefined) {
      continue;
    }
    const regDemand = nextWorldRegions[empOrg.regionId]?.economyDemandIndex ?? 1.0;
    if (empOrg.status === "closed") {
      const reopenStep = stepNonPlayerOrganizationLifecycle(empOrg, regDemand, rng.npc);
      rng = { ...rng, npc: reopenStep.nextRng };
      if (reopenStep.reopenedThisMonth) {
        nextOrganizations = {
          ...nextOrganizations,
          [empOrg.id]: reopenStep.organization
        };
        if (empOrg.regionId === updatedPlayer.regionId) {
          const reopenEv: DomainEvent = {
            kind: "organization-reopened",
            month: nextMonth,
            organizationId: empOrg.id,
            nameKey: empOrg.nameKey
          };
          events.push(reopenEv);
          logAdditions.push(reopenEv);
        }
      }
      continue;
    }
    const closureProb = regDemand < 0.9 ? 0.002 : 0.0003;
    const closeRoll = sampleBernoulli(rng.npc, closureProb);
    rng = { ...rng, npc: closeRoll.next };
    if (closeRoll.value) {
      nextCharacters[updatedPlayer.id] = updatedPlayer;
      const closedOut = closeOrganizationAndPropagate(empOrg, nextCharacters);
      nextOrganizations = {
        ...nextOrganizations,
        [empOrg.id]: closedOut.organization
      };
      nextCharacters = { ...closedOut.characters };
      const refreshedPlayer = nextCharacters[updatedPlayer.id];
      if (refreshedPlayer !== undefined) {
        updatedPlayer = refreshedPlayer;
      }
      const affectedPlayer = closedOut.affectedMemberIds.includes(updatedPlayer.id);
      if (affectedPlayer || empOrg.regionId === updatedPlayer.regionId) {
        const orgCloseEv: DomainEvent = {
          kind: "organization-closed",
          month: nextMonth,
          organizationId: empOrg.id,
          nameKey: empOrg.nameKey,
          affectedPlayer
        };
        events.push(orgCloseEv);
        logAdditions.push(orgCloseEv);
      }
    } else {
      const staffStep = stepNonPlayerOrganizationLifecycle(empOrg, regDemand, rng.npc);
      rng = { ...rng, npc: staffStep.nextRng };
      if (staffStep.organization !== empOrg) {
        nextOrganizations = {
          ...nextOrganizations,
          [empOrg.id]: staffStep.organization
        };
      }
    }
  }

  // 8. Retirement check at 65
  if (ageYears >= RETIREMENT_AGE_YEARS && updatedPlayer.employment.kind === "employed") {
    const retiredRes = terminateCharacterEmployment(
      updatedPlayer,
      nextOrganizations,
      nextMonth,
      {
        kind: "retired",
        retiredMonth: nextMonth,
        monthlyPensionCents: asCents(DEFAULT_RETIREMENT_PENSION_CENTS)
      }
    );
    updatedPlayer = retiredRes.character;
    nextOrganizations = retiredRes.organizations;
    if (retiredRes.event !== null) {
      events.push(retiredRes.event);
      logAdditions.push(retiredRes.event);
    }
  }

  // 9. Monthly budget, savings yield, benefits, and debt service
  let updatedHousehold = household;
  if (ageMonths >= ADULTHOOD_MONTHS) {
    coResidentTransfers = calculateCoResidentSupportTransfers(
      updatedPlayer,
      household,
      nextCharacters,
      0,
      nextMonth
    );
  }

  if (ageMonths < ADULTHOOD_MONTHS) {
    const childMedCost = calculateOutOfPocketMedicalCostCents(
      updatedPlayer.health,
      updatedPlayer.benefits.healthSubsidyActive
    ) as number;
    const effectiveCost = asCents(
      Math.round((household.monthlyEssentialCostCents as number) * costFactor) +
        childMedCost +
        sharedHouseholdShockCostCents
    );
    const settled = applyBudgetSettlement(
      household.cashCents,
      household.monthlyIncomeCents,
      effectiveCost,
      household.arrearsCents
    );
    updatedHousehold = {
      ...household,
      cashCents: settled.nextCashCents,
      arrearsCents: settled.nextArrearsCents
    };
    if ((settled.newShortfallCents as number) > 0 && household.arrearsCents === asCents(0)) {
      const arrearsEv: DomainEvent = {
        kind: "arrears-incurred",
        month: nextMonth,
        scope: "household",
        shortfallCents: settled.newShortfallCents,
        totalArrearsCents: settled.nextArrearsCents
      };
      events.push(arrearsEv);
      logAdditions.push(arrearsEv);
    }
  } else if (!isIncarcerated) {
    const savingsYield = calculateSavingsYieldCents(updatedPlayer.savingsAssetsCents);
    let nextSavings = addCents(updatedPlayer.savingsAssetsCents, savingsYield);

    const incomeSettlement = calculateAdultNetMonthlyIncomeSettlement(updatedPlayer, {
      businessDrawCents,
      savingsYieldCents: savingsYield
    });
    if ((incomeSettlement.remainingSavingsTaxCents as number) > 0) {
      nextSavings = subtractCents(
        nextSavings,
        asCents(Math.min(nextSavings, incomeSettlement.remainingSavingsTaxCents))
      );
    }
    const totalIncome = incomeSettlement.netLivingIncomeCents;

    const baseEssentialBeforeSupport = calculateAdultEssentialCostBeforeSupportCents({
      housingTier: updatedPlayer.housingTier,
      adultMonthlyEssentialCostCents: region.adultMonthlyEssentialCostCents,
      householdMonthlyEssentialCostCents: household.monthlyEssentialCostCents,
      costFactor,
      benefits: updatedPlayer.benefits,
      health: updatedPlayer.health,
      sharedShockCostCents: sharedPlayerShockCostCents
    });
    coResidentTransfers = calculateCoResidentSupportTransfers(
      updatedPlayer,
      household,
      nextCharacters,
      baseEssentialBeforeSupport,
      nextMonth
    );
    const coResidentSupport = coResidentTransfers.reduce(
      (total, transfer) => total + (transfer.supportCents as number),
      0
    );
    const effectiveEssential = asCents(
      Math.max(15000, baseEssentialBeforeSupport - coResidentSupport)
    );

    // Draw from liquid savings to cover essential living shortfall before incurring arrears
    let startingCashForLiving = updatedPlayer.cashCents;
    const preLivingAvailable = (startingCashForLiving as number) + (totalIncome as number);
    if (preLivingAvailable < (effectiveEssential as number) && nextSavings > 0) {
      const needed = (effectiveEssential as number) - preLivingAvailable;
      const savingsDraw = Math.min(nextSavings, needed);
      startingCashForLiving = asCents((startingCashForLiving as number) + savingsDraw);
      nextSavings = asCents((nextSavings as number) - savingsDraw);
    }

    const settled = applyBudgetSettlement(
      startingCashForLiving,
      totalIncome,
      effectiveEssential,
      updatedPlayer.arrearsCents
    );

    let cashAfterLiving = settled.nextCashCents;
    const nextArrears = settled.nextArrearsCents;

    const updatedDebts: DebtContract[] = [];
    for (const debt of updatedPlayer.debts) {
      const debtStep = stepDebtContract(debt, cashAfterLiving);
      cashAfterLiving = subtractCents(cashAfterLiving, debtStep.paidCents);
      updatedDebts.push(debtStep.updatedDebt);
      if (debtStep.newlyDefaulted) {
        const defaultEv: DomainEvent = {
          kind: "debt-defaulted",
          month: nextMonth,
          debtId: debt.id,
          remainingCents: debtStep.updatedDebt.remainingCents
        };
        events.push(defaultEv);
        logAdditions.push(defaultEv);
      }
    }

    // Monthly training tuition & progress (paused cleanly during acute illness; half-pace when time-overbooked)
    const activeTimeBudget = calculateMonthlyTimeBudget(
      updatedPlayer,
      household,
      nextCharacters,
      nextMonth
    );
    let nextTraining = updatedPlayer.training;
    let nextCredentials = updatedPlayer.credentials;
    let nextSkills = updatedPlayer.skills;
    let nextAdultEducationStage = updatedPlayer.educationStage;
    if (nextTraining !== null && updatedPlayer.health.condition !== "acute-illness") {
      const prog = world.trainingProgramsById.get(nextTraining.programId);
      const tuition = nextTraining.monthlyTuitionCents as number;
      if ((cashAfterLiving as number) >= tuition) {
        cashAfterLiving = subtractCents(cashAfterLiving, asCents(tuition));
        const progressTick =
          activeTimeBudget.overbookedHours > 40 && (nextMonth as number) % 2 === 1 ? 0 : 1;
        const remaining = nextTraining.remainingMonths - progressTick;
        if (remaining <= 0 && prog !== undefined) {
          nextCredentials = nextCredentials.includes(prog.grantedCredential)
            ? nextCredentials
            : [...nextCredentials, prog.grantedCredential];
          const currentSkill = nextSkills[prog.skillId] ?? 0;
          nextSkills = {
            ...nextSkills,
            [prog.skillId]: applyDiminishingGrowth(currentSkill, 1.0, prog.skillGain)
          };
          nextTraining = null;
          const compEv: DomainEvent = {
            kind: "training-completed",
            month: nextMonth,
            programId: prog.id,
            credentialId: prog.grantedCredential
          };
          events.push(compEv);
          logAdditions.push(compEv);
          if (prog.grantedCredential === "cred.ged" && nextAdultEducationStage === "left-early") {
            nextAdultEducationStage = "graduated";
            const gedEv: DomainEvent = {
              kind: "education-changed",
              month: nextMonth,
              stage: "graduated",
              reason: "ged-completed"
            };
            events.push(gedEv);
            logAdditions.push(gedEv);
          }
        } else {
          nextTraining = {
            ...nextTraining,
            remainingMonths: remaining,
            missedPaymentMonths: 0
          };
        }
      } else {
        const missed = (nextTraining.missedPaymentMonths ?? 0) + 1;
        if (missed >= 2) {
          const interruptedProgramId = nextTraining.programId;
          nextTraining = null;
          const intEv: DomainEvent = {
            kind: "training-interrupted",
            month: nextMonth,
            programId: interruptedProgramId,
            reason: "unpaid-tuition"
          };
          events.push(intEv);
          logAdditions.push(intEv);
        } else {
          nextTraining = {
            ...nextTraining,
            missedPaymentMonths: missed
          };
        }
      }
    }

    if (
      state.policy.savingsFocus === "invest-savings" &&
      (cashAfterLiving as number) > 250000 &&
      (nextArrears as number) === 0
    ) {
      const reserve = 250000;
      const transfer = Math.min((cashAfterLiving as number) - reserve, 100000);
      cashAfterLiving = asCents((cashAfterLiving as number) - transfer);
      nextSavings = asCents((nextSavings as number) + transfer);
    }

    updatedPlayer = {
      ...updatedPlayer,
      cashCents: cashAfterLiving,
      savingsAssetsCents: nextSavings,
      arrearsCents: nextArrears,
      educationStage: nextAdultEducationStage,
      debts: updatedDebts,
      training: nextTraining,
      credentials: nextCredentials,
      skills: nextSkills
    };

    // Involuntary rental eviction when sustained arrears exceed 3x regional essential cost
    if (
      (nextArrears as number) > region.adultMonthlyEssentialCostCents * 3 &&
      (updatedPlayer.housingTier === "one-bedroom" || updatedPlayer.housingTier === "studio-rental")
    ) {
      const evictedTier: HousingTier =
        updatedPlayer.housingTier === "one-bedroom" ? "studio-rental" : "shared-room";
      const evictionRes = applyHouseholdHousingTierChange({
        characters: nextCharacters,
        households: state.households,
        player: updatedPlayer,
        currentHousehold: updatedHousehold,
        nextTier: evictedTier,
        adultBaseCostCents: region.adultMonthlyEssentialCostCents,
        cashDeltaCents: 0,
        month: nextMonth,
        lifeLogLength: state.lifeLog.length + logAdditions.length,
        allowOriginDeparture: false
      });
      nextCharacters = { ...evictionRes.characters };
      updatedHousehold = evictionRes.household;
      updatedPlayer = evictionRes.player;
      const evictEv: DomainEvent = {
        kind: "housing-changed",
        month: nextMonth,
        tier: evictedTier,
        reason: "eviction"
      };
      events.push(evictEv);
      logAdditions.push(evictEv);
    }

    // Re-evaluate active benefits (income, age, care history, training enrollment)
    if (
      updatedPlayer.benefits.foodAssistanceActive ||
      updatedPlayer.benefits.healthSubsidyActive ||
      updatedPlayer.benefits.independentLivingSupportActive
    ) {
      const countableIncome = calculateCountableMonthlyIncomeCents(
        updatedPlayer,
        businessDrawCents
      );
      const eligible = evaluateBenefitsEligibility(
        countableIncome,
        world.pack.fpgGuidelines.baseCents,
        ageMonths,
        updatedPlayer.carePlacement,
        updatedPlayer.training !== null
      );
      const nextBenefits = {
        foodAssistanceActive:
          updatedPlayer.benefits.foodAssistanceActive && eligible.foodAssistanceActive,
        healthSubsidyActive:
          updatedPlayer.benefits.healthSubsidyActive && eligible.healthSubsidyActive,
        independentLivingSupportActive:
          updatedPlayer.benefits.independentLivingSupportActive &&
          eligible.independentLivingSupportActive
      };
      if (
        nextBenefits.foodAssistanceActive !== updatedPlayer.benefits.foodAssistanceActive ||
        nextBenefits.healthSubsidyActive !== updatedPlayer.benefits.healthSubsidyActive ||
        nextBenefits.independentLivingSupportActive !==
          updatedPlayer.benefits.independentLivingSupportActive
      ) {
        updatedPlayer = {
          ...updatedPlayer,
          benefits: nextBenefits
        };
        const benEv: DomainEvent = {
          kind: "benefits-updated",
          month: nextMonth,
          benefits: nextBenefits
        };
        events.push(benEv);
        logAdditions.push(benEv);
      }
    }

    if ((settled.newShortfallCents as number) > 0 && player.arrearsCents === asCents(0)) {
      const arrearsEv: DomainEvent = {
        kind: "arrears-incurred",
        month: nextMonth,
        scope: "personal",
        shortfallCents: settled.newShortfallCents,
        totalArrearsCents: nextArrears
      };
      events.push(arrearsEv);
      logAdditions.push(arrearsEv);
    }
  }

  // 10. Health transition & Mortality check before adulthood milestone (LIFE-04)
  const postBudgetTime = calculateMonthlyTimeBudget(
    updatedPlayer,
    updatedHousehold,
    nextCharacters,
    nextMonth
  );
  const lifeFocusStep = applyQuarterlyLifeFocusEffects({
    lifeFocus: state.policy.lifeFocus ?? "balanced",
    player: updatedPlayer,
    household: updatedHousehold,
    characters: nextCharacters,
    relationships: state.relationships,
    ageMonths,
    isIncarcerated,
    nextMonth,
    remainingHours: postBudgetTime.remainingHours,
    world
  });
  updatedPlayer = lifeFocusStep.player;
  if (lifeFocusStep.events.length > 0) {
    events.push(...lifeFocusStep.events);
    logAdditions.push(...lifeFocusStep.events);
  }
  const playerHealthStep = stepCharacterHealth(
    updatedPlayer.health,
    ageYears,
    (updatedPlayer.arrearsCents as number) > 0,
    rng.health,
    postBudgetTime.overbookedHours
  );
  rng = { ...rng, health: playerHealthStep.nextRng };
  updatedPlayer = {
    ...updatedPlayer,
    health: playerHealthStep.health
  };
  if (playerHealthStep.changed) {
    const healthEv: DomainEvent = {
      kind: "health-changed",
      month: nextMonth,
      characterId: updatedPlayer.id,
      characterName: updatedPlayer.name,
      health: updatedPlayer.health
    };
    events.push(healthEv);
    logAdditions.push(healthEv);
  }

  const band = findMortalityBand(world, player.regionId, ageYears);
  const monthlyMortalityProb = clampUnit(
    annualToMonthlyProbability(band.annualProbability) *
      healthMortalityMultiplier(updatedPlayer.health)
  );
  const deathCheck = sampleBernoulli(rng.health, monthlyMortalityProb);
  rng = { ...rng, health: deathCheck.next };

  if (deathCheck.value) {
    nextOrganizations = releaseCharacterOrganizationMembership(
      updatedPlayer,
      nextOrganizations
    );
    updatedPlayer = {
      ...updatedPlayer,
      resolution: "archived",
      health: { ...DEFAULT_HEALTH_STATE },
      incarceratedMonthsRemaining: 0,
      survival: {
        kind: "deceased",
        deathMonth: nextMonth,
        causeKey: band.causeKey
      }
    };
  }

  nextCharacters[updatedPlayer.id] = updatedPlayer;
  const baseState: GameState = {
    ...state,
    currentMonth: nextMonth,
    characters: nextCharacters,
    households: {
      ...state.households,
      [updatedHousehold.id]: updatedHousehold
    },
    relationships: lifeFocusStep.relationships,
    worldRegions: nextWorldRegions,
    organizations: nextOrganizations,
    appliedShocks: nextShocks,
    discretionaryHoursUsedThisMonth: lifeFocusStep.hoursConsumed,
    rng
  };

  // 10b. Settle co-resident transfers, active NPC steps, adult-child boundary, and
  // per-household minor custody before closing the month (including player death months).
  const npcStep = advanceActiveNpcsAndGuardians({
    state: baseState,
    player: updatedPlayer,
    household: updatedHousehold,
    nextMonth,
    ageMonths,
    world,
    regionShockCostThisMonth,
    coResidentTransfers
  });
  const postNpcState = npcStep.state;
  updatedPlayer = npcStep.player;
  updatedHousehold = npcStep.household;
  nextOrganizations = postNpcState.organizations;
  rng = postNpcState.rng;
  if (npcStep.events.length > 0) {
    events.push(...npcStep.events);
    logAdditions.push(...npcStep.events);
  }

  const monthEvent: DomainEvent = {
    kind: "month-advanced",
    month: nextMonth,
    ageMonths,
    householdCashCents: updatedHousehold.cashCents,
    personalCashCents: updatedPlayer.cashCents
  };
  events.push(monthEvent);

  if (deathCheck.value) {
    const diedEvent: DomainEvent = {
      kind: "died",
      month: nextMonth,
      ageMonths,
      causeKey: band.causeKey
    };
    events.push(diedEvent);

    const stateOnDeath: GameState = {
      ...postNpcState,
      lastJobSearchMonth: nextLastJobSearchMonth,
      discretionaryHoursUsedThisMonth: 0
    };

    const summary = buildLifeSummary(
      stateOnDeath,
      updatedPlayer,
      updatedHousehold,
      nextMonth,
      band.causeKey
    );

    return {
      state: {
        ...stateOnDeath,
        phase: { kind: "ended", summary },
        lifeLog: [...stateOnDeath.lifeLog, ...logAdditions, diedEvent]
      },
      events
    };
  }

  // 11. Adulthood transition summary emitted once at age 18 (LIFE-03)
  let adulthoodSummaryEmitted = postNpcState.adulthoodSummaryEmitted;
  if (ageMonths >= ADULTHOOD_MONTHS && !adulthoodSummaryEmitted) {
    adulthoodSummaryEmitted = true;
    const adulthoodEvent: DomainEvent = {
      kind: "adulthood-reached",
      month: nextMonth,
      ageMonths,
      educationStage: updatedPlayer.educationStage,
      personalCashCents: updatedPlayer.cashCents,
      householdCashCents: updatedHousehold.cashCents,
      skillsSnapshot: { ...updatedPlayer.skills },
      unlockedOpportunities: computeUnlockedOpportunities(updatedPlayer)
    };
    events.push(adulthoodEvent);
    logAdditions.push(adulthoodEvent);
  }

  // 12. Evaluate due scheduled follow-ups (cancel/defer/fair tie-break) and random contextual encounters
  const hasActiveLocalMentor = postNpcState.relationships.some((r) => {
    if (r.fromId !== updatedPlayer.id || r.kind !== "mentor") {
      return false;
    }
    const mentor = postNpcState.characters[r.toId];
    return (
      mentor !== undefined &&
      mentor.survival.kind === "alive" &&
      mentor.resolution === "active" &&
      mentor.regionId === updatedPlayer.regionId
    );
  });
  const encounterPick = selectMonthlyEncounter({
    scheduledEncounters: postNpcState.scheduledEncounters,
    player: updatedPlayer,
    household: updatedHousehold,
    state: postNpcState,
    world,
    organizations: nextOrganizations,
    nextMonth,
    ageMonths,
    hasActiveLocalMentor,
    isIncarcerated,
    rngEncounter: rng.encounter
  });
  rng = { ...rng, encounter: encounterPick.nextRngEncounter };
  const nextScheduledEncounters = encounterPick.nextScheduledEncounters;

  if (encounterPick.candidate !== null) {
    const encounter = encounterPick.candidate.encounter;
    const activeEncounter = buildActiveEncounter(
      encounterPick.candidate,
      postNpcState.nextEncounterSeq,
      nextMonth
    );
    const presentedEvent: DomainEvent = {
      kind: "encounter-presented",
      month: nextMonth,
      encounterId: activeEncounter.encounterId,
      instanceId: activeEncounter.instanceId,
      narrativeKey: encounter.narrativeKey
    };
    events.push(presentedEvent);
    const nextCooldowns =
      encounter.cooldownMonths !== undefined
        ? {
            ...postNpcState.encounterCooldownUntilMonth,
            [encounter.id]: addMonths(nextMonth, encounter.cooldownMonths)
          }
        : postNpcState.encounterCooldownUntilMonth;
    return {
      state: {
        ...postNpcState,
        adulthoodSummaryEmitted,
        lastJobSearchMonth: nextLastJobSearchMonth,
        discretionaryHoursUsedThisMonth: lifeFocusStep.hoursConsumed,
        phase: { kind: "awaiting-choice", encounter: activeEncounter },
        triggeredEncounterIds: postNpcState.triggeredEncounterIds.includes(encounter.id)
          ? postNpcState.triggeredEncounterIds
          : [...postNpcState.triggeredEncounterIds, encounter.id],
        encounterCooldownUntilMonth: nextCooldowns,
        scheduledEncounters: nextScheduledEncounters,
        nextEncounterSeq: postNpcState.nextEncounterSeq + 1,
        lifeLog: [...postNpcState.lifeLog, ...logAdditions, presentedEvent],
        rng
      },
      events
    };
  }

  return {
    state: {
      ...postNpcState,
      adulthoodSummaryEmitted,
      lastJobSearchMonth: nextLastJobSearchMonth,
      discretionaryHoursUsedThisMonth: lifeFocusStep.hoursConsumed,
      scheduledEncounters: nextScheduledEncounters,
      lifeLog:
        logAdditions.length > 0 ? [...postNpcState.lifeLog, ...logAdditions] : postNpcState.lifeLog,
      rng
    },
    events
  };
}

function handleAdvance(
  state: GameState,
  maxMonths: number,
  world: LoadedWorld
): StepResult {
  if (state.phase.kind === "ended") {
    return { kind: "rejected", reason: "ended" };
  }
  if (state.phase.kind === "awaiting-choice") {
    return { kind: "rejected", reason: "awaiting-choice" };
  }
  if (!Number.isSafeInteger(maxMonths) || maxMonths < 1 || maxMonths > 120) {
    return { kind: "rejected", reason: "invalid-advance-months" };
  }

  let current = state;
  const allEvents: DomainEvent[] = [];

  for (let i = 0; i < maxMonths; i += 1) {
    const stepOut = advanceSingleMonth(current, world);
    current = stepOut.state;
    allEvents.push(...stepOut.events);
    if (current.phase.kind !== "advancing") {
      break;
    }
  }

  return {
    kind: "accepted",
    transition: {
      state: current,
      events: allEvents
    }
  };
}

function handleChoose(
  state: GameState,
  encounterId: EncounterId,
  choiceId: ChoiceId,
  world: LoadedWorld
): StepResult {
  if (state.phase.kind === "ended") {
    return { kind: "rejected", reason: "ended" };
  }
  if (state.phase.kind !== "awaiting-choice") {
    return { kind: "rejected", reason: "no-active-encounter" };
  }

  const active = state.phase.encounter;
  if (active.encounterId !== encounterId || !active.availableChoiceIds.includes(choiceId)) {
    return { kind: "rejected", reason: "invalid-choice" };
  }

  const def = world.encountersById.get(encounterId);
  const choiceDef = def?.choices.find((c) => c.id === choiceId);
  if (def === undefined || choiceDef === undefined) {
    return { kind: "rejected", reason: "invalid-choice" };
  }

  const weightedOutcomes = [...choiceDef.outcomes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((o) => ({ item: o, weight: o.weight }));

  const sampled = sampleWeighted(state.rng.encounter, weightedOutcomes);
  const outcome = sampled.value;
  const nextRng: RngStreams = {
    ...state.rng,
    encounter: sampled.next
  };

  const player = requirePlayer(state);
  if (player.survival.kind === "deceased") {
    return { kind: "rejected", reason: "ended" };
  }
  if (player.incarceratedMonthsRemaining > 0) {
    return { kind: "rejected", reason: "incarcerated" };
  }
  const household = requireHousehold(state, player.householdId);
  const outcomeRes = applyEncounterOutcomeTransition({
    active,
    choiceId,
    outcome,
    player,
    household,
    currentMonth: state.currentMonth,
    lifeLogLength: state.lifeLog.length,
    characters: state.characters,
    households: state.households,
    organizations: state.organizations,
    relationships: state.relationships,
    scheduledEncounters: state.scheduledEncounters,
    world,
    popRng: nextRng.population
  });

  return {
    kind: "accepted",
    transition: {
      state: {
        ...state,
        phase: { kind: "advancing" },
        characters: outcomeRes.characters,
        households: outcomeRes.households,
        organizations: outcomeRes.organizations,
        relationships: outcomeRes.relationships,
        scheduledEncounters: outcomeRes.scheduledEncounters,
        notableChoices: [
          ...state.notableChoices,
          {
            month: state.currentMonth,
            encounterId: active.encounterId,
            choiceId,
            outcomeKey: outcomeRes.outcomeKey
          }
        ],
        lifeLog: [...state.lifeLog, ...outcomeRes.events],
        rng: {
          ...nextRng,
          population: outcomeRes.nextPopRng
        }
      },
      events: outcomeRes.events
    }
  };
}

function handleSetPolicy(state: GameState, policy: PlayerPolicy): StepResult {
  if (state.phase.kind === "ended") {
    return { kind: "rejected", reason: "ended" };
  }
  if (state.phase.kind === "awaiting-choice") {
    return { kind: "rejected", reason: "awaiting-choice" };
  }

  const nextLifeFocus = policy.lifeFocus ?? state.policy.lifeFocus ?? "balanced";
  const normalizedPolicy: PlayerPolicy = {
    savingsFocus: policy.savingsFocus,
    activityFocus: policy.activityFocus,
    careerFocus: policy.careerFocus,
    lifeFocus: nextLifeFocus
  };

  const policyEvent: DomainEvent = {
    kind: "policy-changed",
    month: state.currentMonth,
    savingsFocus: normalizedPolicy.savingsFocus,
    activityFocus: normalizedPolicy.activityFocus,
    careerFocus: normalizedPolicy.careerFocus,
    lifeFocus: nextLifeFocus
  };

  return {
    kind: "accepted",
    transition: {
      state: {
        ...state,
        policy: normalizedPolicy,
        lifeLog: [...state.lifeLog, policyEvent]
      },
      events: [policyEvent]
    }
  };
}

function handleMoveRegion(
  state: GameState,
  toRegionId: RegionId,
  world: LoadedWorld
): StepResult {
  if (state.phase.kind === "ended") {
    return { kind: "rejected", reason: "ended" };
  }
  if (state.phase.kind === "awaiting-choice") {
    return { kind: "rejected", reason: "awaiting-choice" };
  }

  const player = requirePlayer(state);
  if (player.survival.kind === "deceased") {
    return { kind: "rejected", reason: "ended" };
  }
  if (player.incarceratedMonthsRemaining > 0) {
    return { kind: "rejected", reason: "incarcerated" };
  }
  const ageYears = deriveAgeYears(player.birthMonth, state.currentMonth);
  if (ageYears < 18) {
    return { kind: "rejected", reason: "forbidden-for-age" };
  }

  const routes = world.routesFromRegion.get(player.regionId) ?? [];
  const route = routes.find((r) => r.toRegionId === toRegionId);
  if (route === undefined) {
    return { kind: "rejected", reason: "invalid-route" };
  }

  if ((player.cashCents as number) < route.moveCostCents) {
    return { kind: "rejected", reason: "insufficient-cash" };
  }

  return {
    kind: "accepted",
    transition: applyFamilyRegionMigration({
      state,
      player,
      toRegionId,
      moveCostCents: route.moveCostCents,
      world
    })
  };
}

function resolveLastLifeActionMonth(
  lifeLog: readonly DomainEvent[],
  actionKind: LifeActionKind
): MonthIndex | null {
  for (let i = lifeLog.length - 1; i >= 0; i -= 1) {
    const ev = lifeLog[i];
    if (ev?.kind === "life-action-taken" && ev.actionKind === actionKind) {
      return ev.month;
    }
  }
  return null;
}

function resolveCooldownMonthsRemaining(
  lifeLog: readonly DomainEvent[],
  actionKind: LifeActionKind,
  currentMonth: MonthIndex,
  cooldownMonths: number
): number {
  const lastActionMonth = resolveLastLifeActionMonth(lifeLog, actionKind);
  if (lastActionMonth === null) {
    return 0;
  }
  return Math.max(0, cooldownMonths - ((currentMonth as number) - (lastActionMonth as number)));
}

type NurturePlan = Readonly<{
  mode: NurtureMode;
  targetChar: Character;
  cashCostCents: Cents;
  recipientTransferCents: Cents;
  closenessDelta: number;
  trustDelta: number;
  socialDelta: number;
  summaryKey: string;
}>;

function resolveNurtureRelationshipPlan(
  state: GameState,
  player: Character,
  targetCharacterId?: CharacterId,
  nurtureMode?: NurtureMode
):
  | Readonly<{ ok: true; plan: NurturePlan }>
  | Readonly<{ ok: false; reason: "no-living-relationship" | "invalid-target" }> {
  const livingRelationships = state.relationships.filter((rel) => {
    if (rel.fromId !== player.id) {
      return false;
    }
    return isRelationshipTargetKnownAlive(player, rel, state.characters);
  });
  if (livingRelationships.length === 0) {
    return { ok: false, reason: "no-living-relationship" };
  }

  const chosenRel =
    targetCharacterId !== undefined
      ? livingRelationships.find((r) => r.toId === targetCharacterId)
      : [...livingRelationships].sort((a, b) => {
          const aSameRegion = state.characters[a.toId]?.regionId === player.regionId ? 0 : 1;
          const bSameRegion = state.characters[b.toId]?.regionId === player.regionId ? 0 : 1;
          return aSameRegion - bSameRegion || b.closeness - a.closeness || a.toId.localeCompare(b.toId);
        })[0];
  if (chosenRel === undefined) {
    return { ok: false, reason: "invalid-target" };
  }
  const targetChar = state.characters[chosenRel.toId];
  if (targetChar === undefined || !isRelationshipTargetKnownAlive(player, chosenRel, state.characters)) {
    return { ok: false, reason: "invalid-target" };
  }

  const effectiveMode: NurtureMode =
    nurtureMode !== undefined
      ? nurtureMode
      : (player.cashCents as number) >= 150000
        ? targetChar.householdId !== player.householdId && (targetChar.cashCents as number) < 150000
          ? "gift-support"
          : "shared-outing"
        : "contact";

  if (effectiveMode === "contact") {
    return {
      ok: true,
      plan: {
        mode: effectiveMode,
        targetChar,
        cashCostCents: asCents(0),
        recipientTransferCents: asCents(0),
        closenessDelta: 0.05,
        trustDelta: 0.05,
        socialDelta: 0.018,
        summaryKey: "lifeAction.nurtureRelationship.time"
      }
    };
  }

  const recipientGetsTransfer =
    effectiveMode === "gift-support" &&
    targetChar.householdId !== player.householdId &&
    (targetChar.cashCents as number) < 150000;

  return {
    ok: true,
    plan: {
      mode: effectiveMode,
      targetChar,
      cashCostCents: asCents(12000),
      recipientTransferCents: asCents(recipientGetsTransfer ? 12000 : 0),
      closenessDelta: 0.09,
      trustDelta: 0.08,
      socialDelta: 0.012,
      summaryKey:
        effectiveMode === "gift-support"
          ? "lifeAction.nurtureRelationship.supportive"
          : "lifeAction.nurtureRelationship.outing"
    }
  };
}

function resolveCompanionRelationship(
  state: GameState,
  player: Character
): Readonly<{ targetId: CharacterId; targetName: string }> | undefined {
  const companionRel = [...state.relationships]
    .filter((rel) => {
      if (rel.fromId !== player.id) {
        return false;
      }
      const target = state.characters[rel.toId];
      return (
        target !== undefined &&
        target.survival.kind === "alive" &&
        (target.householdId === player.householdId ||
          (target.regionId === player.regionId &&
            (rel.kind === "partner" || rel.kind === "spouse" || rel.kind === "friend")))
      );
    })
    .sort((a, b) => b.closeness - a.closeness || a.toId.localeCompare(b.toId))[0];
  if (companionRel === undefined) {
    return undefined;
  }
  const target = state.characters[companionRel.toId];
  if (target === undefined) {
    return undefined;
  }
  return {
    targetId: companionRel.toId,
    targetName: target.name
  };
}

/**
 * Computes monthly discretionary time availability, cash costs, cooldowns, targets, and
 * opportunity-cost warnings for adult personal life actions from shared engine rules.
 */
export function queryAdultActionAvailability(
  state: GameState,
  world: LoadedWorld,
  options?: Readonly<{ targetCharacterId?: CharacterId; nurtureMode?: NurtureMode }>
): AdultActionAvailabilitySnapshot {
  const player = requirePlayer(state);
  const household = requireHousehold(state, player.householdId);
  const timeBudget = calculateMonthlyTimeBudget(
    player,
    household,
    state.characters,
    state.currentMonth,
    state.discretionaryHoursUsedThisMonth ?? 0
  );
  const ageYears = deriveAgeYears(player.birthMonth, state.currentMonth);
  const globalReason: CommandError | undefined =
    state.phase.kind === "ended" || player.survival.kind === "deceased"
      ? "ended"
      : state.phase.kind === "awaiting-choice"
        ? "awaiting-choice"
        : player.incarceratedMonthsRemaining > 0
          ? "incarcerated"
          : ageYears < 18
            ? "forbidden-for-age"
            : undefined;

  const region = world.regionsById.get(player.regionId);
  const costFactor = state.policy.savingsFocus === "frugal" ? 0.92 : 1.0;
  const upcomingEssentialCostCents =
    region !== undefined
      ? calculateAdultEssentialCostBeforeSupportCents({
          housingTier: player.housingTier,
          adultMonthlyEssentialCostCents: region.adultMonthlyEssentialCostCents,
          householdMonthlyEssentialCostCents: household.monthlyEssentialCostCents,
          costFactor,
          benefits: player.benefits,
          health: player.health
        })
      : household.monthlyEssentialCostCents;
  const outstandingArrearsAndDebtCents = asCents(
    (player.arrearsCents as number) +
      (household.arrearsCents as number) +
      (sumOutstandingDebtCents(player.debts) as number)
  );

  // 1. negotiate-arrears
  const negCooldown = resolveCooldownMonthsRemaining(
    state.lifeLog,
    "negotiate-arrears",
    state.currentMonth,
    6
  );
  const totalArrears = (player.arrearsCents as number) + (household.arrearsCents as number);
  const negReason: CommandError | undefined =
    globalReason ??
    (totalArrears <= 0 ? "no-arrears" : negCooldown > 0 ? "action-cooldown" : undefined);

  // 2. nurture-relationship
  const nurtureCooldown = resolveCooldownMonthsRemaining(
    state.lifeLog,
    "nurture-relationship",
    state.currentMonth,
    2
  );
  const nurtureHours = LIFE_ACTION_HOURS["nurture-relationship"];
  const nurturePlanRes = resolveNurtureRelationshipPlan(
    state,
    player,
    options?.targetCharacterId,
    options?.nurtureMode
  );
  const nurtureCashCost = nurturePlanRes.ok ? nurturePlanRes.plan.cashCostCents : asCents(0);
  const nurtureReason: CommandError | undefined =
    globalReason ??
    (nurtureCooldown > 0
      ? "action-cooldown"
      : timeBudget.remainingHours < nurtureHours
        ? "insufficient-time"
        : !nurturePlanRes.ok
          ? nurturePlanRes.reason
          : (player.cashCents as number) < (nurtureCashCost as number)
            ? "insufficient-cash"
            : undefined);
  const nurtureOpportunityWarning =
    (nurtureCashCost as number) > 0 &&
    ((player.cashCents as number) - (nurtureCashCost as number) < (upcomingEssentialCostCents as number) ||
      (outstandingArrearsAndDebtCents as number) > 0);

  // 3. community-engagement
  const commCooldown = resolveCooldownMonthsRemaining(
    state.lifeLog,
    "community-engagement",
    state.currentMonth,
    3
  );
  const commHours = LIFE_ACTION_HOURS["community-engagement"];
  const commReason: CommandError | undefined =
    globalReason ??
    (commCooldown > 0
      ? "action-cooldown"
      : timeBudget.remainingHours < commHours
        ? "insufficient-time"
        : undefined);

  // 4. enjoy-surplus-experience
  const surplusCooldown = resolveCooldownMonthsRemaining(
    state.lifeLog,
    "enjoy-surplus-experience",
    state.currentMonth,
    3
  );
  const surplusHours = LIFE_ACTION_HOURS["enjoy-surplus-experience"];
  const surplusCost = asCents(80000);
  const surplusMinLiquid = asCents(200000);
  const hasSurplusAssets =
    (player.cashCents as number) >= (surplusCost as number) &&
    (player.cashCents as number) + (player.savingsAssetsCents as number) >= (surplusMinLiquid as number);
  const surplusReason: CommandError | undefined =
    globalReason ??
    (!hasSurplusAssets
      ? "insufficient-surplus"
      : surplusCooldown > 0
        ? "action-cooldown"
        : timeBudget.remainingHours < surplusHours
          ? "insufficient-time"
          : undefined);
  const surplusOpportunityWarning =
    (player.cashCents as number) - (surplusCost as number) < (upcomingEssentialCostCents as number) ||
    (outstandingArrearsAndDebtCents as number) > 0;
  const companion = resolveCompanionRelationship(state, player);

  return {
    remainingHours: timeBudget.remainingHours,
    usedHours: timeBudget.usedHours,
    totalHours: timeBudget.totalHours,
    discretionaryHoursUsed: timeBudget.discretionaryHoursUsed,
    actions: {
      "negotiate-arrears": {
        action: "negotiate-arrears",
        available: negReason === undefined,
        ...(negReason !== undefined ? { reason: negReason } : {}),
        hoursRequired: LIFE_ACTION_HOURS["negotiate-arrears"],
        remainingHours: timeBudget.remainingHours,
        cashCostCents: asCents(0),
        cooldownMonthsRemaining: negCooldown,
        opportunityCostWarning: false
      },
      "nurture-relationship": {
        action: "nurture-relationship",
        available: nurtureReason === undefined,
        ...(nurtureReason !== undefined ? { reason: nurtureReason } : {}),
        hoursRequired: nurtureHours,
        remainingHours: timeBudget.remainingHours,
        cashCostCents: nurtureCashCost,
        cooldownMonthsRemaining: nurtureCooldown,
        opportunityCostWarning: nurtureOpportunityWarning,
        ...(nurturePlanRes.ok
          ? {
              resolvedTargetId: nurturePlanRes.plan.targetChar.id,
              resolvedTargetName: nurturePlanRes.plan.targetChar.name,
              recipientCashGainCents: nurturePlanRes.plan.recipientTransferCents
            }
          : {})
      },
      "community-engagement": {
        action: "community-engagement",
        available: commReason === undefined,
        ...(commReason !== undefined ? { reason: commReason } : {}),
        hoursRequired: commHours,
        remainingHours: timeBudget.remainingHours,
        cashCostCents: asCents(0),
        cooldownMonthsRemaining: commCooldown,
        opportunityCostWarning: false
      },
      "enjoy-surplus-experience": {
        action: "enjoy-surplus-experience",
        available: surplusReason === undefined,
        ...(surplusReason !== undefined ? { reason: surplusReason } : {}),
        hoursRequired: surplusHours,
        remainingHours: timeBudget.remainingHours,
        cashCostCents: surplusCost,
        cooldownMonthsRemaining: surplusCooldown,
        minimumCashRequiredCents: surplusCost,
        minimumLiquidAssetsCents: surplusMinLiquid,
        upcomingEssentialCostCents,
        outstandingArrearsAndDebtCents,
        opportunityCostWarning: surplusOpportunityWarning,
        ...(companion !== undefined
          ? {
              resolvedTargetId: companion.targetId,
              resolvedTargetName: companion.targetName
            }
          : {})
      }
    }
  };
}

function handlePerformAction(
  state: GameState,
  action: PerformableAction,
  world: LoadedWorld,
  occupationId?: string,
  targetCharacterId?: CharacterId,
  nurtureMode?: NurtureMode
): StepResult {
  if (state.phase.kind === "ended") {
    return { kind: "rejected", reason: "ended" };
  }
  if (state.phase.kind === "awaiting-choice") {
    return { kind: "rejected", reason: "awaiting-choice" };
  }

  const player = requirePlayer(state);
  if (player.survival.kind === "deceased") {
    return { kind: "rejected", reason: "ended" };
  }
  if (player.incarceratedMonthsRemaining > 0) {
    return { kind: "rejected", reason: "incarcerated" };
  }
  const ageMonths = deriveAgeMonths(player.birthMonth, state.currentMonth);
  const ageYears = deriveAgeYears(player.birthMonth, state.currentMonth);

  if (ageYears < 18) {
    return { kind: "rejected", reason: "forbidden-for-age" };
  }

  switch (action) {
    case "seek-adult-employment": {
      if (player.employment.kind === "employed") {
        return { kind: "rejected", reason: "already-employed" };
      }
      if (player.employment.kind === "retired" || ageYears >= RETIREMENT_AGE_YEARS) {
        return { kind: "rejected", reason: "retired" };
      }
      if (state.lastJobSearchMonth === state.currentMonth) {
        return { kind: "rejected", reason: "job-search-limit-reached" };
      }
      const currentDemand = state.worldRegions[player.regionId]?.economyDemandIndex ?? 1.0;
      const jobRes = attemptAdultJobSearch(
        player,
        state.currentMonth,
        state.rng,
        world,
        state.organizations,
        currentDemand,
        occupationId !== undefined ? { preferredOccupationId: occupationId } : undefined
      );
      if (jobRes.rejected === true) {
        return { kind: "rejected", reason: "ineligible-occupation" };
      }
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            lastJobSearchMonth: state.currentMonth,
            characters: {
              ...state.characters,
              [jobRes.updatedPlayer.id]: jobRes.updatedPlayer
            },
            organizations: jobRes.organizations,
            lifeLog: [...state.lifeLog, jobRes.event],
            rng: jobRes.nextRng
          },
          events: [jobRes.event]
        }
      };
    }

    case "pay-arrears": {
      if ((player.arrearsCents as number) <= 0) {
        return { kind: "rejected", reason: "no-arrears" };
      }
      if ((player.cashCents as number) <= 0) {
        return { kind: "rejected", reason: "insufficient-cash" };
      }
      const payment = asCents(Math.min(player.cashCents, player.arrearsCents));
      const updatedPlayer: Character = {
        ...player,
        cashCents: subtractCents(player.cashCents, payment),
        arrearsCents: subtractCents(player.arrearsCents, payment)
      };
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            characters: {
              ...state.characters,
              [updatedPlayer.id]: updatedPlayer
            }
          },
          events: []
        }
      };
    }

    case "take-loan": {
      const hasActiveOrDefaulted = player.debts.some(
        (d) => d.status === "active" || d.status === "defaulted"
      );
      if (hasActiveOrDefaulted) {
        return { kind: "rejected", reason: "loan-limit-reached" };
      }
      const principal = asCents(100000);
      const debt: DebtContract = {
        id: `debt-${String(state.currentMonth)}-${String(player.debts.length + 1)}`,
        lenderKey: "lender.pg.credit-union",
        principalCents: principal,
        remainingCents: principal,
        monthlyInterestBps: 75,
        minimumMonthlyPaymentCents: asCents(9500),
        missedMonths: 0,
        status: "active"
      };
      const loanEv: DomainEvent = {
        kind: "debt-taken",
        month: state.currentMonth,
        debtId: debt.id,
        principalCents: principal
      };
      const updatedPlayer: Character = {
        ...player,
        cashCents: addCents(player.cashCents, principal),
        debts: [...player.debts, debt]
      };
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            characters: {
              ...state.characters,
              [updatedPlayer.id]: updatedPlayer
            },
            lifeLog: [...state.lifeLog, loanEv]
          },
          events: [loanEv]
        }
      };
    }

    case "apply-benefits": {
      const monthlyIncome = calculateCountableMonthlyIncomeCents(player);
      const nextBenefits = evaluateBenefitsEligibility(
        monthlyIncome,
        world.pack.fpgGuidelines.baseCents,
        ageMonths,
        player.carePlacement,
        player.training !== null
      );
      const benEv: DomainEvent = {
        kind: "benefits-updated",
        month: state.currentMonth,
        benefits: nextBenefits
      };
      const updatedPlayer: Character = {
        ...player,
        benefits: nextBenefits
      };
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            characters: {
              ...state.characters,
              [updatedPlayer.id]: updatedPlayer
            },
            lifeLog: [...state.lifeLog, benEv]
          },
          events: [benEv]
        }
      };
    }

    case "upgrade-housing": {
      const nextTierInfo: Readonly<{ tier: HousingTier; depositCents: number }> | null = (() => {
        switch (player.housingTier) {
          case "shared-room":
            return { tier: "studio-rental", depositCents: 100000 };
          case "studio-rental":
            return { tier: "one-bedroom", depositCents: 180000 };
          case "one-bedroom":
            return { tier: "owned-home", depositCents: 1500000 };
          case "owned-home":
            return null;
        }
      })();
      if (nextTierInfo === null) {
        return { kind: "rejected", reason: "max-housing-reached" };
      }
      if ((player.cashCents as number) < nextTierInfo.depositCents) {
        return { kind: "rejected", reason: "insufficient-cash" };
      }
      const currentHousehold = requireHousehold(state, player.householdId);
      const regionDef = world.regionsById.get(player.regionId);
      const housingRes = applyHouseholdHousingTierChange({
        characters: state.characters,
        households: state.households,
        player,
        currentHousehold,
        nextTier: nextTierInfo.tier,
        adultBaseCostCents:
          regionDef?.adultMonthlyEssentialCostCents ?? currentHousehold.monthlyEssentialCostCents,
        cashDeltaCents: -nextTierInfo.depositCents,
        month: state.currentMonth,
        lifeLogLength: state.lifeLog.length,
        allowOriginDeparture: true
      });
      const houseEv: DomainEvent = {
        kind: "housing-changed",
        month: state.currentMonth,
        tier: nextTierInfo.tier
      };
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            characters: housingRes.characters,
            households: housingRes.households,
            lifeLog: [...state.lifeLog, houseEv]
          },
          events: [houseEv]
        }
      };
    }

    case "downgrade-housing": {
      const prevTierInfo: Readonly<{ tier: HousingTier; proceedsCents: number }> | null = (() => {
        switch (player.housingTier) {
          case "owned-home":
            return { tier: "one-bedroom", proceedsCents: OWNED_HOME_SALE_PROCEEDS_CENTS };
          case "one-bedroom":
            return { tier: "studio-rental", proceedsCents: 0 };
          case "studio-rental":
            return { tier: "shared-room", proceedsCents: 0 };
          case "shared-room":
            return null;
        }
      })();
      if (prevTierInfo === null) {
        return { kind: "rejected", reason: "min-housing-reached" };
      }
      const currentHousehold = requireHousehold(state, player.householdId);
      const regionDef = world.regionsById.get(player.regionId);
      const housingRes = applyHouseholdHousingTierChange({
        characters: state.characters,
        households: state.households,
        player,
        currentHousehold,
        nextTier: prevTierInfo.tier,
        adultBaseCostCents:
          regionDef?.adultMonthlyEssentialCostCents ?? currentHousehold.monthlyEssentialCostCents,
        cashDeltaCents: prevTierInfo.proceedsCents,
        month: state.currentMonth,
        lifeLogLength: state.lifeLog.length,
        allowOriginDeparture: false
      });
      const houseEv: DomainEvent = {
        kind: "housing-changed",
        month: state.currentMonth,
        tier: prevTierInfo.tier
      };
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            characters: housingRes.characters,
            households: housingRes.households,
            lifeLog: [...state.lifeLog, houseEv]
          },
          events: [houseEv]
        }
      };
    }

    case "deposit-savings": {
      const deposit = asCents(50000);
      if ((player.cashCents as number) < (deposit as number)) {
        return { kind: "rejected", reason: "insufficient-cash" };
      }
      const updatedPlayer: Character = {
        ...player,
        cashCents: subtractCents(player.cashCents, deposit),
        savingsAssetsCents: addCents(player.savingsAssetsCents, deposit)
      };
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            characters: {
              ...state.characters,
              [updatedPlayer.id]: updatedPlayer
            }
          },
          events: []
        }
      };
    }

    case "withdraw-savings": {
      if ((player.savingsAssetsCents as number) <= 0) {
        return { kind: "rejected", reason: "insufficient-savings" };
      }
      const withdrawal = asCents(Math.min(50000, player.savingsAssetsCents));
      const updatedPlayer: Character = {
        ...player,
        cashCents: addCents(player.cashCents, withdrawal),
        savingsAssetsCents: subtractCents(player.savingsAssetsCents, withdrawal)
      };
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            characters: {
              ...state.characters,
              [updatedPlayer.id]: updatedPlayer
            }
          },
          events: []
        }
      };
    }

    case "negotiate-arrears": {
      const availability = queryAdultActionAvailability(state, world);
      const negAvail = availability.actions["negotiate-arrears"];
      if (!negAvail.available) {
        return { kind: "rejected", reason: negAvail.reason ?? "no-arrears" };
      }
      const currentHousehold = requireHousehold(state, player.householdId);
      const personalArrears = player.arrearsCents as number;
      const householdArrears = currentHousehold.arrearsCents as number;
      const totalArrears = personalArrears + householdArrears;

      const hasActiveOrDefaultedDebt = player.debts.some(
        (d) => d.status === "active" || d.status === "defaulted"
      );
      let reliefCentsNum: number;
      let nextDebts = player.debts;
      let summaryKey: string;
      const emittedEvents: DomainEvent[] = [];

      if (!hasActiveOrDefaultedDebt && totalArrears >= 40000) {
        reliefCentsNum = Math.min(120000, totalArrears);
        const principal = asCents(reliefCentsNum);
        const installmentPlan: DebtContract = {
          id: `plan-${String(state.currentMonth)}-${String(player.debts.length + 1)}`,
          lenderKey: "lender.pg.credit-union",
          principalCents: principal,
          remainingCents: principal,
          monthlyInterestBps: 25,
          minimumMonthlyPaymentCents: asCents(Math.max(3000, Math.ceil(reliefCentsNum / 24))),
          missedMonths: 0,
          status: "active"
        };
        nextDebts = [...player.debts, installmentPlan];
        summaryKey = "lifeAction.negotiateArrears.installment";
      } else {
        reliefCentsNum = Math.min(
          totalArrears,
          Math.min(45000, Math.max(15000, Math.round(totalArrears * 0.3)))
        );
        summaryKey = "lifeAction.negotiateArrears.hardship";
      }

      const personalRelief = Math.min(personalArrears, reliefCentsNum);
      const householdRelief = Math.min(householdArrears, reliefCentsNum - personalRelief);
      const nextPersonalArrears = asCents(personalArrears - personalRelief);
      const nextHouseholdArrears = asCents(householdArrears - householdRelief);
      const updatedHousehold: Household = {
        ...currentHousehold,
        arrearsCents: nextHouseholdArrears
      };

      const countableIncome = calculateCountableMonthlyIncomeCents(player);
      const nextBenefits = evaluateBenefitsEligibility(
        countableIncome,
        world.pack.fpgGuidelines.baseCents,
        ageMonths,
        player.carePlacement,
        player.training !== null
      );
      const updatedPlayer: Character = {
        ...player,
        arrearsCents: nextPersonalArrears,
        debts: nextDebts,
        benefits: {
          foodAssistanceActive: player.benefits.foodAssistanceActive || nextBenefits.foodAssistanceActive,
          healthSubsidyActive: player.benefits.healthSubsidyActive || nextBenefits.healthSubsidyActive,
          independentLivingSupportActive:
            player.benefits.independentLivingSupportActive ||
            nextBenefits.independentLivingSupportActive
        }
      };
      const actionEv: DomainEvent = {
        kind: "life-action-taken",
        month: state.currentMonth,
        actionKind: "negotiate-arrears",
        cashDeltaCents: asCents(0),
        arrearsReliefCents: asCents(personalRelief + householdRelief),
        summaryKey
      };
      emittedEvents.push(actionEv);
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            discretionaryHoursUsedThisMonth:
              (state.discretionaryHoursUsedThisMonth ?? 0) + negAvail.hoursRequired,
            characters: {
              ...state.characters,
              [updatedPlayer.id]: updatedPlayer
            },
            households: {
              ...state.households,
              [updatedHousehold.id]: updatedHousehold
            },
            lifeLog: [...state.lifeLog, ...emittedEvents]
          },
          events: emittedEvents
        }
      };
    }

    case "nurture-relationship": {
      const availability = queryAdultActionAvailability(state, world, {
        ...(targetCharacterId !== undefined ? { targetCharacterId } : {}),
        ...(nurtureMode !== undefined ? { nurtureMode } : {})
      });
      const nurtureAvail = availability.actions["nurture-relationship"];
      if (!nurtureAvail.available) {
        return { kind: "rejected", reason: nurtureAvail.reason ?? "invalid-target" };
      }
      const planRes = resolveNurtureRelationshipPlan(state, player, targetCharacterId, nurtureMode);
      if (!planRes.ok) {
        return { kind: "rejected", reason: planRes.reason };
      }
      const { targetChar, cashCostCents, recipientTransferCents, closenessDelta, trustDelta, socialDelta, summaryKey } =
        planRes.plan;

      if (targetChar.survival.kind === "deceased") {
        const nextRelationships = recordRelationshipObservation(state.relationships, {
          playerId: player.id,
          targetId: targetChar.id,
          knownSurvival: "deceased",
          observedMonth: state.currentMonth
        });
        const actionEv: DomainEvent = {
          kind: "life-action-taken",
          month: state.currentMonth,
          actionKind: "nurture-relationship",
          targetId: targetChar.id,
          targetName: targetChar.name,
          cashDeltaCents: asCents(0),
          summaryKey: "lifeAction.nurtureRelationship.remoteDeceased"
        };
        const diedNoticeEv: DomainEvent = {
          kind: "npc-died",
          month: state.currentMonth,
          characterId: targetChar.id,
          name: targetChar.name,
          causeKey: targetChar.survival.causeKey
        };
        return {
          kind: "accepted",
          transition: {
            state: {
              ...state,
              discretionaryHoursUsedThisMonth:
                (state.discretionaryHoursUsedThisMonth ?? 0) + nurtureAvail.hoursRequired,
              relationships: nextRelationships,
              lifeLog: [...state.lifeLog, actionEv, diedNoticeEv]
            },
            events: [actionEv, diedNoticeEv]
          }
        };
      }

      let nextRelationships = upsertRelationship(state.relationships, {
        fromId: player.id,
        toId: targetChar.id,
        closenessDelta,
        trustDelta,
        month: state.currentMonth,
        knownSurvival: "alive",
        lastObservedMonth: state.currentMonth
      });
      if (
        state.relationships.some((r) => r.fromId === targetChar.id && r.toId === player.id)
      ) {
        nextRelationships = upsertRelationship(nextRelationships, {
          fromId: targetChar.id,
          toId: player.id,
          closenessDelta: closenessDelta * 0.75,
          trustDelta: trustDelta * 0.75,
          month: state.currentMonth,
          knownSurvival: "alive",
          lastObservedMonth: state.currentMonth
        });
      }

      const updatedTarget: Character =
        (recipientTransferCents as number) > 0
          ? {
              ...targetChar,
              cashCents: addCents(targetChar.cashCents, recipientTransferCents)
            }
          : targetChar;
      const updatedPlayer: Character = {
        ...player,
        cashCents: subtractCents(player.cashCents, cashCostCents),
        attributes: {
          ...player.attributes,
          social: applyDiminishingGrowth(player.attributes.social, 0.92, socialDelta)
        }
      };
      const actionEv: DomainEvent = {
        kind: "life-action-taken",
        month: state.currentMonth,
        actionKind: "nurture-relationship",
        targetId: targetChar.id,
        targetName: targetChar.name,
        cashDeltaCents: asCents(-(cashCostCents as number)),
        summaryKey
      };
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            discretionaryHoursUsedThisMonth:
              (state.discretionaryHoursUsedThisMonth ?? 0) + nurtureAvail.hoursRequired,
            characters: {
              ...state.characters,
              [updatedPlayer.id]: updatedPlayer,
              [updatedTarget.id]: updatedTarget
            },
            relationships: nextRelationships,
            lifeLog: [...state.lifeLog, actionEv]
          },
          events: [actionEv]
        }
      };
    }

    case "community-engagement": {
      const availability = queryAdultActionAvailability(state, world);
      const commAvail = availability.actions["community-engagement"];
      if (!commAvail.available) {
        return { kind: "rejected", reason: commAvail.reason ?? "insufficient-time" };
      }

      const communityKinds = new Set<Relationship["kind"]>([
        "friend",
        "acquaintance",
        "mentor",
        "coworker"
      ]);
      const localContacts = state.relationships.filter((rel) => {
        if (rel.fromId !== player.id || !communityKinds.has(rel.kind)) {
          return false;
        }
        const target = state.characters[rel.toId];
        return (
          target !== undefined &&
          target.survival.kind === "alive" &&
          target.regionId === player.regionId
        );
      });

      let nextRng = state.rng;
      const nextCharacters = { ...state.characters };
      let nextHouseholds = { ...state.households };
      let nextRelationships = [...state.relationships];
      const emittedEvents: DomainEvent[] = [];
      let contactId: CharacterId | undefined;
      let contactName: string | undefined;

      if (localContacts.length < 3) {
        const givenSample = sampleIntRange(
          nextRng.population,
          0,
          world.pack.namePool.givenNames.length - 1
        );
        const familySample = sampleIntRange(
          givenSample.next,
          0,
          world.pack.namePool.familyNames.length - 1
        );
        nextRng = { ...nextRng, population: familySample.next };
        const given = world.pack.namePool.givenNames[givenSample.value] ?? "다니엘";
        const family = world.pack.namePool.familyNames[familySample.value] ?? "카터";
        const npcId = allocateUniqueId(
          `char-neighbor-${String(state.currentMonth)}`,
          nextCharacters,
          asCharacterId
        );
        const adultBaseCost =
          world.regionsById.get(player.regionId)?.adultMonthlyEssentialCostCents ?? 135000;
        const hhRes = ensureNpcIndependentHousehold(
          nextHouseholds,
          npcId,
          player.regionId,
          asCents(adultBaseCost)
        );
        nextHouseholds = { ...hhRes.households };
        const peerBirthYear = Math.max(
          1950,
          world.pack.baseBirthYear + Math.max(0, ageYears - 24)
        );
        const neighbor = createNpcCharacter({
          id: npcId,
          name: `${given} ${family}`,
          birthMonth: toMonthIndex(peerBirthYear, world.pack.baseBirthMonth),
          origin: "procedural",
          resolution: "active",
          lastUpdatedMonth: state.currentMonth,
          regionId: player.regionId,
          householdId: hhRes.householdId,
          attributes: {
            problemSolving: 0.48,
            practical: 0.54,
            social: 0.62,
            selfRegulation: 0.56,
            physical: 0.5,
            creativity: 0.5
          }
        });
        nextCharacters[npcId] = neighbor;
        nextRelationships = [
          ...upsertRelationship(
            upsertRelationship(nextRelationships, {
              fromId: player.id,
              toId: npcId,
              kind: "acquaintance",
              closenessDelta: 0.35,
              trustDelta: 0.35,
              month: state.currentMonth
            }),
            {
              fromId: npcId,
              toId: player.id,
              kind: "acquaintance",
              closenessDelta: 0.35,
              trustDelta: 0.35,
              month: state.currentMonth
            }
          )
        ];
        contactId = npcId;
        contactName = neighbor.name;
        emittedEvents.push({
          kind: "relationship-updated",
          month: state.currentMonth,
          targetId: npcId,
          targetName: neighbor.name,
          relationshipKind: "acquaintance"
        });
      } else {
        const picked = [...localContacts].sort(
          (a, b) => b.closeness - a.closeness || a.toId.localeCompare(b.toId)
        )[0];
        if (picked !== undefined) {
          contactId = picked.toId;
          contactName = nextCharacters[picked.toId]?.name;
          nextRelationships = [
            ...upsertRelationship(nextRelationships, {
              fromId: player.id,
              toId: picked.toId,
              closenessDelta: 0.04,
              trustDelta: 0.04,
              month: state.currentMonth
            })
          ];
        }
      }

      const updatedPlayer: Character = {
        ...player,
        attributes: {
          ...player.attributes,
          social: applyDiminishingGrowth(player.attributes.social, 0.92, 0.025),
          selfRegulation: applyDiminishingGrowth(player.attributes.selfRegulation, 0.92, 0.015)
        }
      };
      nextCharacters[updatedPlayer.id] = updatedPlayer;
      const actionEv: DomainEvent = {
        kind: "life-action-taken",
        month: state.currentMonth,
        actionKind: "community-engagement",
        ...(contactId !== undefined ? { targetId: contactId } : {}),
        ...(contactName !== undefined ? { targetName: contactName } : {}),
        cashDeltaCents: asCents(0),
        summaryKey: "lifeAction.communityEngagement"
      };
      emittedEvents.push(actionEv);
      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            discretionaryHoursUsedThisMonth:
              (state.discretionaryHoursUsedThisMonth ?? 0) + commAvail.hoursRequired,
            characters: nextCharacters,
            households: nextHouseholds,
            relationships: nextRelationships,
            lifeLog: [...state.lifeLog, ...emittedEvents],
            rng: nextRng
          },
          events: emittedEvents
        }
      };
    }

    case "enjoy-surplus-experience": {
      const availability = queryAdultActionAvailability(state, world);
      const surplusAvail = availability.actions["enjoy-surplus-experience"];
      if (!surplusAvail.available) {
        return { kind: "rejected", reason: surplusAvail.reason ?? "insufficient-surplus" };
      }
      const experienceCost = surplusAvail.cashCostCents;
      const companion = resolveCompanionRelationship(state, player);

      const nextRelationships =
        companion !== undefined
          ? upsertRelationship(state.relationships, {
              fromId: player.id,
              toId: companion.targetId,
              closenessDelta: 0.04,
              trustDelta: 0.03,
              month: state.currentMonth
            })
          : state.relationships;
      const companionName = companion?.targetName;

      const emittedEvents: DomainEvent[] = [];
      let nextHealth = player.health;
      if (player.health.condition === "chronic-strain") {
        const nextRemaining = player.health.recoveryMonthsRemaining - 2;
        if (nextRemaining <= 0) {
          nextHealth = { ...DEFAULT_HEALTH_STATE };
          emittedEvents.push({
            kind: "health-changed",
            month: state.currentMonth,
            characterId: player.id,
            characterName: player.name,
            health: nextHealth
          });
        } else {
          nextHealth = {
            ...player.health,
            recoveryMonthsRemaining: nextRemaining
          };
        }
      }

      const updatedPlayer: Character = {
        ...player,
        cashCents: subtractCents(player.cashCents, experienceCost),
        health: nextHealth,
        attributes: {
          ...player.attributes,
          creativity: applyDiminishingGrowth(player.attributes.creativity, 0.94, 0.03),
          physical: applyDiminishingGrowth(player.attributes.physical, 0.94, 0.025)
        }
      };

      const actionEv: DomainEvent = {
        kind: "life-action-taken",
        month: state.currentMonth,
        actionKind: "enjoy-surplus-experience",
        ...(companion !== undefined
          ? { targetId: companion.targetId, targetName: companion.targetName }
          : {}),
        cashDeltaCents: asCents(-(experienceCost as number)),
        summaryKey:
          companionName !== undefined
            ? "lifeAction.enjoySurplusExperience.withCompanion"
            : "lifeAction.enjoySurplusExperience"
      };
      emittedEvents.push(actionEv);

      return {
        kind: "accepted",
        transition: {
          state: {
            ...state,
            discretionaryHoursUsedThisMonth:
              (state.discretionaryHoursUsedThisMonth ?? 0) + surplusAvail.hoursRequired,
            characters: {
              ...state.characters,
              [updatedPlayer.id]: updatedPlayer
            },
            relationships: nextRelationships,
            lifeLog: [...state.lifeLog, ...emittedEvents]
          },
          events: emittedEvents
        }
      };
    }
  }
}

export function step(
  state: GameState,
  command: Command,
  world: LoadedWorld
): StepResult {
  switch (command.kind) {
    case "advance":
      return handleAdvance(state, command.maxMonths, world);
    case "choose":
      return handleChoose(state, command.encounterId, command.choiceId, world);
    case "set-policy":
      return handleSetPolicy(state, command.policy);
    case "perform-action":
      return handlePerformAction(
        state,
        command.action,
        world,
        command.occupationId,
        command.targetCharacterId,
        command.nurtureMode
      );
    case "move-region":
      return handleMoveRegion(state, command.toRegionId, world);
  }
}
