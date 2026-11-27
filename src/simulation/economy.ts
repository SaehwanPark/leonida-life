import type { OccupationDefinition } from "../content/worldSchema.js";
import type {
  BenefitsState,
  CarePlacement,
  Character,
  DebtContract,
  HousingTier,
  SmallBusiness
} from "../domain/character.js";
import { asCents, type Cents } from "../domain/types.js";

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
  if (debt.status !== "active" || (debt.remainingCents as number) <= 0) {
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
  carePlacement: CarePlacement,
  enrolledInTraining: boolean
): BenefitsState {
  const monthlyFpg = annualFpgSingleCents / 12;
  const income = monthlyIncomeCents as number;

  // SNAP/food & Medicaid-like subsidies align with low-income eligibility thresholds
  const foodAssistanceActive = income <= monthlyFpg * 1.3;
  const healthSubsidyActive = income <= monthlyFpg * 1.38;

  // Independent Living (age 18-21) applies to youth with out-of-home care history who stay in training/transition
  const independentLivingSupportActive =
    carePlacement.kind === "out-of-home-care" &&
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
