import type { LoadedWorld } from "../content/worldLoader.js";
import type { EncounterDefinition } from "../content/worldSchema.js";
import type {
  Character,
  CharacterAttributes,
  Household,
  Relationship,
  RelationshipKind,
  SmallBusiness,
  TrainingEnrollment
} from "../domain/character.js";
import type { ActiveEncounter, DomainEvent, UnavailableChoice } from "../domain/events.js";
import {
  addMonths,
  asCents,
  asCharacterId,
  asChoiceId,
  asEncounterId,
  asEncounterInstanceId,
  clampUnit,
  deriveAgeYears,
  toMonthIndex,
  type CharacterId,
  type ChoiceId,
  type EncounterId,
  type MonthIndex
} from "../domain/types.js";
import type { Organization } from "../domain/world.js";
import { DEFAULT_HEALTH_STATE } from "./economy.js";
import {
  sampleBernoulli,
  sampleIntRange,
  sampleWeighted,
  type RngStreams
} from "./prng.js";
import { isLocallyObservableTarget } from "./transitions.js";
import {
  addChildToHousehold,
  allocateUniqueId,
  assignCharacterEmployment,
  checkEmploymentEligibility,
  createNpcCharacter,
  ensureNpcIndependentHousehold,
  mergeIntoJointHousehold,
  terminateCharacterEmployment,
  transitionMinorToCareHousehold,
  upsertRelationship
} from "./transitions.js";

/** Maximum monthly probability of presenting any random contextual encounter (pacing cap). */
export const ENCOUNTER_MONTHLY_PACING_CAP = 0.38;
export const ENCOUNTER_PROBABILITY_FLOOR = 0.001;
export const ENCOUNTER_PROBABILITY_CEIL = 0.95;
export const ENCOUNTER_REGION_MATCH_WEIGHT_MULTIPLIER = 1.25;

export type ScheduledParticipantPolicy = "strict" | "rebind";

export type ScheduledEncounter = Readonly<{
  encounterId: EncounterId;
  triggerMonth: MonthIndex;
  expiresMonth: MonthIndex;
  participantId?: CharacterId;
  sourceEncounterId?: EncounterId;
  sourceChoiceId?: ChoiceId;
  participantPolicy?: ScheduledParticipantPolicy;
}>;

export type EncounterPoolEntry = Readonly<{
  encounterId: string;
  nominalProbability: number;
  effectiveWeight: number;
  conditionalShare: number;
  marginalProbability: number;
  saturationDilutionRatio: number;
}>;

export type EncounterPoolProfile = Readonly<{
  candidateCount: number;
  uncappedCombinedProbability: number;
  appliedPacingCap: number;
  effectiveTotalProbability: number;
  capCompressionRatio: number;
  totalWeight: number;
  entries: readonly EncounterPoolEntry[];
}>;

export type EncounterExpansionShift = Readonly<{
  encounterId: string;
  baselineMarginalProbability: number;
  expandedMarginalProbability: number;
  absoluteDelta: number;
  relativeChangeRatio: number;
}>;

export type EncounterPoolExpansionDiagnostics = Readonly<{
  baselineTotalProbability: number;
  expandedTotalProbability: number;
  baselineCapSaturated: boolean;
  expandedCapSaturated: boolean;
  baselineCapCompressionRatio: number;
  expandedCapCompressionRatio: number;
  entries: readonly EncounterExpansionShift[];
}>;

export type ResolvedEncounterCandidate = Readonly<{
  encounter: EncounterDefinition;
  participantIds: readonly CharacterId[];
  availableChoiceIds: readonly ChoiceId[];
  unavailableChoices: readonly UnavailableChoice[];
  sourceEncounterId?: EncounterId;
  sourceChoiceId?: ChoiceId;
}>;

export type ScheduledCancelReason =
  | "missing-definition"
  | "expired"
  | "once-triggered"
  | "age-exceeded"
  | "participant-deceased"
  | "relationship-lost";

export type ScheduledEncounterEvaluation =
  | Readonly<{ status: "eligible"; candidate: ResolvedEncounterCandidate }>
  | Readonly<{ status: "defer" }>
  | Readonly<{ status: "cancel"; reason: ScheduledCancelReason }>;

export type EncounterStateSnapshot = Readonly<{
  characters: Readonly<Record<string, Character>>;
  relationships: readonly Relationship[];
  triggeredEncounterIds: readonly string[];
  encounterCooldownUntilMonth: Readonly<Record<string, MonthIndex>>;
}>;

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

function clampNominalProbability(raw: number): number {
  return Math.max(ENCOUNTER_PROBABILITY_FLOOR, Math.min(ENCOUNTER_PROBABILITY_CEIL, raw));
}

function computeEffectiveWeight(enc: EncounterDefinition, playerRegionId: string): number {
  const baseWeight = enc.weight ?? enc.monthlyProbability;
  const regionMultiplier = enc.regionIds?.includes(playerRegionId)
    ? ENCOUNTER_REGION_MATCH_WEIGHT_MULTIPLIER
    : 1.0;
  return baseWeight * regionMultiplier;
}

/**
 * Separates input nominal hazard (`monthlyProbability`), conditional pool weights (`weight`),
 * uncapped independent hazard combination, monthly pacing cap, and resulting marginal probabilities.
 */
export function computeEncounterPoolProfile(
  eligibleEncounters: readonly EncounterDefinition[],
  playerRegionId: string,
  pacingCap: number = ENCOUNTER_MONTHLY_PACING_CAP
): EncounterPoolProfile {
  const randomEligible = eligibleEncounters
    .filter((enc) => enc.scheduledOnly !== true)
    .sort((a, b) => a.id.localeCompare(b.id));

  if (randomEligible.length === 0) {
    return {
      candidateCount: 0,
      uncappedCombinedProbability: 0,
      appliedPacingCap: pacingCap,
      effectiveTotalProbability: 0,
      capCompressionRatio: 1,
      totalWeight: 0,
      entries: []
    };
  }

  const uncappedCombinedProbability =
    1 -
    randomEligible.reduce((acc, enc) => {
      const p = clampNominalProbability(enc.monthlyProbability);
      return acc * (1 - p);
    }, 1);
  const clampedCap = Math.max(0, Math.min(1, pacingCap));
  const effectiveTotalProbability = Math.min(clampedCap, uncappedCombinedProbability);
  const capCompressionRatio =
    uncappedCombinedProbability > 0 ? effectiveTotalProbability / uncappedCombinedProbability : 1;

  const weighted = randomEligible.map((enc) => ({
    enc,
    nominalProbability: clampNominalProbability(enc.monthlyProbability),
    effectiveWeight: computeEffectiveWeight(enc, playerRegionId)
  }));
  const totalWeight = weighted.reduce((acc, entry) => acc + entry.effectiveWeight, 0);

  const entries: EncounterPoolEntry[] = weighted.map((entry) => {
    const conditionalShare = totalWeight > 0 ? entry.effectiveWeight / totalWeight : 0;
    const marginalProbability = effectiveTotalProbability * conditionalShare;
    const saturationDilutionRatio =
      entry.nominalProbability > 0 ? marginalProbability / entry.nominalProbability : 0;
    return {
      encounterId: entry.enc.id,
      nominalProbability: entry.nominalProbability,
      effectiveWeight: entry.effectiveWeight,
      conditionalShare,
      marginalProbability,
      saturationDilutionRatio
    };
  });

  return {
    candidateCount: randomEligible.length,
    uncappedCombinedProbability,
    appliedPacingCap: clampedCap,
    effectiveTotalProbability,
    capCompressionRatio,
    totalWeight,
    entries
  };
}

/**
 * Diagnostic report comparing a baseline encounter pool against an expanded pool to verify
 * whether frequency shifts arise from pacing-cap saturation or explicit pool weight competition.
 */
export function compareEncounterPoolExpansion(
  baselineEncounters: readonly EncounterDefinition[],
  expandedEncounters: readonly EncounterDefinition[],
  playerRegionId: string,
  pacingCap: number = ENCOUNTER_MONTHLY_PACING_CAP
): EncounterPoolExpansionDiagnostics {
  const baseline = computeEncounterPoolProfile(baselineEncounters, playerRegionId, pacingCap);
  const expanded = computeEncounterPoolProfile(expandedEncounters, playerRegionId, pacingCap);
  const expandedById = new Map(expanded.entries.map((entry) => [entry.encounterId, entry]));

  const entries: EncounterExpansionShift[] = baseline.entries.map((baseEntry) => {
    const expEntry = expandedById.get(baseEntry.encounterId);
    const expandedMarginal = expEntry?.marginalProbability ?? 0;
    const absoluteDelta = expandedMarginal - baseEntry.marginalProbability;
    const relativeChangeRatio =
      baseEntry.marginalProbability > 0 ? expandedMarginal / baseEntry.marginalProbability : 0;
    return {
      encounterId: baseEntry.encounterId,
      baselineMarginalProbability: baseEntry.marginalProbability,
      expandedMarginalProbability: expandedMarginal,
      absoluteDelta,
      relativeChangeRatio
    };
  });

  return {
    baselineTotalProbability: baseline.effectiveTotalProbability,
    expandedTotalProbability: expanded.effectiveTotalProbability,
    baselineCapSaturated: baseline.capCompressionRatio < 1 - 1e-9,
    expandedCapSaturated: expanded.capCompressionRatio < 1 - 1e-9,
    baselineCapCompressionRatio: baseline.capCompressionRatio,
    expandedCapCompressionRatio: expanded.capCompressionRatio,
    entries
  };
}

/**
 * Computes order-invariant monthly trigger hazard across eligible encounters and selects
 * proportionally by relative weight to eliminate alphabetical ID preemption bias.
 */
export function selectFairWeightedEncounter(
  eligibleEncounters: readonly EncounterDefinition[],
  playerRegionId: string,
  rngEncounter: RngStreams["encounter"],
  pacingCap: number = ENCOUNTER_MONTHLY_PACING_CAP
): Readonly<{ selected: EncounterDefinition | null; nextRng: RngStreams["encounter"] }> {
  const randomEligible = eligibleEncounters
    .filter((enc) => enc.scheduledOnly !== true)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (randomEligible.length === 0) {
    return { selected: null, nextRng: rngEncounter };
  }
  const profile = computeEncounterPoolProfile(randomEligible, playerRegionId, pacingCap);
  const occurrenceRoll = sampleBernoulli(rngEncounter, profile.effectiveTotalProbability);
  if (!occurrenceRoll.value) {
    return { selected: null, nextRng: occurrenceRoll.next };
  }
  const entryById = new Map(profile.entries.map((e) => [e.encounterId, e.effectiveWeight]));
  const weighted = randomEligible.map((enc) => ({
    item: enc,
    weight: entryById.get(enc.id) ?? computeEffectiveWeight(enc, playerRegionId)
  }));
  const picked = sampleWeighted(occurrenceRoll.next, weighted);
  return { selected: picked.value, nextRng: picked.next };
}

/**
 * Evaluates all choices within an encounter using current resources, skills, and unified
 * occupation eligibility checks (accounting for outcome-projected education and skills).
 */
export function evaluateEncounterChoices(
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
      employmentOutcomes.every((o) => {
        if (o.grantEmployment === undefined) {
          return false;
        }
        const projectedPlayer: Character = {
          ...player,
          ...(o.setEducationStage !== undefined ? { educationStage: o.setEducationStage } : {}),
          ...(o.skillDelta !== undefined
            ? {
                skills: {
                  ...player.skills,
                  [o.skillDelta.skillId]: clampUnit(
                    (player.skills[o.skillDelta.skillId] ?? 0) + o.skillDelta.amount
                  )
                }
              }
            : {})
        };
        return !checkEmploymentEligibility(
          projectedPlayer,
          o.grantEmployment,
          month,
          world,
          organizations
        ).ok;
      })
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

function findLivingRelationshipParticipant(
  relationships: readonly Relationship[],
  characters: Readonly<Record<string, Character>>,
  player: Character,
  requiredKind: RelationshipKind | undefined
): Readonly<{ eligible: boolean; participantId: CharacterId | null }> {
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

type BoundParticipantCheck =
  | Readonly<{ status: "matched"; participantId: CharacterId }>
  | Readonly<{ status: "rebind" }>
  | Readonly<{ status: "defer" }>
  | Readonly<{ status: "cancel"; reason: "participant-deceased" | "relationship-lost" }>;

function checkBoundScheduledParticipant(
  enc: EncounterDefinition,
  sched: ScheduledEncounter,
  player: Character,
  relationships: readonly Relationship[],
  characters: Readonly<Record<string, Character>>
): BoundParticipantCheck {
  if (sched.participantId === undefined) {
    return { status: "rebind" };
  }
  const policy = sched.participantPolicy ?? "strict";
  const target = characters[sched.participantId];
  const targetRel = relationships.find(
    (r) => r.fromId === player.id && r.toId === sched.participantId
  );
  if (
    target !== undefined &&
    !isLocallyObservableTarget(player, target) &&
    targetRel?.knownSurvival !== "deceased" &&
    policy !== "rebind"
  ) {
    return { status: "defer" };
  }
  if (target === undefined || target.survival.kind !== "alive") {
    return policy === "rebind"
      ? { status: "rebind" }
      : { status: "cancel", reason: "participant-deceased" };
  }

  if (enc.requiredMentor === true) {
    const hasMentorRel = relationships.some(
      (r) => r.fromId === player.id && r.toId === target.id && r.kind === "mentor"
    );
    if (!hasMentorRel) {
      return policy === "rebind"
        ? { status: "rebind" }
        : { status: "cancel", reason: "relationship-lost" };
    }
    if (target.resolution !== "active" || target.regionId !== player.regionId) {
      return policy === "rebind" ? { status: "rebind" } : { status: "defer" };
    }
  }

  if (enc.requiredLivingRelationshipKind !== undefined) {
    const rel = relationships.find(
      (r) => r.fromId === player.id && r.toId === target.id
    );
    if (rel === undefined || rel.kind !== enc.requiredLivingRelationshipKind) {
      return policy === "rebind"
        ? { status: "rebind" }
        : { status: "cancel", reason: "relationship-lost" };
    }
    if (target.regionId !== player.regionId) {
      return policy === "rebind" ? { status: "rebind" } : { status: "defer" };
    }
  } else if (target.regionId !== player.regionId) {
    return policy === "rebind" ? { status: "rebind" } : { status: "defer" };
  }

  return { status: "matched", participantId: target.id };
}

/**
 * Evaluates all contextual prerequisites for a general or scheduled encounter.
 */
export function evaluateEncounterEligibility(
  enc: EncounterDefinition,
  player: Character,
  household: Household,
  state: EncounterStateSnapshot,
  world: LoadedWorld,
  organizations: Readonly<Record<string, Organization>>,
  month: MonthIndex,
  ageMonths: number,
  hasMentor: boolean,
  options?: Readonly<{
    ignoreCooldown?: boolean;
    boundParticipantId?: CharacterId;
  }>
): Readonly<{
  eligible: boolean;
  participantIds: readonly CharacterId[];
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
  if (options?.ignoreCooldown !== true && enc.repeat === "repeatable") {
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

  let secondParticipantId: CharacterId | null = null;
  if (options?.boundParticipantId !== undefined) {
    secondParticipantId = options.boundParticipantId;
  } else {
    const relCheck = findLivingRelationshipParticipant(
      state.relationships,
      state.characters,
      player,
      enc.requiredLivingRelationshipKind
    );
    if (!relCheck.eligible) {
      return { eligible: false, participantIds: [], availableChoiceIds: [], unavailableChoices: [] };
    }
    secondParticipantId = relCheck.participantId;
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
      secondParticipantId !== null ? [player.id, secondParticipantId] : [player.id],
    availableChoiceIds,
    unavailableChoices
  };
}

/**
 * Evaluates a single scheduled encounter against expiration, permanent invalidation
 * (death, relationship severance, age ceiling, once-triggered), temporary deferral, or readiness.
 */
export function evaluateScheduledEncounterEntry(
  sched: ScheduledEncounter,
  player: Character,
  household: Household,
  state: EncounterStateSnapshot,
  world: LoadedWorld,
  organizations: Readonly<Record<string, Organization>>,
  nextMonth: MonthIndex,
  ageMonths: number,
  hasActiveLocalMentor: boolean,
  isIncarcerated: boolean
): ScheduledEncounterEvaluation {
  if ((nextMonth as number) > (sched.expiresMonth as number)) {
    return { status: "cancel", reason: "expired" };
  }
  const encDef = world.encountersById.get(sched.encounterId);
  if (encDef === undefined) {
    return { status: "cancel", reason: "missing-definition" };
  }
  if (encDef.repeat === "once-per-character" && state.triggeredEncounterIds.includes(encDef.id)) {
    return { status: "cancel", reason: "once-triggered" };
  }
  if (ageMonths > encDef.maxAgeMonthsInclusive) {
    return { status: "cancel", reason: "age-exceeded" };
  }

  const boundCheck = checkBoundScheduledParticipant(
    encDef,
    sched,
    player,
    state.relationships,
    state.characters
  );
  if (boundCheck.status === "cancel") {
    return { status: "cancel", reason: boundCheck.reason };
  }

  if (isIncarcerated || (nextMonth as number) < (sched.triggerMonth as number)) {
    return { status: "defer" };
  }
  if (boundCheck.status === "defer") {
    return { status: "defer" };
  }

  const elig = evaluateEncounterEligibility(
    encDef,
    player,
    household,
    state,
    world,
    organizations,
    nextMonth,
    ageMonths,
    boundCheck.status === "matched" && encDef.requiredMentor === true ? true : hasActiveLocalMentor,
    boundCheck.status === "matched"
      ? { ignoreCooldown: false, boundParticipantId: boundCheck.participantId }
      : { ignoreCooldown: false }
  );
  if (!elig.eligible) {
    return { status: "defer" };
  }
  return {
    status: "eligible",
    candidate: {
      encounter: encDef,
      participantIds: elig.participantIds,
      availableChoiceIds: elig.availableChoiceIds,
      unavailableChoices: elig.unavailableChoices,
      ...(sched.sourceEncounterId !== undefined ? { sourceEncounterId: sched.sourceEncounterId } : {}),
      ...(sched.sourceChoiceId !== undefined ? { sourceChoiceId: sched.sourceChoiceId } : {})
    }
  };
}

/**
 * Resolves due scheduled encounters (cancelling unrecoverable entries, deferring temporarily blocked
 * ones, and resolving same-month ties without alphabetical preemption bias) or rolls the random pool.
 */
export function selectMonthlyEncounter(params: Readonly<{
  scheduledEncounters: readonly ScheduledEncounter[];
  player: Character;
  household: Household;
  state: EncounterStateSnapshot;
  world: LoadedWorld;
  organizations: Readonly<Record<string, Organization>>;
  nextMonth: MonthIndex;
  ageMonths: number;
  hasActiveLocalMentor: boolean;
  isIncarcerated: boolean;
  rngEncounter: RngStreams["encounter"];
}>): Readonly<{
  candidate: ResolvedEncounterCandidate | null;
  nextScheduledEncounters: readonly ScheduledEncounter[];
  cancelledEntries: readonly Readonly<{ scheduled: ScheduledEncounter; reason: ScheduledCancelReason }>[];
  nextRngEncounter: RngStreams["encounter"];
}> {
  const retainedEntries: ScheduledEncounter[] = [];
  const cancelledEntries: Array<Readonly<{ scheduled: ScheduledEncounter; reason: ScheduledCancelReason }>> = [];
  const eligibleDue: Array<
    Readonly<{ retainedIdx: number; sched: ScheduledEncounter; candidate: ResolvedEncounterCandidate }>
  > = [];

  for (const sched of params.scheduledEncounters) {
    const evalRes = evaluateScheduledEncounterEntry(
      sched,
      params.player,
      params.household,
      params.state,
      params.world,
      params.organizations,
      params.nextMonth,
      params.ageMonths,
      params.hasActiveLocalMentor,
      params.isIncarcerated
    );
    if (evalRes.status === "cancel") {
      cancelledEntries.push({ scheduled: sched, reason: evalRes.reason });
      continue;
    }
    const retainedIdx = retainedEntries.length;
    retainedEntries.push(sched);
    if (evalRes.status === "eligible") {
      eligibleDue.push({ retainedIdx, sched, candidate: evalRes.candidate });
    }
  }

  if (params.isIncarcerated) {
    return {
      candidate: null,
      nextScheduledEncounters: retainedEntries,
      cancelledEntries,
      nextRngEncounter: params.rngEncounter
    };
  }

  if (eligibleDue.length === 1) {
    const picked = eligibleDue[0];
    if (picked !== undefined) {
      return {
        candidate: picked.candidate,
        nextScheduledEncounters: retainedEntries.filter((_, idx) => idx !== picked.retainedIdx),
        cancelledEntries,
        nextRngEncounter: params.rngEncounter
      };
    }
  }

  if (eligibleDue.length >= 2) {
    const canonicalSorted = [...eligibleDue].sort(
      (a, b) =>
        (a.sched.triggerMonth as number) - (b.sched.triggerMonth as number) ||
        a.sched.encounterId.localeCompare(b.sched.encounterId) ||
        (a.sched.participantId ?? "").localeCompare(b.sched.participantId ?? "") ||
        (a.sched.expiresMonth as number) - (b.sched.expiresMonth as number)
    );
    const weighted = canonicalSorted.map((entry) => ({
      item: entry,
      weight: computeEffectiveWeight(entry.candidate.encounter, params.player.regionId)
    }));
    const picked = sampleWeighted(params.rngEncounter, weighted);
    return {
      candidate: picked.value.candidate,
      nextScheduledEncounters: retainedEntries.filter((_, idx) => idx !== picked.value.retainedIdx),
      cancelledEntries,
      nextRngEncounter: picked.next
    };
  }

  const eligibleList: EncounterDefinition[] = [];
  const eligibilityById = new Map<
    string,
    Readonly<{
      participantIds: readonly CharacterId[];
      availableChoiceIds: readonly ChoiceId[];
      unavailableChoices: readonly UnavailableChoice[];
    }>
  >();
  for (const enc of params.world.pack.encounters) {
    if (enc.scheduledOnly === true) {
      continue;
    }
    const res = evaluateEncounterEligibility(
      enc,
      params.player,
      params.household,
      params.state,
      params.world,
      params.organizations,
      params.nextMonth,
      params.ageMonths,
      params.hasActiveLocalMentor
    );
    if (res.eligible) {
      eligibleList.push(enc);
      eligibilityById.set(enc.id, res);
    }
  }

  const fairPick = selectFairWeightedEncounter(
    eligibleList,
    params.player.regionId,
    params.rngEncounter
  );
  if (fairPick.selected === null) {
    return {
      candidate: null,
      nextScheduledEncounters: retainedEntries,
      cancelledEntries,
      nextRngEncounter: fairPick.nextRng
    };
  }
  const pickedElig = eligibilityById.get(fairPick.selected.id);
  if (pickedElig === undefined) {
    return {
      candidate: null,
      nextScheduledEncounters: retainedEntries,
      cancelledEntries,
      nextRngEncounter: fairPick.nextRng
    };
  }

  return {
    candidate: {
      encounter: fairPick.selected,
      participantIds: pickedElig.participantIds,
      availableChoiceIds: pickedElig.availableChoiceIds,
      unavailableChoices: pickedElig.unavailableChoices
    },
    nextScheduledEncounters: retainedEntries,
    cancelledEntries,
    nextRngEncounter: fairPick.nextRng
  };
}

/**
 * Builds an active awaiting-choice encounter payload from a selected candidate.
 */
export function buildActiveEncounter(
  candidate: ResolvedEncounterCandidate,
  nextEncounterSeq: number,
  month: MonthIndex
): ActiveEncounter {
  return {
    instanceId: asEncounterInstanceId(`enc-${String(nextEncounterSeq)}`),
    encounterId: asEncounterId(candidate.encounter.id),
    presentedMonth: month,
    narrativeKey: candidate.encounter.narrativeKey,
    participantIds: candidate.participantIds,
    availableChoiceIds: candidate.availableChoiceIds,
    unavailableChoices: candidate.unavailableChoices,
    ...(candidate.sourceEncounterId !== undefined
      ? { sourceEncounterId: candidate.sourceEncounterId }
      : {}),
    ...(candidate.sourceChoiceId !== undefined ? { sourceChoiceId: candidate.sourceChoiceId } : {})
  };
}

/**
 * Applies the selected outcome of an active encounter to characters, households, organizations,
 * relationships, and scheduled follow-ups while keeping RNG stream progression deterministic.
 */
export function applyEncounterOutcomeTransition(params: Readonly<{
  active: ActiveEncounter;
  choiceId: ChoiceId;
  outcome: EncounterDefinition["choices"][number]["outcomes"][number];
  player: Character;
  household: Household;
  currentMonth: MonthIndex;
  lifeLogLength: number;
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  organizations: Readonly<Record<string, Organization>>;
  relationships: readonly Relationship[];
  scheduledEncounters: readonly ScheduledEncounter[];
  world: LoadedWorld;
  popRng: RngStreams["population"];
}>): Readonly<{
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  organizations: Readonly<Record<string, Organization>>;
  relationships: readonly Relationship[];
  scheduledEncounters: readonly ScheduledEncounter[];
  events: readonly DomainEvent[];
  outcomeKey: string;
  nextPopRng: RngStreams["population"];
}> {
  const { active, choiceId, outcome, player, household, currentMonth, world } = params;
  const extraEvents: DomainEvent[] = [];
  let nextCharacters: Record<string, Character> = { ...params.characters };
  let nextHouseholds: Record<string, Household> = { ...params.households };
  let nextOrganizations = params.organizations;
  let nextRelationships = [...params.relationships];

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
          month: currentMonth,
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
          month: currentMonth,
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
      {
        ...player,
        skills: nextSkills,
        educationStage: nextEducationStage,
        employment: nextEmployment
      },
      outcome.grantEmployment,
      currentMonth,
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
        month: currentMonth,
        programId: prog.id
      });
    }
  }

  let nextBusiness: SmallBusiness | null = player.business;
  if (outcome.startBusiness !== undefined && (player.business === null || !player.business.active)) {
    nextBusiness = {
      id: `biz-${String(currentMonth)}`,
      nameKey: outcome.startBusiness.nameKey,
      cashCents: asCents(outcome.startBusiness.initialCashCents),
      monthlyBaseRevenueCents: asCents(outcome.startBusiness.monthlyBaseRevenueCents),
      monthlyOperatingCostCents: asCents(outcome.startBusiness.monthlyOperatingCostCents),
      active: true
    };
    extraEvents.push({
      kind: "business-started",
      month: currentMonth,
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
        currentMonth,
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
          month: currentMonth,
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
          month: currentMonth,
          benefits: nextBenefits
        });
      }
    }
    extraEvents.push({
      kind: "legal-outcome",
      month: currentMonth,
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
      month: currentMonth,
      hhIdPrefix: `hh-care-${String(currentMonth)}-${String(params.lifeLogLength)}`,
      caregiverIdPrefix: `char-caregiver-${String(currentMonth)}-${String(params.lifeLogLength)}`
    });
    nextCharacters = { ...careRes.characters };
    nextHouseholds = { ...careRes.households };
    nextRelationships = [...careRes.relationships];
    nextCarePlacement = careRes.carePlacement;
    nextHouseholdId = careRes.careHouseholdId;
    nextGuardianIds = [careRes.careGuardianId];
    extraEvents.push(careRes.event);
  }

  let nextPopRng = params.popRng;
  let followupParticipantId: CharacterId | undefined = active.participantIds[1];

  if (outcome.introduceMentor !== undefined) {
    const mentorId = asCharacterId(outcome.introduceMentor.mentorId);
    followupParticipantId ??= mentorId;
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
        lastUpdatedMonth: currentMonth,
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
          month: currentMonth
        })
      ];
    }
    extraEvents.push({
      kind: "mentor-met",
      month: currentMonth,
      mentorId,
      mentorName: outcome.introduceMentor.name,
      skillFocus: outcome.introduceMentor.skillFocus
    });
  }

  let nextHealth = player.health;
  if (outcome.healthEffect !== undefined) {
    if (outcome.healthEffect.condition === "healthy") {
      nextHealth = { ...DEFAULT_HEALTH_STATE };
    } else if (
      outcome.healthEffect.recoveryMonthsDelta !== undefined &&
      nextHealth.condition !== "healthy"
    ) {
      const rem = Math.max(
        0,
        nextHealth.recoveryMonthsRemaining + outcome.healthEffect.recoveryMonthsDelta
      );
      nextHealth =
        rem === 0
          ? { ...DEFAULT_HEALTH_STATE }
          : { ...nextHealth, recoveryMonthsRemaining: rem };
    }
    if (nextHealth.condition !== player.health.condition) {
      extraEvents.push({
        kind: "health-changed",
        month: currentMonth,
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
        `char-${relEff.createKind}-${String(currentMonth)}`,
        nextCharacters,
        asCharacterId
      );
      followupParticipantId ??= npcId;
      const hhRes = ensureNpcIndependentHousehold(
        nextHouseholds,
        npcId,
        updatedPlayer.regionId,
        asCents(adultBaseCost)
      );
      nextHouseholds = { ...hhRes.households };
      const playerAgeYears = deriveAgeYears(updatedPlayer.birthMonth, currentMonth);
      const peerBirthYear =
        world.pack.baseBirthYear + Math.max(0, playerAgeYears - Math.max(18, playerAgeYears));
      const peerNpc = createNpcCharacter({
        id: npcId,
        name: `${given} ${family}`,
        birthMonth: toMonthIndex(peerBirthYear, world.pack.baseBirthMonth),
        origin: "procedural",
        resolution: "active",
        lastUpdatedMonth: currentMonth,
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
            month: currentMonth
          }),
          {
            fromId: npcId,
            toId: updatedPlayer.id,
            kind: relEff.createKind,
            closenessDelta: relEff.closenessDelta,
            trustDelta: relEff.trustDelta,
            month: currentMonth
          }
        )
      ];
      extraEvents.push({
        kind: "relationship-updated",
        month: currentMonth,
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
              month: currentMonth
            }),
            {
              fromId: targetId,
              toId: updatedPlayer.id,
              kind: reverseKind,
              closenessDelta: relEff.closenessDelta,
              trustDelta: relEff.trustDelta,
              month: currentMonth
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
            month: currentMonth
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
            month: currentMonth
          });
          nextCharacters = { ...childRes.characters };
          nextHouseholds = { ...childRes.households };
          nextRelationships = [...childRes.relationships];
          extraEvents.push({
            kind: "relationship-updated",
            month: currentMonth,
            targetId: childRes.child.id,
            targetName: childRes.child.name,
            relationshipKind: "child"
          });
        }

        extraEvents.push({
          kind: "relationship-updated",
          month: currentMonth,
          targetId,
          targetName: updatedTarget.name,
          relationshipKind: effectiveKind
        });
      }
    }
  }

  const resolvedEvent: DomainEvent = {
    kind: "choice-resolved",
    month: currentMonth,
    encounterId: active.encounterId,
    instanceId: active.instanceId,
    choiceId,
    outcomeKey: outcome.outcomeKey,
    cashDeltaCents: asCents(realizedCashDeltaCents)
  };

  const nextScheduled: readonly ScheduledEncounter[] =
    outcome.scheduleFollowup !== undefined
      ? [
          ...params.scheduledEncounters,
          {
            encounterId: asEncounterId(outcome.scheduleFollowup.encounterId),
            triggerMonth: addMonths(currentMonth, outcome.scheduleFollowup.delayMonths),
            expiresMonth: addMonths(
              currentMonth,
              outcome.scheduleFollowup.delayMonths +
                (outcome.scheduleFollowup.expiresAfterMonths ?? 18)
            ),
            ...(followupParticipantId !== undefined
              ? { participantId: followupParticipantId }
              : {}),
            sourceEncounterId: active.encounterId,
            sourceChoiceId: choiceId,
            ...(outcome.scheduleFollowup.participantPolicy !== undefined
              ? { participantPolicy: outcome.scheduleFollowup.participantPolicy }
              : {})
          }
        ]
      : params.scheduledEncounters;

  return {
    characters: nextCharacters,
    households: nextHouseholds,
    organizations: nextOrganizations,
    relationships: nextRelationships,
    scheduledEncounters: nextScheduled,
    events: [resolvedEvent, ...extraEvents],
    outcomeKey: outcome.outcomeKey,
    nextPopRng
  };
}
