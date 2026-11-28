import { describe, expect, it } from "vitest";
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import { validateWorldAndCatalog, type LoadedWorld } from "../../src/content/worldLoader.js";
import { asCents, asCharacterId, asEncounterId, asRegionId, addMonths } from "../../src/domain/types.js";
import { exportSaveJson, importSaveJson } from "../../src/persistence/saveEnvelope.js";
import { initialize, queryAdultActionAvailability, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import {
  createNpcCharacter,
  ensureNpcIndependentHousehold,
  releaseCharacterOrganizationMembership,
  upsertRelationship
} from "../../src/simulation/transitions.js";

function requireDefined<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function buildSafeWorld(): LoadedWorld {
  const customPack = {
    ...worldPackJson,
    regions: worldPackJson.regions.map((region) => ({
      ...region,
      annualMortalityByAgeBand: region.annualMortalityByAgeBand.map((band) => ({
        ...band,
        annualProbability: 0
      }))
    }))
  };
  const validated = validateWorldAndCatalog(customPack, koCatalogJson);
  return {
    ...validated,
    pack: {
      ...validated.pack,
      sharedShocks: [],
      encounters: []
    }
  };
}

function advanceMonthsClean(start: GameState, months: number, world: LoadedWorld): GameState {
  let current = start;
  for (let i = 0; i < months; i += 1) {
    if (current.phase.kind === "ended") {
      break;
    }
    if (current.phase.kind === "awaiting-choice") {
      const choiceId = current.phase.encounter.availableChoiceIds[0];
      if (choiceId === undefined) {
        break;
      }
      const chosen = step(
        current,
        { kind: "choose", encounterId: current.phase.encounter.encounterId, choiceId },
        world
      );
      if (chosen.kind !== "accepted") {
        break;
      }
      current = chosen.transition.state;
      continue;
    }
    const res = step(current, { kind: "advance", maxMonths: 1 }, world);
    if (res.kind !== "accepted") {
      break;
    }
    current = res.transition.state;
  }
  return current;
}

function setupRemoteDeceasedContactState(): Readonly<{
  world: LoadedWorld;
  state: GameState;
  remoteRelId: ReturnType<typeof asCharacterId>;
}> {
  const world = buildSafeWorld();
  let state = advanceMonthsClean(initialize("h4-remote-contact", world), 220, world);
  const basePlayer = requireDefined(state.characters[state.playerId], "player");

  // Move player cleanly to vice-city after ensuring sufficient cash for the route
  state = {
    ...state,
    characters: {
      ...state.characters,
      [basePlayer.id]: {
        ...basePlayer,
        cashCents: asCents(500000),
        employment: { kind: "unemployed" },
        training: null
      }
    }
  };
  const moved = step(
    state,
    { kind: "move-region", toRegionId: asRegionId("vice-city") },
    world
  );
  if (moved.kind !== "accepted") {
    throw new Error(`Expected move-region to succeed, got ${moved.reason}`);
  }
  state = moved.transition.state;
  const player = requireDefined(state.characters[state.playerId], "movedPlayer");

  const remoteRegion = asRegionId("port-gellhorn");
  const remoteRelId = asCharacterId("char-h4-remote-aunt");
  const remoteHhRes = ensureNpcIndependentHousehold(
    state.households,
    remoteRelId,
    remoteRegion,
    asCents(135000)
  );
  const remoteNpc = createNpcCharacter({
    id: remoteRelId,
    name: "타지역 이모",
    birthMonth: player.birthMonth,
    origin: "procedural",
    resolution: "active",
    lastUpdatedMonth: state.currentMonth,
    regionId: remoteRegion,
    householdId: remoteHhRes.householdId,
    attributes: player.attributes
  });

  state = {
    ...state,
    households: remoteHhRes.households,
    characters: {
      ...state.characters,
      [player.id]: {
        ...player,
        cashCents: asCents(300000),
        employment: { kind: "unemployed" },
        training: null
      },
      [remoteRelId]: {
        ...remoteNpc,
        cashCents: asCents(10000),
        resolution: "archived",
        survival: {
          kind: "deceased",
          deathMonth: state.currentMonth,
          causeKey: "death.cause.aging"
        }
      }
    },
    organizations: releaseCharacterOrganizationMembership(remoteNpc, state.organizations),
    relationships: upsertRelationship(state.relationships, {
      fromId: player.id,
      toId: remoteRelId,
      kind: "friend",
      closenessDelta: 0.2,
      trustDelta: 0.2,
      month: state.currentMonth
    })
  };
  return { world, state, remoteRelId };
}

describe("Remote NPC knowledge, contact observation, and consistent relationship summary metrics (#55)", () => {
  it("does not leak unobserved remote death before contact and discovers it without spending cash or RNG", () => {
    const { world, state, remoteRelId } = setupRemoteDeceasedContactState();

    // Before contact, player has not observed the remote death -> remains selectable
    const availBefore = queryAdultActionAvailability(state, world, {
      targetCharacterId: remoteRelId,
      nurtureMode: "gift-support"
    });
    expect(availBefore.actions["nurture-relationship"].available).toBe(true);

    // Attempting remote contact discovers the death cleanly without spending $120 or RNG
    const contactAttempt = step(
      state,
      {
        kind: "perform-action",
        action: "nurture-relationship",
        targetCharacterId: remoteRelId,
        nurtureMode: "gift-support"
      },
      world
    );
    expect(contactAttempt.kind).toBe("accepted");
    if (contactAttempt.kind !== "accepted") {
      return;
    }

    const nextState = contactAttempt.transition.state;
    const player = requireDefined(nextState.characters[nextState.playerId], "nextPlayer");
    expect(player.cashCents).toBe(asCents(300000));
    expect(nextState.characters[remoteRelId]?.cashCents).toBe(asCents(10000));
    expect(nextState.rng).toEqual(state.rng);
    expect(contactAttempt.transition.events.some((e) => e.kind === "npc-died" && e.characterId === remoteRelId)).toBe(true);

    // Immediate retry hits cooldown first, and after 2-month cooldown expired it rejects as invalid-target
    expect(
      queryAdultActionAvailability(nextState, world, { targetCharacterId: remoteRelId }).actions[
        "nurture-relationship"
      ].reason
    ).toBe("action-cooldown");
    const afterCooldown = advanceMonthsClean(nextState, 2, world);
    const availAfter = queryAdultActionAvailability(afterCooldown, world, {
      targetCharacterId: remoteRelId
    });
    expect(availAfter.actions["nurture-relationship"].available).toBe(false);
    expect(availAfter.actions["nurture-relationship"].reason).toBe("invalid-target");

    // Save/export -> import roundtrip preserves knownSurvival & lastObservedMonth
    const saved = exportSaveJson(afterCooldown, "h4-roundtrip", "2026-11-28T00:00:00.000Z");
    const loaded = importSaveJson(saved, world);
    expect(loaded.kind).toBe("ok");
    if (loaded.kind === "ok") {
      const loadedRel = loaded.state.relationships.find(
        (r) => r.fromId === loaded.state.playerId && r.toId === remoteRelId
      );
      expect(loadedRel?.knownSurvival).toBe("deceased");
      expect(loadedRel?.lastObservedMonth).toBe(state.currentMonth);
    }
    expect(validateGameState(nextState, world)).toEqual([]);
  });

  it("discovers remote death on region revisit, during quarterly family-care, and defers unobserved remote scheduled encounters", () => {
    const { world, state, remoteRelId } = setupRemoteDeceasedContactState();

    // 1. Region revisit to port-gellhorn discovers death without touching NPC RNG or duplicating already-deceased targets
    const revisit = step(
      state,
      { kind: "move-region", toRegionId: asRegionId("port-gellhorn") },
      world
    );
    expect(revisit.kind).toBe("accepted");
    if (revisit.kind === "accepted") {
      expect(
        revisit.transition.events.some(
          (e) => e.kind === "npc-died" && e.characterId === remoteRelId
        )
      ).toBe(true);
      const obsRel = revisit.transition.state.relationships.find(
        (r) => r.fromId === state.playerId && r.toId === remoteRelId
      );
      expect(obsRel?.knownSurvival).toBe("deceased");
      expect(obsRel?.lastObservedMonth).toBe(state.currentMonth);
      expect(revisit.transition.state.rng.npc).toEqual(state.rng.npc);
    }

    // 2. Quarterly family-care targeting a remote kin (partner) who died remotely records observation + npc-died
    const remoteKinId = asCharacterId("char-h4-remote-sibling");
    const basePlayer = requireDefined(state.characters[state.playerId], "basePlayer");
    const kinHh = ensureNpcIndependentHousehold(
      state.households,
      remoteKinId,
      asRegionId("port-gellhorn"),
      asCents(135000)
    );
    const kinNpc = createNpcCharacter({
      id: remoteKinId,
      name: "타지역 형제",
      birthMonth: basePlayer.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: state.currentMonth,
      regionId: asRegionId("port-gellhorn"),
      householdId: kinHh.householdId,
      attributes: basePlayer.attributes
    });
    const prevAgeMonths = (state.currentMonth as number) - (basePlayer.birthMonth as number);
    const monthsUntilQuarter = (3 - ((prevAgeMonths + 1) % 3)) % 3;
    let qReadyState: GameState = {
      ...state,
      households: kinHh.households,
      characters: {
        ...state.characters,
        [remoteKinId]: {
          ...kinNpc,
          resolution: "archived",
          survival: {
            kind: "deceased",
            deathMonth: state.currentMonth,
            causeKey: "death.cause.aging"
          }
        }
      },
      organizations: releaseCharacterOrganizationMembership(kinNpc, state.organizations),
      policy: { ...state.policy, lifeFocus: "family-care" },
      relationships: upsertRelationship(
        state.relationships.filter((r) => r.toId !== remoteRelId),
        {
          fromId: basePlayer.id,
          toId: remoteKinId,
          kind: "sibling",
          closenessDelta: 0.45,
          trustDelta: 0.45,
          month: state.currentMonth
        }
      )
    };
    for (let i = 0; i < monthsUntilQuarter; i += 1) {
      const r = step(qReadyState, { kind: "advance", maxMonths: 1 }, world);
      if (r.kind === "accepted") {
        qReadyState = r.transition.state;
      }
    }
    const quarterAdv = step(qReadyState, { kind: "advance", maxMonths: 1 }, world);
    expect(quarterAdv.kind).toBe("accepted");
    if (quarterAdv.kind === "accepted") {
      expect(
        quarterAdv.transition.events.some(
          (e) => e.kind === "npc-died" && e.characterId === remoteKinId
        )
      ).toBe(true);
      const qRel = quarterAdv.transition.state.relationships.find(
        (r) => r.fromId === basePlayer.id && r.toId === remoteKinId
      );
      expect(qRel?.knownSurvival).toBe("deceased");
    }

    // 3. Bound scheduled encounter for an unobserved remote dead participant defers instead of secretly cancelling
    const encWorldBase = validateWorldAndCatalog(worldPackJson, koCatalogJson);
    const encWorldNoRandom: LoadedWorld = {
      ...encWorldBase,
      pack: { ...encWorldBase.pack, sharedShocks: [] }
    };
    const scheduledEnc = encWorldBase.pack.encounters.find(
      (e) =>
        e.maxAgeMonthsInclusive >= 300 &&
        !state.triggeredEncounterIds.includes(e.id)
    );
    if (scheduledEnc !== undefined) {
      const schedState: GameState = {
        ...state,
        scheduledEncounters: [
          {
            encounterId: asEncounterId(scheduledEnc.id),
            triggerMonth: addMonths(state.currentMonth, 1),
            expiresMonth: addMonths(state.currentMonth, 6),
            participantId: remoteRelId,
            participantPolicy: "strict"
          }
        ]
      };
      const advWithSched = step(schedState, { kind: "advance", maxMonths: 1 }, encWorldNoRandom);
      expect(advWithSched.kind).toBe("accepted");
      if (advWithSched.kind === "accepted") {
        expect(advWithSched.transition.state.scheduledEncounters).toHaveLength(1);
      }
    }
  });

  it("counts unique player outgoing relationships in LifeSummary instead of total world/reciprocal edges", () => {
    const world = buildSafeWorld();
    const state = advanceMonthsClean(initialize("h4-summary-metrics", world), 220, world);
    const player = requireDefined(state.characters[state.playerId], "player");

    // Add unrelated NPC-to-NPC edges and reciprocal edge to ensure summary never counts non-player edges
    const npcA = asCharacterId("char-h4-npc-a");
    const npcB = asCharacterId("char-h4-npc-b");
    const hhA = ensureNpcIndependentHousehold(state.households, npcA, player.regionId, asCents(135000));
    const hhB = ensureNpcIndependentHousehold(hhA.households, npcB, player.regionId, asCents(135000));
    let rels = upsertRelationship(state.relationships, {
      fromId: npcA,
      toId: npcB,
      kind: "friend",
      month: state.currentMonth
    });
    rels = upsertRelationship(rels, {
      fromId: npcB,
      toId: npcA,
      kind: "friend",
      month: state.currentMonth
    });
    const fatalPack = {
      ...worldPackJson,
      regions: worldPackJson.regions.map((region) => ({
        ...region,
        annualMortalityByAgeBand: region.annualMortalityByAgeBand.map((band) => ({
          ...band,
          annualProbability: 0.999999
        }))
      }))
    };
    const fatalWorld: LoadedWorld = {
      ...validateWorldAndCatalog(fatalPack, koCatalogJson),
      pack: {
        ...validateWorldAndCatalog(fatalPack, koCatalogJson).pack,
        sharedShocks: [],
        encounters: []
      }
    };

    let testState: GameState = {
      ...state,
      households: hhB.households,
      characters: {
        ...state.characters,
        [npcA]: createNpcCharacter({
          id: npcA,
          name: "외부 인물 A",
          birthMonth: player.birthMonth,
          origin: "procedural",
          resolution: "active",
          lastUpdatedMonth: state.currentMonth,
          regionId: player.regionId,
          householdId: hhA.householdId,
          attributes: player.attributes
        }),
        [npcB]: createNpcCharacter({
          id: npcB,
          name: "외부 인물 B",
          birthMonth: player.birthMonth,
          origin: "procedural",
          resolution: "active",
          lastUpdatedMonth: state.currentMonth,
          regionId: player.regionId,
          householdId: hhB.householdId,
          attributes: player.attributes
        })
      },
      relationships: rels
    };

    for (let i = 0; i < 12; i += 1) {
      if (testState.phase.kind === "ended") {
        break;
      }
      const res = step(testState, { kind: "advance", maxMonths: 1 }, fatalWorld);
      if (res.kind !== "accepted") {
        break;
      }
      testState = res.transition.state;
    }

    expect(testState.phase.kind).toBe("ended");
    if (testState.phase.kind !== "ended") {
      return;
    }
    const uniquePlayerTargets = new Set(
      testState.relationships.filter((r) => r.fromId === testState.playerId).map((r) => r.toId)
    );
    expect(testState.phase.summary.relationshipCount).toBe(uniquePlayerTargets.size);
    expect(testState.phase.summary.relationshipCount).toBeLessThan(testState.relationships.length);
  });
});
