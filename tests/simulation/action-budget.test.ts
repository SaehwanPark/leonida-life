import { describe, expect, it } from "vitest";
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import { validateWorldAndCatalog, type LoadedWorld } from "../../src/content/worldLoader.js";
import { asCents, asCharacterId } from "../../src/domain/types.js";
import { calculateMonthlyTimeBudget } from "../../src/simulation/economy.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import {
  addChildToHousehold,
  createNpcCharacter,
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

describe("Adult life action time budget, quarterly lifeFocus time, and conscious choices (#54)", () => {
  it("prevents spending 40h of discretionary actions when only 20h remain in a month", () => {
    const safeWorld = buildSafeWorld();
    const state = advanceMonthsClean(initialize("h3-time-cap", safeWorld), 220, safeWorld);
    const player = requireDefined(state.characters[state.playerId], "player");
    const friendId = asCharacterId("char-h3-friend");
    const friend = createNpcCharacter({
      id: friendId,
      name: "시간제약 친구",
      birthMonth: player.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: state.currentMonth,
      regionId: player.regionId,
      householdId: player.householdId,
      attributes: player.attributes
    });

    // 160h work + 60h training = 220h used -> 20h remaining
    const tightState: GameState = {
      ...state,
      characters: {
        ...state.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(200000),
          savingsAssetsCents: asCents(100000),
          employment: {
            kind: "employed",
            occupationId: "occ.retail-clerk",
            employerNameKey: "org.bayside-garage",
            monthlyWageCents: asCents(200000),
            startedMonth: state.currentMonth
          },
          training: {
            programId: "prog.auto-tech",
            remainingMonths: 2,
            monthlyTuitionCents: asCents(20000),
            missedPaymentMonths: 0
          }
        },
        [friendId]: friend
      },
      relationships: upsertRelationship(state.relationships, {
        fromId: player.id,
        toId: friendId,
        kind: "friend",
        closenessDelta: 0.2,
        trustDelta: 0.2,
        month: state.currentMonth
      })
    };

    const budget0 = calculateMonthlyTimeBudget(
      tightState.characters[player.id]!,
      tightState.households[player.householdId]!,
      tightState.characters,
      tightState.currentMonth
    );
    expect(budget0.remainingHours).toBe(20);

    // 15h community engagement succeeds and consumes 15h -> 5h left
    const step1 = step(
      tightState,
      { kind: "perform-action", action: "community-engagement" },
      safeWorld
    );
    expect(step1.kind).toBe("accepted");
    if (step1.kind !== "accepted") {
      return;
    }

    // 10h nurture-relationship must now be rejected because only 5h remain
    const step2 = step(
      step1.transition.state,
      { kind: "perform-action", action: "nurture-relationship", targetCharacterId: friendId },
      safeWorld
    );
    expect(step2).toEqual({ kind: "rejected", reason: "insufficient-time" });

    // 15h enjoy-surplus-experience must also be rejected
    const step3 = step(
      step1.transition.state,
      { kind: "perform-action", action: "enjoy-surplus-experience" },
      safeWorld
    );
    expect(step3).toEqual({ kind: "rejected", reason: "insufficient-time" });
  });

  it("enforces remainingHours on family-care quarterly lifeFocus and reserves quarterly lifeFocus hours against same-month direct actions", () => {
    const safeWorld = buildSafeWorld();
    const state = advanceMonthsClean(initialize("h3-lifefocus-hours", safeWorld), 239, safeWorld);
    const player = requireDefined(state.characters[state.playerId], "player");

    // Add 2 minor children + 160h work -> 160 + 90 = 250h used -> 0h remaining
    const child1 = addChildToHousehold({
      characters: state.characters,
      households: state.households,
      relationships: state.relationships,
      player,
      childName: "자녀 일",
      month: state.currentMonth
    });
    const child2 = addChildToHousehold({
      characters: child1.characters,
      households: child1.households,
      relationships: child1.relationships,
      player: child1.characters[player.id]!,
      childName: "자녀 이",
      month: state.currentMonth
    });
    const overworkedState: GameState = {
      ...state,
      policy: { ...state.policy, lifeFocus: "family-care", careerFocus: "steady" },
      characters: {
        ...child2.characters,
        [player.id]: {
          ...child2.characters[player.id]!,
          employment: {
            kind: "employed",
            occupationId: "occ.retail-clerk",
            employerNameKey: "org.bayside-garage",
            monthlyWageCents: asCents(200000),
            startedMonth: state.currentMonth
          },
          training: null
        }
      },
      households: child2.households,
      relationships: child2.relationships
    };
    const relBefore = overworkedState.relationships.find(
      (r) => r.fromId === player.id && r.toId === child1.child.id
    );
    const advZero = step(overworkedState, { kind: "advance", maxMonths: 1 }, safeWorld);
    expect(advZero.kind).toBe("accepted");
    if (advZero.kind !== "accepted") {
      return;
    }
    const relAfterZero = advZero.transition.state.relationships.find(
      (r) => r.fromId === player.id && r.toId === child1.child.id
    );
    // With 0h remaining, quarterly family-care must NOT bypass time budget
    expect(relAfterZero?.closeness).toBe(relBefore?.closeness);

    // Now test career-craft (15h) on 20h remaining -> leaves 5h, so community-engagement (15h) is rejected
    const craftState: GameState = {
      ...state,
      policy: { ...state.policy, lifeFocus: "career-craft", careerFocus: "steady" },
      characters: {
        ...state.characters,
        [player.id]: {
          ...player,
          employment: {
            kind: "employed",
            occupationId: "occ.retail-clerk",
            employerNameKey: "org.bayside-garage",
            monthlyWageCents: asCents(200000),
            startedMonth: state.currentMonth
          },
          training: {
            programId: "prog.auto-tech",
            remainingMonths: 3,
            monthlyTuitionCents: asCents(10000),
            missedPaymentMonths: 0
          },
          cashCents: asCents(200000)
        }
      }
    };
    const advCraft = step(craftState, { kind: "advance", maxMonths: 1 }, safeWorld);
    expect(advCraft.kind).toBe("accepted");
    if (advCraft.kind !== "accepted") {
      return;
    }
    const postCraft = advCraft.transition.state;
    const postCraftCommunity = step(
      postCraft,
      { kind: "perform-action", action: "community-engagement" },
      safeWorld
    );
    expect(postCraftCommunity).toEqual({ kind: "rejected", reason: "insufficient-time" });
  });

  it("lets wealthy adults choose zero-cost contact without forcing $120 spending", () => {
    const safeWorld = buildSafeWorld();
    const state = advanceMonthsClean(initialize("h3-nurture-modes", safeWorld), 220, safeWorld);
    const player = requireDefined(state.characters[state.playerId], "player");
    const friendId = asCharacterId("char-h3-mode-friend");
    const friend = createNpcCharacter({
      id: friendId,
      name: "선택 모드 친구",
      birthMonth: player.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: state.currentMonth,
      regionId: player.regionId,
      householdId: player.householdId,
      attributes: player.attributes
    });
    const wealthyState: GameState = {
      ...state,
      characters: {
        ...state.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(300000),
          employment: { kind: "unemployed" },
          training: null
        },
        [friendId]: { ...friend, cashCents: asCents(10000) }
      },
      relationships: upsertRelationship(state.relationships, {
        fromId: player.id,
        toId: friendId,
        kind: "friend",
        closenessDelta: 0.2,
        trustDelta: 0.2,
        month: state.currentMonth
      })
    };

    const contactRes = step(
      wealthyState,
      {
        kind: "perform-action",
        action: "nurture-relationship",
        targetCharacterId: friendId,
        nurtureMode: "contact"
      },
      safeWorld
    );
    expect(contactRes.kind).toBe("accepted");
    if (contactRes.kind === "accepted") {
      expect(contactRes.transition.state.characters[player.id]?.cashCents).toBe(asCents(300000));
      expect(contactRes.transition.state.characters[friendId]?.cashCents).toBe(asCents(10000));
    }
  });
});
