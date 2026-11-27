import type { LoadedWorld } from "../content/worldLoader.js";
import { computeFpgThresholdCents, type BirthStratum, type EncounterDefinition } from "../content/worldSchema.js";
import type { BirthContext, Character, Household } from "../domain/character.js";
import type { ActiveEncounter, DomainEvent, LifeSummary } from "../domain/events.js";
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
  toMonthIndex,
  type Cents,
  type ChoiceId,
  type EncounterId,
  type MonthIndex
} from "../domain/types.js";
import {
  annualToMonthlyProbability,
  createRngStreams,
  sampleBernoulli,
  sampleIntRange,
  sampleWeighted,
  type RngStreams
} from "./prng.js";

export const ENGINE_VERSION = "0.0.1" as const;

export type PlayerPolicy = Readonly<{
  savingsFocus: "balanced" | "frugal";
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
  triggeredEncounterIds: readonly string[];
  nextEncounterSeq: number;
  notableChoices: LifeSummary["notableChoices"];
  lifeLog: readonly DomainEvent[];
  rng: RngStreams;
}>;

export type Command =
  | Readonly<{ kind: "advance"; maxMonths: number }>
  | Readonly<{ kind: "choose"; encounterId: EncounterId; choiceId: ChoiceId }>
  | Readonly<{ kind: "set-policy"; policy: PlayerPolicy }>
  | Readonly<{ kind: "perform-action"; action: "seek-adult-employment" }>;

export type CommandError =
  | "ended"
  | "awaiting-choice"
  | "no-active-encounter"
  | "invalid-choice"
  | "invalid-advance-months"
  | "forbidden-for-age";

export type Transition = Readonly<{
  state: GameState;
  events: readonly DomainEvent[];
}>;

export type StepResult =
  | Readonly<{ kind: "accepted"; transition: Transition }>
  | Readonly<{ kind: "rejected"; reason: CommandError }>;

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
    finalCashCents: player.cashCents,
    finalHouseholdCashCents: household.cashCents,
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

function getAvailableChoiceIds(
  encounter: EncounterDefinition,
  playerCashCents: Cents
): readonly ChoiceId[] {
  const available: ChoiceId[] = [];
  for (const choice of encounter.choices) {
    if (choice.minCashCents === undefined || (playerCashCents as number) >= choice.minCashCents) {
      available.push(asChoiceId(choice.id));
    }
  }
  return available;
}

function applyMonthlyHouseholdBudget(
  household: Household,
  policy: PlayerPolicy
): Household {
  const costReduction = policy.savingsFocus === "frugal" ? 0.92 : 1.0;
  const effectiveCost = Math.round((household.monthlyEssentialCostCents as number) * costReduction);
  const available = (household.cashCents as number) + (household.monthlyIncomeCents as number);
  // ECO-01: Do not create implicit negative debt/loans when cash cannot cover essentials.
  const nextCash = Math.max(0, available - effectiveCost);
  return {
    ...household,
    cashCents: asCents(nextCash)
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
  const guardianId = asCharacterId("char-guardian-1");
  const householdId = asHouseholdId("hh-origin");
  const regionId = asRegionId(region.id);
  const birthContext = buildBirthContext(stratum, world);

  const guardianName =
    stratum.originKind === "family" ? `보호자 ${familyName}` : "위탁 보호자";

  const guardian: Character = {
    id: guardianId,
    name: guardianName,
    birthMonth: toMonthIndex(world.pack.baseBirthYear - 26, world.pack.baseBirthMonth),
    origin: "procedural",
    resolution: "active",
    survival: { kind: "alive" },
    regionId,
    householdId,
    birthContext,
    cashCents: asCents(0),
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
    cashCents: asCents(0),
    attributes: {
      problemSolving: 0.25,
      practical: 0.25,
      social: 0.25,
      selfRegulation: 0.25,
      physical: 0.25,
      creativity: 0.25
    },
    skills: {},
    guardianIds: [guardianId]
  };

  const monthlyIncome =
    stratum.originKind === "family"
      ? stratum.guardianMonthlyIncomeCents
      : stratum.monthlySupportCents;

  const household: Household = {
    id: householdId,
    regionId,
    memberIds: [playerId, guardianId],
    guardianIds: [guardianId],
    cashCents: asCents(stratum.initialHouseholdCashCents),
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
    policy: { savingsFocus: "balanced" },
    playerId,
    characters: {
      [playerId]: player,
      [guardianId]: guardian
    },
    households: {
      [householdId]: household
    },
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
  const household = requireHousehold(state, player.householdId);
  const updatedHousehold = applyMonthlyHouseholdBudget(household, state.policy);

  const ageMonths = deriveAgeMonths(player.birthMonth, nextMonth);
  const ageYears = deriveAgeYears(player.birthMonth, nextMonth);
  const events: DomainEvent[] = [];

  let rng = state.rng;
  const band = findMortalityBand(world, player.regionId, ageYears);
  const monthlyMortalityProb = annualToMonthlyProbability(band.annualProbability);
  const deathCheck = sampleBernoulli(rng.health, monthlyMortalityProb);
  rng = { ...rng, health: deathCheck.next };

  const monthEvent: DomainEvent = {
    kind: "month-advanced",
    month: nextMonth,
    ageMonths,
    householdCashCents: updatedHousehold.cashCents
  };
  events.push(monthEvent);

  const baseState: GameState = {
    ...state,
    currentMonth: nextMonth,
    households: {
      ...state.households,
      [updatedHousehold.id]: updatedHousehold
    },
    rng
  };

  if (deathCheck.value) {
    const deceasedPlayer: Character = {
      ...player,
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
        lifeLog: [...baseState.lifeLog, diedEvent]
      },
      events
    };
  }

  const eligibleEncounters = [...world.pack.encounters]
    .filter((enc) => {
      if (ageMonths < enc.minAgeMonths || ageMonths > enc.maxAgeMonthsInclusive) {
        return false;
      }
      if (enc.repeat === "once-per-character" && baseState.triggeredEncounterIds.includes(enc.id)) {
        return false;
      }
      return getAvailableChoiceIds(enc, player.cashCents).length > 0;
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const encounter of eligibleEncounters) {
    const roll = sampleBernoulli(rng.encounter, encounter.monthlyProbability);
    rng = { ...rng, encounter: roll.next };
    if (roll.value) {
      const instanceId = asEncounterInstanceId(`enc-${String(baseState.nextEncounterSeq)}`);
      const activeEncounter: ActiveEncounter = {
        instanceId,
        encounterId: asEncounterId(encounter.id),
        presentedMonth: nextMonth,
        narrativeKey: encounter.narrativeKey,
        participantIds: [player.id],
        availableChoiceIds: getAvailableChoiceIds(encounter, player.cashCents)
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
          phase: { kind: "awaiting-choice", encounter: activeEncounter },
          triggeredEncounterIds: [...baseState.triggeredEncounterIds, encounter.id],
          nextEncounterSeq: baseState.nextEncounterSeq + 1,
          lifeLog: [...baseState.lifeLog, presentedEvent],
          rng
        },
        events
      };
    }
  }

  return {
    state: {
      ...baseState,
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
  const nextCashRaw = (player.cashCents as number) + outcome.cashDeltaCents;
  const nextCashCents = asCents(Math.max(0, nextCashRaw));

  let nextSkills = player.skills;
  if (outcome.skillDelta !== undefined) {
    const existing = player.skills[outcome.skillDelta.skillId] ?? 0;
    nextSkills = {
      ...player.skills,
      [outcome.skillDelta.skillId]: clampUnit(existing + outcome.skillDelta.amount)
    };
  }

  const updatedPlayer: Character = {
    ...player,
    cashCents: nextCashCents,
    skills: nextSkills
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

  return {
    kind: "accepted",
    transition: {
      state: {
        ...state,
        phase: { kind: "advancing" },
        characters: {
          ...state.characters,
          [updatedPlayer.id]: updatedPlayer
        },
        notableChoices: [
          ...state.notableChoices,
          {
            month: state.currentMonth,
            encounterId: active.encounterId,
            choiceId,
            outcomeKey: outcome.outcomeKey
          }
        ],
        lifeLog: [...state.lifeLog, resolvedEvent],
        rng: nextRng
      },
      events: [resolvedEvent]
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
    savingsFocus: policy.savingsFocus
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

function handlePerformAction(state: GameState): StepResult {
  if (state.phase.kind === "ended") {
    return { kind: "rejected", reason: "ended" };
  }
  if (state.phase.kind === "awaiting-choice") {
    return { kind: "rejected", reason: "awaiting-choice" };
  }

  const player = requirePlayer(state);
  const ageYears = deriveAgeYears(player.birthMonth, state.currentMonth);
  if (ageYears < 18) {
    // LIFE-02: Child attempting an impossible adult action is rejected with zero time/RNG change.
    return { kind: "rejected", reason: "forbidden-for-age" };
  }

  const playerBonus = asCents(20000);
  const updatedPlayer: Character = {
    ...player,
    cashCents: addCents(player.cashCents, playerBonus)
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
      return handlePerformAction(state);
  }
}
