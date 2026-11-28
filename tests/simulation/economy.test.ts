import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import type { DebtContract, SmallBusiness } from "../../src/domain/character.js";
import { asCents } from "../../src/domain/types.js";
import {
  calculateMonthlyIncomeTaxCents,
  calculateSavingsYieldCents,
  evaluateBenefitsEligibility,
  getHousingMonthlyRentCents,
  isEligibleFamilyBirth,
  selectEligibleOccupations,
  stepDebtContract,
  stepSmallBusinessCashflow
} from "../../src/simulation/economy.js";
import { initialize } from "../../src/simulation/engine.js";

const world = loadDefaultWorld();

describe("Socioeconomic domain contracts (M3)", () => {
  it("computes explicit debt amortization and defaults after 3 missed months", () => {
    let debt: DebtContract = {
      id: "debt-1",
      lenderKey: "lender.pg.credit-union",
      principalCents: asCents(100000),
      remainingCents: asCents(100000),
      monthlyInterestBps: 100,
      minimumMonthlyPaymentCents: asCents(10000),
      missedMonths: 0,
      status: "active"
    };

    const paidStep = stepDebtContract(debt, asCents(20000));
    expect(paidStep.paidCents).toBe(asCents(10000));
    expect(paidStep.updatedDebt.remainingCents).toBe(asCents(91000));
    expect(paidStep.newlyDefaulted).toBe(false);

    debt = paidStep.updatedDebt;
    const miss1 = stepDebtContract(debt, asCents(0));
    const miss2 = stepDebtContract(miss1.updatedDebt, asCents(0));
    const miss3 = stepDebtContract(miss2.updatedDebt, asCents(0));
    expect(miss1.newlyDefaulted).toBe(false);
    expect(miss2.newlyDefaulted).toBe(false);
    expect(miss3.newlyDefaulted).toBe(true);
    expect(miss3.updatedDebt.status).toBe("defaulted");

    // Subsequent months preserve defaulted status and remaining balance unless explicitly repaid
    const miss4 = stepDebtContract(miss3.updatedDebt, asCents(0));
    expect(miss4.updatedDebt.status).toBe("defaulted");
    expect(miss4.updatedDebt.remainingCents).toBe(miss3.updatedDebt.remainingCents);
    expect(miss4.paidCents).toBe(asCents(0));

    const partialPay = stepDebtContract(miss4.updatedDebt, asCents(5000));
    expect(partialPay.updatedDebt.status).toBe("defaulted");
    expect(partialPay.paidCents).toBe(asCents(5000));
    expect(partialPay.updatedDebt.remainingCents).toBe(
      asCents((miss4.updatedDebt.remainingCents as number) - 5000)
    );
  });

  it("enforces strict < FPG eligibility including exact boundary, zero, and negative income", () => {
    const guidelines = world.pack.fpgGuidelines;
    // 2008 3-person FPG is $17,600 (1,760,000 cents)
    expect(isEligibleFamilyBirth(1760000, 3, guidelines)).toBe(false);
    expect(isEligibleFamilyBirth(1759999, 3, guidelines)).toBe(true);
    expect(isEligibleFamilyBirth(0, 3, guidelines)).toBe(true);
    expect(isEligibleFamilyBirth(-50000, 3, guidelines)).toBe(true);
  });

  it("enforces cashflow conservation and closure on negative cash for small businesses", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 500000 }),
        fc.integer({ min: 50000, max: 400000 }),
        fc.integer({ min: 50000, max: 400000 }),
        (initialCash, revenue, cost) => {
          const biz: SmallBusiness = {
            id: "biz-prop",
            nameKey: "business.pg.harbor-repair",
            cashCents: asCents(initialCash),
            monthlyBaseRevenueCents: asCents(revenue),
            monthlyOperatingCostCents: asCents(cost),
            active: true
          };
          const out = stepSmallBusinessCashflow(biz, 1.0);
          if (initialCash + revenue - cost < 0) {
            expect(out.closedThisMonth).toBe(true);
            expect(out.updatedBusiness.active).toBe(false);
            expect(out.ownerDrawCents).toBe(asCents(0));
          } else {
            expect(out.closedThisMonth).toBe(false);
            expect(
              (out.updatedBusiness.cashCents as number) + (out.ownerDrawCents as number)
            ).toBe(initialCash + revenue - cost);
          }
        }
      )
    );
  });

  it("evaluates safety net and Independent Living eligibility by income and care status", () => {
    const lowIncomeIl = evaluateBenefitsEligibility(
      asCents(80000),
      world.pack.fpgGuidelines.baseCents,
      228,
      { kind: "out-of-home-care", careType: "foster", enteredMonth: 0 as never },
      true
    );
    expect(lowIncomeIl.foodAssistanceActive).toBe(true);
    expect(lowIncomeIl.healthSubsidyActive).toBe(true);
    expect(lowIncomeIl.independentLivingSupportActive).toBe(true);

    const higherIncome = evaluateBenefitsEligibility(
      asCents(350000),
      world.pack.fpgGuidelines.baseCents,
      228,
      { kind: "family" },
      false
    );
    expect(higherIncome.foodAssistanceActive).toBe(false);
    expect(higherIncome.independentLivingSupportActive).toBe(false);
  });

  it("filters barred occupations on legal record while preserving non-barred exit ramps", () => {
    const state = initialize("occ-filter-seed", world);
    const player = state.characters[state.playerId];
    if (player === undefined) {
      return;
    }
    const cleanGrad = {
      ...player,
      educationStage: "graduated" as const,
      credentials: ["cred.office-admin", "cred.auto-tech"],
      legalRecordCount: 0
    };
    const withRecord = {
      ...cleanGrad,
      legalRecordCount: 1
    };

    const cleanJobs = selectEligibleOccupations(world.pack.occupations, cleanGrad).map((o) => o.id);
    const recordJobs = selectEligibleOccupations(world.pack.occupations, withRecord).map((o) => o.id);

    expect(cleanJobs).toContain("port-account-clerk");
    expect(recordJobs).not.toContain("port-account-clerk");
    expect(recordJobs).toContain("port-certified-mechanic");
    expect(recordJobs).toContain("local-laborer");
  });

  it("keeps housing rent positive, savings yield bounded, and progressive taxes zero on pensions/unemployed", () => {
    expect(getHousingMonthlyRentCents("shared-room", 135000)).toBeLessThan(
      getHousingMonthlyRentCents("one-bedroom", 135000)
    );
    expect(calculateSavingsYieldCents(asCents(0))).toBe(asCents(0));
    expect(calculateSavingsYieldCents(asCents(100_000_000))).toBe(asCents(60000));

    expect(calculateMonthlyIncomeTaxCents(asCents(0), asCents(0))).toBe(asCents(0));
    expect(calculateMonthlyIncomeTaxCents(asCents(0), asCents(60000))).toBe(asCents(0));
    const lowWageTax = calculateMonthlyIncomeTaxCents(asCents(145000), asCents(0));
    const highWageTax = calculateMonthlyIncomeTaxCents(asCents(310000), asCents(40000));
    expect(lowWageTax as number).toBeGreaterThan(0);
    expect(highWageTax as number).toBeGreaterThan((lowWageTax as number) * 3);
    expect(highWageTax as number).toBeLessThan(150000);
  });
});
