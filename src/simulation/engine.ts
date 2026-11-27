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
  EducationStage,
  EmploymentStatus,
  Household,
  Relationship
} from "../domain/character.js";
import type {
  ActiveEncounter,
  DomainEvent,
  LifeSummary,
  UnavailableChoice
} from "../domain/events.js";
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
  type Cents,
  type ChoiceId,
  type EncounterId,
  type MonthIndex
} from "../domain/types.js";
import {
  applyMonthlyActivityDevelopment,
  type ChildhoodActivityFocus
} from "./development.js";
import {
  annualToMonthlyProbability,
  createRngStreams,
  sampleBernoulli,
  sampleIntRange,
  sampleWeighted,
  type RngStreams
} from "./prng.js";

export const ENGINE_VERSION = "0.2.0" as const;

export type PlayerPolicy = Readonly<{
  savingsFocus: "balanced" | "frugal";
  activityFocus: ChildhoodActivityFocus;
}>;

export type GamePhase =
  | Readonly<{ kind: "advancing" }>
  | Readonly<{ kind: "awaiting-choice"; encounter: ActiveEncounter }>
  | Readonly<{ kind: "ended"; summary: LifeSummary }>;

export type GameState = Readonly<{
  engineVersion: string;
  worldPackVersion: string;
  seed: string;
  currentMonth: MonthIndex;
  phase: GamePhase;
  policy: PlayerPolicy;
  playerId: Character["id"];
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  relationships: readonly Relationship[];
  adulthoodSummaryEmitted: boolean;
  triggeredEncounterIds: readonly string[];
  nextEncounterSeq: number;
  notableChoices: LifeSummary["notableChoices"];
  lifeLog: readonly DomainEvent[];
  rng: RngStreams;
}>;

export type PerformableAction = "seek-adult-employment" | "pay-arrears";

export type Command =
  | Readonly<{ kind: "advance"; maxMonths: number }>
  | Readonly<{ kind: "choose"; encounterId: EncounterId; choiceId: ChoiceId }>
  | Readonly<{ kind: "set-policy"; policy: PlayerPolicy }>
  | Readonly<{ kind: "perform-action"; action: PerformableAction }>;

export type CommandError =
  | "ended"
  | "awaiting-choice"
  | "no-active-encounter"
  | "invalid-choice"
  | "invalid-advance-months"
  | "forbidden-for-age"
  | "insufficient-cash"
  | "no-arrears"
  | "already-employed";

export type Transition = Readonly<{
  state: GameState;
  events: readonly DomainEvent[];
}>;

export type StepResult =
  | Readonly<{ kind: "accepted"; transition: Transition }>
  | Readonly<{ kind: "rejected"; reason: CommandError }>;

const ADULTHOOD_MONTHS = 216;
const RETIREMENT_AGE_YEARS = 65;
const DEFAULT_RETIREMENT_PENSION_CENTS = 115000;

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

function buildBirthContext(stratum: BirthStratum, world: LoadedWorld): BirthContext {
  if (stratum.originKind === "family") {
    const fpgThreshold = computeFpgThresholdCents(world.pack.fpgGuidelines, stratum.familySize);
    const annualIncome = Math.round(fpgThreshold * stratum.annualIncomeRatioToFpg);
    return {
      kind: "family",
      stratumId: stratum.id,
      fpgYear: world.pack.fpgGuidelines.year,
      familySize: stratum.familySize,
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
    finalEmployment: player.employment,
    finalCashCents: player.cashCents,
    finalHouseholdCashCents: household.cashCents,
    finalArrearsCents: addCents(player.arrearsCents, household.arrearsCents),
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
  household: Household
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
    availableChoiceIds.push(asChoiceId(choice.id));
  }

  return { availableChoiceIds, unavailableChoices };
}

function deriveEducationStageForAge(
  currentStage: EducationStage,
  ageMonths: number
): EducationStage {
  if (currentStage === "left-early" || currentStage === "graduated") {
    return currentStage;
  }
  if (ageMonths >= ADULTHOOD_MONTHS) {
    return "graduated";
  }
  if (ageMonths >= 180) {
    return "high";
  }
  if (ageMonths >= 144) {
    return "middle";
  }
  if (ageMonths >= 72) {
    return "elementary";
  }
  if (ageMonths >= 36) {
    return "preschool";
  }
  return "none";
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

function applyBudgetSettlement(
  startingCash: Cents,
  monthlyIncome: Cents,
  monthlyCost: Cents,
  existingArrears: Cents
): Readonly<{
  nextCashCents: Cents;
  nextArrearsCents: Cents;
  newShortfallCents: Cents;
}> {
  const available = (startingCash as number) + (monthlyIncome as number);
  const cost: number = monthlyCost;
  if (available >= cost) {
    const surplus = available - cost;
    const paidArrears = Math.min(surplus, existingArrears);
    return {
      nextCashCents: asCents(surplus - paidArrears),
      nextArrearsCents: asCents((existingArrears as number) - paidArrears),
      newShortfallCents: asCents(0)
    };
  }
  // ECO-01: Unpaid obligation becomes explicit arrears rather than negative implicit loan
  const shortfall = cost - available;
  return {
    nextCashCents: asCents(0),
    nextArrearsCents: asCents((existingArrears as number) + shortfall),
    newShortfallCents: asCents(shortfall)
  };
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
  const birthContext = buildBirthContext(stratum, world);
  const carePlacement: CarePlacement =
    stratum.originKind === "family"
      ? { kind: "family" }
      : { kind: "out-of-home-care", careType: stratum.careType, enteredMonth: birthMonth };

  const characters: Record<string, Character> = {};
  const relationships: Relationship[] = [];
  const memberIds: Character["id"][] = [playerId];
  const guardianIds: Character["id"][] = [];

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
      const guardian: Character = {
        id: gid,
        name: `${gGiven} ${familyName}`,
        birthMonth: toMonthIndex(world.pack.baseBirthYear - 24 - g * 2, world.pack.baseBirthMonth),
        origin: "procedural",
        resolution: "active",
        survival: { kind: "alive" },
        regionId,
        householdId,
        birthContext,
        carePlacement: { kind: "family" },
        educationStage: "graduated",
        employment: { kind: "unemployed" },
        cashCents: asCents(0),
        arrearsCents: asCents(0),
        attributes: {
          problemSolving: 0.45,
          practical: 0.5,
          social: 0.48,
          selfRegulation: 0.5,
          physical: 0.5,
          creativity: 0.42
        },
        skills: {},
        guardianIds: []
      };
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
    const gid = asCharacterId("char-guardian-1");
    const caregiver: Character = {
      id: gid,
      name: "위탁 보호자",
      birthMonth: toMonthIndex(world.pack.baseBirthYear - 34, world.pack.baseBirthMonth),
      origin: "procedural",
      resolution: "active",
      survival: { kind: "alive" },
      regionId,
      householdId,
      birthContext,
      carePlacement,
      educationStage: "graduated",
      employment: { kind: "unemployed" },
      cashCents: asCents(0),
      arrearsCents: asCents(0),
      attributes: {
        problemSolving: 0.5,
        practical: 0.52,
        social: 0.5,
        selfRegulation: 0.55,
        physical: 0.48,
        creativity: 0.45
      },
      skills: {},
      guardianIds: []
    };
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

  const monthlyIncome =
    stratum.originKind === "family"
      ? stratum.guardianMonthlyIncomeCents
      : stratum.monthlySupportCents;

  const household: Household = {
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
    policy: { savingsFocus: "balanced", activityFocus: "balanced" },
    playerId,
    characters,
    households: {
      [householdId]: household
    },
    relationships,
    adulthoodSummaryEmitted: false,
    triggeredEncounterIds: [],
    nextEncounterSeq: 1,
    notableChoices: [],
    lifeLog: [bornEvent],
    rng
  };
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
  const events: DomainEvent[] = [];
  const logAdditions: DomainEvent[] = [];

  // 1. Childhood & Adult diminishing-returns activity development
  const developed = applyMonthlyActivityDevelopment(
    player.attributes,
    player.skills,
    state.policy.activityFocus,
    ageMonths
  );
  const nextEducationStage = deriveEducationStageForAge(player.educationStage, ageMonths);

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

  // 3. Retirement check at 65
  let nextEmployment = player.employment;
  if (ageYears >= RETIREMENT_AGE_YEARS && player.employment.kind === "employed") {
    nextEmployment = {
      kind: "retired",
      retiredMonth: nextMonth,
      monthlyPensionCents: asCents(DEFAULT_RETIREMENT_PENSION_CENTS)
    };
    const retiredEvent: DomainEvent = {
      kind: "employment-changed",
      month: nextMonth,
      status: nextEmployment
    };
    events.push(retiredEvent);
    logAdditions.push(retiredEvent);
  }

  // 4. Monthly budget settlement
  let updatedHousehold = household;
  let updatedPlayer: Character = {
    ...player,
    attributes: developed.attributes,
    skills: developed.skills,
    educationStage: nextEducationStage,
    employment: nextEmployment
  };

  if (ageMonths < ADULTHOOD_MONTHS) {
    const effectiveCost = asCents(
      Math.round((household.monthlyEssentialCostCents as number) * costFactor)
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
  } else {
    const personalIncome =
      nextEmployment.kind === "employed"
        ? nextEmployment.monthlyWageCents
        : nextEmployment.kind === "retired"
          ? nextEmployment.monthlyPensionCents
          : asCents(0);
    const adultCost = asCents(Math.round(region.adultMonthlyEssentialCostCents * costFactor));
    const settled = applyBudgetSettlement(
      player.cashCents,
      personalIncome,
      adultCost,
      player.arrearsCents
    );
    updatedPlayer = {
      ...updatedPlayer,
      cashCents: settled.nextCashCents,
      arrearsCents: settled.nextArrearsCents
    };
    if ((settled.newShortfallCents as number) > 0 && player.arrearsCents === asCents(0)) {
      const arrearsEv: DomainEvent = {
        kind: "arrears-incurred",
        month: nextMonth,
        scope: "personal",
        shortfallCents: settled.newShortfallCents,
        totalArrearsCents: settled.nextArrearsCents
      };
      events.push(arrearsEv);
      logAdditions.push(arrearsEv);
    }
  }

  // 5. Mortality check before adulthood milestone (LIFE-04)
  const band = findMortalityBand(world, player.regionId, ageYears);
  const monthlyMortalityProb = annualToMonthlyProbability(band.annualProbability);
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

  const baseState: GameState = {
    ...state,
    currentMonth: nextMonth,
    characters: {
      ...state.characters,
      [updatedPlayer.id]: updatedPlayer
    },
    households: {
      ...state.households,
      [updatedHousehold.id]: updatedHousehold
    },
    rng
  };

  if (deathCheck.value) {
    const deceasedPlayer: Character = {
      ...updatedPlayer,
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

    const summary = buildLifeSummary(
      baseState,
      deceasedPlayer,
      updatedHousehold,
      nextMonth,
      band.causeKey
    );

    return {
      state: {
        ...baseState,
        characters: {
          ...baseState.characters,
          [deceasedPlayer.id]: deceasedPlayer
        },
        phase: { kind: "ended", summary },
        lifeLog: [...baseState.lifeLog, ...logAdditions, diedEvent]
      },
      events
    };
  }

  // 6. Adulthood transition summary emitted once at age 18 (LIFE-03)
  let adulthoodSummaryEmitted = baseState.adulthoodSummaryEmitted;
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

  // 7. Evaluate eligible encounters
  const hasMentor = baseState.relationships.some((r) => r.kind === "mentor");
  const eligibleEncounters = [...world.pack.encounters]
    .filter((enc) => {
      if (ageMonths < enc.minAgeMonths || ageMonths > enc.maxAgeMonthsInclusive) {
        return false;
      }
      if (enc.repeat === "once-per-character" && baseState.triggeredEncounterIds.includes(enc.id)) {
        return false;
      }
      if (enc.requiredSkill !== undefined) {
        const level = updatedPlayer.skills[enc.requiredSkill.skillId] ?? 0;
        if (level < enc.requiredSkill.level) {
          return false;
        }
      }
      if (enc.requiredMentor === true && !hasMentor) {
        return false;
      }
      if (enc.requiresUnemployed === true && updatedPlayer.employment.kind !== "unemployed") {
        return false;
      }
      const { availableChoiceIds } = evaluateEncounterChoices(enc, updatedPlayer, updatedHousehold);
      return availableChoiceIds.length > 0;
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const encounter of eligibleEncounters) {
    const roll = sampleBernoulli(rng.encounter, encounter.monthlyProbability);
    rng = { ...rng, encounter: roll.next };
    if (roll.value) {
      const instanceId = asEncounterInstanceId(`enc-${String(baseState.nextEncounterSeq)}`);
      const { availableChoiceIds, unavailableChoices } = evaluateEncounterChoices(
        encounter,
        updatedPlayer,
        updatedHousehold
      );
      const activeEncounter: ActiveEncounter = {
        instanceId,
        encounterId: asEncounterId(encounter.id),
        presentedMonth: nextMonth,
        narrativeKey: encounter.narrativeKey,
        participantIds: [updatedPlayer.id],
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
      return {
        state: {
          ...baseState,
          adulthoodSummaryEmitted,
          phase: { kind: "awaiting-choice", encounter: activeEncounter },
          triggeredEncounterIds: [...baseState.triggeredEncounterIds, encounter.id],
          nextEncounterSeq: baseState.nextEncounterSeq + 1,
          lifeLog: [...baseState.lifeLog, ...logAdditions, presentedEvent],
          rng
        },
        events
      };
    }
  }

  return {
    state: {
      ...baseState,
      adulthoodSummaryEmitted,
      lifeLog:
        logAdditions.length > 0 ? [...baseState.lifeLog, ...logAdditions] : baseState.lifeLog,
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
  const household = requireHousehold(state, player.householdId);
  const extraEvents: DomainEvent[] = [];
  const nextCharacters: Record<string, Character> = { ...state.characters };
  const nextHouseholds: Record<string, Household> = { ...state.households };
  let nextRelationships = [...state.relationships];

  let nextPlayerCash = player.cashCents;
  let nextHouseholdCash = household.cashCents;
  if (outcome.cashScope === "household") {
    nextHouseholdCash = asCents(Math.max(0, (household.cashCents as number) + outcome.cashDeltaCents));
  } else {
    nextPlayerCash = asCents(Math.max(0, (player.cashCents as number) + outcome.cashDeltaCents));
  }

  const nextArrears = asCents(
    Math.max(0, (player.arrearsCents as number) + (outcome.arrearsDeltaCents ?? 0))
  );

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
    nextEmployment = {
      kind: "employed",
      occupationId: outcome.grantEmployment.occupationId,
      employerNameKey: outcome.grantEmployment.employerNameKey,
      monthlyWageCents: asCents(outcome.grantEmployment.monthlyWageCents),
      startedMonth: state.currentMonth
    };
    extraEvents.push({
      kind: "employment-changed",
      month: state.currentMonth,
      status: nextEmployment
    });
  }

  let nextHouseholdIncome = household.monthlyIncomeCents;
  if (outcome.householdIncomeDeltaCents !== undefined) {
    nextHouseholdIncome = asCents(
      Math.max(0, (household.monthlyIncomeCents as number) + outcome.householdIncomeDeltaCents)
    );
  }

  let nextCarePlacement = player.carePlacement;
  let nextHouseholdId = player.householdId;
  let nextGuardianIds = player.guardianIds;

  if (outcome.carePlacementChange !== undefined) {
    const careHhId = asHouseholdId(`hh-care-${String(state.currentMonth)}`);
    const careGuardianId = asCharacterId(`char-caregiver-${String(state.currentMonth)}`);
    const carePlacement: CarePlacement = {
      kind: "out-of-home-care",
      careType: outcome.carePlacementChange.careType,
      enteredMonth: state.currentMonth
    };
    nextCarePlacement = carePlacement;
    nextHouseholdId = careHhId;
    nextGuardianIds = [careGuardianId];

    nextCharacters[careGuardianId] = {
      id: careGuardianId,
      name: "친족 보호자",
      birthMonth: toMonthIndex(world.pack.baseBirthYear - 38, world.pack.baseBirthMonth),
      origin: "procedural",
      resolution: "active",
      survival: { kind: "alive" },
      regionId: player.regionId,
      householdId: careHhId,
      birthContext: player.birthContext,
      carePlacement: { kind: "family" },
      educationStage: "graduated",
      employment: { kind: "unemployed" },
      cashCents: asCents(0),
      arrearsCents: asCents(0),
      attributes: player.attributes,
      skills: {},
      guardianIds: []
    };

    nextHouseholds[careHhId] = {
      id: careHhId,
      regionId: player.regionId,
      housingTypeKey: outcome.carePlacementChange.housingTypeKey,
      memberIds: [player.id, careGuardianId],
      guardianIds: [careGuardianId],
      cashCents: asCents(25000),
      arrearsCents: asCents(0),
      monthlyIncomeCents: asCents(outcome.carePlacementChange.monthlySupportCents),
      monthlyEssentialCostCents: household.monthlyEssentialCostCents
    };

    nextRelationships.push({
      id: `rel-player-${careGuardianId}`,
      fromId: player.id,
      toId: careGuardianId,
      kind: "guardian",
      closeness: 0.62,
      trust: 0.68,
      lastInteractionMonth: state.currentMonth
    });

    extraEvents.push({
      kind: "care-placement-changed",
      month: state.currentMonth,
      carePlacement,
      newHouseholdId: careHhId
    });
  }

  if (outcome.introduceMentor !== undefined) {
    const mentorId = asCharacterId(outcome.introduceMentor.mentorId);
    if (!(mentorId in nextCharacters)) {
      nextCharacters[mentorId] = {
        id: mentorId,
        name: outcome.introduceMentor.name,
        birthMonth: toMonthIndex(world.pack.baseBirthYear - 28, world.pack.baseBirthMonth),
        origin: "authored",
        resolution: "active",
        survival: { kind: "alive" },
        regionId: player.regionId,
        householdId: player.householdId,
        birthContext: player.birthContext,
        carePlacement: { kind: "family" },
        educationStage: "graduated",
        employment: { kind: "unemployed" },
        cashCents: asCents(0),
        arrearsCents: asCents(0),
        attributes: {
          problemSolving: 0.6,
          practical: 0.68,
          social: 0.62,
          selfRegulation: 0.65,
          physical: 0.55,
          creativity: 0.55
        },
        skills: { [outcome.introduceMentor.skillFocus]: 0.7 },
        guardianIds: []
      };
    }
    if (!nextRelationships.some((r) => r.toId === mentorId)) {
      nextRelationships = [
        ...nextRelationships,
        {
          id: `rel-player-${mentorId}`,
          fromId: player.id,
          toId: mentorId,
          kind: "mentor",
          closeness: 0.55,
          trust: 0.65,
          lastInteractionMonth: state.currentMonth
        }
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

  const updatedPlayer: Character = {
    ...player,
    householdId: nextHouseholdId,
    carePlacement: nextCarePlacement,
    guardianIds: nextGuardianIds,
    cashCents: nextPlayerCash,
    arrearsCents: nextArrears,
    skills: nextSkills,
    attributes: nextAttributes,
    educationStage: nextEducationStage,
    employment: nextEmployment
  };
  nextCharacters[updatedPlayer.id] = updatedPlayer;

  nextHouseholds[household.id] = {
    ...household,
    cashCents: nextHouseholdCash,
    monthlyIncomeCents: nextHouseholdIncome
  };

  const resolvedEvent: DomainEvent = {
    kind: "choice-resolved",
    month: state.currentMonth,
    encounterId: active.encounterId,
    instanceId: active.instanceId,
    choiceId,
    outcomeKey: outcome.outcomeKey,
    cashDeltaCents: asCents(outcome.cashDeltaCents)
  };

  const emitted = [resolvedEvent, ...extraEvents];

  return {
    kind: "accepted",
    transition: {
      state: {
        ...state,
        phase: { kind: "advancing" },
        characters: nextCharacters,
        households: nextHouseholds,
        relationships: nextRelationships,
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
        rng: nextRng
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
    activityFocus: policy.activityFocus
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

function handlePerformAction(state: GameState, action: PerformableAction): StepResult {
  if (state.phase.kind === "ended") {
    return { kind: "rejected", reason: "ended" };
  }
  if (state.phase.kind === "awaiting-choice") {
    return { kind: "rejected", reason: "awaiting-choice" };
  }

  const player = requirePlayer(state);
  const ageYears = deriveAgeYears(player.birthMonth, state.currentMonth);

  switch (action) {
    case "seek-adult-employment": {
      if (ageYears < 18) {
        // LIFE-02: Child attempting an impossible adult action is rejected with zero time/RNG change.
        return { kind: "rejected", reason: "forbidden-for-age" };
      }
      if (player.employment.kind === "employed") {
        return { kind: "rejected", reason: "already-employed" };
      }
      const skillBonus =
        ((player.skills["mechanics"] ?? 0) + (player.skills["retail"] ?? 0)) * 0.25;
      const hireProb = Math.min(0.85, 0.45 + skillBonus);
      const roll = sampleBernoulli(state.rng.economy, hireProb);
      const nextRng: RngStreams = { ...state.rng, economy: roll.next };

      if (!roll.value) {
        const failedEv: DomainEvent = { kind: "job-search-failed", month: state.currentMonth };
        return {
          kind: "accepted",
          transition: {
            state: {
              ...state,
              lifeLog: [...state.lifeLog, failedEv],
              rng: nextRng
            },
            events: [failedEv]
          }
        };
      }

      const hiredStatus: EmploymentStatus = {
        kind: "employed",
        occupationId: "local-laborer",
        employerNameKey: "employer.pg.local-labor",
        monthlyWageCents: asCents(168000),
        startedMonth: state.currentMonth
      };
      const hiredEv: DomainEvent = {
        kind: "employment-changed",
        month: state.currentMonth,
        status: hiredStatus
      };
      const updatedPlayer: Character = {
        ...player,
        employment: hiredStatus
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
            lifeLog: [...state.lifeLog, hiredEv],
            rng: nextRng
          },
          events: [hiredEv]
        }
      };
    }

    case "pay-arrears": {
      if (ageYears < 18) {
        return { kind: "rejected", reason: "forbidden-for-age" };
      }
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
      return handlePerformAction(state, command.action);
  }
}
