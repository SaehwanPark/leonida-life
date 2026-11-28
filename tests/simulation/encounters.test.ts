import { describe, expect, it } from "vitest";
import { loadDefaultWorld, type LoadedWorld } from "../../src/content/worldLoader.js";
import type { EncounterDefinition } from "../../src/content/worldSchema.js";
import {
  addMonths,
  asCents,
  asCharacterId,
  asChoiceId,
  asEncounterId,
  asEncounterInstanceId,
  asRegionId
} from "../../src/domain/types.js";
import { exportSaveJson, importSaveJson } from "../../src/persistence/saveEnvelope.js";
import {
  ENCOUNTER_MONTHLY_PACING_CAP,
  compareEncounterPoolExpansion,
  computeEncounterPoolProfile,
  selectFairWeightedEncounter
} from "../../src/simulation/encounters.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import { createRngStreams, serializeRngStreams } from "../../src/simulation/prng.js";
import {
  createNpcCharacter,
  ensureNpcIndependentHousehold,
  releaseCharacterOrganizationMembership,
  upsertRelationship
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

function makeCleanAdult(seed: string, targetMonths = 228): GameState {
  const state = advanceToAgeMonths(initialize(seed, world), targetMonths);
  return state.phase.kind === "awaiting-choice"
    ? { ...state, phase: { kind: "advancing" } }
    : state;
}

function makeSyntheticWorld(extraEncounters: readonly EncounterDefinition[]): LoadedWorld {
  const suppressedDefaults = world.pack.encounters.map((enc) => ({
    ...enc,
    scheduledOnly: true
  }));
  const encounters = [...suppressedDefaults, ...extraEncounters];
  const encountersById = new Map(encounters.map((enc) => [enc.id, enc]));
  return {
    ...world,
    pack: {
      ...world.pack,
      sharedShocks: [],
      encounters
    },
    encountersById
  };
}

function makeSimpleEncounter(
  id: string,
  overrides?: Partial<EncounterDefinition>
): EncounterDefinition {
  const base = world.pack.encounters[0];
  if (base === undefined) {
    throw new Error("Default world missing encounters");
  }
  return {
    ...base,
    id,
    scope: "personal",
    regionIds: undefined,
    minAgeMonths: 0,
    maxAgeMonthsInclusive: 960,
    monthlyProbability: 0.2,
    weight: 1.0,
    scheduledOnly: undefined,
    cooldownMonths: undefined,
    repeat: "repeatable",
    requiredSkill: undefined,
    requiredMentor: undefined,
    requiredLivingRelationshipKind: undefined,
    requiresUnemployed: undefined,
    requiresEmployment: undefined,
    requiresEducationStages: undefined,
    requiresLegalRecord: undefined,
    requiresHealthStrained: undefined,
    choices: [
      {
        id: "ack",
        labelKey: "encounter.pg.adult.clinic-followup.choice.skip-checkup",
        outcomes: [
          {
            id: "ok",
            weight: 1.0,
            outcomeKey: "encounter.pg.adult.clinic-followup.outcome.saved-fee",
            cashDeltaCents: 0
          }
        ]
      }
    ],
    ...overrides
  };
}

describe("Audit E5: encounter probability/weight diagnostics, scheduled participant semantics, and fair scheduling", () => {
  it("separates nominal probability, weights, pacing cap, and marginal dilution order-independently", () => {
    const e1 = makeSimpleEncounter("aaa.first", { monthlyProbability: 0.2, weight: 1.0 });
    const e2 = makeSimpleEncounter("mmm.second", { monthlyProbability: 0.2, weight: 1.0 });
    const e3 = makeSimpleEncounter("zzz.third", { monthlyProbability: 0.2, weight: 1.0 });
    const regionalHeavy = makeSimpleEncounter("bbb.weighted", {
      monthlyProbability: 0.5,
      weight: 3.0
    });
    const light = makeSimpleEncounter("yyy.light", {
      monthlyProbability: 0.5,
      weight: 1.0
    });

    // Order-invariant pool profile under permutation
    const forward = computeEncounterPoolProfile([e1, e2, e3], "port-gellhorn");
    const reversed = computeEncounterPoolProfile([e3, e1, e2], "port-gellhorn");
    expect(forward).toEqual(reversed);
    expect(forward.uncappedCombinedProbability).toBeCloseTo(1 - 0.8 * 0.8 * 0.8, 6);
    expect(forward.effectiveTotalProbability).toBe(ENCOUNTER_MONTHLY_PACING_CAP);
    expect(forward.capCompressionRatio).toBeCloseTo(
      ENCOUNTER_MONTHLY_PACING_CAP / (1 - 0.8 ** 3),
      6
    );
    for (const entry of forward.entries) {
      expect(entry.conditionalShare).toBeCloseTo(1 / 3, 6);
      expect(entry.marginalProbability).toBeCloseTo(ENCOUNTER_MONTHLY_PACING_CAP / 3, 6);
      expect(entry.saturationDilutionRatio).toBeCloseTo(
        (ENCOUNTER_MONTHLY_PACING_CAP / 3) / 0.2,
        6
      );
    }

    // Empirical Monte Carlo checks confirm saturated pacing cap and weight share
    const counts = new Map<string, number>();
    const weightedCounts = new Map<string, number>();
    const trials = 3000;
    for (let i = 0; i < trials; i += 1) {
      const rng1 = createRngStreams(`e5-pool-${String(i)}`);
      const pickFwd = selectFairWeightedEncounter([e1, e2, e3], "port-gellhorn", rng1.encounter);
      const pickRev = selectFairWeightedEncounter([e3, e2, e1], "port-gellhorn", rng1.encounter);
      expect(pickFwd.selected?.id).toBe(pickRev.selected?.id);
      expect(serializeRngStreams({ ...rng1, encounter: pickFwd.nextRng })).toEqual(
        serializeRngStreams({ ...rng1, encounter: pickRev.nextRng })
      );
      if (pickFwd.selected !== null) {
        counts.set(pickFwd.selected.id, (counts.get(pickFwd.selected.id) ?? 0) + 1);
      }

      const rng2 = createRngStreams(`e5-weight-${String(i)}`);
      const pickW = selectFairWeightedEncounter(
        [regionalHeavy, light],
        "port-gellhorn",
        rng2.encounter
      );
      if (pickW.selected !== null) {
        weightedCounts.set(pickW.selected.id, (weightedCounts.get(pickW.selected.id) ?? 0) + 1);
      }
    }

    const totalPicked =
      (counts.get(e1.id) ?? 0) + (counts.get(e2.id) ?? 0) + (counts.get(e3.id) ?? 0);
    expect(totalPicked / trials).toBeCloseTo(ENCOUNTER_MONTHLY_PACING_CAP, 1);
    expect((counts.get(e1.id) ?? 0) / trials).toBeGreaterThan(0.105);
    expect((counts.get(e1.id) ?? 0) / trials).toBeLessThan(0.15);

    const wHeavy = weightedCounts.get(regionalHeavy.id) ?? 0;
    const wLight = weightedCounts.get(light.id) ?? 0;
    expect(wHeavy / (wHeavy + wLight)).toBeGreaterThan(0.71);
    expect(wHeavy / (wHeavy + wLight)).toBeLessThan(0.79);

    // Content expansion diagnostics accurately detect pacing-cap saturation dilution
    const uncappedBase = [makeSimpleEncounter("base.one", { monthlyProbability: 0.15, weight: 1.0 })];
    const expanded = [
      ...uncappedBase,
      makeSimpleEncounter("added.two", { monthlyProbability: 0.2, weight: 1.0 }),
      makeSimpleEncounter("added.three", { monthlyProbability: 0.25, weight: 1.0 })
    ];
    const diag = compareEncounterPoolExpansion(uncappedBase, expanded, "port-gellhorn");
    expect(diag.baselineCapSaturated).toBe(false);
    expect(diag.expandedCapSaturated).toBe(true);
    expect(diag.entries[0]?.relativeChangeRatio).toBeLessThan(1);
    expect(diag.entries[0]?.absoluteDelta).toBeLessThan(0);
  });

  it("excludes scheduledOnly encounters from random pool rolls while running them when scheduled", () => {
    const adult = makeCleanAdult("e5-sched-only", 228);
    const schedOnlyEnc = makeSimpleEncounter("test.e5.scheduled-only", {
      monthlyProbability: 0.95,
      weight: 50,
      scheduledOnly: true
    });
    const customWorld = makeSyntheticWorld([schedOnlyEnc]);

    // Never fires randomly across months even with 0.95 probability
    let s = adult;
    for (let m = 0; m < 10; m += 1) {
      const adv = step(s, { kind: "advance", maxMonths: 1 }, customWorld);
      expect(adv.kind).toBe("accepted");
      if (adv.kind !== "accepted") {
        return;
      }
      s = adv.transition.state;
      expect(s.phase.kind).toBe("advancing");
    }

    // Fires deterministically once scheduled
    const triggerMonth = addMonths(s.currentMonth, 1);
    const scheduledState: GameState = {
      ...s,
      scheduledEncounters: [
        {
          encounterId: asEncounterId(schedOnlyEnc.id),
          triggerMonth,
          expiresMonth: addMonths(triggerMonth, 3)
        }
      ]
    };
    const triggered = step(scheduledState, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(triggered.kind).toBe("accepted");
    if (triggered.kind === "accepted") {
      expect(triggered.transition.state.phase.kind).toBe("awaiting-choice");
      if (triggered.transition.state.phase.kind === "awaiting-choice") {
        expect(triggered.transition.state.phase.encounter.encounterId).toBe(
          asEncounterId(schedOnlyEnc.id)
        );
      }
    }
  });

  it("binds scheduled participantId across multiple same-kind NPCs and enforces cancel/defer/rebind policies", () => {
    const adult = makeCleanAdult("e5-multi-npc-followup", 228);
    const p = adult.characters[adult.playerId];
    if (p === undefined) {
      return;
    }
    const localCost = world.regionsById.get(p.regionId)?.adultMonthlyEssentialCostCents ?? 150000;
    const otherRegion = world.pack.regions.find((r) => r.id !== p.regionId)?.id ?? "ambrosia";

    // Two friends: alphabetically earlier npc-a vs targeted npc-b
    const npcA = asCharacterId("char-e5-friend-a");
    const npcB = asCharacterId("char-e5-friend-b");
    const hhA = ensureNpcIndependentHousehold(adult.households, npcA, p.regionId, asCents(localCost));
    const hhB = ensureNpcIndependentHousehold(hhA.households, npcB, p.regionId, asCents(localCost));
    const charA = createNpcCharacter({
      id: npcA,
      name: "친구 에이",
      birthMonth: p.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: adult.currentMonth,
      regionId: p.regionId,
      householdId: hhA.householdId,
      attributes: p.attributes
    });
    const charB = createNpcCharacter({
      id: npcB,
      name: "친구 비",
      birthMonth: p.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: adult.currentMonth,
      regionId: p.regionId,
      householdId: hhB.householdId,
      attributes: p.attributes
    });

    let rels = upsertRelationship(adult.relationships, {
      fromId: p.id,
      toId: npcA,
      kind: "friend",
      closenessDelta: 0.4,
      trustDelta: 0.4,
      month: adult.currentMonth
    });
    rels = upsertRelationship(rels, {
      fromId: p.id,
      toId: npcB,
      kind: "friend",
      closenessDelta: 0.5,
      trustDelta: 0.5,
      month: adult.currentMonth
    });

    const followupStrict = makeSimpleEncounter("test.e5.friend-followup-strict", {
      requiredLivingRelationshipKind: "friend",
      scheduledOnly: true
    });
    const sourceEnc = makeSimpleEncounter("test.e5.friend-intro", {
      scheduledOnly: true,
      choices: [
        {
          id: "plan-meetup",
          labelKey: "encounter.pg.adult.clinic-followup.choice.skip-checkup",
          outcomes: [
            {
              id: "booked",
              weight: 1.0,
              outcomeKey: "encounter.pg.adult.clinic-followup.outcome.saved-fee",
              cashDeltaCents: 0,
              scheduleFollowup: {
                encounterId: followupStrict.id,
                delayMonths: 2,
                expiresAfterMonths: 6
              }
            }
          ]
        }
      ]
    });
    const customWorld = makeSyntheticWorld([sourceEnc, followupStrict]);

    // Active source encounter with participantIds: [p.id, npcB]
    const activeSourceState: GameState = {
      ...adult,
      characters: { ...adult.characters, [npcA]: charA, [npcB]: charB },
      households: hhB.households,
      relationships: rels,
      phase: {
        kind: "awaiting-choice",
        encounter: {
          instanceId: asEncounterInstanceId("enc-src-1"),
          encounterId: asEncounterId(sourceEnc.id),
          presentedMonth: adult.currentMonth,
          narrativeKey: sourceEnc.narrativeKey,
          participantIds: [p.id, npcB],
          availableChoiceIds: [asChoiceId("plan-meetup")],
          unavailableChoices: []
        }
      }
    };

    const chosen = step(
      activeSourceState,
      {
        kind: "choose",
        encounterId: asEncounterId(sourceEnc.id),
        choiceId: asChoiceId("plan-meetup")
      },
      customWorld
    );
    expect(chosen.kind).toBe("accepted");
    if (chosen.kind !== "accepted") {
      return;
    }
    const scheduled = chosen.transition.state.scheduledEncounters[0];
    expect(scheduled?.participantId).toBe(npcB);
    expect(scheduled?.sourceEncounterId).toBe(asEncounterId(sourceEnc.id));
    expect(scheduled?.sourceChoiceId).toBe(asChoiceId("plan-meetup"));

    // Save/restore retains bound participant and source context cleanly
    const savedJson = exportSaveJson(
      chosen.transition.state,
      "e5-bound-slot",
      "2026-11-28T00:00:00.000Z"
    );
    const restored = importSaveJson(savedJson, customWorld);
    expect(restored.kind).toBe("ok");
    if (restored.kind !== "ok") {
      return;
    }
    expect(restored.state.scheduledEncounters).toEqual(chosen.transition.state.scheduledEncounters);

    // 1. Both A and B alive locally -> must trigger with specifically npcB (NOT alphabetical npcA)
    const m1 = step(restored.state, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(m1.kind).toBe("accepted");
    if (m1.kind !== "accepted") {
      return;
    }
    const m2 = step(m1.transition.state, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(m2.kind).toBe("accepted");
    if (m2.kind === "accepted") {
      expect(m2.transition.state.phase.kind).toBe("awaiting-choice");
      if (m2.transition.state.phase.kind === "awaiting-choice") {
        expect(m2.transition.state.phase.encounter.participantIds).toEqual([p.id, npcB]);
        expect(m2.transition.state.phase.encounter.sourceEncounterId).toBe(asEncounterId(sourceEnc.id));
        expect(m2.transition.state.phase.encounter.sourceChoiceId).toBe(asChoiceId("plan-meetup"));
      }
    }

    // 2. Bound participant npcB moves away temporarily -> defers until return, then triggers with npcB
    const bHh = restored.state.households[charB.householdId];
    const movedAway: GameState = {
      ...restored.state,
      households:
        bHh !== undefined
          ? { ...restored.state.households, [charB.householdId]: { ...bHh, regionId: asRegionId(otherRegion) } }
          : restored.state.households,
      characters: {
        ...restored.state.characters,
        [npcB]: { ...charB, regionId: asRegionId(otherRegion) }
      }
    };
    const awayM1 = step(movedAway, { kind: "advance", maxMonths: 1 }, customWorld);
    if (awayM1.kind !== "accepted") {
      return;
    }
    const awayM2 = step(awayM1.transition.state, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(awayM2.kind).toBe("accepted");
    if (awayM2.kind !== "accepted") {
      return;
    }
    expect(awayM2.transition.state.phase.kind).toBe("advancing");
    expect(awayM2.transition.state.scheduledEncounters).toHaveLength(1);

    const awayCharB = awayM2.transition.state.characters[npcB];
    const returnedLocal: GameState = {
      ...awayM2.transition.state,
      households:
        bHh !== undefined
          ? { ...awayM2.transition.state.households, [charB.householdId]: { ...bHh, regionId: p.regionId } }
          : awayM2.transition.state.households,
      characters:
        awayCharB !== undefined
          ? {
              ...awayM2.transition.state.characters,
              [npcB]: { ...awayCharB, regionId: p.regionId }
            }
          : awayM2.transition.state.characters
    };
    const backM3 = step(returnedLocal, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(backM3.kind).toBe("accepted");
    if (backM3.kind === "accepted") {
      expect(backM3.transition.state.phase.kind).toBe("awaiting-choice");
      if (backM3.transition.state.phase.kind === "awaiting-choice") {
        expect(backM3.transition.state.phase.encounter.participantIds).toEqual([p.id, npcB]);
      }
    }

    // 3. Bound participant npcB dies -> strict policy cancels immediately even though npcA is alive
    const withDeadB: GameState = {
      ...m1.transition.state,
      organizations: releaseCharacterOrganizationMembership(charB, m1.transition.state.organizations),
      characters: {
        ...m1.transition.state.characters,
        [npcB]: {
          ...charB,
          resolution: "archived",
          survival: {
            kind: "deceased",
            deathMonth: m1.transition.state.currentMonth,
            causeKey: "death.cause.aging"
          }
        }
      }
    };
    const afterDeath = step(withDeadB, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(afterDeath.kind).toBe("accepted");
    if (afterDeath.kind === "accepted") {
      expect(afterDeath.transition.state.phase.kind).toBe("advancing");
      expect(afterDeath.transition.state.scheduledEncounters).toHaveLength(0);
    }

    // 4. Relationship changed away from friend -> strict cancels; rebind falls back to npcA
    const relChangedStrict: GameState = {
      ...m1.transition.state,
      relationships: m1.transition.state.relationships.map((r) =>
        r.fromId === p.id && r.toId === npcB ? { ...r, kind: "acquaintance" } : r
      )
    };
    const strictRelRes = step(relChangedStrict, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(strictRelRes.kind).toBe("accepted");
    if (strictRelRes.kind === "accepted") {
      expect(strictRelRes.transition.state.phase.kind).toBe("advancing");
      expect(strictRelRes.transition.state.scheduledEncounters).toHaveLength(0);
    }

    const rebindState: GameState = {
      ...relChangedStrict,
      scheduledEncounters: relChangedStrict.scheduledEncounters.map((s) => ({
        ...s,
        participantPolicy: "rebind" as const
      }))
    };
    const rebindRes = step(rebindState, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(rebindRes.kind).toBe("accepted");
    if (rebindRes.kind === "accepted") {
      expect(rebindRes.transition.state.phase.kind).toBe("awaiting-choice");
      if (rebindRes.transition.state.phase.kind === "awaiting-choice") {
        expect(rebindRes.transition.state.phase.encounter.participantIds).toEqual([p.id, npcA]);
      }
    }
  });

  it("handles same-month multi-scheduled ties without alphabetical preemption, respects cooldown/once/incarceration, and propagates created peer participants", () => {
    const adult = makeCleanAdult("e5-ties-cooldown-jail", 228);
    const p = adult.characters[adult.playerId];
    if (p === undefined) {
      return;
    }
    const schedA = makeSimpleEncounter("aaa.sched", { weight: 1.0, scheduledOnly: true });
    const schedZ = makeSimpleEncounter("zzz.sched", { weight: 1.0, scheduledOnly: true });
    const coolEnc = makeSimpleEncounter("cool.sched", {
      cooldownMonths: 5,
      repeat: "repeatable",
      scheduledOnly: true
    });
    const onceEnc = makeSimpleEncounter("once.sched", {
      repeat: "once-per-character",
      scheduledOnly: true
    });
    const createNpcSource = makeSimpleEncounter("create.npc.source", {
      scheduledOnly: true,
      choices: [
        {
          id: "meet-peer",
          labelKey: "encounter.pg.adult.clinic-followup.choice.skip-checkup",
          outcomes: [
            {
              id: "met",
              weight: 1.0,
              outcomeKey: "encounter.pg.adult.clinic-followup.outcome.saved-fee",
              cashDeltaCents: 0,
              relationshipEffect: {
                createKind: "friend",
                closenessDelta: 0.4,
                trustDelta: 0.4
              },
              scheduleFollowup: {
                encounterId: "peer.followup",
                delayMonths: 1,
                expiresAfterMonths: 4
              }
            }
          ]
        }
      ]
    });
    const peerFollowup = makeSimpleEncounter("peer.followup", {
      requiredLivingRelationshipKind: "friend",
      scheduledOnly: true
    });
    const customWorld = makeSyntheticWorld([
      schedA,
      schedZ,
      coolEnc,
      onceEnc,
      createNpcSource,
      peerFollowup
    ]);

    // 1. Same-month due ties resolve fairly (no alphabetical preemption) & order-invariantly, keeping runner-up queued
    const triggerMonth = addMonths(adult.currentMonth, 1);
    let aFirstWins = 0;
    let zFirstWins = 0;
    for (let i = 0; i < 80; i += 1) {
      const sBase: GameState = {
        ...adult,
        rng: createRngStreams(`e5-sched-tie-${String(i)}`),
        scheduledEncounters: [
          {
            encounterId: asEncounterId(schedA.id),
            triggerMonth,
            expiresMonth: addMonths(triggerMonth, 3)
          },
          {
            encounterId: asEncounterId(schedZ.id),
            triggerMonth,
            expiresMonth: addMonths(triggerMonth, 3)
          }
        ]
      };
      const reversed: GameState = {
        ...sBase,
        scheduledEncounters: [...sBase.scheduledEncounters].reverse()
      };
      const r1 = step(sBase, { kind: "advance", maxMonths: 1 }, customWorld);
      const r2 = step(reversed, { kind: "advance", maxMonths: 1 }, customWorld);
      expect(r1.kind).toBe("accepted");
      expect(r2.kind).toBe("accepted");
      if (
        r1.kind === "accepted" &&
        r2.kind === "accepted" &&
        r1.transition.state.phase.kind === "awaiting-choice" &&
        r2.transition.state.phase.kind === "awaiting-choice"
      ) {
        expect(r1.transition.state.phase.encounter.encounterId).toBe(
          r2.transition.state.phase.encounter.encounterId
        );
        if (r1.transition.state.phase.encounter.encounterId === schedA.id) {
          aFirstWins += 1;
          expect(r1.transition.state.scheduledEncounters[0]?.encounterId).toBe(schedZ.id);
        } else {
          zFirstWins += 1;
          expect(r1.transition.state.scheduledEncounters[0]?.encounterId).toBe(schedA.id);
        }
      }
    }
    expect(aFirstWins).toBeGreaterThan(20);
    expect(zFirstWins).toBeGreaterThan(20);

    // 2. Cooldown defers scheduled trigger until cooldown expires; once-per-character already triggered is cancelled
    const cooldownAndOnceState: GameState = {
      ...adult,
      triggeredEncounterIds: [...adult.triggeredEncounterIds, onceEnc.id],
      encounterCooldownUntilMonth: {
        [coolEnc.id]: addMonths(adult.currentMonth, 2)
      },
      scheduledEncounters: [
        {
          encounterId: asEncounterId(onceEnc.id),
          triggerMonth,
          expiresMonth: addMonths(triggerMonth, 4)
        },
        {
          encounterId: asEncounterId(coolEnc.id),
          triggerMonth,
          expiresMonth: addMonths(triggerMonth, 4)
        }
      ]
    };
    const cdM1 = step(cooldownAndOnceState, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(cdM1.kind).toBe("accepted");
    if (cdM1.kind !== "accepted") {
      return;
    }
    expect(cdM1.transition.state.phase.kind).toBe("advancing");
    expect(cdM1.transition.state.scheduledEncounters.map((s) => s.encounterId)).toEqual([
      asEncounterId(coolEnc.id)
    ]);

    const cdM2 = step(cdM1.transition.state, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(cdM2.kind).toBe("accepted");
    if (cdM2.kind === "accepted") {
      expect(cdM2.transition.state.phase.kind).toBe("awaiting-choice");
      if (cdM2.transition.state.phase.kind === "awaiting-choice") {
        expect(cdM2.transition.state.phase.encounter.encounterId).toBe(asEncounterId(coolEnc.id));
      }
    }

    // 3. Incarceration defers valid scheduled encounter until release
    const jailedState: GameState = {
      ...adult,
      characters: {
        ...adult.characters,
        [p.id]: { ...p, incarceratedMonthsRemaining: 1 }
      },
      scheduledEncounters: [
        {
          encounterId: asEncounterId(schedA.id),
          triggerMonth,
          expiresMonth: addMonths(triggerMonth, 4)
        }
      ]
    };
    const jailM1 = step(jailedState, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(jailM1.kind).toBe("accepted");
    if (jailM1.kind !== "accepted") {
      return;
    }
    expect(jailM1.transition.state.phase.kind).toBe("advancing");
    expect(jailM1.transition.state.scheduledEncounters).toHaveLength(1);
    const jailM2 = step(jailM1.transition.state, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(jailM2.kind).toBe("accepted");
    if (jailM2.kind === "accepted") {
      expect(jailM2.transition.state.phase.kind).toBe("awaiting-choice");
    }

    // 4. Newly created peer NPC propagates participantId into scheduleFollowup & survives save/restore
    const activeCreateState: GameState = {
      ...adult,
      phase: {
        kind: "awaiting-choice",
        encounter: {
          instanceId: asEncounterInstanceId("enc-create-peer"),
          encounterId: asEncounterId(createNpcSource.id),
          presentedMonth: adult.currentMonth,
          narrativeKey: createNpcSource.narrativeKey,
          participantIds: [p.id],
          availableChoiceIds: [asChoiceId("meet-peer")],
          unavailableChoices: []
        }
      }
    };
    const chosenCreate = step(
      activeCreateState,
      {
        kind: "choose",
        encounterId: asEncounterId(createNpcSource.id),
        choiceId: asChoiceId("meet-peer")
      },
      customWorld
    );
    expect(chosenCreate.kind).toBe("accepted");
    if (chosenCreate.kind !== "accepted") {
      return;
    }
    const createdPeerId = chosenCreate.transition.state.scheduledEncounters[0]?.participantId;
    expect(createdPeerId).toBeDefined();
    expect(validateGameState(chosenCreate.transition.state, customWorld)).toEqual([]);

    const saved = exportSaveJson(
      chosenCreate.transition.state,
      "e5-peer-followup",
      "2026-11-28T00:00:00.000Z"
    );
    const restoredPeer = importSaveJson(saved, customWorld);
    expect(restoredPeer.kind).toBe("ok");
    if (restoredPeer.kind !== "ok") {
      return;
    }
    const nextPeerEnc = step(restoredPeer.state, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(nextPeerEnc.kind).toBe("accepted");
    if (nextPeerEnc.kind === "accepted" && nextPeerEnc.transition.state.phase.kind === "awaiting-choice") {
      expect(nextPeerEnc.transition.state.phase.encounter.encounterId).toBe(
        asEncounterId(peerFollowup.id)
      );
      expect(nextPeerEnc.transition.state.phase.encounter.participantIds).toEqual([
        p.id,
        createdPeerId
      ]);
    }
  });
});
