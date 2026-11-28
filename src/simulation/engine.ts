import type { LoadedWorld } from "../content/worldLoader.js";
import {
  computeFpgThresholdCents,
  type BirthStratum,
  type EncounterDefinition
} from "../content/worldSchema.js";
import type {
  BirthContext,
  CarePlacement,
  Character,
  CharacterAttributes,
  DebtContract,
  Household,
  HousingTier,
  Relationship,
  RelationshipKind,
  SmallBusiness,
  TrainingEnrollment
} from "../domain/character.js";
import type {
  ActiveEncounter,
  CareerFocus,
  DomainEvent,
  LifeSummary,
  SavingsFocus,
  UnavailableChoice
} from "../domain/events.js";
import type { Organization, RegionState, SharedShockRecord } from "../domain/world.js";
import {
  addCents,
  addMonths,
  asCents,
  asCharacterId,
  asChoiceId,
  asEncounterId,
  asEncounterInstanceId,
  asHouseholdId,
  asRegionId,
  clampUnit,
  deriveAgeMonths,
  deriveAgeYears,
  subtractCents,
  toMonthIndex,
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
  calculateCoResidentSupportTransfers,
  calculateCountableMonthlyIncomeCents,
  calculateDynamicOccupationWageCents,
  calculateMonthlyTimeBudget,
  calculateOutOfPocketMedicalCostCents,
  calculateSavingsYieldCents,
  evaluateBenefitsEligibility,
  getHousingMonthlyRentCents,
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
  closeOrganizationAndPropagate,
  reactivateNpc,
  setNpcDormant,
  stepNonPlayerOrganizationLifecycle,
  stepNpcSingleMonth
} from "./population.js";
import {
  RETIREMENT_AGE_YEARS,
  addChildToHousehold,
  allocateUniqueId,
  assignCharacterEmployment,
  buildIndependentAdultHousehold,
  checkEmploymentEligibility,
  createNpcCharacter,
  ensureNpcIndependentHousehold,
  mergeIntoJointHousehold,
  moveCharacterToHousehold,
  releaseCharacterOrganizationMembership,
  terminateCharacterEmployment,
  transitionMinorToCareHousehold,
  upsertRelationship
} from "./transitions.js";
import {
  annualToMonthlyProbability,
  createRngStreams,
  nextFloat,
  sampleBernoulli,
  sampleIntRange,
  sampleWeighted,
  type RngStreams
} from "./prng.js";

export const ENGINE_VERSION = "0.5.3" as const;

export type PlayerPolicy = Readonly<{
  savingsFocus: SavingsFocus;
  activityFocus: ChildhoodActivityFocus;
  careerFocus: CareerFocus;
}>;

export type GamePhase =
  | Readonly<{ kind: "advancing" }>
  | Readonly<{ kind: "awaiting-choice"; encounter: ActiveEncounter }>
  | Readonly<{ kind: "ended"; summary: LifeSummary }>;

export type ScheduledEncounter = Readonly<{
  encounterId: EncounterId;
  triggerMonth: MonthIndex;
  expiresMonth: MonthIndex;
  participantId?: Character["id"];
}>;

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
  | "withdraw-savings";

export type Command =
  | Readonly<{ kind: "advance"; maxMonths: number }>
  | Readonly<{ kind: "choose"; encounterId: EncounterId; choiceId: ChoiceId }>
  | Readonly<{ kind: "set-policy"; policy: PlayerPolicy }>
  | Readonly<{ kind: "perform-action"; action: PerformableAction }>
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
  | "job-search-limit-reached";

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
    relationshipCount: state.relationships.length,
    resolvedEncounterCount: state.notableChoices.length,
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

function evaluateEncounterChoices(
  encounter: EncounterDefinition,
  player: Character,
  household: Household,
  month: MonthIndex,
  world: LoadedWorld,
  organizations: Readonly<Record<string, Organization>>
): Readonly<{
  availableChoiceIds: readonly ChoiceId[];
  unavailableChoices: readonly UnavailableChoice[];
}> {
  const availableChoiceIds: ChoiceId[] = [];
  const unavailableChoices: UnavailableChoice[] = [];

  for (const choice of encounter.choices) {
    if (choice.minCashCents !== undefined) {
      const relevantCash =
        choice.cashScope === "household" ? household.cashCents : player.cashCents;
      if ((relevantCash as number) < choice.minCashCents) {
        unavailableChoices.push({
          choiceId: asChoiceId(choice.id),
          reasonKey: "encounter.choiceLocked.cash"
        });
        continue;
      }
    }
    if (choice.minSkill !== undefined) {
      const skillVal = player.skills[choice.minSkill.skillId] ?? 0;
      if (skillVal < choice.minSkill.level) {
        unavailableChoices.push({
          choiceId: asChoiceId(choice.id),
          reasonKey: "encounter.choiceLocked.skill"
        });
        continue;
      }
    }
    const employmentOutcomes = choice.outcomes.filter((o) => o.grantEmployment !== undefined);
    if (
      employmentOutcomes.length > 0 &&
      employmentOutcomes.every(
        (o) =>
          o.grantEmployment !== undefined &&
          !checkEmploymentEligibility(player, o.grantEmployment, month, world, organizations).ok
      )
    ) {
      unavailableChoices.push({
        choiceId: asChoiceId(choice.id),
        reasonKey: "encounter.choiceLocked.unavailable"
      });
      continue;
    }
    availableChoiceIds.push(asChoiceId(choice.id));
  }

  return { availableChoiceIds, unavailableChoices };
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

function applyAttributeDelta(
  current: CharacterAttributes,
  delta: Readonly<Partial<CharacterAttributes>> | undefined
): CharacterAttributes {
  if (delta === undefined) {
    return current;
  }
  return {
    problemSolving: clampUnit(current.problemSolving + (delta.problemSolving ?? 0)),
    practical: clampUnit(current.practical + (delta.practical ?? 0)),
    social: clampUnit(current.social + (delta.social ?? 0)),
    selfRegulation: clampUnit(current.selfRegulation + (delta.selfRegulation ?? 0)),
    physical: clampUnit(current.physical + (delta.physical ?? 0)),
    creativity: clampUnit(current.creativity + (delta.creativity ?? 0))
  };
}

function attemptAdultJobSearch(
  player: Character,
  month: MonthIndex,
  rng: RngStreams,
  world: LoadedWorld,
  organizations: Readonly<Record<string, Organization>>,
  regionalDemandIndex: number = 1.0,
  options?: Readonly<{ requireCredentialUpgradeFromWageCents?: number }>
): Readonly<{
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

  const eligible = selectEligibleOccupations(world.pack.occupations, player).filter((occ) => {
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
  const targetOcc = eligible[0];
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
      careerFocus: "steady"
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
    triggeredEncounterIds: [],
    encounterCooldownUntilMonth: {},
    scheduledEncounters: [],
    nextEncounterSeq: 1,
    notableChoices: [],
    lifeLog: [bornEvent],
    rng
  };
}

function findLivingRelationshipParticipant(
  relationships: readonly Relationship[],
  characters: Readonly<Record<string, Character>>,
  player: Character,
  requiredKind: RelationshipKind | undefined
): Readonly<{ eligible: boolean; participantId: Character["id"] | null }> {
  if (requiredKind === undefined) {
    return { eligible: true, participantId: null };
  }
  const candidate = [...relationships]
    .filter((rel) => rel.fromId === player.id && rel.kind === requiredKind)
    .sort((a, b) => a.toId.localeCompare(b.toId))
    .find((rel) => {
      const target = characters[rel.toId];
      return (
        target !== undefined &&
        target.survival.kind === "alive" &&
        target.regionId === player.regionId
      );
    });
  if (candidate === undefined) {
    return { eligible: false, participantId: null };
  }
  return { eligible: true, participantId: candidate.toId };
}

function advanceActiveNpcsAndGuardians(params: Readonly<{
  state: GameState;
  player: Character;
  household: Household;
  nextMonth: MonthIndex;
  ageMonths: number;
  world: LoadedWorld;
  regionShockCostThisMonth: ReadonlyMap<RegionId, number>;
  coResidentTransfers: readonly CoResidentSupportTransfer[];
}>): Readonly<{
  state: GameState;
  player: Character;
  household: Household;
  events: readonly DomainEvent[];
}> {
  const { state, nextMonth, ageMonths, world, regionShockCostThisMonth } = params;
  let nextCharacters: Record<string, Character> = { ...state.characters };
  let nextHouseholds: Record<string, Household> = { ...state.households };
  let nextOrganizations = state.organizations;
  let nextRelationships = [...state.relationships];
  let nextNpcRng = state.rng.npc;
  const emittedEvents: DomainEvent[] = [];
  const coResidentTransferById = new Map(
    params.coResidentTransfers.map((transfer) => [transfer.characterId, transfer])
  );

  const householdBefore = nextHouseholds[params.household.id] ?? params.household;
  let deceasedGuardiansInPlayerHh = 0;

  for (const npcId of Object.keys(nextCharacters).sort()) {
    if (npcId === params.player.id) {
      continue;
    }
    const npc = nextCharacters[npcId];
    if (npc === undefined || npc.survival.kind === "deceased" || npc.resolution !== "active") {
      continue;
    }

    const isInPlayerHousehold = npc.householdId === params.household.id;
    const shockDelta = regionShockCostThisMonth.get(npc.regionId) ?? 0;
    const regionDemand = state.worldRegions[npc.regionId]?.economyDemandIndex ?? 1.0;
    const isMinorGuardian =
      isInPlayerHousehold &&
      ageMonths < ADULTHOOD_MONTHS &&
      householdBefore.guardianIds.includes(npc.id);
    const allowEmploymentSearch = !isMinorGuardian;
    const stepOut = stepNpcSingleMonth(
      npc,
      nextMonth,
      world,
      nextNpcRng,
      nextOrganizations,
      shockDelta,
      !isInPlayerHousehold,
      regionDemand,
      allowEmploymentSearch
    );
    let updatedNpc = stepOut.character;
    const coResidentTransfer = coResidentTransferById.get(npc.id);
    if (isInPlayerHousehold && coResidentTransfer !== undefined) {
      updatedNpc = {
        ...updatedNpc,
        cashCents: addCents(
          updatedNpc.cashCents,
          subtractCents(coResidentTransfer.incomeCents, coResidentTransfer.supportCents)
        )
      };
    }
    nextCharacters[npcId] = updatedNpc;
    nextNpcRng = stepOut.nextRng;
    nextOrganizations = stepOut.organizations;

    if (!isInPlayerHousehold) {
      const npcHh = nextHouseholds[updatedNpc.householdId];
      if (npcHh !== undefined && npcHh.memberIds.length === 1) {
        nextHouseholds[npcHh.id] = {
          ...npcHh,
          cashCents: updatedNpc.cashCents,
          arrearsCents: updatedNpc.arrearsCents,
          monthlyIncomeCents: calculateCountableMonthlyIncomeCents(updatedNpc)
        };
      }
    } else if (!stepOut.diedThisMonth && ageMonths >= ADULTHOOD_MONTHS) {
      const prevNpcInc = calculateCountableMonthlyIncomeCents(npc) as number;
      const nextNpcInc = calculateCountableMonthlyIncomeCents(updatedNpc) as number;
      if (nextNpcInc !== prevNpcInc) {
        const curPlayerHh = nextHouseholds[updatedNpc.householdId];
        if (curPlayerHh !== undefined) {
          nextHouseholds[curPlayerHh.id] = {
            ...curPlayerHh,
            monthlyIncomeCents: asCents(
              Math.max(0, (curPlayerHh.monthlyIncomeCents as number) + (nextNpcInc - prevNpcInc))
            )
          };
        }
      }
    }

    if (
      !stepOut.diedThisMonth &&
      params.player.employment.kind === "employed" &&
      params.player.employment.employerOrgId !== undefined &&
      updatedNpc.employment.kind === "employed" &&
      updatedNpc.employment.employerOrgId === params.player.employment.employerOrgId &&
      !nextRelationships.some((r) => r.fromId === params.player.id && r.toId === updatedNpc.id)
    ) {
      nextRelationships = [
        ...upsertRelationship(
          upsertRelationship(nextRelationships, {
            fromId: params.player.id,
            toId: updatedNpc.id,
            kind: "coworker",
            closenessDelta: 0.05,
            trustDelta: 0.05,
            month: nextMonth
          }),
          {
            fromId: updatedNpc.id,
            toId: params.player.id,
            kind: "coworker",
            closenessDelta: 0.05,
            trustDelta: 0.05,
            month: nextMonth
          }
        )
      ];
    }

    // Employed adult siblings leave origin childhood household for independent households
    const isPlayerSibling =
      isInPlayerHousehold &&
      nextRelationships.some(
        (relationship) =>
          relationship.kind === "sibling" &&
          ((relationship.fromId === params.player.id && relationship.toId === updatedNpc.id) ||
            (relationship.fromId === updatedNpc.id && relationship.toId === params.player.id))
      );
    if (
      !stepOut.diedThisMonth &&
      isPlayerSibling &&
      !householdBefore.guardianIds.includes(updatedNpc.id) &&
      deriveAgeMonths(updatedNpc.birthMonth, nextMonth) >= ADULTHOOD_MONTHS &&
      updatedNpc.employment.kind === "employed"
    ) {
      const sibRegion = world.regionsById.get(updatedNpc.regionId);
      const indHhRes = ensureNpcIndependentHousehold(
        nextHouseholds,
        updatedNpc.id,
        updatedNpc.regionId,
        asCents(sibRegion?.adultMonthlyEssentialCostCents ?? 135000)
      );
      const sibHh = indHhRes.households[indHhRes.householdId];
      if (sibHh !== undefined) {
        const updatedSibHh: Household = {
          ...sibHh,
          monthlyIncomeCents: calculateCountableMonthlyIncomeCents(updatedNpc)
        };
        nextHouseholds = {
          ...moveCharacterToHousehold(
            indHhRes.households,
            updatedNpc.id,
            updatedNpc.householdId,
            updatedSibHh
          )
        };
        nextCharacters[npcId] = {
          ...updatedNpc,
          householdId: indHhRes.householdId
        };
      }
    }

    if (stepOut.healthChangedThisMonth && updatedNpc.health.condition !== "healthy") {
      const hasPlayerTie =
        isInPlayerHousehold ||
        nextRelationships.some((r) => r.toId === npc.id || r.fromId === npc.id);
      if (hasPlayerTie) {
        emittedEvents.push({
          kind: "health-changed",
          month: nextMonth,
          characterId: updatedNpc.id,
          characterName: updatedNpc.name,
          health: updatedNpc.health
        });
      }
    }

    if (stepOut.diedThisMonth) {
      const hasPlayerTie =
        isInPlayerHousehold ||
        nextRelationships.some((r) => r.toId === npc.id || r.fromId === npc.id);
      if (hasPlayerTie) {
        emittedEvents.push({
          kind: "npc-died",
          month: nextMonth,
          characterId: stepOut.character.id,
          name: stepOut.character.name,
          causeKey: stepOut.causeKey ?? "death.cause.aging"
        });
      }

      const memberHh = nextHouseholds[updatedNpc.householdId];
      if (memberHh !== undefined && memberHh.guardianIds.includes(updatedNpc.id)) {
        if (memberHh.id === householdBefore.id) {
          deceasedGuardiansInPlayerHh += 1;
        }
        nextHouseholds[memberHh.id] = {
          ...memberHh,
          guardianIds: memberHh.guardianIds.filter((gid) => gid !== updatedNpc.id)
        };
      }
    }
  }

  let nextPlayer = nextCharacters[params.player.id] ?? params.player;
  let nextHousehold = nextHouseholds[nextPlayer.householdId] ?? householdBefore;

  if (
    deceasedGuardiansInPlayerHh > 0 &&
    ageMonths < ADULTHOOD_MONTHS &&
    householdBefore.guardianIds.length > 0
  ) {
    const prevGuardianCount = householdBefore.guardianIds.length;
    const nextGuardianCount = nextHousehold.guardianIds.length;
    const prevIncome = householdBefore.monthlyIncomeCents as number;
    const reducedIncome =
      nextGuardianCount <= 0 ? 0 : Math.round((prevIncome * nextGuardianCount) / prevGuardianCount);
    nextHousehold = {
      ...nextHousehold,
      monthlyIncomeCents: asCents(reducedIncome)
    };
    nextHouseholds[nextHousehold.id] = nextHousehold;
    emittedEvents.push({
      kind: "household-shock",
      month: nextMonth,
      shockType: "guardian-died",
      incomeDeltaCents: asCents(reducedIncome - prevIncome),
      costDeltaCents: asCents(0)
    });

    if (nextGuardianCount === 0 && nextPlayer.carePlacement.kind === "family") {
      const careRoll = sampleBernoulli(nextNpcRng, 0.5);
      nextNpcRng = careRoll.next;
      const careType = careRoll.value ? "kinship" : "foster";
      const coResidentMinorIds = nextHousehold.memberIds.filter((mid) => {
        if (mid === nextPlayer.id) {
          return false;
        }
        const member = nextCharacters[mid];
        return (
          member !== undefined &&
          member.survival.kind === "alive" &&
          deriveAgeMonths(member.birthMonth, nextMonth) < ADULTHOOD_MONTHS
        );
      });

      const careRes = transitionMinorToCareHousehold({
        characters: nextCharacters,
        households: nextHouseholds,
        relationships: nextRelationships,
        player: nextPlayer,
        fromHousehold: nextHousehold,
        coResidentMinorIds,
        careType,
        housingTypeKey: careType === "kinship" ? "housing.kinship" : "housing.foster",
        monthlySupportCents: careType === "kinship" ? 65000 : 75000,
        caregiverName: careType === "kinship" ? "친족 보호자" : "위탁 보호자",
        caregiverBirthYear: world.pack.baseBirthYear - 36,
        caregiverBirthMonth: world.pack.baseBirthMonth,
        month: nextMonth,
        hhIdPrefix: `hh-care-orphan-${String(nextMonth)}`,
        caregiverIdPrefix: `char-caregiver-${String(nextMonth)}`
      });
      nextCharacters = { ...careRes.characters };
      nextHouseholds = { ...careRes.households };
      nextRelationships = [...careRes.relationships];
      nextPlayer = nextCharacters[nextPlayer.id] ?? nextPlayer;
      nextHousehold = nextHouseholds[careRes.careHouseholdId] ?? nextHousehold;
      emittedEvents.push(careRes.event);
    }
  }

  return {
    state: {
      ...state,
      characters: nextCharacters,
      households: nextHouseholds,
      organizations: nextOrganizations,
      relationships: nextRelationships,
      rng: {
        ...state.rng,
        npc: nextNpcRng
      }
    },
    player: nextPlayer,
    household: nextHousehold,
    events: emittedEvents
  };
}

/**
 * Evaluates all contextual prerequisites (age, region, once/cooldown state, skills,
 * mentor, living relationships, employment, education, legal record, health, choices)
 * for an encounter at the active month.
 */
function evaluateEncounterEligibility(
  enc: EncounterDefinition,
  player: Character,
  household: Household,
  state: GameState,
  world: LoadedWorld,
  organizations: Readonly<Record<string, Organization>>,
  month: MonthIndex,
  ageMonths: number,
  hasMentor: boolean,
  ignoreCooldown: boolean = false
): Readonly<{
  eligible: boolean;
  participantIds: readonly Character["id"][];
  availableChoiceIds: readonly ChoiceId[];
  unavailableChoices: readonly UnavailableChoice[];
}> {
  if (enc.regionIds !== undefined && !enc.regionIds.includes(player.regionId)) {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  if (ageMonths < enc.minAgeMonths || ageMonths > enc.maxAgeMonthsInclusive) {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  if (enc.repeat === "once-per-character" && state.triggeredEncounterIds.includes(enc.id)) {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  if (!ignoreCooldown && enc.repeat === "repeatable") {
    const cooldownUntil = state.encounterCooldownUntilMonth[enc.id];
    if (cooldownUntil !== undefined && (month as number) < (cooldownUntil as number)) {
      return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
    }
  }
  if (enc.requiredSkill !== undefined) {
    const level = player.skills[enc.requiredSkill.skillId] ?? 0;
    if (level < enc.requiredSkill.level) {
      return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
    }
  }
  if (enc.requiredMentor === true && !hasMentor) {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  const relCheck = findLivingRelationshipParticipant(
    state.relationships,
    state.characters,
    player,
    enc.requiredLivingRelationshipKind
  );
  if (!relCheck.eligible) {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  if (enc.requiresUnemployed === true && player.employment.kind !== "unemployed") {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  if (enc.requiresEmployment === true && player.employment.kind !== "employed") {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  if (
    enc.requiresEducationStages !== undefined &&
    !enc.requiresEducationStages.includes(player.educationStage)
  ) {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  if (enc.requiresLegalRecord === true && player.legalRecordCount <= 0) {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  if (enc.requiresHealthStrained === true && player.health.condition === "healthy") {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  const { availableChoiceIds, unavailableChoices } = evaluateEncounterChoices(
    enc,
    player,
    household,
    month,
    world,
    organizations
  );
  if (availableChoiceIds.length === 0) {
    return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
  }
  return {
    eligible: true,
    participantIds:
      relCheck.participantId !== null ? [player.id, relCheck.participantId] : [player.id],
    availableChoiceIds,
    unavailableChoices
  };
}

/**
 * Computes order-invariant monthly trigger hazard across eligible encounters and selects
 * proportionally by relative weight to eliminate alphabetical ID preemption bias.
 */
export function selectFairWeightedEncounter(
  eligibleEncounters: readonly EncounterDefinition[],
  playerRegionId: string,
  rngEncounter: RngStreams["encounter"]
): Readonly<{ selected: EncounterDefinition | null; nextRng: RngStreams["encounter"] }> {
  if (eligibleEncounters.length === 0) {
    return { selected: null, nextRng: rngEncounter };
  }
  const sorted = [...eligibleEncounters].sort((a, b) => a.id.localeCompare(b.id));
  const combinedOccurrenceProb = Math.min(
    0.38,
    1 -
      sorted.reduce((acc, enc) => {
        const p = Math.max(0.001, Math.min(0.95, enc.monthlyProbability));
        return acc * (1 - p);
      }, 1)
  );
  const occurrenceRoll = sampleBernoulli(rngEncounter, combinedOccurrenceProb);
  if (!occurrenceRoll.value) {
    return { selected: null, nextRng: occurrenceRoll.next };
  }
  const weighted = sorted.map((enc) => {
    const baseWeight = enc.weight ?? enc.monthlyProbability;
    const regionMultiplier = enc.regionIds?.includes(playerRegionId) ? 1.25 : 1.0;
    return { item: enc, weight: baseWeight * regionMultiplier };
  });
  const picked = sampleWeighted(occurrenceRoll.next, weighted);
  return { selected: picked.value, nextRng: picked.next };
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

    const baseWageOrPension =
      updatedPlayer.employment.kind === "employed"
        ? updatedPlayer.employment.monthlyWageCents
        : updatedPlayer.employment.kind === "retired"
          ? updatedPlayer.employment.monthlyPensionCents
          : asCents(0);
    const wageOrPension =
      updatedPlayer.employment.kind === "employed" && updatedPlayer.health.functionalCapacity < 0.7
        ? asCents(Math.round((baseWageOrPension as number) * updatedPlayer.health.functionalCapacity))
        : baseWageOrPension;

    const ilStipend = updatedPlayer.benefits.independentLivingSupportActive ? 45000 : 0;
    const totalIncome = asCents(
      (wageOrPension as number) + (businessDrawCents as number) + ilStipend
    );

    const rentCost = getHousingMonthlyRentCents(
      updatedPlayer.housingTier,
      region.adultMonthlyEssentialCostCents
    );
    const singleAdultBaseline =
      (rentCost as number) +
      Math.max(10000, Math.round(region.adultMonthlyEssentialCostCents * 0.45));
    // Household cost is a total; adult settlement rebuilds tier and benefit costs.
    // Add only its excess over that baseline to avoid charging the single-adult cost twice.
    const sharedHouseholdCostDelta = Math.max(
      0,
      (household.monthlyEssentialCostCents as number) - singleAdultBaseline
    );
    const nonRentBase = Math.round(region.adultMonthlyEssentialCostCents * 0.45 * costFactor);
    const foodDiscount = updatedPlayer.benefits.foodAssistanceActive ? 22000 : 0;
    const healthDiscount = updatedPlayer.benefits.healthSubsidyActive ? 12000 : 0;
    const medicalCost = calculateOutOfPocketMedicalCostCents(
      updatedPlayer.health,
      updatedPlayer.benefits.healthSubsidyActive
    ) as number;
    const baseEssentialBeforeSupport =
      (rentCost as number) +
      Math.max(10000, nonRentBase - foodDiscount - healthDiscount) +
      Math.round(sharedHouseholdCostDelta * costFactor) +
      medicalCost +
      sharedPlayerShockCostCents;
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

    // Involuntary rental eviction when sustained arrears exceed 3x regional essential cost
    let nextHousingTier = updatedPlayer.housingTier;
    if (
      (nextArrears as number) > region.adultMonthlyEssentialCostCents * 3 &&
      (nextHousingTier === "one-bedroom" || nextHousingTier === "studio-rental")
    ) {
      nextHousingTier = nextHousingTier === "one-bedroom" ? "studio-rental" : "shared-room";
      if (updatedHousehold.memberIds.length === 1 && updatedHousehold.guardianIds.length === 0) {
        updatedHousehold = {
          ...updatedHousehold,
          housingTypeKey: `housingTier.${nextHousingTier}`
        };
      }
      const evictEv: DomainEvent = {
        kind: "housing-changed",
        month: nextMonth,
        tier: nextHousingTier,
        reason: "eviction"
      };
      events.push(evictEv);
      logAdditions.push(evictEv);
    }

    updatedPlayer = {
      ...updatedPlayer,
      cashCents: cashAfterLiving,
      savingsAssetsCents: nextSavings,
      arrearsCents: nextArrears,
      housingTier: nextHousingTier,
      educationStage: nextAdultEducationStage,
      debts: updatedDebts,
      training: nextTraining,
      credentials: nextCredentials,
      skills: nextSkills
    };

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

  const monthEvent: DomainEvent = {
    kind: "month-advanced",
    month: nextMonth,
    ageMonths,
    householdCashCents: updatedHousehold.cashCents,
    personalCashCents: updatedPlayer.cashCents
  };
  events.push(monthEvent);

  nextCharacters[updatedPlayer.id] = updatedPlayer;
  const baseState: GameState = {
    ...state,
    currentMonth: nextMonth,
    characters: nextCharacters,
    households: {
      ...state.households,
      [updatedHousehold.id]: updatedHousehold
    },
    worldRegions: nextWorldRegions,
    organizations: nextOrganizations,
    appliedShocks: nextShocks,
    rng
  };

  if (deathCheck.value) {
    const organizationsOnDeath = releaseCharacterOrganizationMembership(
      updatedPlayer,
      nextOrganizations
    );
    const deceasedPlayer: Character = {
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
    const diedEvent: DomainEvent = {
      kind: "died",
      month: nextMonth,
      ageMonths,
      causeKey: band.causeKey
    };
    events.push(diedEvent);

    const stateOnDeath: GameState = {
      ...baseState,
      lastJobSearchMonth: nextLastJobSearchMonth,
      organizations: organizationsOnDeath,
      characters: {
        ...baseState.characters,
        [deceasedPlayer.id]: deceasedPlayer
      }
    };

    const summary = buildLifeSummary(
      stateOnDeath,
      deceasedPlayer,
      updatedHousehold,
      nextMonth,
      band.causeKey
    );

    return {
      state: {
        ...stateOnDeath,
        phase: { kind: "ended", summary },
        lifeLog: [...baseState.lifeLog, ...logAdditions, diedEvent]
      },
      events
    };
  }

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

  // 12. Evaluate due scheduled follow-ups (with expiration) and fair-weighted contextual encounters
  let nextScheduledEncounters = postNpcState.scheduledEncounters.filter(
    (s) => (nextMonth as number) <= (s.expiresMonth as number)
  );
  if (!isIncarcerated) {
    const hasMentor = postNpcState.relationships.some((r) => r.kind === "mentor");
    let chosenCandidate: Readonly<{
      encounter: EncounterDefinition;
      participantIds: readonly Character["id"][];
      availableChoiceIds: readonly ChoiceId[];
      unavailableChoices: readonly UnavailableChoice[];
    }> | null = null;

    const dueIdx = nextScheduledEncounters.findIndex((sched) => {
      if ((nextMonth as number) < (sched.triggerMonth as number)) {
        return false;
      }
      const encDef = world.encountersById.get(sched.encounterId);
      if (encDef === undefined) {
        return false;
      }
      const check = evaluateEncounterEligibility(
        encDef,
        updatedPlayer,
        updatedHousehold,
        postNpcState,
        world,
        nextOrganizations,
        nextMonth,
        ageMonths,
        hasMentor,
        true
      );
      if (!check.eligible) {
        return false;
      }
      chosenCandidate = {
        encounter: encDef,
        participantIds: check.participantIds,
        availableChoiceIds: check.availableChoiceIds,
        unavailableChoices: check.unavailableChoices
      };
      return true;
    });

    if (dueIdx >= 0) {
      nextScheduledEncounters = nextScheduledEncounters.filter((_, idx) => idx !== dueIdx);
    } else {
      const eligibleList: EncounterDefinition[] = [];
      const eligibilityById = new Map<
        string,
        Readonly<{
          participantIds: readonly Character["id"][];
          availableChoiceIds: readonly ChoiceId[];
          unavailableChoices: readonly UnavailableChoice[];
        }>
      >();
      for (const enc of world.pack.encounters) {
        const res = evaluateEncounterEligibility(
          enc,
          updatedPlayer,
          updatedHousehold,
          postNpcState,
          world,
          nextOrganizations,
          nextMonth,
          ageMonths,
          hasMentor
        );
        if (res.eligible) {
          eligibleList.push(enc);
          eligibilityById.set(enc.id, res);
        }
      }

      const fairPick = selectFairWeightedEncounter(
        eligibleList,
        updatedPlayer.regionId,
        rng.encounter
      );
      rng = { ...rng, encounter: fairPick.nextRng };
      if (fairPick.selected !== null) {
        const pickedElig = eligibilityById.get(fairPick.selected.id);
        if (pickedElig !== undefined) {
          chosenCandidate = {
            encounter: fairPick.selected,
            participantIds: pickedElig.participantIds,
            availableChoiceIds: pickedElig.availableChoiceIds,
            unavailableChoices: pickedElig.unavailableChoices
          };
        }
      }
    }

    if (chosenCandidate !== null) {
      const { encounter, participantIds, availableChoiceIds, unavailableChoices } = chosenCandidate;
      const instanceId = asEncounterInstanceId(`enc-${String(postNpcState.nextEncounterSeq)}`);
      const activeEncounter: ActiveEncounter = {
        instanceId,
        encounterId: asEncounterId(encounter.id),
        presentedMonth: nextMonth,
        narrativeKey: encounter.narrativeKey,
        participantIds,
        availableChoiceIds,
        unavailableChoices
      };
      const presentedEvent: DomainEvent = {
        kind: "encounter-presented",
        month: nextMonth,
        encounterId: activeEncounter.encounterId,
        instanceId,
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
  }

  return {
    state: {
      ...postNpcState,
      adulthoodSummaryEmitted,
      lastJobSearchMonth: nextLastJobSearchMonth,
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
  const extraEvents: DomainEvent[] = [];
  let nextCharacters: Record<string, Character> = { ...state.characters };
  let nextHouseholds: Record<string, Household> = { ...state.households };
  let nextOrganizations = { ...state.organizations };
  let nextRelationships = [...state.relationships];

  let nextPlayerCash = player.cashCents;
  let nextHouseholdCash = household.cashCents;
  let nextArrears = player.arrearsCents;
  let nextHouseholdArrears = household.arrearsCents;
  let realizedCashDeltaCents = outcome.cashDeltaCents;

  if (outcome.cashDeltaCents < 0) {
    const cost = -outcome.cashDeltaCents;
    if (outcome.cashScope === "household") {
      const available = household.cashCents as number;
      const paid = Math.min(available, cost);
      const shortfall = cost - paid;
      nextHouseholdCash = asCents(available - paid);
      realizedCashDeltaCents = -paid;
      if (shortfall > 0) {
        nextHouseholdArrears = asCents((nextHouseholdArrears as number) + shortfall);
        extraEvents.push({
          kind: "arrears-incurred",
          month: state.currentMonth,
          scope: "household",
          shortfallCents: asCents(shortfall),
          totalArrearsCents: nextHouseholdArrears
        });
      }
    } else {
      const available = player.cashCents as number;
      const paid = Math.min(available, cost);
      const shortfall = cost - paid;
      nextPlayerCash = asCents(available - paid);
      realizedCashDeltaCents = -paid;
      if (shortfall > 0) {
        nextArrears = asCents((nextArrears as number) + shortfall);
        extraEvents.push({
          kind: "arrears-incurred",
          month: state.currentMonth,
          scope: "personal",
          shortfallCents: asCents(shortfall),
          totalArrearsCents: nextArrears
        });
      }
    }
  } else if (outcome.cashDeltaCents > 0) {
    if (outcome.cashScope === "household") {
      nextHouseholdCash = asCents((household.cashCents as number) + outcome.cashDeltaCents);
    } else {
      nextPlayerCash = asCents((player.cashCents as number) + outcome.cashDeltaCents);
    }
  }

  if (outcome.arrearsDeltaCents !== undefined && outcome.arrearsDeltaCents !== 0) {
    nextArrears = asCents(Math.max(0, (nextArrears as number) + outcome.arrearsDeltaCents));
  }

  let nextSkills = player.skills;
  if (outcome.skillDelta !== undefined) {
    const existing = player.skills[outcome.skillDelta.skillId] ?? 0;
    nextSkills = {
      ...player.skills,
      [outcome.skillDelta.skillId]: clampUnit(existing + outcome.skillDelta.amount)
    };
  }

  const nextAttributes = applyAttributeDelta(player.attributes, outcome.attributeDelta);
  const nextEducationStage = outcome.setEducationStage ?? player.educationStage;

  let nextEmployment = player.employment;
  if (outcome.grantEmployment !== undefined) {
    const empRes = assignCharacterEmployment(
      { ...player, employment: nextEmployment },
      outcome.grantEmployment,
      state.currentMonth,
      world,
      nextOrganizations
    );
    if (empRes.ok) {
      nextOrganizations = empRes.organizations;
      nextEmployment = empRes.character.employment;
      extraEvents.push(empRes.event);
    }
  }

  let nextTraining: TrainingEnrollment | null = player.training;
  if (outcome.startTrainingProgramId !== undefined && player.training === null) {
    const prog = world.trainingProgramsById.get(outcome.startTrainingProgramId);
    if (prog !== undefined) {
      nextTraining = {
        programId: prog.id,
        remainingMonths: prog.durationMonths,
        monthlyTuitionCents: asCents(prog.monthlyTuitionCents),
        missedPaymentMonths: 0
      };
      extraEvents.push({
        kind: "training-started",
        month: state.currentMonth,
        programId: prog.id
      });
    }
  }

  let nextBusiness: SmallBusiness | null = player.business;
  if (outcome.startBusiness !== undefined && (player.business === null || !player.business.active)) {
    nextBusiness = {
      id: `biz-${String(state.currentMonth)}`,
      nameKey: outcome.startBusiness.nameKey,
      cashCents: asCents(outcome.startBusiness.initialCashCents),
      monthlyBaseRevenueCents: asCents(outcome.startBusiness.monthlyBaseRevenueCents),
      monthlyOperatingCostCents: asCents(outcome.startBusiness.monthlyOperatingCostCents),
      active: true
    };
    extraEvents.push({
      kind: "business-started",
      month: state.currentMonth,
      nameKey: outcome.startBusiness.nameKey
    });
  }

  let nextLegalRecordCount = player.legalRecordCount;
  let nextIncarcerated = player.incarceratedMonthsRemaining;
  let nextBenefits = player.benefits;
  if (outcome.legalPenalty !== undefined) {
    if (outcome.legalPenalty.addRecord) {
      nextLegalRecordCount += 1;
    }
    nextIncarcerated += outcome.legalPenalty.incarceratedMonths;
    if (outcome.legalPenalty.incarceratedMonths > 0) {
      const termRes = terminateCharacterEmployment(
        { ...player, employment: nextEmployment },
        nextOrganizations,
        state.currentMonth,
        { kind: "unemployed" }
      );
      nextEmployment = termRes.character.employment;
      nextOrganizations = termRes.organizations;
      if (termRes.event !== null) {
        extraEvents.push(termRes.event);
      }
      if (nextTraining !== null) {
        extraEvents.push({
          kind: "training-interrupted",
          month: state.currentMonth,
          programId: nextTraining.programId,
          reason: "incarcerated"
        });
        nextTraining = null;
      }
      if (
        nextBenefits.foodAssistanceActive ||
        nextBenefits.healthSubsidyActive ||
        nextBenefits.independentLivingSupportActive
      ) {
        nextBenefits = {
          foodAssistanceActive: false,
          healthSubsidyActive: false,
          independentLivingSupportActive: false
        };
        extraEvents.push({
          kind: "benefits-updated",
          month: state.currentMonth,
          benefits: nextBenefits
        });
      }
    }
    extraEvents.push({
      kind: "legal-outcome",
      month: state.currentMonth,
      incarceratedMonths: outcome.legalPenalty.incarceratedMonths,
      recordAdded: outcome.legalPenalty.addRecord
    });
  }

  let nextHouseholdIncome = household.monthlyIncomeCents;
  if (outcome.householdIncomeDeltaCents !== undefined) {
    nextHouseholdIncome = asCents(
      Math.max(0, (household.monthlyIncomeCents as number) + outcome.householdIncomeDeltaCents)
    );
  }

  nextHouseholds[household.id] = {
    ...household,
    cashCents: nextHouseholdCash,
    arrearsCents: nextHouseholdArrears,
    monthlyIncomeCents: nextHouseholdIncome
  };

  let nextCarePlacement = player.carePlacement;
  let nextHouseholdId = player.householdId;
  let nextGuardianIds = player.guardianIds;

  if (outcome.carePlacementChange !== undefined) {
    const careRes = transitionMinorToCareHousehold({
      characters: nextCharacters,
      households: nextHouseholds,
      relationships: nextRelationships,
      player,
      fromHousehold: household,
      careType: outcome.carePlacementChange.careType,
      housingTypeKey: outcome.carePlacementChange.housingTypeKey,
      monthlySupportCents: outcome.carePlacementChange.monthlySupportCents,
      caregiverName: "친족 보호자",
      caregiverBirthYear: world.pack.baseBirthYear - 38,
      caregiverBirthMonth: world.pack.baseBirthMonth,
      month: state.currentMonth,
      hhIdPrefix: `hh-care-${String(state.currentMonth)}-${String(state.lifeLog.length)}`,
      caregiverIdPrefix: `char-caregiver-${String(state.currentMonth)}-${String(state.lifeLog.length)}`
    });
    nextCharacters = { ...careRes.characters };
    nextHouseholds = { ...careRes.households };
    nextRelationships = [...careRes.relationships];
    nextCarePlacement = careRes.carePlacement;
    nextHouseholdId = careRes.careHouseholdId;
    nextGuardianIds = [careRes.careGuardianId];
    extraEvents.push(careRes.event);
  }

  let nextPopRng = nextRng.population;

  if (outcome.introduceMentor !== undefined) {
    const mentorId = asCharacterId(outcome.introduceMentor.mentorId);
    if (!(mentorId in nextCharacters)) {
      const mentorHouseholdRes = ensureNpcIndependentHousehold(
        nextHouseholds,
        mentorId,
        player.regionId,
        household.monthlyEssentialCostCents
      );
      nextHouseholds = { ...mentorHouseholdRes.households };
      nextCharacters[mentorId] = createNpcCharacter({
        id: mentorId,
        name: outcome.introduceMentor.name,
        birthMonth: toMonthIndex(world.pack.baseBirthYear - 28, world.pack.baseBirthMonth),
        origin: "authored",
        resolution: "active",
        lastUpdatedMonth: state.currentMonth,
        regionId: player.regionId,
        householdId: mentorHouseholdRes.householdId,
        attributes: {
          problemSolving: 0.6,
          practical: 0.68,
          social: 0.62,
          selfRegulation: 0.65,
          physical: 0.55,
          creativity: 0.55
        },
        skills: { [outcome.introduceMentor.skillFocus]: 0.7 }
      });
    }
    if (!nextRelationships.some((r) => r.fromId === player.id && r.toId === mentorId)) {
      nextRelationships = [
        ...upsertRelationship(nextRelationships, {
          fromId: player.id,
          toId: mentorId,
          kind: "mentor",
          closenessDelta: 0.05,
          trustDelta: 0.15,
          month: state.currentMonth
        })
      ];
    }
    extraEvents.push({
      kind: "mentor-met",
      month: state.currentMonth,
      mentorId,
      mentorName: outcome.introduceMentor.name,
      skillFocus: outcome.introduceMentor.skillFocus
    });
  }

  let nextHealth = player.health;
  if (outcome.healthEffect !== undefined) {
    if (outcome.healthEffect.condition === "healthy") {
      nextHealth = { ...DEFAULT_HEALTH_STATE };
    } else if (outcome.healthEffect.recoveryMonthsDelta !== undefined && nextHealth.condition !== "healthy") {
      const rem = Math.max(0, nextHealth.recoveryMonthsRemaining + outcome.healthEffect.recoveryMonthsDelta);
      nextHealth =
        rem === 0
          ? { ...DEFAULT_HEALTH_STATE }
          : { ...nextHealth, recoveryMonthsRemaining: rem };
    }
    if (nextHealth.condition !== player.health.condition) {
      extraEvents.push({
        kind: "health-changed",
        month: state.currentMonth,
        characterId: player.id,
        characterName: player.name,
        health: nextHealth
      });
    }
  }

  let updatedPlayer: Character = {
    ...player,
    householdId: nextHouseholdId,
    carePlacement: nextCarePlacement,
    guardianIds: nextGuardianIds,
    cashCents: nextPlayerCash,
    arrearsCents: nextArrears,
    skills: nextSkills,
    attributes: nextAttributes,
    educationStage: nextEducationStage,
    employment: nextEmployment,
    training: nextTraining,
    business: nextBusiness,
    benefits: nextBenefits,
    health: nextHealth,
    legalRecordCount: nextLegalRecordCount,
    incarceratedMonthsRemaining: nextIncarcerated
  };
  nextCharacters[updatedPlayer.id] = updatedPlayer;

  if (outcome.relationshipEffect !== undefined) {
    const relEff = outcome.relationshipEffect;
    const regionDef = world.regionsById.get(updatedPlayer.regionId);
    const adultBaseCost = regionDef?.adultMonthlyEssentialCostCents ?? 135000;

    if (relEff.createKind !== undefined) {
      const gSample = sampleIntRange(nextPopRng, 0, world.pack.namePool.givenNames.length - 1);
      nextPopRng = gSample.next;
      const fSample = sampleIntRange(nextPopRng, 0, world.pack.namePool.familyNames.length - 1);
      nextPopRng = fSample.next;
      const given = world.pack.namePool.givenNames[gSample.value] ?? "알렉스";
      const family = world.pack.namePool.familyNames[fSample.value] ?? "리베라";
      const npcId = allocateUniqueId(
        `char-${relEff.createKind}-${String(state.currentMonth)}`,
        nextCharacters,
        asCharacterId
      );
      const hhRes = ensureNpcIndependentHousehold(
        nextHouseholds,
        npcId,
        updatedPlayer.regionId,
        asCents(adultBaseCost)
      );
      nextHouseholds = { ...hhRes.households };
      const playerAgeYears = deriveAgeYears(updatedPlayer.birthMonth, state.currentMonth);
      const peerBirthYear =
        world.pack.baseBirthYear + Math.max(0, playerAgeYears - Math.max(18, playerAgeYears));
      const peerNpc = createNpcCharacter({
        id: npcId,
        name: `${given} ${family}`,
        birthMonth: toMonthIndex(peerBirthYear, world.pack.baseBirthMonth),
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: state.currentMonth,
        regionId: updatedPlayer.regionId,
        householdId: hhRes.householdId,
        attributes: {
          problemSolving: 0.5,
          practical: 0.52,
          social: 0.56,
          selfRegulation: 0.54,
          physical: 0.5,
          creativity: 0.48
        }
      });
      nextCharacters[npcId] = peerNpc;
      nextRelationships = [
        ...upsertRelationship(
          upsertRelationship(nextRelationships, {
            fromId: updatedPlayer.id,
            toId: npcId,
            kind: relEff.createKind,
            closenessDelta: relEff.closenessDelta,
            trustDelta: relEff.trustDelta,
            month: state.currentMonth
          }),
          {
            fromId: npcId,
            toId: updatedPlayer.id,
            kind: relEff.createKind,
            closenessDelta: relEff.closenessDelta,
            trustDelta: relEff.trustDelta,
            month: state.currentMonth
          }
        )
      ];
      extraEvents.push({
        kind: "relationship-updated",
        month: state.currentMonth,
        targetId: npcId,
        targetName: peerNpc.name,
        relationshipKind: relEff.createKind
      });
    } else {
      const targetId = active.participantIds[1];
      const targetChar = targetId !== undefined ? nextCharacters[targetId] : undefined;
      if (targetId !== undefined && targetChar !== undefined) {
        const playerRel = nextRelationships.find(
          (r) => r.fromId === updatedPlayer.id && r.toId === targetId
        );
        const reverseKind =
          relEff.newRelationshipKind ??
          nextRelationships.find((r) => r.fromId === targetId && r.toId === updatedPlayer.id)?.kind ??
          playerRel?.kind ??
          "acquaintance";
        const effectiveKind = relEff.newRelationshipKind ?? playerRel?.kind ?? "acquaintance";

        nextRelationships = [
          ...upsertRelationship(
            upsertRelationship(nextRelationships, {
              fromId: updatedPlayer.id,
              toId: targetId,
              kind: relEff.newRelationshipKind,
              closenessDelta: relEff.closenessDelta,
              trustDelta: relEff.trustDelta,
              month: state.currentMonth
            }),
            {
              fromId: targetId,
              toId: updatedPlayer.id,
              kind: reverseKind,
              closenessDelta: relEff.closenessDelta,
              trustDelta: relEff.trustDelta,
              month: state.currentMonth
            }
          )
        ];

        let updatedTarget = targetChar;
        if (relEff.targetCashDeltaCents !== undefined && relEff.targetCashDeltaCents > 0) {
          const aid = relEff.targetCashDeltaCents;
          const clearedArrears = Math.min(aid, updatedTarget.arrearsCents);
          const cashGain = aid - clearedArrears;
          updatedTarget = {
            ...updatedTarget,
            arrearsCents: asCents((updatedTarget.arrearsCents as number) - clearedArrears),
            cashCents: asCents((updatedTarget.cashCents as number) + cashGain)
          };
          nextCharacters[targetId] = updatedTarget;
        }

        if (relEff.formJointHousehold === true && updatedTarget.survival.kind === "alive") {
          const jointRes = mergeIntoJointHousehold({
            characters: nextCharacters,
            households: nextHouseholds,
            player: updatedPlayer,
            partner: updatedTarget,
            adultBaseCostCents: adultBaseCost,
            month: state.currentMonth
          });
          nextCharacters = { ...jointRes.characters };
          nextHouseholds = { ...jointRes.households };
          updatedPlayer = nextCharacters[updatedPlayer.id] ?? updatedPlayer;
          updatedTarget = nextCharacters[targetId] ?? updatedTarget;
        }

        if (relEff.haveChild === true) {
          const childGivenSample = sampleIntRange(
            nextPopRng,
            0,
            world.pack.namePool.givenNames.length - 1
          );
          nextPopRng = childGivenSample.next;
          const childGiven = world.pack.namePool.givenNames[childGivenSample.value] ?? "레오";
          const familyPart = updatedPlayer.name.split(" ").pop() ?? "리베라";
          const childRes = addChildToHousehold({
            characters: nextCharacters,
            households: nextHouseholds,
            relationships: nextRelationships,
            player: updatedPlayer,
            coParent: updatedTarget.survival.kind === "alive" ? updatedTarget : undefined,
            childName: `${childGiven} ${familyPart}`,
            month: state.currentMonth
          });
          nextCharacters = { ...childRes.characters };
          nextHouseholds = { ...childRes.households };
          nextRelationships = [...childRes.relationships];
          extraEvents.push({
            kind: "relationship-updated",
            month: state.currentMonth,
            targetId: childRes.child.id,
            targetName: childRes.child.name,
            relationshipKind: "child"
          });
        }

        extraEvents.push({
          kind: "relationship-updated",
          month: state.currentMonth,
          targetId,
          targetName: updatedTarget.name,
          relationshipKind: effectiveKind
        });
      }
    }
  }

  const resolvedEvent: DomainEvent = {
    kind: "choice-resolved",
    month: state.currentMonth,
    encounterId: active.encounterId,
    instanceId: active.instanceId,
    choiceId,
    outcomeKey: outcome.outcomeKey,
    cashDeltaCents: asCents(realizedCashDeltaCents)
  };

  const nextScheduled =
    outcome.scheduleFollowup !== undefined
      ? [
          ...state.scheduledEncounters,
          {
            encounterId: asEncounterId(outcome.scheduleFollowup.encounterId),
            triggerMonth: addMonths(state.currentMonth, outcome.scheduleFollowup.delayMonths),
            expiresMonth: addMonths(
              state.currentMonth,
              outcome.scheduleFollowup.delayMonths +
                (outcome.scheduleFollowup.expiresAfterMonths ?? 18)
            ),
            ...(active.participantIds[1] !== undefined
              ? { participantId: active.participantIds[1] }
              : {})
          }
        ]
      : state.scheduledEncounters;

  const emitted = [resolvedEvent, ...extraEvents];

  return {
    kind: "accepted",
    transition: {
      state: {
        ...state,
        phase: { kind: "advancing" },
        characters: nextCharacters,
        households: nextHouseholds,
        organizations: nextOrganizations,
        relationships: nextRelationships,
        scheduledEncounters: nextScheduled,
        notableChoices: [
          ...state.notableChoices,
          {
            month: state.currentMonth,
            encounterId: active.encounterId,
            choiceId,
            outcomeKey: outcome.outcomeKey
          }
        ],
        lifeLog: [...state.lifeLog, ...emitted],
        rng: {
          ...nextRng,
          population: nextPopRng
        }
      },
      events: emitted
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

  const policyEvent: DomainEvent = {
    kind: "policy-changed",
    month: state.currentMonth,
    savingsFocus: policy.savingsFocus,
    activityFocus: policy.activityFocus,
    careerFocus: policy.careerFocus
  };

  return {
    kind: "accepted",
    transition: {
      state: {
        ...state,
        policy,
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

  const fromRegionId = player.regionId;
  let nextNpcRng = state.rng.npc;
  let nextOrganizations = state.organizations;
  const nextCharacters: Record<string, Character> = { ...state.characters };

  // Set mentors/friends in previous region to dormant; reactivate dormant NPCs in destination
  for (const [id, char] of Object.entries(nextCharacters)) {
    if (id === player.id) {
      continue;
    }
    if (char.regionId === fromRegionId && char.resolution === "active") {
      nextCharacters[id] = setNpcDormant(char, state.currentMonth);
    } else if (char.regionId === toRegionId && char.resolution === "dormant") {
      const reactivated = reactivateNpc(
        char,
        state.currentMonth,
        world,
        nextNpcRng,
        state.appliedShocks,
        nextOrganizations
      );
      nextCharacters[id] = reactivated.character;
      nextNpcRng = reactivated.nextRng;
      nextOrganizations = reactivated.organizations;
    }
  }

  const newHouseholdId = allocateUniqueId(
    `hh-move-${toRegionId}-${String(state.currentMonth)}-${String(state.lifeLog.length)}`,
    state.households,
    asHouseholdId
  );
  const destRegion = world.regionsById.get(toRegionId);
  const nextHousingTier: HousingTier = "studio-rental";
  const independentHousehold = buildIndependentAdultHousehold(
    newHouseholdId,
    player.id,
    toRegionId,
    nextHousingTier,
    asCents(destRegion?.adultMonthlyEssentialCostCents ?? 135000)
  );
  const nextHouseholds = moveCharacterToHousehold(
    state.households,
    player.id,
    player.householdId,
    independentHousehold
  );

  // Moving regions ends local site-bound employment and frees the organization slot
  let nextEmployment = player.employment;
  const emittedEvents: DomainEvent[] = [];
  if (player.employment.kind === "employed") {
    const termRes = terminateCharacterEmployment(
      player,
      nextOrganizations,
      state.currentMonth,
      { kind: "unemployed" }
    );
    nextEmployment = termRes.character.employment;
    nextOrganizations = termRes.organizations;
    if (termRes.event !== null) {
      emittedEvents.push(termRes.event);
    }
  }

  const saleProceedsCents =
    player.housingTier === "owned-home" ? OWNED_HOME_SALE_PROCEEDS_CENTS : 0;
  const updatedPlayer: Character = {
    ...player,
    regionId: toRegionId,
    householdId: newHouseholdId,
    housingTier: nextHousingTier,
    carePlacement:
      player.carePlacement.kind === "independent-adult"
        ? player.carePlacement
        : {
            kind: "independent-adult",
            exitedMonth: state.currentMonth,
            hadOutOfHomeCare: hasOutOfHomeCareHistory(player.carePlacement, player.birthContext)
          },
    cashCents: asCents(
      (player.cashCents as number) + saleProceedsCents - route.moveCostCents
    ),
    employment: nextEmployment
  };
  nextCharacters[updatedPlayer.id] = updatedPlayer;

  const movedEvent: DomainEvent = {
    kind: "region-moved",
    month: state.currentMonth,
    fromRegionId,
    toRegionId,
    moveCostCents: asCents(route.moveCostCents)
  };
  const allEvents = [movedEvent, ...emittedEvents];

  return {
    kind: "accepted",
    transition: {
      state: {
        ...state,
        characters: nextCharacters,
        households: nextHouseholds,
        organizations: nextOrganizations,
        lifeLog: [...state.lifeLog, ...allEvents],
        rng: {
          ...state.rng,
          npc: nextNpcRng
        }
      },
      events: allEvents
    }
  };
}

function handlePerformAction(
  state: GameState,
  action: PerformableAction,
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
        currentDemand
      );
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
      let nextHouseholdId = player.householdId;
      let nextHouseholds = state.households;

      // Leaving a shared origin/care household forms an independent single-person adult household
      if (currentHousehold.memberIds.length > 1 || currentHousehold.guardianIds.length > 0) {
        nextHouseholdId = allocateUniqueId(
          `hh-ind-${String(state.currentMonth)}-${String(state.lifeLog.length)}`,
          state.households,
          asHouseholdId
        );
        const independentHousehold = buildIndependentAdultHousehold(
          nextHouseholdId,
          player.id,
          player.regionId,
          nextTierInfo.tier,
          asCents(regionDef?.adultMonthlyEssentialCostCents ?? currentHousehold.monthlyEssentialCostCents)
        );
        nextHouseholds = moveCharacterToHousehold(
          state.households,
          player.id,
          currentHousehold.id,
          independentHousehold
        );
      } else {
        nextHouseholds = {
          ...state.households,
          [currentHousehold.id]: {
            ...currentHousehold,
            housingTypeKey: `housingTier.${nextTierInfo.tier}`
          }
        };
      }

      const houseEv: DomainEvent = {
        kind: "housing-changed",
        month: state.currentMonth,
        tier: nextTierInfo.tier
      };
      const updatedPlayer: Character = {
        ...player,
        householdId: nextHouseholdId,
        housingTier: nextTierInfo.tier,
        carePlacement:
          player.carePlacement.kind === "independent-adult"
            ? player.carePlacement
            : {
                kind: "independent-adult",
                exitedMonth: state.currentMonth,
                hadOutOfHomeCare: hasOutOfHomeCareHistory(
                  player.carePlacement,
                  player.birthContext
                )
              },
        cashCents: subtractCents(player.cashCents, asCents(nextTierInfo.depositCents))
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
            households: nextHouseholds,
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
      const nextHouseholds =
        currentHousehold.memberIds.length === 1 && currentHousehold.guardianIds.length === 0
          ? {
              ...state.households,
              [currentHousehold.id]: {
                ...currentHousehold,
                housingTypeKey: `housingTier.${prevTierInfo.tier}`
              }
            }
          : state.households;

      const houseEv: DomainEvent = {
        kind: "housing-changed",
        month: state.currentMonth,
        tier: prevTierInfo.tier
      };
      const updatedPlayer: Character = {
        ...player,
        housingTier: prevTierInfo.tier,
        cashCents: addCents(player.cashCents, asCents(prevTierInfo.proceedsCents))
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
            households: nextHouseholds,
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
      return handlePerformAction(state, command.action, world);
    case "move-region":
      return handleMoveRegion(state, command.toRegionId, world);
  }
}
