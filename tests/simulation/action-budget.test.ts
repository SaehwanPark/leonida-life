import { describe, expect, it } from "vitest";
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import { validateWorldAndCatalog, type LoadedWorld } from "../../src/content/worldLoader.js";
import { asCents, asCharacterId } from "../../src/domain/types.js";
import { exportSaveJson, importSaveJson } from "../../src/persistence/saveEnvelope.js";
import { formatText } from "../../src/presentation/formatters.js";
import { calculateMonthlyTimeBudget } from "../../src/simulation/economy.js";
import {
  LIFE_ACTION_HOURS,
  LIFE_FOCUS_QUARTERLY_HOURS,
  initialize,
  queryAdultActionAvailability,
  step,
  type GameState
} from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import {
  addChildToHousehold,
  createNpcCharacter,
  ensureNpcIndependentHousehold,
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
    const friendHh = ensureNpcIndependentHousehold(
      state.households,
      friendId,
      player.regionId,
      asCents(135000)
    );
    const friend = createNpcCharacter({
      id: friendId,
      name: "시간제약 친구",
      birthMonth: player.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: state.currentMonth,
      regionId: player.regionId,
      householdId: friendHh.householdId,
      attributes: player.attributes
    });

    // 160h work + 60h training = 220h used -> 20h remaining
    const tightState: GameState = {
      ...state,
      households: friendHh.households,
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

    const tightPlayer = requireDefined(tightState.characters[player.id], "tightPlayer");
    const tightHousehold = requireDefined(tightState.households[player.householdId], "tightHousehold");
    const budget0 = calculateMonthlyTimeBudget(
      tightPlayer,
      tightHousehold,
      tightState.characters,
      tightState.currentMonth,
      tightState.discretionaryHoursUsedThisMonth ?? 0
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
    expect(step1.transition.state.discretionaryHoursUsedThisMonth).toBe(15);

    const rngBeforeRejection = step1.transition.state.rng;
    // 10h nurture-relationship must now be rejected because only 5h remain, consuming 0 RNG
    const step2 = step(
      step1.transition.state,
      { kind: "perform-action", action: "nurture-relationship", targetCharacterId: friendId },
      safeWorld
    );
    expect(step2).toEqual({ kind: "rejected", reason: "insufficient-time" });
    expect(step1.transition.state.rng).toEqual(rngBeforeRejection);

    // 15h enjoy-surplus-experience must also be rejected
    const step3 = step(
      step1.transition.state,
      { kind: "perform-action", action: "enjoy-surplus-experience" },
      safeWorld
    );
    expect(step3).toEqual({ kind: "rejected", reason: "insufficient-time" });

    // Save -> export -> import roundtrip preserves discretionaryHoursUsedThisMonth mid-month
    const saved = exportSaveJson(step1.transition.state, "mid-month-hours", "2026-11-28T00:00:00.000Z");
    const loaded = importSaveJson(saved, safeWorld);
    expect(loaded.kind).toBe("ok");
    if (loaded.kind === "ok") {
      expect(loaded.state.discretionaryHoursUsedThisMonth).toBe(15);
      expect(
        queryAdultActionAvailability(loaded.state, safeWorld, { targetCharacterId: friendId }).remainingHours
      ).toBe(5);
      expect(
        step(
          loaded.state,
          { kind: "perform-action", action: "nurture-relationship", targetCharacterId: friendId },
          safeWorld
        )
      ).toEqual({ kind: "rejected", reason: "insufficient-time" });
    }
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
    const child1Player = requireDefined(child1.characters[player.id], "child1Player");
    const child2 = addChildToHousehold({
      characters: child1.characters,
      households: child1.households,
      relationships: child1.relationships,
      player: child1Player,
      childName: "자녀 이",
      month: state.currentMonth
    });
    const child2Player = requireDefined(child2.characters[player.id], "child2Player");
    const overworkedState: GameState = {
      ...state,
      policy: { ...state.policy, lifeFocus: "family-care", careerFocus: "steady" },
      characters: {
        ...child2.characters,
        [player.id]: {
          ...child2Player,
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
    expect(advZero.transition.state.discretionaryHoursUsedThisMonth).toBe(0);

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
    expect(postCraft.discretionaryHoursUsedThisMonth).toBe(LIFE_FOCUS_QUARTERLY_HOURS["career-craft"]);
    const postCraftCommunity = step(
      postCraft,
      { kind: "perform-action", action: "community-engagement" },
      safeWorld
    );
    expect(postCraftCommunity).toEqual({ kind: "rejected", reason: "insufficient-time" });

    // Switching lifeFocus policy in the same month must preserve already-consumed discretionary hours
    const policySwitch = step(
      postCraft,
      { kind: "set-policy", policy: { ...postCraft.policy, lifeFocus: "balanced" } },
      safeWorld
    );
    expect(policySwitch.kind).toBe("accepted");
    if (policySwitch.kind === "accepted") {
      expect(policySwitch.transition.state.discretionaryHoursUsedThisMonth).toBe(
        LIFE_FOCUS_QUARTERLY_HOURS["career-craft"]
      );
    }

    // Multi-month compressed advance resets discretionary hours at the end of a non-quarterly month
    const multiAdv = step(
      { ...postCraft, policy: { ...postCraft.policy, lifeFocus: "balanced" } },
      { kind: "advance", maxMonths: 2 },
      safeWorld
    );
    expect(multiAdv.kind).toBe("accepted");
    if (multiAdv.kind === "accepted") {
      expect(multiAdv.transition.state.discretionaryHoursUsedThisMonth).toBe(0);
    }
  });

  it("lets wealthy adults choose zero-cost contact, gift-support, or shared-outing and enforces insufficient-cash", () => {
    const safeWorld = buildSafeWorld();
    const state = advanceMonthsClean(initialize("h3-nurture-modes", safeWorld), 220, safeWorld);
    const player = requireDefined(state.characters[state.playerId], "player");
    const otherHouseholdId = asCharacterId("char-h3-mode-friend");
    const otherHh = ensureNpcIndependentHousehold(
      state.households,
      otherHouseholdId,
      player.regionId,
      asCents(135000)
    );
    const friend = createNpcCharacter({
      id: otherHouseholdId,
      name: "선택 모드 친구",
      birthMonth: player.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: state.currentMonth,
      regionId: player.regionId,
      householdId: otherHh.householdId,
      attributes: player.attributes
    });
    const wealthyState: GameState = {
      ...state,
      households: otherHh.households,
      characters: {
        ...state.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(300000),
          employment: { kind: "unemployed" },
          training: null
        },
        [otherHouseholdId]: { ...friend, cashCents: asCents(10000) }
      },
      relationships: upsertRelationship(state.relationships, {
        fromId: player.id,
        toId: otherHouseholdId,
        kind: "friend",
        closenessDelta: 0.2,
        trustDelta: 0.2,
        month: state.currentMonth
      })
    };

    const contactAvail = queryAdultActionAvailability(wealthyState, safeWorld, {
      targetCharacterId: otherHouseholdId,
      nurtureMode: "contact"
    });
    expect(contactAvail.actions["nurture-relationship"].cashCostCents).toBe(asCents(0));
    expect(contactAvail.actions["nurture-relationship"].hoursRequired).toBe(
      LIFE_ACTION_HOURS["nurture-relationship"]
    );

    const contactRes = step(
      wealthyState,
      {
        kind: "perform-action",
        action: "nurture-relationship",
        targetCharacterId: otherHouseholdId,
        nurtureMode: "contact"
      },
      safeWorld
    );
    expect(contactRes.kind).toBe("accepted");
    if (contactRes.kind === "accepted") {
      expect(contactRes.transition.state.characters[player.id]?.cashCents).toBe(asCents(300000));
      expect(contactRes.transition.state.characters[otherHouseholdId]?.cashCents).toBe(asCents(10000));
    }

    // shared-outing spends $120 without transferring cash to the target
    const outingRes = step(
      wealthyState,
      {
        kind: "perform-action",
        action: "nurture-relationship",
        targetCharacterId: otherHouseholdId,
        nurtureMode: "shared-outing"
      },
      safeWorld
    );
    expect(outingRes.kind).toBe("accepted");
    if (outingRes.kind === "accepted") {
      expect(outingRes.transition.state.characters[player.id]?.cashCents).toBe(asCents(288000));
      expect(outingRes.transition.state.characters[otherHouseholdId]?.cashCents).toBe(asCents(10000));
      const ev = outingRes.transition.events[0];
      expect(ev?.kind).toBe("life-action-taken");
      if (ev?.kind === "life-action-taken") {
        expect(ev.summaryKey).toBe("lifeAction.nurtureRelationship.outing");
        expect(formatText(safeWorld.catalog, ev.summaryKey, {
          targetName: friend.name,
          targetParticle: "와",
          cash: "$120"
        })).toContain("식사·외출");
        expect(validateGameState(outingRes.transition.state, safeWorld)).toEqual([]);
      }
    }

    // Explicit gift-support when cash < $120 is cleanly rejected as insufficient-cash
    const brokePlayerState: GameState = {
      ...wealthyState,
      characters: {
        ...wealthyState.characters,
        [player.id]: {
          ...requireDefined(wealthyState.characters[player.id], "wplayer"),
          cashCents: asCents(5000)
        }
      }
    };
    expect(
      queryAdultActionAvailability(brokePlayerState, safeWorld, {
        targetCharacterId: otherHouseholdId,
        nurtureMode: "gift-support"
      }).actions["nurture-relationship"].reason
    ).toBe("insufficient-cash");
    expect(
      step(
        brokePlayerState,
        {
          kind: "perform-action",
          action: "nurture-relationship",
          targetCharacterId: otherHouseholdId,
          nurtureMode: "gift-support"
        },
        safeWorld
      )
    ).toEqual({ kind: "rejected", reason: "insufficient-cash" });
  });

  it("reports surplus opportunity-cost warning and blocks incarcerated adults from actions", () => {
    const safeWorld = buildSafeWorld();
    const state = advanceMonthsClean(initialize("h3-opportunity-cost", safeWorld), 220, safeWorld);
    const player = requireDefined(state.characters[state.playerId], "player");

    // $1,500 cash + $1,000 savings satisfies $800 / $2,000 minimums, but remaining $700 < monthly essentials -> warning
    const tightSurplusState: GameState = {
      ...state,
      characters: {
        ...state.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(150000),
          savingsAssetsCents: asCents(100000),
          arrearsCents: asCents(20000)
        }
      }
    };
    const surplusAvail = queryAdultActionAvailability(tightSurplusState, safeWorld).actions[
      "enjoy-surplus-experience"
    ];
    expect(surplusAvail.available).toBe(true);
    expect(surplusAvail.opportunityCostWarning).toBe(true);
    expect(surplusAvail.outstandingArrearsAndDebtCents).toBeGreaterThan(0);

    // Incarcerated adult cannot perform life actions and availability reports incarcerated
    const jailedState: GameState = {
      ...tightSurplusState,
      characters: {
        ...tightSurplusState.characters,
        [player.id]: {
          ...requireDefined(tightSurplusState.characters[player.id], "tplayer"),
          incarceratedMonthsRemaining: 3
        }
      }
    };
    const jailedAvail = queryAdultActionAvailability(jailedState, safeWorld);
    expect(jailedAvail.actions["community-engagement"].available).toBe(false);
    expect(jailedAvail.actions["community-engagement"].reason).toBe("incarcerated");
  });
});
