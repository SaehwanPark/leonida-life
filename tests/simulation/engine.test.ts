import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { loadDefaultWorld, validateWorldAndCatalog } from "../../src/content/worldLoader.js";
import { asCents, asChoiceId, asEncounterId, asEncounterInstanceId, asRegionId } from "../../src/domain/types.js";
import { exportSaveJson, importSaveJson } from "../../src/persistence/saveEnvelope.js";
import {
  initialize,
  selectFairWeightedEncounter,
  step,
  type GameState
} from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import { createRngStreams } from "../../src/simulation/prng.js";
import { runHeadlessLife } from "../../tools/simulate.js";
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };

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
      const chosen = step(
        state,
        { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: choice },
        world
      );
      if (chosen.kind === "rejected") {
        throw new Error(chosen.reason);
      }
      state = chosen.transition.state;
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

describe("Simulation engine contracts (M1)", () => {
  it("LIFE-01: deterministic initialization with FPG < 100% family or out-of-home care", () => {
    const first = initialize("life-01-seed", world);
    const second = initialize("life-01-seed", world);
    expect(first).toEqual(second);

    let sawFamily = false;
    let sawCare = false;
    for (let i = 0; i < 60; i += 1) {
      const state = initialize(`life-01-cohort-${String(i)}`, world);
      const player = state.characters[state.playerId];
      expect(player).toBeDefined();
      if (player?.birthContext.kind === "family") {
        sawFamily = true;
        expect(player.birthContext.annualHouseholdIncomeCents).toBeLessThan(
          player.birthContext.fpgThresholdCents
        );
      } else if (player?.birthContext.kind === "out-of-home-care") {
        sawCare = true;
        expect(["not-orphan", "single-parent-deceased", "both-parents-deceased"]).toContain(
          player.birthContext.orphanStatus
        );
      }
    }
    expect(sawFamily).toBe(true);
    expect(sawCare).toBe(true);
  });

  it("LIFE-02: child attempting forbidden adult action is rejected with zero time/RNG change", () => {
    const initial = initialize("child-action-seed", world);
    const rejected = step(
      initial,
      { kind: "perform-action", action: "seek-adult-employment" },
      world
    );
    expect(rejected).toEqual({ kind: "rejected", reason: "forbidden-for-age" });
  });

  it("LIFE-03: 17y11m -> 1 month emits adulthood summary once and preserves skills & relationships", () => {
    let state = advanceToAgeMonths(initialize("adulthood-seed", world), 215);
    expect(state.phase.kind).not.toBe("ended");
    expect(state.adulthoodSummaryEmitted).toBe(false);

    if (state.phase.kind === "awaiting-choice") {
      const choice = state.phase.encounter.availableChoiceIds[0];
      if (choice !== undefined) {
        const chosen = step(
          state,
          { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: choice },
          world
        );
        if (chosen.kind === "accepted") {
          state = chosen.transition.state;
        }
      }
    }

    const beforePlayer = state.characters[state.playerId];
    const beforeRelCount = state.relationships.length;
    expect(beforePlayer).toBeDefined();

    const step18 = step(state, { kind: "advance", maxMonths: 1 }, world);
    expect(step18.kind).toBe("accepted");
    if (step18.kind !== "accepted") {
      return;
    }

    const afterState = step18.transition.state;
    expect(afterState.adulthoodSummaryEmitted).toBe(true);
    const adulthoodEvents = afterState.lifeLog.filter((e) => e.kind === "adulthood-reached");
    expect(adulthoodEvents).toHaveLength(1);

    const afterPlayer = afterState.characters[afterState.playerId];
    expect(afterPlayer?.skills).toEqual(beforePlayer?.skills);
    expect(afterState.relationships.length).toBe(beforeRelCount);

    // Advancing more months does not emit adulthood-reached a second time
    const nextState = advanceToAgeMonths(afterState, 228);
    expect(nextState.lifeLog.filter((e) => e.kind === "adulthood-reached")).toHaveLength(1);
  });

  it("LIFE-04: fatal outcome before age 18 ends life without adulthood summary", () => {
    const highChildMortalityWorld = validateWorldAndCatalog(
      {
        ...worldPackJson,
        regions: worldPackJson.regions.map((region) => ({
          ...region,
          annualMortalityByAgeBand: [
            {
              minAgeYears: 0,
              maxAgeYearsInclusive: 17,
              annualProbability: 0.999999,
              causeKey: "death.cause.accident",
              classification: "designed"
            },
            {
              minAgeYears: 18,
              maxAgeYearsInclusive: 120,
              annualProbability: 1.0,
              causeKey: "death.cause.aging",
              classification: "designed"
            }
          ]
        }))
      },
      koCatalogJson
    );

    const state = initialize("early-death-seed", highChildMortalityWorld);
    const res = step(state, { kind: "advance", maxMonths: 24 }, highChildMortalityWorld);
    expect(res.kind).toBe("accepted");
    if (res.kind !== "accepted") {
      return;
    }
    const endedState = res.transition.state;
    expect(endedState.phase.kind).toBe("ended");
    if (endedState.phase.kind === "ended") {
      expect(endedState.phase.summary.ageYearsAtDeath).toBeLessThan(18);
      expect(endedState.phase.summary.reachedAdulthood).toBe(false);
    }
    expect(endedState.lifeLog.some((e) => e.kind === "adulthood-reached")).toBe(false);
  });

  it("ECO-01: insufficient cash records explicit arrears instead of implicit negative debt", () => {
    const state = advanceToAgeMonths(initialize("arrears-seed", world), 216);
    if (state.phase.kind === "ended") {
      return;
    }
    let readyState = state;
    if (readyState.phase.kind === "awaiting-choice") {
      const choice = readyState.phase.encounter.availableChoiceIds[0];
      if (choice !== undefined) {
        const res = step(
          readyState,
          { kind: "choose", encounterId: readyState.phase.encounter.encounterId, choiceId: choice },
          world
        );
        if (res.kind === "accepted") {
          readyState = res.transition.state;
        }
      }
    }

    const player = readyState.characters[readyState.playerId];
    if (player === undefined) {
      return;
    }
    const brokeUnemployed: GameState = {
      ...readyState,
      characters: {
        ...readyState.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(10000),
          arrearsCents: asCents(0),
          employment: { kind: "unemployed" }
        }
      }
    };

    const adv = step(brokeUnemployed, { kind: "advance", maxMonths: 1 }, world);
    expect(adv.kind).toBe("accepted");
    if (adv.kind !== "accepted") {
      return;
    }
    const afterPlayer = adv.transition.state.characters[player.id];
    expect(afterPlayer?.cashCents).toBe(asCents(0));
    expect(afterPlayer?.arrearsCents).toBeGreaterThan(0);
    expect(adv.transition.events.some((e) => e.kind === "arrears-incurred")).toBe(true);

    // Clear any ambient encounter from that month before testing arrears payment rejection
    let stateForPay = adv.transition.state;
    if (stateForPay.phase.kind === "awaiting-choice") {
      const ch =
        stateForPay.phase.encounter.availableChoiceIds[
          stateForPay.phase.encounter.availableChoiceIds.length - 1
        ];
      if (ch !== undefined) {
        const chosen = step(
          stateForPay,
          { kind: "choose", encounterId: stateForPay.phase.encounter.encounterId, choiceId: ch },
          world
        );
        if (chosen.kind === "accepted") {
          stateForPay = {
            ...chosen.transition.state,
            characters: {
              ...chosen.transition.state.characters,
              [player.id]: {
                ...(chosen.transition.state.characters[player.id] ?? player),
                cashCents: asCents(0)
              }
            }
          };
        }
      }
    }

    // Trying to pay arrears with 0 cash rejects cleanly without RNG consumption
    const payRejected = step(
      stateForPay,
      { kind: "perform-action", action: "pay-arrears" },
      world
    );
    expect(payRejected).toEqual({ kind: "rejected", reason: "insufficient-cash" });
  });

  it("ECO-02: identical monetary shock allows different responses depending on liquidity", () => {
    const shockEncounterId = asEncounterId("pg.adult.car-or-clinic-bill");
    const payFullChoice = asChoiceId("pay-full-now");
    const deferChoice = asChoiceId("defer-to-arrears");

    const baseState = advanceToAgeMonths(initialize("eco-02-seed", world), 260);
    const player = baseState.characters[baseState.playerId];
    expect(player).toBeDefined();
    if (player === undefined || baseState.phase.kind === "ended") {
      return;
    }

    const cleanBase: GameState =
      baseState.phase.kind === "awaiting-choice"
        ? { ...baseState, phase: { kind: "advancing" } }
        : baseState;

    const createShockState = (cashCents: number): GameState => ({
      ...cleanBase,
      characters: {
        ...cleanBase.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(cashCents)
        }
      },
      phase: {
        kind: "awaiting-choice",
        encounter: {
          instanceId: asEncounterInstanceId("enc-shock"),
          encounterId: shockEncounterId,
          presentedMonth: cleanBase.currentMonth,
          narrativeKey: "encounter.pg.adult.car-or-clinic-bill.body",
          participantIds: [player.id],
          availableChoiceIds: cashCents >= 45000 ? [payFullChoice, deferChoice] : [deferChoice],
          unavailableChoices:
            cashCents >= 45000
              ? []
              : [{ choiceId: payFullChoice, reasonKey: "encounter.choiceLocked.cash" }]
        }
      }
    });

    const liquidOutcome = step(
      createShockState(60000),
      { kind: "choose", encounterId: shockEncounterId, choiceId: payFullChoice },
      world
    );
    expect(liquidOutcome.kind).toBe("accepted");
    if (liquidOutcome.kind === "accepted") {
      const p = liquidOutcome.transition.state.characters[player.id];
      expect(p?.cashCents).toBe(asCents(15000));
      expect(p?.arrearsCents).toBe(player.arrearsCents);
    }

    const lowCashState = createShockState(10000);
    const blockedPayFull = step(
      lowCashState,
      { kind: "choose", encounterId: shockEncounterId, choiceId: payFullChoice },
      world
    );
    expect(blockedPayFull).toEqual({ kind: "rejected", reason: "invalid-choice" });

    const deferredOutcome = step(
      lowCashState,
      { kind: "choose", encounterId: shockEncounterId, choiceId: deferChoice },
      world
    );
    expect(deferredOutcome.kind).toBe("accepted");
    if (deferredOutcome.kind === "accepted") {
      const p = deferredOutcome.transition.state.characters[player.id];
      expect(p?.cashCents).toBe(asCents(10000));
      expect(p?.arrearsCents).toBe(asCents((player.arrearsCents as number) + 45000));
    }
  });

  it("EVT-03 & EVT-02: batch advance stops at choice and save/restore preserves choice outcome", () => {
    let state = initialize("encounter-stop-seed", world);
    let reachedChoice = false;

    for (let i = 0; i < 40; i += 1) {
      const res = step(state, { kind: "advance", maxMonths: 24 }, world);
      if (res.kind === "rejected") {
        break;
      }
      state = res.transition.state;
      if (state.phase.kind === "awaiting-choice") {
        reachedChoice = true;
        break;
      }
      if (state.phase.kind === "ended") {
        break;
      }
    }

    expect(reachedChoice).toBe(true);
    if (state.phase.kind !== "awaiting-choice") {
      return;
    }

    const active = state.phase.encounter;
    const chosenId = active.availableChoiceIds[0] ?? asChoiceId("explore-yard");

    const blockedAdvance = step(state, { kind: "advance", maxMonths: 1 }, world);
    expect(blockedAdvance).toEqual({ kind: "rejected", reason: "awaiting-choice" });

    const rawJson = exportSaveJson(state, "mid-choice", "2026-11-27T00:00:00.000Z");
    const restored = importSaveJson(rawJson, world);
    expect(restored.kind).toBe("ok");
    if (restored.kind !== "ok") {
      return;
    }

    expect(restored.state.phase).toEqual(state.phase);
    expect(restored.state.rng).toEqual(state.rng);

    const directResolve = step(
      state,
      { kind: "choose", encounterId: active.encounterId, choiceId: chosenId },
      world
    );
    const restoredResolve = step(
      restored.state,
      { kind: "choose", encounterId: active.encounterId, choiceId: chosenId },
      world
    );
    expect(directResolve).toEqual(restoredResolve);
  });

  it("LIFE-05: identical start with different childhood activities diverges skills and 18yo opportunities without guaranteeing jobs", () => {
    const runPath = (activityFocus: "study" | "workshop") => {
      let state = initialize("life-05-same-origin", world);
    const setRes = step(
      state,
      {
        kind: "set-policy",
        policy: { savingsFocus: "balanced", activityFocus, careerFocus: "steady" }
      },
      world
    );
      if (setRes.kind === "accepted") {
        state = setRes.transition.state;
      }
      return advanceToAgeMonths(state, 216);
    };

    const studyAdult = runPath("study");
    const workshopAdult = runPath("workshop");
    const studyPlayer = studyAdult.characters[studyAdult.playerId];
    const workshopPlayer = workshopAdult.characters[workshopAdult.playerId];

    expect(studyPlayer).toBeDefined();
    expect(workshopPlayer).toBeDefined();
    if (studyPlayer === undefined || workshopPlayer === undefined) {
      return;
    }

    expect(studyPlayer.skills["literacy"] ?? 0).toBeGreaterThan(
      workshopPlayer.skills["literacy"] ?? 0
    );
    expect(workshopPlayer.skills["mechanics"] ?? 0).toBeGreaterThan(
      studyPlayer.skills["mechanics"] ?? 0
    );

    const studyAdulthoodEv = studyAdult.lifeLog.find((e) => e.kind === "adulthood-reached");
    const workshopAdulthoodEv = workshopAdult.lifeLog.find((e) => e.kind === "adulthood-reached");
    if (
      studyAdulthoodEv?.kind === "adulthood-reached" &&
      workshopAdulthoodEv?.kind === "adulthood-reached"
    ) {
      expect(studyAdulthoodEv.unlockedOpportunities).toContain("academic-track");
      expect(workshopAdulthoodEv.unlockedOpportunities).toContain("apprenticeship");
    }

    // Apprenticeship or job is not guaranteed at 18
    expect(workshopPlayer.employment.kind).toBe("unemployed");
  });

  it("M3: supports explicit loan, benefits application, housing upgrade, and savings deposit for adults", () => {
    let state = advanceToAgeMonths(initialize("m3-actions-seed", world), 220);
    if (state.phase.kind === "awaiting-choice") {
      const choice = state.phase.encounter.availableChoiceIds[0];
      if (choice !== undefined) {
        const res = step(
          state,
          { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: choice },
          world
        );
        if (res.kind === "accepted") {
          state = res.transition.state;
        }
      }
    }
    if (state.phase.kind !== "advancing") {
      return;
    }

    const loanRes = step(state, { kind: "perform-action", action: "take-loan" }, world);
    expect(loanRes.kind).toBe("accepted");
    if (loanRes.kind !== "accepted") {
      return;
    }
    state = loanRes.transition.state;
    const afterLoanPlayer = state.characters[state.playerId];
    expect(afterLoanPlayer?.debts).toHaveLength(1);
    expect(afterLoanPlayer?.cashCents).toBeGreaterThanOrEqual(100000);

    // Second loan rejected cleanly
    const secondLoan = step(state, { kind: "perform-action", action: "take-loan" }, world);
    expect(secondLoan).toEqual({ kind: "rejected", reason: "loan-limit-reached" });

    const upgradeRes = step(state, { kind: "perform-action", action: "upgrade-housing" }, world);
    expect(upgradeRes.kind).toBe("accepted");
    if (upgradeRes.kind === "accepted") {
      state = upgradeRes.transition.state;
      expect(state.characters[state.playerId]?.housingTier).toBe("studio-rental");
    }

    const benRes = step(state, { kind: "perform-action", action: "apply-benefits" }, world);
    expect(benRes.kind).toBe("accepted");
  });

  it("M4: supports adult regional migration along valid routes and reactivates dormant authored NPCs", () => {
    let state = advanceToAgeMonths(initialize("m4-move-seed", world), 220);
    if (state.phase.kind === "awaiting-choice") {
      const choice = state.phase.encounter.availableChoiceIds[0];
      if (choice !== undefined) {
        const res = step(
          state,
          { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: choice },
          world
        );
        if (res.kind === "accepted") {
          state = res.transition.state;
        }
      }
    }
    if (state.phase.kind !== "advancing") {
      return;
    }

    const player = state.characters[state.playerId];
    if (player === undefined) {
      return;
    }

    // Invalid direct route from Port Gellhorn to Mount Kalaga should be rejected cleanly
    const invalidMove = step(
      state,
      { kind: "move-region", toRegionId: asRegionId("mount-kalaga") },
      world
    );
    expect(invalidMove).toEqual({ kind: "rejected", reason: "invalid-route" });

    // Fund move to Vice City and execute migration
    const fundedState: GameState = {
      ...state,
      characters: {
        ...state.characters,
        [player.id]: {
          ...player,
          regionId: asRegionId("port-gellhorn"),
          cashCents: asCents(150000)
        }
      }
    };
    const validMove = step(
      fundedState,
      { kind: "move-region", toRegionId: asRegionId("vice-city") },
      world
    );
    expect(validMove.kind).toBe("accepted");
    if (validMove.kind !== "accepted") {
      return;
    }
    const movedPlayer = validMove.transition.state.characters[player.id];
    expect(movedPlayer?.regionId).toBe("vice-city");
    const vcNpc = validMove.transition.state.characters["char-authored-vc-supervisor"];
    expect(vcNpc?.resolution).not.toBe("dormant");
  });

  it("END-01: terminal state blocks advance and headless CLI runs deterministically", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0),
        (seed) => {
          const cliRunA = runHeadlessLife(seed, "first-choice", world);
          const cliRunB = runHeadlessLife(seed, "first-choice", world);
          expect(cliRunA).toEqual(cliRunB);
          expect(cliRunA.phase.kind).toBe("ended");

          const postDeathAdvance = step(cliRunA, { kind: "advance", maxMonths: 1 }, world);
          expect(postDeathAdvance).toEqual({ kind: "rejected", reason: "ended" });

          const postDeathPolicy = step(
            cliRunA,
            {
              kind: "set-policy",
              policy: {
                savingsFocus: "frugal",
                activityFocus: "balanced",
                careerFocus: "steady"
              }
            },
            world
          );
          expect(postDeathPolicy).toEqual({ kind: "rejected", reason: "ended" });
        }
      ),
      { numRuns: 15 }
    );
  });

  it("D1: eliminates alphabetical ID preemption bias via order-invariant weighted encounter selection", () => {
    const baseEnc = world.pack.encounters[0];
    if (baseEnc === undefined) {
      return;
    }
    const alpha = { ...baseEnc, id: "aaa.alpha-event", monthlyProbability: 0.5, weight: 1.0 };
    const omega = { ...baseEnc, id: "zzz.omega-event", monthlyProbability: 0.5, weight: 1.0 };

    let alphaCount = 0;
    let omegaCount = 0;
    for (let i = 0; i < 400; i += 1) {
      const rng = createRngStreams(`fair-enc-${String(i)}`);
      const pick = selectFairWeightedEncounter([alpha, omega], "port-gellhorn", rng.encounter);
      if (pick.selected?.id === alpha.id) {
        alphaCount += 1;
      } else if (pick.selected?.id === omega.id) {
        omegaCount += 1;
      }
    }
    expect(alphaCount + omegaCount).toBeGreaterThan(110);
    const total = alphaCount + omegaCount;
    expect(alphaCount / total).toBeGreaterThan(0.38);
    expect(omegaCount / total).toBeGreaterThan(0.38);
  });

  it("D1: enforces repeatable cooldowns, scheduled follow-ups across save/restore, expiration, and all-6-region encounters", () => {
    for (const region of world.pack.regions) {
      const dedicated = world.pack.encounters.filter((e) => e.regionIds?.includes(region.id));
      expect(dedicated.length, `Missing regional encounter for ${region.id}`).toBeGreaterThanOrEqual(1);
    }

    const baseState = advanceToAgeMonths(initialize("d1-followup-seed", world), 220);
    const cleared =
      baseState.phase.kind === "awaiting-choice"
        ? step(
            baseState,
            {
              kind: "choose",
              encounterId: baseState.phase.encounter.encounterId,
              choiceId: baseState.phase.encounter.availableChoiceIds[0] ?? asChoiceId("skip")
            },
            world
          )
        : { kind: "accepted" as const, transition: { state: baseState } };
    if (cleared.kind !== "accepted") {
      return;
    }
    const advState = cleared.transition.state;
    const player = advState.characters[advState.playerId];
    if (player === undefined) {
      return;
    }
    const clinicEnc = world.encountersById.get("pg.adult.clinic-care");
    if (clinicEnc === undefined) {
      return;
    }
    const withClinic: GameState = {
      ...advState,
      characters: {
        ...advState.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(200000),
          health: {
            condition: "acute-illness",
            functionalCapacity: 0.65,
            recoveryMonthsRemaining: 3,
            monthlyMedicalCostCents: asCents(85000)
          }
        }
      },
      phase: {
        kind: "awaiting-choice",
        encounter: {
          instanceId: asEncounterInstanceId("enc-clinic-test"),
          encounterId: asEncounterId("pg.adult.clinic-care"),
          presentedMonth: advState.currentMonth,
          narrativeKey: clinicEnc.narrativeKey,
          participantIds: [player.id],
          availableChoiceIds: [asChoiceId("treat-at-clinic"), asChoiceId("push-through")],
          unavailableChoices: []
        }
      },
      encounterCooldownUntilMonth: {
        "pg.adult.clinic-care": (advState.currentMonth + 6) as typeof advState.currentMonth
      }
    };

    const resolved = step(
      withClinic,
      {
        kind: "choose",
        encounterId: asEncounterId("pg.adult.clinic-care"),
        choiceId: asChoiceId("treat-at-clinic")
      },
      world
    );
    expect(resolved.kind).toBe("accepted");
    if (resolved.kind !== "accepted") {
      return;
    }
    expect(resolved.transition.state.scheduledEncounters.length).toBe(1);
    expect(resolved.transition.state.scheduledEncounters[0]?.encounterId).toBe(
      "pg.adult.clinic-followup"
    );

    // Scheduled follow-up & cooldown survive save/restore round-trip cleanly
    const json = exportSaveJson(resolved.transition.state, "d1-slot", "2026-11-27T00:00:00.000Z");
    const restored = importSaveJson(json, world);
    expect(restored.kind).toBe("ok");
    if (restored.kind !== "ok") {
      return;
    }
    expect(restored.state.scheduledEncounters).toEqual(resolved.transition.state.scheduledEncounters);
    expect(restored.state.encounterCooldownUntilMonth).toEqual(
      resolved.transition.state.encounterCooldownUntilMonth
    );

    // Advance 3 months and verify scheduled follow-up encounter presents deterministically
    let cur = restored.state;
    let sawFollowup = false;
    for (let m = 0; m < 4; m += 1) {
      if (cur.phase.kind === "awaiting-choice") {
        if (cur.phase.encounter.encounterId === "pg.adult.clinic-followup") {
          sawFollowup = true;
          break;
        }
        const c = cur.phase.encounter.availableChoiceIds[0];
        if (c !== undefined) {
          const rc = step(
            cur,
            { kind: "choose", encounterId: cur.phase.encounter.encounterId, choiceId: c },
            world
          );
          if (rc.kind === "accepted") {
            cur = rc.transition.state;
          }
        }
      } else {
        const ra = step(cur, { kind: "advance", maxMonths: 1 }, world);
        if (ra.kind === "accepted") {
          cur = ra.transition.state;
          if (
            cur.phase.kind === "awaiting-choice" &&
            cur.phase.encounter.encounterId === "pg.adult.clinic-followup"
          ) {
            sawFollowup = true;
            break;
          }
        }
      }
    }
    expect(sawFollowup).toBe(true);

    // Past-expiry scheduled encounter prunes cleanly on advance without triggering
    const expiredState: GameState = {
      ...resolved.transition.state,
      scheduledEncounters: [
        {
          encounterId: asEncounterId("pg.adult.clinic-followup"),
          triggerMonth: advState.currentMonth,
          expiresMonth: advState.currentMonth
        }
      ]
    };
    const afterExpiry = step(expiredState, { kind: "advance", maxMonths: 1 }, world);
    expect(afterExpiry.kind).toBe("accepted");
    if (afterExpiry.kind === "accepted") {
      expect(afterExpiry.transition.state.scheduledEncounters).toHaveLength(0);
      expect(validateGameState(afterExpiry.transition.state, world)).toEqual([]);
    }
  });
});
