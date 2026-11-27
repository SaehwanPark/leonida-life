import {
  computeFpgThresholdCents,
  type FpgGuidelineSchema,
  type OccupationDefinition
} from "../content/worldSchema.js";
import type { z } from "zod";
import type {
  BenefitsState,
  BirthContext,
  CarePlacement,
  Character,
  DebtContract,
  HealthState,
  HousingTier,
  SmallBusiness
} from "../domain/character.js";
import { asCents, type Cents } from "../domain/types.js";
import { sampleBernoulli, type Pcg32State } from "./prng.js";

export const DEFAULT_RETIREMENT_PENSION_CENTS = 115000;

export const DEFAULT_HEALTH_STATE: HealthState = {
  condition: "healthy",
  functionalCapacity: 1.0,
  recoveryMonthsRemaining: 0,
  monthlyMedicalCostCents: asCents(0)
};

export function healthMortalityMultiplier(health: HealthState): number {
  switch (health.condition) {
    case "healthy":
      return 1.0;
    case "chronic-strain":
      return 1.2;
    case "acute-illness":
      return 1.35;
  }
}

export function calculateOutOfPocketMedicalCostCents(
  health: HealthState,
  healthSubsidyActive: boolean
): Cents {
  if (health.condition === "healthy" || (health.monthlyMedicalCostCents as number) <= 0) {
    return asCents(0);
  }
  const gross = health.monthlyMedicalCostCents as number;
  return asCents(healthSubsidyActive ? Math.round(gross * 0.25) : gross);
}

/**
 * Transitions monthly health state using only age band, material arrears exposure,
 * active recovery countdown, and RNG (no demographic or care-origin determinism).
 */
export function stepCharacterHealth(
  health: HealthState,
  ageYears: number,
  hasArrears: boolean,
  rng: Pcg32State
): Readonly<{ health: HealthState; nextRng: Pcg32State; changed: boolean }> {
  if (health.condition !== "healthy") {
    const nextRemaining = Math.max(0, health.recoveryMonthsRemaining - 1);
    if (nextRemaining === 0) {
      return { health: DEFAULT_HEALTH_STATE, nextRng: rng, changed: true };
    }
    return {
      health: {
        ...health,
        recoveryMonthsRemaining: nextRemaining
      },
      nextRng: rng,
      changed: false
    };
  }

  const baseProb = ageYears < 18 ? 0.002 : ageYears < 55 ? 0.004 : 0.007;
  const onsetProb = hasArrears ? baseProb + 0.002 : baseProb;
  const roll = sampleBernoulli(rng, onsetProb);
  if (!roll.value) {
    return { health, nextRng: roll.next, changed: false };
  }

  const chronicRoll = sampleBernoulli(roll.next, ageYears >= 50 ? 0.45 : 0.2);
  if (chronicRoll.value) {
    return {
      health: {
        condition: "chronic-strain",
        functionalCapacity: 0.72,
        recoveryMonthsRemaining: 6,
        monthlyMedicalCostCents: asCents(18000)
      },
      nextRng: chronicRoll.next,
      changed: true
    };
  }

  return {
    health: {
      condition: "acute-illness",
      functionalCapacity: 0.55,
      recoveryMonthsRemaining: 3,
      monthlyMedicalCostCents: asCents(28000)
    },
    nextRng: chronicRoll.next,
    changed: true
  };
}

export function applyBudgetSettlement(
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
  const shortfall = cost - available;
  return {
    nextCashCents: asCents(0),
    nextArrearsCents: asCents((existingArrears as number) + shortfall),
    newShortfallCents: asCents(shortfall)
  };
}

export function isEligibleFamilyBirth(
  annualHouseholdIncomeCents: number,
  familySize: number,
  fpgGuidelines: z.infer<typeof FpgGuidelineSchema>
): boolean {
  const threshold = computeFpgThresholdCents(fpgGuidelines, familySize);
  return annualHouseholdIncomeCents < threshold;
}

export function hasOutOfHomeCareHistory(
  carePlacement: CarePlacement,
  birthContext?: BirthContext
): boolean {
  if (carePlacement.kind === "out-of-home-care") {
    return true;
  }
  if (carePlacement.kind === "independent-adult") {
    return carePlacement.hadOutOfHomeCare;
  }
  return birthContext?.kind === "out-of-home-care";
}

export function calculateCountableMonthlyIncomeCents(
  player: Character,
  realizedBusinessDrawCents?: Cents
): Cents {
  const wageOrPension =
    player.employment.kind === "employed"
      ? (player.employment.monthlyWageCents as number)
      : player.employment.kind === "retired"
        ? (player.employment.monthlyPensionCents as number)
        : 0;
  const businessIncome =
    realizedBusinessDrawCents !== undefined
      ? (realizedBusinessDrawCents as number)
      : player.business !== null && player.business.active
        ? Math.max(
            0,
            (player.business.monthlyBaseRevenueCents as number) -
              (player.business.monthlyOperatingCostCents as number)
          )
        : 0;
  return asCents(wageOrPension + businessIncome);
}

export function sumOutstandingDebtCents(debts: readonly DebtContract[]): Cents {
  let sum = 0;
  for (const debt of debts) {
    if (debt.status === "active" || debt.status === "defaulted") {
      sum += debt.remainingCents as number;
    }
  }
  return asCents(sum);
}

export function getHousingMonthlyRentCents(
  tier: HousingTier,
  baseAdultCostCents: number
): Cents {
  const rentFraction = (() => {
    switch (tier) {
      case "shared-room":
        return 0.45;
      case "studio-rental":
        return 0.65;
      case "one-bedroom":
        return 0.9;
      case "owned-home":
        return 0.3;
    }
  })();
  return asCents(Math.round(baseAdultCostCents * rentFraction));
}

export function calculateSavingsYieldCents(savingsAssetsCents: Cents): Cents {
  if ((savingsAssetsCents as number) <= 0) {
    return asCents(0);
  }
  // Modest ~3% APY compounded monthly, capped cleanly to avoid runaway wealth loops
  const yieldAmount = Math.floor((savingsAssetsCents as number) * 0.0025);
  return asCents(Math.min(yieldAmount, 150000));
}

export function stepDebtContract(
  debt: DebtContract,
  availableCashCents: Cents
): Readonly<{
  updatedDebt: DebtContract;
  paidCents: Cents;
  newlyDefaulted: boolean;
}> {
  if (debt.status === "paid") {
    return {
      updatedDebt: { ...debt, remainingCents: asCents(0), status: "paid" },
      paidCents: asCents(0),
      newlyDefaulted: false
    };
  }

  // Defaulted debt retains its unpaid balance and default record until repaid;
  // it never vanishes silently into "paid" on the next month.
  if (debt.status === "defaulted") {
    const remaining = Math.max(0, debt.remainingCents);
    if (remaining === 0 || availableCashCents <= 0) {
      return {
        updatedDebt: { ...debt, remainingCents: asCents(remaining), status: "defaulted" },
        paidCents: asCents(0),
        newlyDefaulted: false
      };
    }
    const payment = Math.min(
      availableCashCents,
      debt.minimumMonthlyPaymentCents,
      remaining
    );
    return {
      updatedDebt: {
        ...debt,
        remainingCents: asCents(remaining - payment),
        status: "defaulted"
      },
      paidCents: asCents(payment),
      newlyDefaulted: false
    };
  }

  if ((debt.remainingCents as number) <= 0) {
    return {
      updatedDebt: { ...debt, remainingCents: asCents(0), status: "paid" },
      paidCents: asCents(0),
      newlyDefaulted: false
    };
  }

  const interest = Math.round(
    ((debt.remainingCents as number) * debt.monthlyInterestBps) / 10000
  );
  const dueBalance = (debt.remainingCents as number) + interest;
  const requiredPayment = Math.min(dueBalance, debt.minimumMonthlyPaymentCents);

  if ((availableCashCents as number) >= requiredPayment) {
    const remaining = dueBalance - requiredPayment;
    const paidOff = remaining <= 0;
    return {
      updatedDebt: {
        ...debt,
        remainingCents: asCents(Math.max(0, remaining)),
        missedMonths: 0,
        status: paidOff ? "paid" : "active"
      },
      paidCents: asCents(requiredPayment),
      newlyDefaulted: false
    };
  }

  const nextMissed = debt.missedMonths + 1;
  const defaulted = nextMissed >= 3;
  return {
    updatedDebt: {
      ...debt,
      remainingCents: asCents(dueBalance),
      missedMonths: nextMissed,
      status: defaulted ? "defaulted" : "active"
    },
    paidCents: asCents(0),
    newlyDefaulted: defaulted
  };
}

/**
 * Business cashflow equation from ORGANIZATION.md:
 * B_{t+1} = B_t + Y_t - X_t + F_t
 */
export function stepSmallBusinessCashflow(
  business: SmallBusiness,
  demandFactor: number
): Readonly<{
  updatedBusiness: SmallBusiness;
  ownerDrawCents: Cents;
  closedThisMonth: boolean;
}> {
  if (!business.active) {
    return { updatedBusiness: business, ownerDrawCents: asCents(0), closedThisMonth: false };
  }
  const revenue = Math.round((business.monthlyBaseRevenueCents as number) * demandFactor);
  const operatingCost = business.monthlyOperatingCostCents as number;
  const nextCashRaw = (business.cashCents as number) + revenue - operatingCost;
  if (nextCashRaw < 0) {
    return {
      updatedBusiness: {
        ...business,
        cashCents: asCents(0),
        active: false
      },
      ownerDrawCents: asCents(0),
      closedThisMonth: true
    };
  }
  // Retain up to $3,000 operating reserve, pay surplus to owner
  const reserveCap = 300000;
  const ownerDraw = Math.max(0, nextCashRaw - reserveCap);
  const retainedCash = nextCashRaw - ownerDraw;
  return {
    updatedBusiness: {
      ...business,
      cashCents: asCents(retainedCash),
      active: true
    },
    ownerDrawCents: asCents(ownerDraw),
    closedThisMonth: false
  };
}

export function evaluateBenefitsEligibility(
  monthlyIncomeCents: Cents,
  annualFpgSingleCents: number,
  ageMonths: number,
  carePlacementOrHistory: CarePlacement | boolean,
  enrolledInTraining: boolean
): BenefitsState {
  const monthlyFpg = annualFpgSingleCents / 12;
  const income = monthlyIncomeCents as number;

  // SNAP/food & Medicaid-like subsidies align with low-income eligibility thresholds
  const foodAssistanceActive = income <= monthlyFpg * 1.3;
  const healthSubsidyActive = income <= monthlyFpg * 1.38;

  const hadOutOfHomeCare =
    typeof carePlacementOrHistory === "boolean"
      ? carePlacementOrHistory
      : hasOutOfHomeCareHistory(carePlacementOrHistory);

  // Independent Living (age 18-21) applies to youth with out-of-home care history who stay in training/transition
  const independentLivingSupportActive =
    hadOutOfHomeCare &&
    ageMonths >= 216 &&
    ageMonths < 252 &&
    enrolledInTraining;

  return {
    foodAssistanceActive,
    healthSubsidyActive,
    independentLivingSupportActive
  };
}

export function selectEligibleOccupations(
  occupations: readonly OccupationDefinition[],
  player: Character
): readonly OccupationDefinition[] {
  return occupations
    .filter((occ) => {
      if (occ.barredByLegalRecord === true && player.legalRecordCount > 0) {
        return false;
      }
      if (
        occ.requiredCredential !== undefined &&
        !player.credentials.includes(occ.requiredCredential)
      ) {
        return false;
      }
      if (occ.requiredSkill !== undefined) {
        const level = player.skills[occ.requiredSkill.skillId] ?? 0;
        if (level < occ.requiredSkill.level) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => b.monthlyWageCents - a.monthlyWageCents || a.id.localeCompare(b.id));
}
