import { describe, expect, it } from "vitest";
import { loadDefaultWorld, validateWorldAndCatalog } from "../../src/content/worldLoader.js";
import {
  addMonths,
  asCents,
  asCharacterId,
  asChoiceId,
  asEncounterId,
  asEncounterInstanceId,
  asHouseholdId,
  asRegionId
} from "../../src/domain/types.js";
import { exportSaveJson, importSaveJson } from "../../src/persistence/saveEnvelope.js";
import {
  DEFAULT_HEALTH_STATE,
  calculateCoResidentSupportCents,
  calculateCoResidentSupportTransfers,
  calculateCountableMonthlyIncomeCents,
  calculateDynamicOccupationWageCents,
  calculateMonthlyTimeBudget,
  calculateNetWorthCents,
  calculateOutOfPocketMedicalCostCents,
  calculateSingleAdultBaselineCostCents,
  getHousingMonthlyRentCents,
  selectEligibleOccupations,
  stepDebtContract,
  sumOutstandingDebtCents
} from "../../src/simulation/economy.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import { stepNonPlayerOrganizationLifecycle } from "../../src/simulation/population.js";
import { createRngStreams } from "../../src/simulation/prng.js";
import {
  addChildToHousehold,
  assignCharacterEmployment,
  buildIndependentAdultHousehold,
  checkEmploymentEligibility,
  createNpcCharacter,
  ensureNpcIndependentHousehold,
  mergeIntoJointHousehold,
  moveCharacterToHousehold,
  releaseCharacterOrganizationMembership,
  terminateCharacterEmployment,
  upsertRelationship
} from "../../src/simulation/transitions.js";
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };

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

function makeHealthyAdult(seed: string, targetAgeMonths = 220): GameState {
  const base = advanceToAgeMonths(initialize(seed, world), targetAgeMonths);
  if (base.phase.kind === "ended") {
    throw new Error(`Seed ${seed} died unexpectedly early`);
  }
  return base.phase.kind === "awaiting-choice"
    ? { ...base, phase: { kind: "advancing" } }
    : base;
}

describe("Audit A2: economy, training tuition, benefits re-eval, birth FPG, and conservation", () => {
  it("persists defaulted debt across subsequent months and save/restore without allowing re-borrowing", () => {
    const adult = makeHealthyAdult("a2-debt-persist", 220);
    const player = adult.characters[adult.playerId];
    if (player === undefined) {
      return;
    }

    const termRes = terminateCharacterEmployment(
      player,
      adult.organizations,
      adult.currentMonth,
      { kind: "unemployed" }
    );
    const brokeAdult: GameState = {
      ...adult,
      organizations: termRes.organizations,
      characters: {
        ...adult.characters,
        [player.id]: {
          ...termRes.character,
          cashCents: asCents(0),
          savingsAssetsCents: asCents(0)
        }
      }
    };

    const loanRes = step(brokeAdult, { kind: "perform-action", action: "take-loan" }, world);
    expect(loanRes.kind).toBe("accepted");
    if (loanRes.kind !== "accepted") {
      return;
    }

    let state = loanRes.transition.state;
    const pWithLoan = state.characters[state.playerId];
    if (pWithLoan === undefined) {
      return;
    }
    state = {
      ...state,
      characters: {
        ...state.characters,
        [pWithLoan.id]: { ...pWithLoan, cashCents: asCents(0) }
      }
    };

    for (let m = 0; m < 5; m += 1) {
      if (state.phase.kind === "awaiting-choice") {
        const c = state.phase.encounter.availableChoiceIds[0];
        if (c === undefined) {
          break;
        }
        const cr = step(
          state,
          { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: c },
          world
        );
        if (cr.kind === "accepted") {
          state = cr.transition.state;
        }
      }
      if (state.phase.kind !== "advancing") {
        break;
      }
      const adv = step(state, { kind: "advance", maxMonths: 1 }, world);
      if (adv.kind !== "accepted") {
        break;
      }
      state = adv.transition.state;
      const curP = state.characters[state.playerId];
      if (curP !== undefined && state.phase.kind === "advancing") {
        state = {
          ...state,
          characters: {
            ...state.characters,
            [curP.id]: { ...curP, cashCents: asCents(0) }
          }
        };
      }
    }

    if (state.phase.kind === "ended") {
      return;
    }
    const afterDefaultPlayer = state.characters[state.playerId];
    expect(afterDefaultPlayer?.debts[0]?.status).toBe("defaulted");
    expect(afterDefaultPlayer?.debts[0]?.remainingCents).toBeGreaterThan(0);

    const json = exportSaveJson(state, "debt-default", "2026-11-27T00:00:00.000Z");
    const restored = importSaveJson(json, world);
    expect(restored.kind).toBe("ok");
    if (restored.kind !== "ok") {
      return;
    }
    const cleanRestored: GameState =
      restored.state.phase.kind === "awaiting-choice"
        ? { ...restored.state, phase: { kind: "advancing" } }
        : restored.state;
    expect(cleanRestored.characters[cleanRestored.playerId]?.debts[0]?.status).toBe("defaulted");
    expect(
      step(cleanRestored, { kind: "perform-action", action: "take-loan" }, world)
    ).toEqual({ kind: "rejected", reason: "loan-limit-reached" });
  });

  it("matches birth FPG family size and cash income across all family births and supports 0/negative income", () => {
    for (let i = 0; i < 80; i += 1) {
      const state = initialize(`a2-birth-fpg-${String(i)}`, world);
      expect(validateGameState(state, world)).toEqual([]);
      const player = state.characters[state.playerId];
      const hh = player !== undefined ? state.households[player.householdId] : undefined;
      expect(player).toBeDefined();
      expect(hh).toBeDefined();
      if (player === undefined || hh === undefined) {
        return;
      }
      if (player.birthContext.kind === "family") {
        expect(player.birthContext.familySize).toBe(hh.memberIds.length);
        expect(player.birthContext.annualHouseholdIncomeCents).toBe(
          (hh.monthlyIncomeCents as number) * 12
        );
        expect(player.birthContext.annualHouseholdIncomeCents).toBeLessThan(
          player.birthContext.fpgThresholdCents
        );
      }
    }

    expect(() =>
      validateWorldAndCatalog(
        {
          ...worldPackJson,
          birthStrata: worldPackJson.birthStrata.map((s) =>
            s.id === "vc-service-family" ? { ...s, guardianMonthlyIncomeCents: 155000 } : s
          )
        },
        koCatalogJson
      )
    ).toThrow(/FPG/);

    const zeroNegWorld = validateWorldAndCatalog(
      {
        ...worldPackJson,
        birthStrata: [
          {
            id: "test-neg-income",
            weight: 1.0,
            originKind: "family",
            regionId: "port-gellhorn",
            familySize: 3,
            guardianCount: 1,
            siblingCountMin: 1,
            siblingCountMax: 1,
            housingTypeKey: "housing.rental.small",
            annualIncomeRatioToFpg: -0.1,
            guardianMonthlyIncomeCents: -10000,
            initialHouseholdCashCents: 0,
            classification: "designed"
          }
        ]
      },
      koCatalogJson
    );
    const negStart = initialize("neg-birth-seed", zeroNegWorld);
    expect(validateGameState(negStart, zeroNegWorld)).toEqual([]);
    const negStep = step(negStart, { kind: "advance", maxMonths: 1 }, zeroNegWorld);
    expect(negStep.kind).toBe("accepted");
    if (negStep.kind === "accepted") {
      expect(validateGameState(negStep.transition.state, zeroNegWorld)).toEqual([]);
      const hh = negStep.transition.state.households["hh-origin"];
      expect(hh?.cashCents).toBe(asCents(0));
      expect(hh?.arrearsCents).toBeGreaterThan(0);
    }
  });

  it("charges monthly training tuition including final month, pauses/drops on nonpayment, and interrupts on incarceration", () => {
    const adult = makeHealthyAdult("a2-training-tuition", 240);
    const player = adult.characters[adult.playerId];
    if (player === undefined) {
      return;
    }

    const enrolled: GameState = {
      ...adult,
      characters: {
        ...adult.characters,
        [player.id]: {
          ...player,
          employment: { kind: "unemployed" },
          cashCents: asCents(2000000),
          savingsAssetsCents: asCents(0),
          arrearsCents: asCents(0),
          benefits: {
            foodAssistanceActive: false,
            healthSubsidyActive: false,
            independentLivingSupportActive: false
          },
          training: {
            programId: "prog.auto-tech",
            remainingMonths: 6,
            monthlyTuitionCents: asCents(25000),
            missedPaymentMonths: 0
          }
        }
      }
    };

    let state = enrolled;
    let totalPaidMonths = 0;
    for (let m = 0; m < 6; m += 1) {
      if (state.phase.kind === "awaiting-choice") {
        state = { ...state, phase: { kind: "advancing" } };
      }
      const beforePlayer = state.characters[state.playerId];
      if (beforePlayer === undefined) {
        return;
      }
      const cashBefore = beforePlayer.cashCents as number;
      const adv = step(state, { kind: "advance", maxMonths: 1 }, world);
      expect(adv.kind).toBe("accepted");
      if (adv.kind !== "accepted") {
        return;
      }
      state = adv.transition.state;
      if (state.phase.kind === "ended") {
        return;
      }
      totalPaidMonths += 1;
      const afterPlayer = state.characters[state.playerId];
      expect(afterPlayer).toBeDefined();
      if (afterPlayer === undefined) {
        return;
      }
      expect(cashBefore - (afterPlayer.cashCents as number)).toBeGreaterThanOrEqual(25000);
      // Training only completes on the 6th paid month, not before
      if (m < 5) {
        expect(afterPlayer.training?.remainingMonths).toBe(5 - m);
      }
    }
    expect(totalPaidMonths).toBe(6);
    expect(state.characters[state.playerId]?.training).toBeNull();
    expect(state.characters[state.playerId]?.credentials).toContain("cred.auto-tech");

    // Incarceration interrupts active training
    const jailedStudent: GameState = {
      ...adult,
      characters: {
        ...adult.characters,
        [player.id]: {
          ...player,
          employment: { kind: "unemployed" },
          incarceratedMonthsRemaining: 2,
          training: {
            programId: "prog.auto-tech",
            remainingMonths: 4,
            monthlyTuitionCents: asCents(25000),
            missedPaymentMonths: 0
          }
        }
      }
    };
    const jailedAdv = step(jailedStudent, { kind: "advance", maxMonths: 1 }, world);
    expect(jailedAdv.kind).toBe("accepted");
    if (jailedAdv.kind === "accepted" && jailedAdv.transition.state.phase.kind !== "ended") {
      expect(jailedAdv.transition.state.characters[player.id]?.training).toBeNull();
      expect(
        jailedAdv.transition.events.some(
          (e) => e.kind === "training-interrupted" && e.reason === "incarcerated"
        )
      ).toBe(true);
    }

    const brokeStudent: GameState = {
      ...adult,
      characters: {
        ...adult.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(0),
          savingsAssetsCents: asCents(0),
          employment: { kind: "unemployed" },
          training: {
            programId: "prog.auto-tech",
            remainingMonths: 4,
            monthlyTuitionCents: asCents(25000),
            missedPaymentMonths: 0
          }
        }
      }
    };
    const miss1 = step(brokeStudent, { kind: "advance", maxMonths: 1 }, world);
    expect(miss1.kind).toBe("accepted");
    if (miss1.kind === "accepted" && miss1.transition.state.phase.kind !== "ended") {
      const p1 = miss1.transition.state.characters[player.id];
      expect(p1?.training?.remainingMonths).toBe(4);
      expect(p1?.training?.missedPaymentMonths).toBe(1);

      const cleanMiss1: GameState =
        miss1.transition.state.phase.kind === "awaiting-choice"
          ? { ...miss1.transition.state, phase: { kind: "advancing" } }
          : miss1.transition.state;
      const miss2 = step(cleanMiss1, { kind: "advance", maxMonths: 1 }, world);
      expect(miss2.kind).toBe("accepted");
      if (miss2.kind === "accepted" && miss2.transition.state.phase.kind !== "ended") {
        expect(miss2.transition.state.characters[player.id]?.training).toBeNull();
        expect(
          miss2.transition.events.some(
            (e) => e.kind === "training-interrupted" && e.reason === "unpaid-tuition"
          )
        ).toBe(true);
      }
    }
  });

  it("re-evaluates and terminates benefits when age, training, or business/wage income exceeds eligibility", () => {
    const adult = makeHealthyAdult("a2-benefits-reeval", 217);
    const player = adult.characters[adult.playerId];
    if (player === undefined) {
      return;
    }

    const fosterStudent: GameState = {
      ...adult,
      characters: {
        ...adult.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(500000),
          employment: { kind: "unemployed" },
          carePlacement: {
            kind: "independent-adult",
            exitedMonth: adult.currentMonth,
            hadOutOfHomeCare: true
          },
          training: {
            programId: "prog.auto-tech",
            remainingMonths: 1,
            monthlyTuitionCents: asCents(25000),
            missedPaymentMonths: 0
          }
        }
      }
    };

    const applied = step(fosterStudent, { kind: "perform-action", action: "apply-benefits" }, world);
    expect(applied.kind).toBe("accepted");
    if (applied.kind !== "accepted") {
      return;
    }
    expect(applied.transition.state.characters[player.id]?.benefits).toEqual({
      foodAssistanceActive: true,
      healthSubsidyActive: true,
      independentLivingSupportActive: true
    });

    const afterGrad = step(applied.transition.state, { kind: "advance", maxMonths: 1 }, world);
    expect(afterGrad.kind).toBe("accepted");
    if (afterGrad.kind !== "accepted" || afterGrad.transition.state.phase.kind === "ended") {
      return;
    }
    const postGradPlayer = afterGrad.transition.state.characters[player.id];
    expect(postGradPlayer?.training).toBeNull();
    expect(postGradPlayer?.benefits.independentLivingSupportActive).toBe(false);
    if (postGradPlayer === undefined) {
      return;
    }

    const bizOwner: GameState = {
      ...(afterGrad.transition.state.phase.kind === "awaiting-choice"
        ? { ...afterGrad.transition.state, phase: { kind: "advancing" } }
        : afterGrad.transition.state),
      characters: {
        ...afterGrad.transition.state.characters,
        [player.id]: {
          ...postGradPlayer,
          business: {
            id: "biz-1",
            nameKey: "business.pg.harbor-repair",
            cashCents: asCents(300000),
            monthlyBaseRevenueCents: asCents(500000),
            monthlyOperatingCostCents: asCents(200000),
            active: true
          }
        }
      }
    };
    const bizBen = step(bizOwner, { kind: "perform-action", action: "apply-benefits" }, world);
    expect(bizBen.kind).toBe("accepted");
    if (bizBen.kind === "accepted") {
      expect(bizBen.transition.state.characters[player.id]?.benefits).toEqual({
        foodAssistanceActive: false,
        healthSubsidyActive: false,
        independentLivingSupportActive: false
      });
    }
  });

  it("conserves cash/arrears without clamping, supports savings withdrawal, and liquidates owned housing", () => {
    const adult = makeHealthyAdult("a2-conservation", 245);
    const player = adult.characters[adult.playerId];
    if (player === undefined) {
      return;
    }

    const fineEncounterState: GameState = {
      ...adult,
      characters: {
        ...adult.characters,
        [player.id]: {
          ...player,
          cashCents: asCents(10000),
          arrearsCents: asCents(0),
          savingsAssetsCents: asCents(120000)
        }
      },
      phase: {
        kind: "awaiting-choice",
        encounter: {
          instanceId: asEncounterInstanceId("enc-fine-test"),
          encounterId: asEncounterId("pg.adult.car-or-clinic-bill"),
          presentedMonth: adult.currentMonth,
          narrativeKey: "encounter.pg.adult.car-or-clinic-bill.body",
          participantIds: [player.id],
          availableChoiceIds: [asChoiceId("pay-full-now")],
          unavailableChoices: []
        }
      }
    };
    const fineRes = step(
      fineEncounterState,
      {
        kind: "choose",
        encounterId: asEncounterId("pg.adult.car-or-clinic-bill"),
        choiceId: asChoiceId("pay-full-now")
      },
      world
    );
    expect(fineRes.kind).toBe("accepted");
    if (fineRes.kind !== "accepted") {
      return;
    }
    const afterFine = fineRes.transition.state.characters[player.id];
    expect(afterFine?.cashCents).toBe(asCents(0));
    expect(afterFine?.arrearsCents).toBe(asCents(35000));
    const resolvedEv = fineRes.transition.events.find((e) => e.kind === "choice-resolved");
    expect(resolvedEv?.kind === "choice-resolved" ? resolvedEv.cashDeltaCents : null).toBe(
      asCents(-10000)
    );
    expect(fineRes.transition.events.some((e) => e.kind === "arrears-incurred")).toBe(true);

    const withdrawn = step(
      fineRes.transition.state,
      { kind: "perform-action", action: "withdraw-savings" },
      world
    );
    expect(withdrawn.kind).toBe("accepted");
    if (withdrawn.kind !== "accepted") {
      return;
    }
    const afterWithdraw = withdrawn.transition.state.characters[player.id];
    expect(afterWithdraw?.cashCents).toBe(asCents(50000));
    expect(afterWithdraw?.savingsAssetsCents).toBe(asCents(70000));
    if (afterWithdraw === undefined) {
      return;
    }

    const homeowner: GameState = {
      ...withdrawn.transition.state,
      characters: {
        ...withdrawn.transition.state.characters,
        [player.id]: {
          ...afterWithdraw,
          housingTier: "owned-home",
          cashCents: asCents(10000)
        }
      }
    };
    const downgraded = step(
      homeowner,
      { kind: "perform-action", action: "downgrade-housing" },
      world
    );
    expect(downgraded.kind).toBe("accepted");
    if (downgraded.kind === "accepted") {
      expect(downgraded.transition.state.characters[player.id]?.housingTier).toBe("one-bedroom");
      expect(downgraded.transition.state.characters[player.id]?.cashCents).toBe(asCents(1210000));
    }
  });

  it("C1: enforces competing monthly time budget across work, business, training, care, and recovery", () => {
    const adult = makeHealthyAdult("c1-time-budget", 252);
    const p = adult.characters[adult.playerId];
    const hh = p !== undefined ? adult.households[p.householdId] : undefined;
    if (p === undefined || hh === undefined) {
      return;
    }

    const unemployedP = { ...p, employment: { kind: "unemployed" as const } };
    const freeBudget = calculateMonthlyTimeBudget(unemployedP, hh, adult.characters, adult.currentMonth);
    expect(freeBudget.usedHours).toBe(0);
    expect(freeBudget.remainingHours).toBe(240);
    expect(freeBudget.discretionaryFactor).toBe(1);

    const releasedOrg = terminateCharacterEmployment(p, adult.organizations, adult.currentMonth, {
      kind: "unemployed"
    });
    const busyPlayer = {
      ...releasedOrg.character,
      cashCents: asCents(150000),
      employment: {
        kind: "employed" as const,
        occupationId: "port-part-time",
        employerNameKey: "employer.pg.harbor-mart",
        monthlyWageCents: asCents(145000),
        startedMonth: adult.currentMonth
      },
      business: {
        id: "biz-c1",
        nameKey: "business.pg.harbor-repair",
        cashCents: asCents(50000),
        monthlyBaseRevenueCents: asCents(120000),
        monthlyOperatingCostCents: asCents(90000),
        active: true
      },
      training: {
        programId: "prog.auto-tech",
        remainingMonths: 6,
        monthlyTuitionCents: asCents(25000),
        missedPaymentMonths: 0
      },
      health: {
        condition: "chronic-strain" as const,
        functionalCapacity: 0.72,
        recoveryMonthsRemaining: 4,
        monthlyMedicalCostCents: asCents(18000)
      }
    };
    const busyBudget = calculateMonthlyTimeBudget(busyPlayer, hh, adult.characters, adult.currentMonth);
    expect(busyBudget.workHours).toBe(160);
    expect(busyBudget.businessHours).toBe(50);
    expect(busyBudget.trainingHours).toBe(60);
    expect(busyBudget.recoveryHours).toBe(30);
    expect(busyBudget.usedHours).toBe(300);
    expect(busyBudget.overbookedHours).toBe(60);
    expect(busyBudget.businessCapacityFactor).toBeLessThan(0.7);
    expect(busyBudget.discretionaryFactor).toBe(0);

    // Overbooked training progresses half as fast across consecutive months (odd month paused)
    const busyState: GameState = {
      ...adult,
      organizations: releasedOrg.organizations,
      characters: { ...adult.characters, [p.id]: busyPlayer }
    };
    let pausedMonths = 0;
    let cur = busyState;
    for (let m = 0; m < 2; m += 1) {
      if (cur.phase.kind === "advancing") {
        const beforeRem = cur.characters[p.id]?.training?.remainingMonths;
        const r = step(cur, { kind: "advance", maxMonths: 1 }, world);
        if (r.kind === "accepted") {
          cur = r.transition.state;
          const afterRem = cur.characters[p.id]?.training?.remainingMonths;
          if (beforeRem !== undefined && afterRem === beforeRem) {
            pausedMonths += 1;
          }
        }
      }
    }
    expect(pausedMonths).toBeGreaterThanOrEqual(1);
    expect(validateGameState(cur, world)).toEqual([]);
  });

  it("C1: prioritize-training trades short-term tuition & foregone wages for credentialed skilled employment", () => {
    const start = makeHealthyAdult("c1-prioritize-training", 220);
    const p = start.characters[start.playerId];
    if (p === undefined) {
      return;
    }
    const termed = terminateCharacterEmployment(p, start.organizations, start.currentMonth, {
      kind: "unemployed"
    });

    const prepared: GameState = {
      ...start,
      organizations: termed.organizations,
      characters: {
        ...start.characters,
        [p.id]: {
          ...termed.character,
          educationStage: "graduated",
          health: {
            condition: "healthy",
            functionalCapacity: 1.0,
            recoveryMonthsRemaining: 0,
            monthlyMedicalCostCents: asCents(0)
          },
          cashCents: asCents(1000000),
          arrearsCents: asCents(0),
          training: null,
          credentials: [],
          skills: { mechanics: 0.2, literacy: 0.1 }
        }
      }
    };

    const trainPolicy = step(
      prepared,
      {
        kind: "set-policy",
        policy: { savingsFocus: "balanced", activityFocus: "balanced", careerFocus: "prioritize-training" }
      },
      world
    );
    const jobPolicy = step(
      prepared,
      {
        kind: "set-policy",
        policy: { savingsFocus: "balanced", activityFocus: "balanced", careerFocus: "auto-job-search" }
      },
      world
    );
    expect(trainPolicy.kind).toBe("accepted");
    expect(jobPolicy.kind).toBe("accepted");
    if (trainPolicy.kind !== "accepted" || jobPolicy.kind !== "accepted") {
      return;
    }

    const advanceMonths = (initial: GameState, months: number): GameState => {
      let s = initial;
      const targetMonth = (initial.currentMonth as number) + months;
      let guard = 0;
      while ((s.currentMonth as number) < targetMonth && s.phase.kind !== "ended" && guard < 100) {
        guard += 1;
        if (s.phase.kind === "awaiting-choice") {
          const c = s.phase.encounter.availableChoiceIds[0];
          if (c !== undefined) {
            const r = step(
              s,
              { kind: "choose", encounterId: s.phase.encounter.encounterId, choiceId: c },
              world
            );
            if (r.kind === "accepted") {
              s = r.transition.state;
            }
          }
        } else {
          const r = step(s, { kind: "advance", maxMonths: 1 }, world);
          if (r.kind === "accepted") {
            s = r.transition.state;
          }
        }
      }
      return s;
    };

    // Short horizon (3 simulated months): training pays tuition without wages, so auto-job-search holds more cash
    const trainShort = advanceMonths(trainPolicy.transition.state, 3);
    const jobShort = advanceMonths(jobPolicy.transition.state, 3);
    const trainCashShort = trainShort.characters[p.id]?.cashCents ?? asCents(0);
    const jobCashShort = jobShort.characters[p.id]?.cashCents ?? asCents(0);
    expect(jobCashShort).toBeGreaterThan(trainCashShort);
    expect(trainShort.characters[p.id]?.training).not.toBeNull();

    // Longer horizon (10 total simulated months): training finishes credential & unlocks higher-wage job
    const trainLong = advanceMonths(trainShort, 7);
    const jobLong = advanceMonths(jobShort, 7);
    const trainedP = trainLong.characters[p.id];
    const jobP = jobLong.characters[p.id];
    expect(trainedP?.credentials.length ?? 0).toBeGreaterThan(jobP?.credentials.length ?? 0);
    if (trainedP?.employment.kind === "employed" && jobP?.employment.kind === "employed") {
      expect(trainedP.employment.monthlyWageCents).toBeGreaterThanOrEqual(
        jobP.employment.monthlyWageCents
      );
    }
    expect(validateGameState(trainLong, world)).toEqual([]);
  });

  it("C2: high school hardship risks left-early dropout, blocks diploma jobs, and recovers via prog.ged", () => {
    const start = advanceToAgeMonths(initialize("c2-edu-ged", world), 196);
    const p = start.characters[start.playerId];
    const hh = p !== undefined ? start.households[p.householdId] : undefined;
    if (p === undefined || hh === undefined) {
      return;
    }

    const distressed: GameState = {
      ...start,
      households: {
        ...start.households,
        [hh.id]: {
          ...hh,
          arrearsCents: asCents(550000),
          cashCents: asCents(0)
        }
      },
      characters: {
        ...start.characters,
        [p.id]: {
          ...p,
          educationStage: "high",
          health: {
            condition: "acute-illness",
            functionalCapacity: 0.6,
            recoveryMonthsRemaining: 3,
            monthlyMedicalCostCents: asCents(85000)
          }
        }
      }
    };

    // Sweep multiple seeds during ages 16-17 to observe deterministic dropout & event emission
    let observedLeftEarly = false;
    for (let i = 0; i < 40 && !observedLeftEarly; i += 1) {
      let s: GameState = {
        ...distressed,
        rng: createRngStreams(`c2-drop-${String(i)}`)
      };
      for (let m = 0; m < 12 && !observedLeftEarly; m += 1) {
        if (s.phase.kind === "awaiting-choice") {
          const c = s.phase.encounter.availableChoiceIds[0];
          if (c !== undefined) {
            const rc = step(s, { kind: "choose", encounterId: s.phase.encounter.encounterId, choiceId: c }, world);
            if (rc.kind === "accepted") {
              s = rc.transition.state;
            }
          }
        } else {
          const r = step(s, { kind: "advance", maxMonths: 1 }, world);
          if (r.kind === "accepted") {
            s = r.transition.state;
            if (
              s.characters[p.id]?.educationStage === "left-early" &&
              r.transition.events.some((e) => e.kind === "education-changed" && e.stage === "left-early")
            ) {
              observedLeftEarly = true;
            }
          }
        }
      }
    }
    expect(observedLeftEarly).toBe(true);

    // Adult left-early cannot access high-school-requiring jobs until completing prog.ged
    const adult = makeHealthyAdult("c2-ged-recovery", 225);
    const ap = adult.characters[adult.playerId];
    if (ap === undefined) {
      return;
    }
    const termed = terminateCharacterEmployment(ap, adult.organizations, adult.currentMonth, {
      kind: "unemployed"
    });
    const leftEarlyPlayer = {
      ...termed.character,
      educationStage: "left-early" as const,
      credentials: ["cred.office-admin"],
      skills: { retail: 0.2, literacy: 0.2 }
    };
    const jobsBeforeGed = selectEligibleOccupations(world.pack.occupations, leftEarlyPlayer);
    expect(jobsBeforeGed.some((o) => o.id === "port-account-clerk")).toBe(false);

    const adultPrep: GameState = {
      ...adult,
      organizations: termed.organizations,
      characters: {
        ...adult.characters,
        [ap.id]: {
          ...leftEarlyPlayer,
          employment: { kind: "unemployed" },
          cashCents: asCents(1000000),
          arrearsCents: asCents(0),
          training: null,
          credentials: []
        }
      },
      policy: {
        savingsFocus: "balanced",
        activityFocus: "balanced",
        careerFocus: "prioritize-training"
      }
    };

    let cur = adultPrep;
    const targetMonth = (adultPrep.currentMonth as number) + 8;
    let gedCompleted = false;
    let guard = 0;
    while ((cur.currentMonth as number) < targetMonth && cur.phase.kind !== "ended" && guard < 80) {
      guard += 1;
      if (cur.phase.kind === "awaiting-choice") {
        const c = cur.phase.encounter.availableChoiceIds[0];
        if (c !== undefined) {
          const rc = step(cur, { kind: "choose", encounterId: cur.phase.encounter.encounterId, choiceId: c }, world);
          if (rc.kind === "accepted") {
            cur = rc.transition.state;
          }
        }
      } else {
        const r = step(cur, { kind: "advance", maxMonths: 1 }, world);
        if (r.kind === "accepted") {
          cur = r.transition.state;
          if (
            r.transition.events.some(
              (e) =>
                e.kind === "education-changed" &&
                e.stage === "graduated" &&
                e.reason === "ged-completed"
            )
          ) {
            gedCompleted = true;
          }
        }
      }
    }
    expect(gedCompleted).toBe(true);
    expect(cur.characters[ap.id]?.educationStage).toBe("graduated");
    expect(cur.characters[ap.id]?.credentials).toContain("cred.ged");
    expect(validateGameState(cur, world)).toEqual([]);
  });

  it("C2: sustained rent arrears triggers involuntary eviction and netWorth tracks debt/housing explicitly", () => {
    const start = makeHealthyAdult("c2-eviction", 220);
    const p = start.characters[start.playerId];
    const reg = world.regionsById.get(p?.regionId ?? "port-gellhorn");
    if (p === undefined || reg === undefined) {
      return;
    }

    const termed = terminateCharacterEmployment(p, start.organizations, start.currentMonth, {
      kind: "unemployed"
    });
    const indebtedState: GameState = {
      ...start,
      organizations: termed.organizations,
      characters: {
        ...start.characters,
        [p.id]: {
          ...termed.character,
          housingTier: "studio-rental",
          cashCents: asCents(0),
          savingsAssetsCents: asCents(0),
          arrearsCents: asCents(reg.adultMonthlyEssentialCostCents * 4)
        }
      },
      policy: {
        savingsFocus: "balanced",
        activityFocus: "balanced",
        careerFocus: "steady"
      }
    };

    const res = step(indebtedState, { kind: "advance", maxMonths: 1 }, world);
    expect(res.kind).toBe("accepted");
    if (res.kind !== "accepted") {
      return;
    }
    const afterPlayer = res.transition.state.characters[p.id];
    expect(afterPlayer?.housingTier).toBe("shared-room");
    expect(
      res.transition.events.some(
        (e) => e.kind === "housing-changed" && e.tier === "shared-room" && e.reason === "eviction"
      )
    ).toBe(true);
    expect((calculateNetWorthCents(afterPlayer ?? p) as number)).toBeLessThan(0);
    expect(validateGameState(res.transition.state, world)).toEqual([]);
  });

  it("C2: all 6 regions have employers/occupations, regional demand shifts wages & non-player orgs, and co-residents share living costs", () => {
    const state = makeHealthyAdult("c2-regional-org", 230);
    for (const region of world.pack.regions) {
      const orgsInRegion = Object.values(state.organizations).filter(
        (o) => o.regionId === region.id && o.status === "operating"
      );
      expect(orgsInRegion.length, `Missing operating org in ${region.id}`).toBeGreaterThanOrEqual(1);
    }

    const p = state.characters[state.playerId];
    const hh = p !== undefined ? state.households[p.householdId] : undefined;
    if (p === undefined || hh === undefined) {
      return;
    }
    const boomWage = calculateDynamicOccupationWageCents(200000, 1.2, p);
    const bustWage = calculateDynamicOccupationWageCents(200000, 0.8, p);
    expect(boomWage).toBeGreaterThan(bustWage);

    const closedOrg = {
      id: "org-test-reopen",
      nameKey: "employer.gr.airboat",
      regionId: p.regionId,
      origin: "authored" as const,
      resolution: "archived" as const,
      status: "closed" as const,
      capacity: 15,
      knownMemberIds: [],
      anonymousMemberCount: 0,
      classification: "designed" as const
    };
    let rng = createRngStreams("c2-reopen").npc;
    let reopened = false;
    for (let m = 0; m < 180; m += 1) {
      const stepOrg = stepNonPlayerOrganizationLifecycle(closedOrg, 1.15, rng);
      rng = stepOrg.nextRng;
      if (stepOrg.reopenedThisMonth) {
        reopened = true;
        expect(stepOrg.organization.status).toBe("operating");
        expect(stepOrg.organization.anonymousMemberCount).toBeGreaterThan(0);
        break;
      }
    }
    expect(reopened).toBe(true);

    // Co-resident employed adult partner reduces household monthly living cost
    const partnerEntry = Object.values(state.characters).find((c) => c.id !== p.id);
    if (partnerEntry !== undefined) {
      const sharedHh = {
        ...hh,
        memberIds: [p.id, partnerEntry.id],
        guardianIds: []
      };
      const charsWithEmployedPartner = {
        ...state.characters,
        [partnerEntry.id]: {
          ...partnerEntry,
          birthMonth: p.birthMonth,
          resolution: "active" as const,
          householdId: hh.id,
          survival: { kind: "alive" as const },
          incarceratedMonthsRemaining: 0,
          employment: {
            kind: "employed" as const,
            occupationId: "local-laborer",
            employerNameKey: "employer.pg.local-labor",
            monthlyWageCents: asCents(180000),
            startedMonth: state.currentMonth
          }
        }
      };
      const relief = calculateCoResidentSupportCents(
        p,
        sharedHh,
        charsWithEmployedPartner,
        140000,
        state.currentMonth
      );
      expect((relief as number)).toBeGreaterThan(0);

      const transfer = calculateCoResidentSupportTransfers(
        p,
        sharedHh,
        charsWithEmployedPartner,
        140000,
        state.currentMonth
      );
      expect(transfer).toEqual([
        {
          characterId: partnerEntry.id,
          incomeCents: asCents(157830),
          supportCents: asCents(47349)
        }
      ]);
      const currentPartner = charsWithEmployedPartner[partnerEntry.id];
      if (currentPartner === undefined) {
        return;
      }
      const secondPartnerId = asCharacterId("char-e2-second-partner");
      const secondPartner = { ...currentPartner, id: secondPartnerId };
      const twoProviderHousehold = {
        ...sharedHh,
        memberIds: [...sharedHh.memberIds, secondPartnerId]
      };
      const twoProviderTransfers = calculateCoResidentSupportTransfers(
        p,
        twoProviderHousehold,
        { ...charsWithEmployedPartner, [secondPartnerId]: secondPartner },
        100000,
        state.currentMonth
      );
      expect(twoProviderTransfers).toEqual(
        [partnerEntry.id, secondPartnerId]
          .sort((a, b) => a.localeCompare(b))
          .map((characterId) => ({
            characterId,
            incomeCents: asCents(157830),
            supportCents: asCents(20000)
          }))
      );
      expect(
        calculateCoResidentSupportTransfers(
          p,
          sharedHh,
          charsWithEmployedPartner,
          10000,
          state.currentMonth
        )[0]?.supportCents
      ).toBe(asCents(0));

      const reducedCapacityPartner = {
        ...currentPartner,
        health: {
          ...partnerEntry.health,
          condition: "chronic-strain" as const,
          functionalCapacity: 0.5,
          recoveryMonthsRemaining: 0,
          monthlyMedicalCostCents: asCents(0)
        }
      };
      const reducedCapacityTransfer = calculateCoResidentSupportTransfers(
        p,
        sharedHh,
        { ...charsWithEmployedPartner, [partnerEntry.id]: reducedCapacityPartner },
        140000,
        state.currentMonth
      );
      expect(reducedCapacityTransfer[0]?.incomeCents).toBe(asCents(83115));
      expect(reducedCapacityTransfer[0]?.supportCents).toBe(asCents(24935));

      const unemployedPartner = {
        ...currentPartner,
        employment: { kind: "unemployed" as const }
      };
      expect(
        calculateCoResidentSupportTransfers(
          p,
          sharedHh,
          { ...charsWithEmployedPartner, [partnerEntry.id]: unemployedPartner },
          140000,
          state.currentMonth
        )
      ).toEqual([]);

      const retiredPartner = {
        ...currentPartner,
        employment: {
          kind: "retired" as const,
          retiredMonth: state.currentMonth,
          monthlyPensionCents: asCents(115000)
        }
      };
      const deceasedPartner = {
        ...currentPartner,
        survival: {
          kind: "deceased" as const,
          deathMonth: state.currentMonth,
          causeKey: "death.cause.aging"
        }
      };
      for (const inactivePartner of [retiredPartner, deceasedPartner]) {
        const statusTransfer = calculateCoResidentSupportTransfers(
          p,
          sharedHh,
          { ...charsWithEmployedPartner, [partnerEntry.id]: inactivePartner },
          140000,
          state.currentMonth
        );
        if (inactivePartner.employment.kind === "retired") {
          expect(statusTransfer).toEqual([
            {
              characterId: partnerEntry.id,
              incomeCents: asCents(115000),
              supportCents: asCents(34500)
            }
          ]);
        } else {
          expect(statusTransfer).toEqual([]);
        }
      }
    }
  });

  it("E2: spouse job loss preserves the shared home and household ledger across save restore", () => {
    const initial = makeHealthyAdult("e2-co-resident-ledger", 240);
    const originalPlayer = initial.characters[initial.playerId];
    if (originalPlayer === undefined) {
      return;
    }
    const region = world.regionsById.get(originalPlayer.regionId);
    if (region === undefined) {
      return;
    }

    const playerTermination = terminateCharacterEmployment(
      originalPlayer,
      initial.organizations,
      initial.currentMonth,
      { kind: "unemployed" }
    );
    const jointHouseholdId = asHouseholdId("hh-e2-ledger");
    const spouseId = asCharacterId("char-e2-ledger-spouse");
    const player = {
      ...playerTermination.character,
      householdId: jointHouseholdId,
      cashCents: asCents(5000000),
      savingsAssetsCents: asCents(0),
      arrearsCents: asCents(0),
      debts: [],
      training: null,
      business: null,
      health: DEFAULT_HEALTH_STATE,
      benefits: {
        foodAssistanceActive: false,
        healthSubsidyActive: false,
        independentLivingSupportActive: false
      }
    };
    const spouse = createNpcCharacter({
      id: spouseId,
      name: "테스트 배우자",
      birthMonth: player.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: initial.currentMonth,
      regionId: player.regionId,
      householdId: jointHouseholdId,
      attributes: player.attributes
    });
    const spouseWage = asCents(180000);
    const employedSpouse = {
      ...spouse,
      employment: {
        kind: "employed" as const,
        occupationId: "local-laborer",
        employerNameKey: "employer.pg.local-labor",
        monthlyWageCents: spouseWage,
        startedMonth: initial.currentMonth
      }
    };
    const singleHousehold = buildIndependentAdultHousehold(
      jointHouseholdId,
      player.id,
      player.regionId,
      player.housingTier,
      asCents(region.adultMonthlyEssentialCostCents)
    );
    const jointHousehold = {
      ...singleHousehold,
      memberIds: [player.id, spouseId],
      monthlyIncomeCents: spouseWage,
      monthlyEssentialCostCents: asCents(
        Math.round(region.adultMonthlyEssentialCostCents * 1.35)
      )
    };
    const households = moveCharacterToHousehold(
      initial.households,
      player.id,
      originalPlayer.householdId,
      jointHousehold
    );
    let relationships = upsertRelationship(initial.relationships, {
      fromId: player.id,
      toId: spouseId,
      kind: "spouse",
      closenessDelta: 0.6,
      trustDelta: 0.6,
      month: initial.currentMonth
    });
    relationships = upsertRelationship(relationships, {
      fromId: spouseId,
      toId: player.id,
      kind: "spouse",
      closenessDelta: 0.6,
      trustDelta: 0.6,
      month: initial.currentMonth
    });
    const childHousehold = addChildToHousehold({
      characters: {
        ...initial.characters,
        [player.id]: player,
        [spouseId]: employedSpouse
      },
      households,
      relationships,
      player,
      coParent: employedSpouse,
      childName: "테스트 자녀",
      month: initial.currentMonth
    });
    let state: GameState = {
      ...initial,
      phase: { kind: "advancing" },
      characters: childHousehold.characters,
      households: childHousehold.households,
      organizations: playerTermination.organizations,
      relationships: childHousehold.relationships
    };

    const noEncounterWorld = {
      ...world,
      pack: { ...world.pack, sharedShocks: [], encounters: [] }
    };
    expect(validateGameState(state, noEncounterWorld)).toEqual([]);

    for (let month = 0; month < 12; month += 1) {
      if (month === 6) {
        const spouseBeforeJobLoss = state.characters[spouseId];
        const householdBeforeJobLoss = state.households[jointHouseholdId];
        if (spouseBeforeJobLoss === undefined || householdBeforeJobLoss === undefined) {
          return;
        }
        const jobLoss = terminateCharacterEmployment(
          spouseBeforeJobLoss,
          state.organizations,
          state.currentMonth,
          { kind: "unemployed" }
        );
        const incomeDelta =
          (calculateCountableMonthlyIncomeCents(jobLoss.character) as number) -
          (calculateCountableMonthlyIncomeCents(spouseBeforeJobLoss) as number);
        state = {
          ...state,
          characters: { ...state.characters, [spouseId]: jobLoss.character },
          organizations: jobLoss.organizations,
          households: {
            ...state.households,
            [jointHouseholdId]: {
              ...householdBeforeJobLoss,
              monthlyIncomeCents: asCents(
                Math.max(0, (householdBeforeJobLoss.monthlyIncomeCents as number) + incomeDelta)
              )
            }
          }
        };
      }

      const playerBefore = state.characters[state.playerId];
      const spouseBefore = state.characters[spouseId];
      const householdBefore = state.households[jointHouseholdId];
      if (playerBefore === undefined || spouseBefore === undefined || householdBefore === undefined) {
        return;
      }
      const regionNow = noEncounterWorld.regionsById.get(playerBefore.regionId);
      if (regionNow === undefined) {
        return;
      }
      const rent = getHousingMonthlyRentCents(
        playerBefore.housingTier,
        regionNow.adultMonthlyEssentialCostCents
      ) as number;
      const baselineNonRent = Math.max(
        10000,
        Math.round(regionNow.adultMonthlyEssentialCostCents * 0.45)
      );
      const costFactor = state.policy.savingsFocus === "frugal" ? 0.92 : 1;
      const sharedHouseholdCostDelta = Math.max(
        0,
        (householdBefore.monthlyEssentialCostCents as number) - rent - baselineNonRent
      );
      expect(sharedHouseholdCostDelta).toBeGreaterThan(0);
      const monthlyCost =
        rent +
        Math.max(
          10000,
          Math.round(regionNow.adultMonthlyEssentialCostCents * 0.45 * costFactor)
        ) +
        Math.round(sharedHouseholdCostDelta * costFactor) +
        (calculateOutOfPocketMedicalCostCents(
          playerBefore.health,
          playerBefore.benefits.healthSubsidyActive
        ) as number);
      const nextMonth = addMonths(state.currentMonth, 1);
      const [monthlyTransfer] = calculateCoResidentSupportTransfers(
        playerBefore,
        householdBefore,
        state.characters,
        monthlyCost,
        nextMonth
      );
      if (spouseBefore.employment.kind === "unemployed") {
        expect(monthlyTransfer).toBeUndefined();
      } else {
        expect(monthlyTransfer?.characterId).toBe(spouseId);
      }
      if (spouseBefore.employment.kind !== "unemployed" && monthlyTransfer === undefined) {
        return;
      }

      const result = step(state, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      expect(result.kind).toBe("accepted");
      if (result.kind !== "accepted") {
        return;
      }
      state = result.transition.state;

      const playerAfter = state.characters[state.playerId];
      const spouseAfter = state.characters[spouseId];
      if (playerAfter === undefined || spouseAfter === undefined) {
        return;
      }
      const monthlyIncome = monthlyTransfer?.incomeCents as number | undefined;
      const monthlySupport = monthlyTransfer?.supportCents as number | undefined;
      const incomeCents = monthlyIncome ?? 0;
      const supportCents = monthlySupport ?? 0;
      expect((playerAfter.cashCents as number) - (playerBefore.cashCents as number)).toBe(
        supportCents - monthlyCost
      );
      expect((spouseAfter.cashCents as number) - (spouseBefore.cashCents as number)).toBe(
        incomeCents - supportCents
      );
      expect(
        (playerAfter.cashCents as number) +
          (spouseAfter.cashCents as number) -
          (playerBefore.cashCents as number) -
          (spouseBefore.cashCents as number)
      ).toBe(incomeCents - monthlyCost);
      expect(spouseAfter.householdId).toBe(jointHouseholdId);
      expect(state.households[jointHouseholdId]?.memberIds).toEqual(
        expect.arrayContaining([player.id, spouseId, childHousehold.child.id])
      );
      expect(validateGameState(state, noEncounterWorld)).toEqual([]);

      if (month === 5) {
        const json = exportSaveJson(state, "e2-joint-ledger", "2026-11-27T00:00:00.000Z");
        const restored = importSaveJson(json, noEncounterWorld);
        expect(restored.kind).toBe("ok");
        if (restored.kind !== "ok") {
          return;
        }
        state = restored.state;
      }
    }
    expect(state.currentMonth).toBe(addMonths(initial.currentMonth, 12));
  });

  it("E2: family housing upgrades, downgrades, and eviction keep spouse and child together with consistent costs", () => {
    const noEncounterWorld = {
      ...world,
      pack: { ...world.pack, sharedShocks: [], encounters: [] }
    };
    const initial = makeHealthyAdult("e2-family-housing", 240);
    const basePlayer = initial.characters[initial.playerId];
    if (basePlayer === undefined) {
      return;
    }
    const region = noEncounterWorld.regionsById.get(basePlayer.regionId);
    if (region === undefined) {
      return;
    }

    const unemployedBase = terminateCharacterEmployment(
      basePlayer,
      initial.organizations,
      initial.currentMonth,
      { kind: "unemployed" }
    );
    let state: GameState = {
      ...initial,
      phase: { kind: "advancing" },
      organizations: unemployedBase.organizations,
      characters: {
        ...initial.characters,
        [basePlayer.id]: {
          ...unemployedBase.character,
          cashCents: asCents(5000000),
          savingsAssetsCents: asCents(0),
          arrearsCents: asCents(0),
          debts: [],
          training: null,
          business: null,
          health: DEFAULT_HEALTH_STATE,
          benefits: {
            foodAssistanceActive: false,
            healthSubsidyActive: false,
            independentLivingSupportActive: false
          }
        }
      },
      policy: {
        savingsFocus: "balanced",
        activityFocus: "balanced",
        careerFocus: "steady"
      }
    };

    // Leave origin/care into independent studio-rental first
    if (state.characters[state.playerId]?.housingTier === "shared-room") {
      const firstUpg = step(state, { kind: "perform-action", action: "upgrade-housing" }, noEncounterWorld);
      expect(firstUpg.kind).toBe("accepted");
      if (firstUpg.kind !== "accepted") {
        return;
      }
      state = firstUpg.transition.state;
    }

    const independentPlayer = state.characters[state.playerId];
    if (independentPlayer === undefined) {
      return;
    }

    // Verify solo homeowner baseline has zero phantom sharedHouseholdCostDelta
    const soloOneBed = step(state, { kind: "perform-action", action: "upgrade-housing" }, noEncounterWorld);
    expect(soloOneBed.kind).toBe("accepted");
    if (soloOneBed.kind !== "accepted") {
      return;
    }
    const soloOwned = step(
      soloOneBed.transition.state,
      { kind: "perform-action", action: "upgrade-housing" },
      noEncounterWorld
    );
    expect(soloOwned.kind).toBe("accepted");
    if (soloOwned.kind !== "accepted") {
      return;
    }
    const soloOwnedPlayer = soloOwned.transition.state.characters[state.playerId];
    const soloOwnedHh =
      soloOwnedPlayer !== undefined ? soloOwned.transition.state.households[soloOwnedPlayer.householdId] : undefined;
    expect(soloOwnedHh?.monthlyEssentialCostCents).toBe(
      calculateSingleAdultBaselineCostCents("owned-home", region.adultMonthlyEssentialCostCents)
    );

    // Return to studio-rental before forming joint family household
    const down1 = step(soloOwned.transition.state, { kind: "perform-action", action: "downgrade-housing" }, noEncounterWorld);
    expect(down1.kind).toBe("accepted");
    if (down1.kind !== "accepted") {
      return;
    }
    const down2 = step(down1.transition.state, { kind: "perform-action", action: "downgrade-housing" }, noEncounterWorld);
    expect(down2.kind).toBe("accepted");
    if (down2.kind !== "accepted") {
      return;
    }
    state = down2.transition.state;

    const pStudio = state.characters[state.playerId];
    if (pStudio === undefined) {
      return;
    }
    const spouseId = asCharacterId("char-e2-housing-spouse");
    const spouseHh = ensureNpcIndependentHousehold(
      state.households,
      spouseId,
      pStudio.regionId,
      asCents(region.adultMonthlyEssentialCostCents)
    );
    const spouseNpc = createNpcCharacter({
      id: spouseId,
      name: "주거 테스트 배우자",
      birthMonth: pStudio.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: state.currentMonth,
      regionId: pStudio.regionId,
      householdId: spouseHh.householdId,
      attributes: pStudio.attributes
    });
    let relationships = upsertRelationship(state.relationships, {
      fromId: pStudio.id,
      toId: spouseId,
      kind: "spouse",
      closenessDelta: 0.6,
      trustDelta: 0.6,
      month: state.currentMonth
    });
    relationships = upsertRelationship(relationships, {
      fromId: spouseId,
      toId: pStudio.id,
      kind: "spouse",
      closenessDelta: 0.6,
      trustDelta: 0.6,
      month: state.currentMonth
    });
    const merged = mergeIntoJointHousehold({
      characters: { ...state.characters, [spouseId]: spouseNpc },
      households: spouseHh.households,
      player: pStudio,
      partner: spouseNpc,
      adultBaseCostCents: region.adultMonthlyEssentialCostCents,
      month: state.currentMonth
    });
    const withChild = addChildToHousehold({
      characters: merged.characters,
      households: merged.households,
      relationships,
      player: merged.characters[pStudio.id] ?? pStudio,
      coParent: merged.characters[spouseId],
      childName: "주거 테스트 자녀",
      month: state.currentMonth
    });
    state = {
      ...state,
      characters: withChild.characters,
      households: withChild.households,
      relationships: withChild.relationships
    };
    const jointHhId = merged.jointHouseholdId;
    const childId = withChild.child.id;
    expect(validateGameState(state, noEncounterWorld)).toEqual([]);

    // Upgrade joint household studio-rental -> one-bedroom -> owned-home without splitting family
    for (const expectedTier of ["one-bedroom", "owned-home"] as const) {
      const upg = step(state, { kind: "perform-action", action: "upgrade-housing" }, noEncounterWorld);
      expect(upg.kind).toBe("accepted");
      if (upg.kind !== "accepted") {
        return;
      }
      state = upg.transition.state;
      expect(state.characters[state.playerId]?.householdId).toBe(jointHhId);
      expect(state.characters[spouseId]?.householdId).toBe(jointHhId);
      expect(state.characters[childId]?.householdId).toBe(jointHhId);
      expect(state.characters[state.playerId]?.housingTier).toBe(expectedTier);
      expect(state.characters[spouseId]?.housingTier).toBe(expectedTier);
      expect(state.characters[childId]?.housingTier).toBe(expectedTier);
      expect(state.households[jointHhId]?.housingTypeKey).toBe(`housingTier.${expectedTier}`);
      expect(validateGameState(state, noEncounterWorld)).toEqual([]);
    }

    // Advance 6 months and restore save while in owned-home joint household; verify shared cost stays active
    for (let m = 0; m < 6; m += 1) {
      const beforeP = state.characters[state.playerId];
      const adv = step(state, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      expect(adv.kind).toBe("accepted");
      if (adv.kind !== "accepted") {
        return;
      }
      state = adv.transition.state;
      const afterP = state.characters[state.playerId];
      if (beforeP === undefined || afterP === undefined) {
        return;
      }
      const ownedBaseline = calculateSingleAdultBaselineCostCents(
        "owned-home",
        region.adultMonthlyEssentialCostCents
      ) as number;
      const expectedJointDelta = Math.round(region.adultMonthlyEssentialCostCents * 0.25) + 35000;
      expect((beforeP.cashCents as number) - (afterP.cashCents as number)).toBe(
        ownedBaseline + expectedJointDelta
      );
      expect(validateGameState(state, noEncounterWorld)).toEqual([]);
    }

    const saved = exportSaveJson(state, "e2-family-owned", "2026-11-27T00:00:00.000Z");
    const restored = importSaveJson(saved, noEncounterWorld);
    expect(restored.kind).toBe("ok");
    if (restored.kind !== "ok") {
      return;
    }
    state = restored.state;

    // Downgrade owned-home -> one-bedroom preserves joint household and updates everyone
    const down = step(state, { kind: "perform-action", action: "downgrade-housing" }, noEncounterWorld);
    expect(down.kind).toBe("accepted");
    if (down.kind !== "accepted") {
      return;
    }
    state = down.transition.state;
    expect(state.characters[state.playerId]?.housingTier).toBe("one-bedroom");
    expect(state.characters[spouseId]?.housingTier).toBe("one-bedroom");
    expect(state.characters[childId]?.housingTier).toBe("one-bedroom");
    expect(state.households[jointHhId]?.housingTypeKey).toBe("housingTier.one-bedroom");
    expect(validateGameState(state, noEncounterWorld)).toEqual([]);

    // Sustained arrears trigger eviction in joint household and update all members & household
    const pBeforeEvict = state.characters[state.playerId];
    if (pBeforeEvict === undefined) {
      return;
    }
    const indebted: GameState = {
      ...state,
      characters: {
        ...state.characters,
        [state.playerId]: {
          ...pBeforeEvict,
          cashCents: asCents(0),
          savingsAssetsCents: asCents(0),
          arrearsCents: asCents(region.adultMonthlyEssentialCostCents * 4)
        }
      }
    };
    const evictRes = step(indebted, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
    expect(evictRes.kind).toBe("accepted");
    if (evictRes.kind !== "accepted") {
      return;
    }
    const afterEvict = evictRes.transition.state;
    expect(
      evictRes.transition.events.some(
        (e) => e.kind === "housing-changed" && e.tier === "studio-rental" && e.reason === "eviction"
      )
    ).toBe(true);
    expect(afterEvict.characters[afterEvict.playerId]?.housingTier).toBe("studio-rental");
    expect(afterEvict.characters[spouseId]?.housingTier).toBe("studio-rental");
    expect(afterEvict.characters[childId]?.housingTier).toBe("studio-rental");
    expect(afterEvict.households[jointHhId]?.housingTypeKey).toBe("housingTier.studio-rental");
    expect(validateGameState(afterEvict, noEncounterWorld)).toEqual([]);
  });

  it("E2: family region migration moves spouse and child together, releases org employment, and settles dissolved household balances", () => {
    const noEncounterWorld = {
      ...world,
      pack: { ...world.pack, sharedShocks: [], encounters: [] }
    };
    const initial = makeHealthyAdult("e2-family-migration", 240);
    const basePlayer = initial.characters[initial.playerId];
    if (basePlayer === undefined) {
      return;
    }
    const fromRegion = noEncounterWorld.regionsById.get(basePlayer.regionId);
    const route = (noEncounterWorld.routesFromRegion.get(basePlayer.regionId) ?? [])[0];
    if (fromRegion === undefined || route === undefined) {
      return;
    }
    const toRegionId = asRegionId(route.toRegionId);
    const destRegion = noEncounterWorld.regionsById.get(toRegionId);
    if (destRegion === undefined) {
      return;
    }

    let state: GameState = {
      ...initial,
      phase: { kind: "advancing" },
      characters: {
        ...initial.characters,
        [basePlayer.id]: {
          ...basePlayer,
          cashCents: asCents(1000000),
          savingsAssetsCents: asCents(0),
          arrearsCents: asCents(0),
          debts: [],
          health: DEFAULT_HEALTH_STATE
        }
      }
    };
    if (state.characters[state.playerId]?.housingTier === "shared-room") {
      const upg = step(state, { kind: "perform-action", action: "upgrade-housing" }, noEncounterWorld);
      expect(upg.kind).toBe("accepted");
      if (upg.kind !== "accepted") {
        return;
      }
      state = upg.transition.state;
    }

    const pReady = state.characters[state.playerId];
    if (pReady === undefined) {
      return;
    }
    const spouseId = asCharacterId("char-e2-migrate-spouse");
    const spouseHh = ensureNpcIndependentHousehold(
      state.households,
      spouseId,
      pReady.regionId,
      asCents(fromRegion.adultMonthlyEssentialCostCents)
    );
    const baseSpouse = createNpcCharacter({
      id: spouseId,
      name: "이주 테스트 배우자",
      birthMonth: pReady.birthMonth,
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: state.currentMonth,
      regionId: pReady.regionId,
      householdId: spouseHh.householdId,
      attributes: pReady.attributes
    });
    const localOrg = Object.values(state.organizations).find(
      (org) =>
        org.regionId === pReady.regionId &&
        org.status === "operating" &&
        org.knownMemberIds.length + org.anonymousMemberCount < org.capacity
    );
    const localOcc = noEncounterWorld.pack.occupations.find(
      (o) =>
        (o.regionIds === undefined || o.regionIds.includes(pReady.regionId)) &&
        o.barredByLegalRecord !== true &&
        o.requiredCredential === undefined &&
        o.requiredSkill === undefined
    );
    expect(localOrg).toBeDefined();
    expect(localOcc).toBeDefined();
    if (localOrg === undefined || localOcc === undefined) {
      return;
    }
    const hired = assignCharacterEmployment(
      baseSpouse,
      {
        occupationId: localOcc.id,
        employerNameKey: localOrg.nameKey,
        employerOrgId: localOrg.id,
        monthlyWageCents: localOcc.monthlyWageCents
      },
      state.currentMonth,
      noEncounterWorld,
      state.organizations
    );
    expect(hired.ok).toBe(true);
    if (!hired.ok) {
      return;
    }

    let relationships = upsertRelationship(state.relationships, {
      fromId: pReady.id,
      toId: spouseId,
      kind: "spouse",
      closenessDelta: 0.6,
      trustDelta: 0.6,
      month: state.currentMonth
    });
    relationships = upsertRelationship(relationships, {
      fromId: spouseId,
      toId: pReady.id,
      kind: "spouse",
      closenessDelta: 0.6,
      trustDelta: 0.6,
      month: state.currentMonth
    });
    const merged = mergeIntoJointHousehold({
      characters: { ...state.characters, [spouseId]: hired.character },
      households: spouseHh.households,
      player: pReady,
      partner: hired.character,
      adultBaseCostCents: fromRegion.adultMonthlyEssentialCostCents,
      month: state.currentMonth
    });
    const withChild = addChildToHousehold({
      characters: merged.characters,
      households: merged.households,
      relationships,
      player: merged.characters[pReady.id] ?? pReady,
      coParent: merged.characters[spouseId],
      childName: "이주 테스트 자녀",
      month: state.currentMonth
    });
    const oldJointHh = withChild.households[merged.jointHouseholdId];
    if (oldJointHh === undefined) {
      return;
    }
    const residualCash = 15000;
    const residualArrears = 5000;
    state = {
      ...state,
      characters: withChild.characters,
      households: {
        ...withChild.households,
        [oldJointHh.id]: {
          ...oldJointHh,
          cashCents: asCents(residualCash),
          arrearsCents: asCents(residualArrears)
        }
      },
      organizations: hired.organizations,
      relationships: withChild.relationships
    };
    expect(state.organizations[localOrg.id]?.knownMemberIds).toContain(spouseId);
    expect(validateGameState(state, noEncounterWorld)).toEqual([]);

    const cashBeforeMove = state.characters[state.playerId]?.cashCents as number;
    const arrearsBeforeMove = state.characters[state.playerId]?.arrearsCents as number;
    const moveRes = step(state, { kind: "move-region", toRegionId }, noEncounterWorld);
    expect(moveRes.kind).toBe("accepted");
    if (moveRes.kind !== "accepted") {
      return;
    }
    state = moveRes.transition.state;
    const movedPlayer = state.characters[state.playerId];
    const movedSpouse = state.characters[spouseId];
    const movedChild = state.characters[withChild.child.id];
    expect(movedPlayer?.regionId).toBe(toRegionId);
    expect(movedSpouse?.regionId).toBe(toRegionId);
    expect(movedChild?.regionId).toBe(toRegionId);
    expect(movedSpouse?.resolution).toBe("active");
    expect(movedChild?.resolution).toBe("active");
    expect(movedSpouse?.householdId).toBe(movedPlayer?.householdId);
    expect(movedChild?.householdId).toBe(movedPlayer?.householdId);
    expect(movedSpouse?.housingTier).toBe("studio-rental");
    expect(movedChild?.housingTier).toBe("studio-rental");
    expect(movedSpouse?.employment.kind).toBe("unemployed");
    expect(state.organizations[localOrg.id]?.knownMemberIds).not.toContain(spouseId);
    expect(state.households[oldJointHh.id]).toBeUndefined();
    expect(movedPlayer?.cashCents).toBe(
      asCents(cashBeforeMove + residualCash - route.moveCostCents)
    );
    expect(movedPlayer?.arrearsCents).toBe(asCents(arrearsBeforeMove + residualArrears));
    expect(validateGameState(state, noEncounterWorld)).toEqual([]);

    // Save/restore immediately after migration and advance 12 months in destination region
    const saved = exportSaveJson(state, "e2-family-migrated", "2026-11-27T00:00:00.000Z");
    const restored = importSaveJson(saved, noEncounterWorld);
    expect(restored.kind).toBe("ok");
    if (restored.kind !== "ok") {
      return;
    }
    state = restored.state;
    const destHhId = movedPlayer?.householdId;
    for (let m = 0; m < 12; m += 1) {
      const adv = step(state, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      expect(adv.kind).toBe("accepted");
      if (adv.kind !== "accepted") {
        return;
      }
      state = adv.transition.state;
      expect(state.characters[spouseId]?.householdId).toBe(destHhId);
      expect(state.characters[withChild.child.id]?.householdId).toBe(destHhId);
      expect(state.characters[spouseId]?.regionId).toBe(toRegionId);
      expect(state.characters[withChild.child.id]?.regionId).toBe(toRegionId);
      expect(validateGameState(state, noEncounterWorld)).toEqual([]);
    }
  });

  it("E2: co-resident spouse death updates joint household income, shared costs, org slot, and cash across 12 months", () => {
    const noEncounterWorld = {
      ...world,
      pack: { ...world.pack, sharedShocks: [], encounters: [] }
    };
    const spouseFatalPack = {
      ...worldPackJson,
      regions: worldPackJson.regions.map((r) => ({
        ...r,
        annualMortalityByAgeBand: r.annualMortalityByAgeBand.map((b) => {
          if (b.minAgeYears === 45 && b.maxAgeYearsInclusive === 64) {
            return { ...b, annualProbability: 0.999999 };
          }
          if (b.minAgeYears === 18 && b.maxAgeYearsInclusive === 44) {
            return { ...b, annualProbability: 0 };
          }
          return b;
        })
      }))
    };
    const spouseFatalBase = validateWorldAndCatalog(spouseFatalPack, koCatalogJson);
    const spouseFatalWorld = {
      ...spouseFatalBase,
      pack: { ...spouseFatalBase.pack, sharedShocks: [], encounters: [] }
    };

    const initial = makeHealthyAdult("e2-spouse-death", 240);
    const basePlayer = initial.characters[initial.playerId];
    if (basePlayer === undefined) {
      return;
    }
    const region = noEncounterWorld.regionsById.get(basePlayer.regionId);
    if (region === undefined) {
      return;
    }

    const unemployedBase = terminateCharacterEmployment(
      basePlayer,
      initial.organizations,
      initial.currentMonth,
      { kind: "unemployed" }
    );
    let state: GameState = {
      ...initial,
      phase: { kind: "advancing" },
      organizations: unemployedBase.organizations,
      characters: {
        ...initial.characters,
        [basePlayer.id]: {
          ...unemployedBase.character,
          cashCents: asCents(5000000),
          savingsAssetsCents: asCents(0),
          arrearsCents: asCents(0),
          debts: [],
          training: null,
          business: null,
          health: DEFAULT_HEALTH_STATE,
          benefits: {
            foodAssistanceActive: false,
            healthSubsidyActive: false,
            independentLivingSupportActive: false
          }
        }
      },
      policy: {
        savingsFocus: "balanced",
        activityFocus: "balanced",
        careerFocus: "steady"
      }
    };

    if (state.characters[state.playerId]?.housingTier === "shared-room") {
      const upg = step(state, { kind: "perform-action", action: "upgrade-housing" }, noEncounterWorld);
      expect(upg.kind).toBe("accepted");
      if (upg.kind !== "accepted") {
        return;
      }
      state = upg.transition.state;
    }

    const pAdult = state.characters[state.playerId];
    if (pAdult === undefined) {
      return;
    }
    const spouseId = asCharacterId("char-e2-fatal-spouse");
    const spouseHh = ensureNpcIndependentHousehold(
      state.households,
      spouseId,
      pAdult.regionId,
      asCents(region.adultMonthlyEssentialCostCents)
    );
    // Age 50 so only the 45-64 band in spouseFatalWorld applies
    const olderSpouse = createNpcCharacter({
      id: spouseId,
      name: "사망 테스트 배우자",
      birthMonth: addMonths(pAdult.birthMonth, -360),
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: state.currentMonth,
      regionId: pAdult.regionId,
      householdId: spouseHh.householdId,
      attributes: pAdult.attributes
    });
    const localOrg = Object.values(state.organizations).find(
      (org) =>
        org.regionId === pAdult.regionId &&
        org.status === "operating" &&
        org.knownMemberIds.length + org.anonymousMemberCount < org.capacity
    );
    const localOcc = noEncounterWorld.pack.occupations.find(
      (o) =>
        (o.regionIds === undefined || o.regionIds.includes(pAdult.regionId)) &&
        o.barredByLegalRecord !== true &&
        o.requiredCredential === undefined &&
        o.requiredSkill === undefined
    );
    if (localOrg === undefined || localOcc === undefined) {
      return;
    }
    const hired = assignCharacterEmployment(
      olderSpouse,
      {
        occupationId: localOcc.id,
        employerNameKey: localOrg.nameKey,
        employerOrgId: localOrg.id,
        monthlyWageCents: localOcc.monthlyWageCents
      },
      state.currentMonth,
      noEncounterWorld,
      state.organizations
    );
    expect(hired.ok).toBe(true);
    if (!hired.ok) {
      return;
    }

    let relationships = upsertRelationship(state.relationships, {
      fromId: pAdult.id,
      toId: spouseId,
      kind: "spouse",
      closenessDelta: 0.6,
      trustDelta: 0.6,
      month: state.currentMonth
    });
    relationships = upsertRelationship(relationships, {
      fromId: spouseId,
      toId: pAdult.id,
      kind: "spouse",
      closenessDelta: 0.6,
      trustDelta: 0.6,
      month: state.currentMonth
    });
    const merged = mergeIntoJointHousehold({
      characters: { ...state.characters, [spouseId]: hired.character },
      households: spouseHh.households,
      player: pAdult,
      partner: hired.character,
      adultBaseCostCents: region.adultMonthlyEssentialCostCents,
      month: state.currentMonth
    });
    const withChild = addChildToHousehold({
      characters: merged.characters,
      households: merged.households,
      relationships,
      player: merged.characters[pAdult.id] ?? pAdult,
      coParent: merged.characters[spouseId],
      childName: "유족 테스트 자녀",
      month: state.currentMonth
    });
    state = {
      ...state,
      characters: withChild.characters,
      households: withChild.households,
      organizations: hired.organizations,
      relationships: withChild.relationships
    };
    const jointHhId = merged.jointHouseholdId;
    const childId = withChild.child.id;

    // Advance 3 normal months so spouse accumulates net cash after support transfers
    for (let m = 0; m < 3; m += 1) {
      const adv = step(state, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      expect(adv.kind).toBe("accepted");
      if (adv.kind !== "accepted") {
        return;
      }
      state = adv.transition.state;
    }
    expect((state.characters[spouseId]?.cashCents ?? 0) as number).toBeGreaterThan(0);

    // Advance until spouse dies under fatal mortality in spouse's age band
    let spouseDiedEvent = false;
    for (let m = 0; m < 12; m += 1) {
      const playerBefore = state.characters[state.playerId];
      const spouseBefore = state.characters[spouseId];
      const adv = step(state, { kind: "advance", maxMonths: 1 }, spouseFatalWorld);
      expect(adv.kind).toBe("accepted");
      if (adv.kind !== "accepted") {
        return;
      }
      state = adv.transition.state;
      if (adv.transition.events.some((e) => e.kind === "npc-died" && e.characterId === spouseId)) {
        spouseDiedEvent = true;
        const playerAfter = state.characters[state.playerId];
        const spouseAfter = state.characters[spouseId];
        expect(spouseAfter?.survival.kind).toBe("deceased");
        expect(spouseAfter?.cashCents).toBe(asCents(0));
        expect(state.organizations[localOrg.id]?.knownMemberIds).not.toContain(spouseId);
        const hhAfter = state.households[jointHhId];
        const studioBaseline = calculateSingleAdultBaselineCostCents(
          "studio-rental",
          region.adultMonthlyEssentialCostCents
        ) as number;
        expect(hhAfter?.monthlyIncomeCents).toBe(asCents(0));
        expect(hhAfter?.monthlyEssentialCostCents).toBe(asCents(studioBaseline + 35000));
        expect((playerAfter?.cashCents ?? 0) as number).toBeGreaterThan(
          playerBefore?.cashCents ?? 0
        );
        expect((spouseBefore?.cashCents ?? 0) as number).toBeGreaterThan(0);
        expect(validateGameState(state, spouseFatalWorld)).toEqual([]);
        break;
      }
    }
    expect(spouseDiedEvent).toBe(true);

    // Save/restore and advance 12 more months; spouse stays deceased, child stays with player, child cost remains active
    const saved = exportSaveJson(state, "e2-spouse-deceased", "2026-11-27T00:00:00.000Z");
    const restored = importSaveJson(saved, noEncounterWorld);
    expect(restored.kind).toBe("ok");
    if (restored.kind !== "ok") {
      return;
    }
    state = restored.state;
    const expectedSurvivingCost =
      (calculateSingleAdultBaselineCostCents(
        "studio-rental",
        region.adultMonthlyEssentialCostCents
      ) as number) + 35000;
    for (let m = 0; m < 12; m += 1) {
      const beforeP = state.characters[state.playerId];
      const hhBefore = state.households[jointHhId];
      if (beforeP === undefined || hhBefore === undefined) {
        return;
      }
      expect(
        calculateCoResidentSupportTransfers(
          beforeP,
          hhBefore,
          state.characters,
          expectedSurvivingCost,
          addMonths(state.currentMonth, 1)
        )
      ).toEqual([]);
      const adv = step(state, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      expect(adv.kind).toBe("accepted");
      if (adv.kind !== "accepted") {
        return;
      }
      state = adv.transition.state;
      const afterP = state.characters[state.playerId];
      if (afterP === undefined) {
        return;
      }
      expect((beforeP.cashCents as number) - (afterP.cashCents as number)).toBe(
        expectedSurvivingCost
      );
      expect(state.characters[childId]?.householdId).toBe(jointHhId);
      expect(validateGameState(state, noEncounterWorld)).toEqual([]);
    }
  });
});

describe("Audit E4: unified employment eligibility, career choice, business time budget, mentor gating, and paid-off default debt", () => {
  it("enforces identical occupation eligibility across transitions, direct occupation selection, and encounter grantEmployment", () => {
    const adult = makeHealthyAdult("e4-unified-emp", 220);
    const basePlayer = adult.characters[adult.playerId];
    if (basePlayer === undefined) {
      return;
    }

    const vcRegion = world.regionsById.get("vice-city");
    const baseHh = adult.households[basePlayer.householdId];
    if (vcRegion === undefined || baseHh === undefined) {
      return;
    }

    const termRes = terminateCharacterEmployment(
      basePlayer,
      adult.organizations,
      adult.currentMonth,
      { kind: "unemployed" }
    );
    const vcHousehold = ensureNpcIndependentHousehold(
      adult.households,
      basePlayer.id,
      asRegionId("vice-city"),
      asCents(vcRegion.adultMonthlyEssentialCostCents)
    );
    const unqualifiedDropoutState: GameState = {
      ...adult,
      organizations: termRes.organizations,
      households: {
        ...vcHousehold.households,
        [vcHousehold.householdId]: {
          ...(vcHousehold.households[vcHousehold.householdId] ?? baseHh),
          id: vcHousehold.householdId,
          regionId: asRegionId("vice-city"),
          memberIds: [basePlayer.id],
          guardianIds: [],
          monthlyIncomeCents: asCents(0),
          monthlyEssentialCostCents: asCents(vcRegion.adultMonthlyEssentialCostCents)
        }
      },
      characters: {
        ...adult.characters,
        [basePlayer.id]: {
          ...termRes.character,
          regionId: asRegionId("vice-city"),
          householdId: vcHousehold.householdId,
          housingTier: "shared-room",
          educationStage: "left-early",
          credentials: [],
          skills: { ...termRes.character.skills, retail: 0.2 },
          legalRecordCount: 0,
          cashCents: asCents(80000)
        }
      }
    };

    const dropoutPlayer = unqualifiedDropoutState.characters[unqualifiedDropoutState.playerId];
    if (dropoutPlayer === undefined) {
      return;
    }

    expect(
      checkEmploymentEligibility(
        dropoutPlayer,
        {
          occupationId: "vc-hospitality-staff",
          employerNameKey: "employer.vc.ocean-hotel",
          employerOrgId: "org-ocean-view-hotel",
          monthlyWageCents: 265000
        },
        unqualifiedDropoutState.currentMonth,
        world,
        unqualifiedDropoutState.organizations
      )
    ).toEqual({ ok: false, reason: "missing-education" });

    // Direct seek-adult-employment with ineligible occupationId is rejected cleanly without advancing RNG
    const directReject = step(
      unqualifiedDropoutState,
      {
        kind: "perform-action",
        action: "seek-adult-employment",
        occupationId: "vc-hospitality-staff"
      },
      world
    );
    expect(directReject).toEqual({ kind: "rejected", reason: "ineligible-occupation" });

    // Encounter grantEmployment also blocks apply-ocean-hotel for a left-early adult
    const nextMonth = addMonths(unqualifiedDropoutState.currentMonth, 1);
    const scheduledState: GameState = {
      ...unqualifiedDropoutState,
      scheduledEncounters: [
        {
          encounterId: asEncounterId("vc.adult.hospitality-opening"),
          triggerMonth: nextMonth,
          expiresMonth: addMonths(nextMonth, 2)
        }
      ]
    };
    const encStep = step(scheduledState, { kind: "advance", maxMonths: 1 }, world);
    expect(encStep.kind).toBe("accepted");
    if (encStep.kind !== "accepted") {
      return;
    }
    expect(encStep.transition.state.phase.kind).toBe("awaiting-choice");
    if (encStep.transition.state.phase.kind === "awaiting-choice") {
      expect(encStep.transition.state.phase.encounter.encounterId).toBe(
        asEncounterId("vc.adult.hospitality-opening")
      );
      expect(encStep.transition.state.phase.encounter.availableChoiceIds).not.toContain(
        asChoiceId("apply-ocean-hotel")
      );
      expect(
        step(
          encStep.transition.state,
          {
            kind: "choose",
            encounterId: asEncounterId("vc.adult.hospitality-opening"),
            choiceId: asChoiceId("apply-ocean-hotel")
          },
          world
        )
      ).toEqual({ kind: "rejected", reason: "invalid-choice" });
    }

    // Outcome-projected education/skill unlocks the choice cleanly within the same encounter step
    const projectedEnc = {
      id: "test.projected.hospitality",
      scope: "personal" as const,
      minAgeMonths: 216,
      maxAgeMonthsInclusive: 900,
      monthlyProbability: 1,
      repeat: "once-per-character" as const,
      narrativeKey: "encounter.vc.adult.hospitality-opening.body",
      classification: "designed" as const,
      choices: [
        {
          id: "complete-ged-and-hire",
          labelKey: "encounter.vc.adult.hospitality-opening.choice.apply-ocean-hotel",
          outcomes: [
            {
              id: "hired",
              weight: 1,
              outcomeKey: "encounter.vc.adult.hospitality-opening.outcome.hotel-hired",
              cashDeltaCents: 0,
              setEducationStage: "graduated" as const,
              skillDelta: { skillId: "retail", amount: 0.1 },
              grantEmployment: {
                occupationId: "vc-hospitality-staff",
                employerNameKey: "employer.vc.ocean-hotel",
                employerOrgId: "org-ocean-view-hotel",
                monthlyWageCents: 265000
              }
            }
          ]
        }
      ]
    };
    const projectedEncountersById = new Map(world.encountersById);
    projectedEncountersById.set(projectedEnc.id, projectedEnc);
    const projectedWorld = {
      ...world,
      pack: {
        ...world.pack,
        encounters: [...world.pack.encounters, projectedEnc]
      },
      encountersById: projectedEncountersById
    };

    const projectedAdv = step(
      {
        ...unqualifiedDropoutState,
        scheduledEncounters: [
          {
            encounterId: asEncounterId("test.projected.hospitality"),
            triggerMonth: nextMonth,
            expiresMonth: addMonths(nextMonth, 2)
          }
        ]
      },
      { kind: "advance", maxMonths: 1 },
      projectedWorld
    );
    expect(projectedAdv.kind).toBe("accepted");
    if (projectedAdv.kind !== "accepted") {
      return;
    }
    expect(projectedAdv.transition.state.phase.kind).toBe("awaiting-choice");
    const chooseProjected = step(
      projectedAdv.transition.state,
      {
        kind: "choose",
        encounterId: asEncounterId("test.projected.hospitality"),
        choiceId: asChoiceId("complete-ged-and-hire")
      },
      projectedWorld
    );
    expect(chooseProjected.kind).toBe("accepted");
    if (chooseProjected.kind !== "accepted") {
      return;
    }
    expect(
      chooseProjected.transition.state.characters[chooseProjected.transition.state.playerId]?.employment
    ).toMatchObject({
      kind: "employed",
      occupationId: "vc-hospitality-staff"
    });
  });

  it("allows explicit eligible occupation selection in seek-adult-employment and ranks selectEligibleOccupations order-independently", () => {
    const adult = makeHealthyAdult("e4-explicit-occ", 220);
    const p = adult.characters[adult.playerId];
    if (p === undefined) {
      return;
    }

    const pgTerm = terminateCharacterEmployment(p, adult.organizations, adult.currentMonth, {
      kind: "unemployed"
    });
    const pgState: GameState = {
      ...adult,
      organizations: pgTerm.organizations,
      characters: {
        ...adult.characters,
        [p.id]: {
          ...pgTerm.character,
          regionId: asRegionId("port-gellhorn"),
          educationStage: "graduated",
          skills: { ...pgTerm.character.skills, retail: 0.1, mechanics: 0.1 }
        }
      }
    };
    const pgPlayer = pgState.characters[pgState.playerId];
    if (pgPlayer === undefined) {
      return;
    }

    const forward = selectEligibleOccupations(world.pack.occupations, pgPlayer, 1.0).map(
      (occ) => occ.id
    );
    const reversed = selectEligibleOccupations(
      [...world.pack.occupations].reverse(),
      pgPlayer,
      1.0
    ).map((occ) => occ.id);
    expect(forward).toEqual(reversed);

    const highRetailPlayer = { ...pgPlayer, skills: { retail: 0.9, mechanics: 0 } };
    const lowRetailPlayer = { ...pgPlayer, skills: { retail: 0.04, mechanics: 0 } };
    const highRetailIds = selectEligibleOccupations(world.pack.occupations, highRetailPlayer).map(
      (occ) => occ.id
    );
    const lowRetailIds = selectEligibleOccupations(world.pack.occupations, lowRetailPlayer).map(
      (occ) => occ.id
    );
    expect(highRetailIds.indexOf("port-retail-clerk")).toBeLessThan(
      highRetailIds.indexOf("amb-mill-operator")
    );
    expect(lowRetailIds.indexOf("amb-mill-operator")).toBeLessThan(
      lowRetailIds.indexOf("port-retail-clerk")
    );

    const targetedRes = step(
      pgState,
      {
        kind: "perform-action",
        action: "seek-adult-employment",
        occupationId: "port-retail-clerk"
      },
      world
    );
    expect(targetedRes.kind).toBe("accepted");
    if (targetedRes.kind === "accepted") {
      expect(
        targetedRes.transition.state.characters[targetedRes.transition.state.playerId]?.employment
      ).toMatchObject({
        kind: "employed",
        occupationId: "port-retail-clerk"
      });
    }
  });

  it("scales non-employed overbooked business owners via businessCapacityFactor across multi-month simulation", () => {
    const adult = makeHealthyAdult("e4-biz-overbooked", 230);
    const p = adult.characters[adult.playerId];
    const hh = p !== undefined ? adult.households[p.householdId] : undefined;
    if (p === undefined || hh === undefined) {
      return;
    }

    const termRes = terminateCharacterEmployment(p, adult.organizations, adult.currentMonth, {
      kind: "unemployed"
    });
    let state: GameState = {
      ...adult,
      organizations: termRes.organizations,
      characters: {
        ...adult.characters,
        [p.id]: {
          ...termRes.character,
          cashCents: asCents(150000),
          health: {
            ...DEFAULT_HEALTH_STATE,
            condition: "chronic-strain",
            functionalCapacity: 0.85,
            recoveryMonthsRemaining: 4
          },
          training: {
            programId: "prog.auto-tech",
            remainingMonths: 4,
            monthlyTuitionCents: asCents(12000),
            missedPaymentMonths: 0
          },
          business: {
            id: "biz-e4-overbooked",
            nameKey: "business.small.workshop",
            cashCents: asCents(200000),
            monthlyBaseRevenueCents: asCents(350000),
            monthlyOperatingCostCents: asCents(150000),
            active: true
          }
        }
      }
    };

    for (let idx = 0; idx < 2; idx += 1) {
      const currentPlayer = state.characters[state.playerId];
      if (currentPlayer === undefined) {
        return;
      }
      const childRes = addChildToHousehold({
        characters: state.characters,
        households: state.households,
        relationships: state.relationships,
        player: currentPlayer,
        childName: `자녀-${String(idx)}`,
        month: state.currentMonth
      });
      state = {
        ...state,
        characters: childRes.characters,
        households: childRes.households,
        relationships: childRes.relationships
      };
    }

    const setupPlayer = state.characters[state.playerId];
    const setupHh = setupPlayer !== undefined ? state.households[setupPlayer.householdId] : undefined;
    if (setupPlayer === undefined || setupHh === undefined) {
      return;
    }
    const budget = calculateMonthlyTimeBudget(setupPlayer, setupHh, state.characters, state.currentMonth);
    expect(budget.workHours).toBe(0);
    expect(budget.businessHours).toBe(90);
    expect(budget.trainingHours).toBe(60);
    expect(budget.childcareHours).toBe(90);
    expect(budget.recoveryHours).toBe(30);
    expect(budget.overbookedHours).toBe(30);
    expect(budget.businessCapacityFactor).toBeCloseTo(1 - 30 / 160, 4);
    expect(budget.businessCapacityFactor).toBeLessThan(1);

    const noEncounterWorld = {
      ...world,
      pack: { ...world.pack, sharedShocks: [], encounters: [] }
    };
    for (let m = 0; m < 3; m += 1) {
      const res = step(state, { kind: "advance", maxMonths: 1 }, noEncounterWorld);
      expect(res.kind).toBe("accepted");
      if (res.kind !== "accepted") {
        return;
      }
      state = res.transition.state;
      expect(validateGameState(state, noEncounterWorld)).toEqual([]);
      const curBiz = state.characters[state.playerId]?.business;
      expect(curBiz).not.toBeNull();
      expect(Number.isFinite(curBiz?.cashCents)).toBe(true);
    }
  });

  it("gates requiredMentor encounters on living active local mentors and preserves paid-off defaulted debt across save/restore", () => {
    const adult = makeHealthyAdult("e4-mentor-debt", 220);
    const p = adult.characters[adult.playerId];
    if (p === undefined) {
      return;
    }

    const mentorEnc = {
      id: "test.e4.mentor.followup",
      scope: "personal" as const,
      minAgeMonths: 216,
      maxAgeMonthsInclusive: 900,
      monthlyProbability: 1,
      repeat: "once-per-character" as const,
      requiredMentor: true,
      narrativeKey: "encounter.vc.adult.hospitality-opening.body",
      classification: "designed" as const,
      choices: [
        {
          id: "ack-mentor",
          labelKey: "encounter.vc.adult.hospitality-opening.choice.decline",
          outcomes: [
            {
              id: "ack",
              weight: 1,
              outcomeKey: "encounter.vc.adult.hospitality-opening.outcome.declined",
              cashDeltaCents: 0
            }
          ]
        }
      ]
    };
    const customWorld = {
      ...world,
      pack: {
        ...world.pack,
        sharedShocks: [],
        encounters: [mentorEnc]
      },
      encountersById: new Map([[mentorEnc.id, mentorEnc]])
    };

    const mentorId = asCharacterId("char-e4-mentor");
    const otherRegion = world.pack.regions.find((r) => r.id !== p.regionId)?.id ?? "ambrosia";
    const localRegionCost = world.regionsById.get(p.regionId)?.adultMonthlyEssentialCostCents ?? 150000;
    const mentorHh = ensureNpcIndependentHousehold(
      adult.households,
      mentorId,
      p.regionId,
      asCents(localRegionCost)
    );
    const mentorChar = createNpcCharacter({
      id: mentorId,
      name: "로컬 멘토",
      birthMonth: addMonths(p.birthMonth, -240),
      origin: "procedural",
      resolution: "active",
      lastUpdatedMonth: adult.currentMonth,
      regionId: p.regionId,
      householdId: mentorHh.householdId,
      attributes: p.attributes
    });
    const relsWithMentor = upsertRelationship(
      adult.relationships.filter((r) => r.kind !== "mentor"),
      {
        fromId: p.id,
        toId: mentorId,
        kind: "mentor",
        closenessDelta: 0.6,
        trustDelta: 0.5,
        month: adult.currentMonth
      }
    );
    const triggerMonth = addMonths(adult.currentMonth, 1);
    const withLocalMentor: GameState = {
      ...adult,
      characters: {
        ...adult.characters,
        [p.id]: { ...p, skills: { ...p.skills, literacy: 0.35 } },
        [mentorId]: mentorChar
      },
      households: mentorHh.households,
      relationships: relsWithMentor,
      scheduledEncounters: [
        {
          encounterId: asEncounterId(mentorEnc.id),
          triggerMonth,
          expiresMonth: addMonths(triggerMonth, 2)
        }
      ]
    };

    const localTrigger = step(withLocalMentor, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(localTrigger.kind).toBe("accepted");
    if (localTrigger.kind === "accepted") {
      expect(localTrigger.transition.state.phase.kind).toBe("awaiting-choice");
      if (localTrigger.transition.state.phase.kind === "awaiting-choice") {
        expect(localTrigger.transition.state.phase.encounter.encounterId).toBe(
          asEncounterId(mentorEnc.id)
        );
      }
    }

    // Mentor moved to another region cannot trigger requiredMentor encounter
    const remoteMentorHh = mentorHh.households[mentorHh.householdId];
    const withRemoteMentor: GameState = {
      ...withLocalMentor,
      households:
        remoteMentorHh !== undefined
          ? {
              ...withLocalMentor.households,
              [mentorHh.householdId]: { ...remoteMentorHh, regionId: asRegionId(otherRegion) }
            }
          : withLocalMentor.households,
      characters: {
        ...withLocalMentor.characters,
        [mentorId]: { ...mentorChar, regionId: asRegionId(otherRegion) }
      }
    };
    const remoteAdvance = step(withRemoteMentor, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(remoteAdvance.kind).toBe("accepted");
    if (remoteAdvance.kind === "accepted") {
      expect(remoteAdvance.transition.state.phase.kind).toBe("advancing");
    }

    // Deceased mentor cannot trigger requiredMentor encounter, while player keeps learned skills
    const withDeadMentor: GameState = {
      ...withLocalMentor,
      organizations: releaseCharacterOrganizationMembership(mentorChar, withLocalMentor.organizations),
      households:
        remoteMentorHh !== undefined
          ? {
              ...withLocalMentor.households,
              [mentorHh.householdId]: { ...remoteMentorHh, guardianIds: [] }
            }
          : withLocalMentor.households,
      characters: {
        ...withLocalMentor.characters,
        [mentorId]: {
          ...mentorChar,
          resolution: "archived",
          survival: {
            kind: "deceased",
            deathMonth: adult.currentMonth,
            causeKey: "death.cause.aging"
          }
        }
      }
    };
    const deadAdvance = step(withDeadMentor, { kind: "advance", maxMonths: 1 }, customWorld);
    expect(deadAdvance.kind).toBe("accepted");
    if (deadAdvance.kind === "accepted") {
      expect(deadAdvance.transition.state.phase.kind).toBe("advancing");
      expect(deadAdvance.transition.state.characters[p.id]?.skills["literacy"]).toBeGreaterThanOrEqual(
        0.35
      );
    }

    // Paid-off defaulted debt reports zero remaining balance while preserving default record against re-borrowing
    const paidOffDefaultRes = stepDebtContract(
      {
        id: "debt-e4-defaulted",
        lenderKey: "lender.test",
        principalCents: asCents(20000),
        remainingCents: asCents(1500),
        monthlyInterestBps: 50,
        minimumMonthlyPaymentCents: asCents(2000),
        missedMonths: 4,
        status: "defaulted"
      },
      asCents(5000)
    );
    expect(paidOffDefaultRes.paidCents).toBe(asCents(1500));
    expect(paidOffDefaultRes.updatedDebt.remainingCents).toBe(asCents(0));
    expect(paidOffDefaultRes.updatedDebt.status).toBe("defaulted");
    expect(sumOutstandingDebtCents([paidOffDefaultRes.updatedDebt])).toBe(asCents(0));

    const settledDefaultState: GameState = {
      ...adult,
      characters: {
        ...adult.characters,
        [p.id]: {
          ...p,
          debts: [paidOffDefaultRes.updatedDebt]
        }
      }
    };
    expect(
      step(settledDefaultState, { kind: "perform-action", action: "take-loan" }, world)
    ).toEqual({ kind: "rejected", reason: "loan-limit-reached" });

    const saved = exportSaveJson(settledDefaultState, "e4-paid-default", "2026-11-28T00:00:00.000Z");
    const restored = importSaveJson(saved, world);
    expect(restored.kind).toBe("ok");
    if (restored.kind === "ok") {
      expect(restored.state.characters[p.id]?.debts[0]?.status).toBe("defaulted");
      expect(restored.state.characters[p.id]?.debts[0]?.remainingCents).toBe(asCents(0));
      expect(
        step(restored.state, { kind: "perform-action", action: "take-loan" }, world)
      ).toEqual({ kind: "rejected", reason: "loan-limit-reached" });
    }
  });
});
