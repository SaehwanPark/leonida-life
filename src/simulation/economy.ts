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
  Household,
  HousingTier,
  SmallBusiness
} from "../domain/character.js";
import { asCents, clampUnit, deriveAgeYears, type Cents, type MonthIndex } from "../domain/types.js";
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
  rng: Pcg32State,
  overbookedHours: number = 0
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
  const onsetProb =
    baseProb + (hasArrears ? 0.002 : 0) + (overbookedHours > 20 ? 0.002 : 0);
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

export function calculateSingleAdultBaselineCostCents(
  tier: HousingTier,
  baseAdultCostCents: number
): Cents {
  const rentCost = getHousingMonthlyRentCents(tier, baseAdultCostCents) as number;
  const nonRentCost = Math.max(10000, Math.round(baseAdultCostCents * 0.45));
  return asCents(rentCost + nonRentCost);
}

export function calculateSavingsYieldCents(savingsAssetsCents: Cents): Cents {
  if ((savingsAssetsCents as number) <= 0) {
    return asCents(0);
  }
  // ~2.4% real APY compounded monthly in constant 2008 dollars, capped to avoid runaway loops
  const yieldAmount = Math.floor((savingsAssetsCents as number) * 0.002);
  return asCents(Math.min(yieldAmount, 60000));
}

/**
 * Abstracted monthly payroll + progressive income tax for constant-dollar adult settlement.
 * Applies 7.65% payroll tax on positive earned income and progressive brackets above a $1,100/mo
 * standard exempt threshold; retirement pensions and public benefits stipends are excluded.
 */
export function calculateMonthlyIncomeTaxCents(
  earnedIncomeCents: Cents,
  taxableYieldCents: Cents = asCents(0)
): Cents {
  const earned = Math.max(0, earnedIncomeCents);
  const passive = Math.max(0, taxableYieldCents);
  if (earned === 0 && passive === 0) {
    return asCents(0);
  }
  const payrollTax = Math.round(earned * 0.0765);
  const grossTaxable = earned + passive;
  const standardExempt = 110000;
  const bracket1Cap = 240000;
  let incomeTax = 0;
  if (grossTaxable > standardExempt) {
    const tier1 = Math.min(grossTaxable, bracket1Cap) - standardExempt;
    incomeTax += Math.round(tier1 * 0.12);
  }
  if (grossTaxable > bracket1Cap) {
    const tier2 = grossTaxable - bracket1Cap;
    incomeTax += Math.round(tier2 * 0.22);
  }
  return asCents(Math.min(earned + passive, payrollTax + incomeTax));
}

export type AdultIncomeSettlement = Readonly<{
  baseWageOrPensionCents: Cents;
  capacityAdjustedWageOrPensionCents: Cents;
  earnedIncomeCents: Cents;
  monthlyTaxCents: Cents;
  taxFromEarnedCents: Cents;
  remainingSavingsTaxCents: Cents;
  netLivingIncomeCents: Cents;
}>;

/**
 * Shared monthly net income and tax settlement for independent adults and co-residents:
 * applies health capacity reduction on wages, payroll + progressive income tax on earned
 * income (plus taxable savings yield when provided), and preserves tax-exempt pensions/stipends.
 */
export function calculateAdultNetMonthlyIncomeSettlement(
  character: Character,
  options?: Readonly<{
    businessDrawCents?: Cents;
    savingsYieldCents?: Cents;
  }>
): AdultIncomeSettlement {
  const baseWageOrPension =
    character.employment.kind === "employed"
      ? character.employment.monthlyWageCents
      : character.employment.kind === "retired"
        ? character.employment.monthlyPensionCents
        : asCents(0);
  const capacityAdjusted =
    character.employment.kind === "employed" && character.health.functionalCapacity < 0.7
      ? asCents(Math.round((baseWageOrPension as number) * character.health.functionalCapacity))
      : baseWageOrPension;
  const businessDraw = options?.businessDrawCents ?? asCents(0);
  const savingsYield = options?.savingsYieldCents ?? asCents(0);
  const ilStipend = character.benefits.independentLivingSupportActive ? 45000 : 0;
  const earnedIncome =
    (character.employment.kind === "employed" ? (capacityAdjusted as number) : 0) +
    (businessDraw as number);
  const monthlyTax = calculateMonthlyIncomeTaxCents(asCents(earnedIncome), savingsYield) as number;
  const taxFromEarned = Math.min(earnedIncome, monthlyTax);
  const remainingSavingsTax = monthlyTax - taxFromEarned;
  const netLivingIncome = Math.max(
    0,
    (capacityAdjusted as number) + (businessDraw as number) - taxFromEarned + ilStipend
  );
  return {
    baseWageOrPensionCents: baseWageOrPension,
    capacityAdjustedWageOrPensionCents: capacityAdjusted,
    earnedIncomeCents: asCents(earnedIncome),
    monthlyTaxCents: asCents(monthlyTax),
    taxFromEarnedCents: asCents(taxFromEarned),
    remainingSavingsTaxCents: asCents(remainingSavingsTax),
    netLivingIncomeCents: asCents(netLivingIncome)
  };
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

export type OccupationQualificationFailure =
  | "region-mismatch"
  | "missing-education"
  | "barred-by-legal-record"
  | "missing-credential"
  | "missing-skill";

/**
 * Checks whether a character meets region, education, legal record, credential, and skill
 * prerequisites for an occupation definition.
 */
export function getOccupationQualificationFailure(
  occ: OccupationDefinition,
  character: Character
): OccupationQualificationFailure | null {
  if (occ.regionIds !== undefined && !occ.regionIds.includes(character.regionId)) {
    return "region-mismatch";
  }
  const hasHighSchoolDiploma =
    character.educationStage === "graduated" || character.credentials.includes("cred.ged");
  if (occ.requiresHighSchool === true && !hasHighSchoolDiploma) {
    return "missing-education";
  }
  if (occ.barredByLegalRecord === true && character.legalRecordCount > 0) {
    return "barred-by-legal-record";
  }
  if (
    occ.requiredCredential !== undefined &&
    !character.credentials.includes(occ.requiredCredential)
  ) {
    return "missing-credential";
  }
  if (occ.requiredSkill !== undefined) {
    const level = character.skills[occ.requiredSkill.skillId] ?? 0;
    if (level < occ.requiredSkill.level) {
      return "missing-skill";
    }
  }
  return null;
}

export function selectEligibleOccupations(
  occupations: readonly OccupationDefinition[],
  player: Character,
  regionalDemandIndex: number = 1.0
): readonly OccupationDefinition[] {
  const scoreOccupation = (occ: OccupationDefinition): number => {
    const dynamicWage = calculateDynamicOccupationWageCents(
      occ.monthlyWageCents,
      regionalDemandIndex,
      player
    ) as number;
    const credentialBonus =
      occ.requiredCredential !== undefined && player.credentials.includes(occ.requiredCredential)
        ? 35000
        : 0;
    const skillAffinity =
      occ.requiredSkill !== undefined
        ? Math.round((player.skills[occ.requiredSkill.skillId] ?? 0) * 45000)
        : 0;
    return dynamicWage + credentialBonus + skillAffinity;
  };

  return occupations
    .filter((occ) => getOccupationQualificationFailure(occ, player) === null)
    .sort(
      (a, b) =>
        scoreOccupation(b) - scoreOccupation(a) ||
        b.monthlyWageCents - a.monthlyWageCents ||
        a.id.localeCompare(b.id)
    );
}

export const OWNED_HOME_EQUITY_CENTS = 1200000;

/**
 * Computes explicit net worth separating liquid cash, savings assets, owned-home equity,
 * and active business balance from accumulated arrears and outstanding debt principal.
 */
export function calculateNetWorthCents(player: Character): Cents {
  const homeEquity = player.housingTier === "owned-home" ? OWNED_HOME_EQUITY_CENTS : 0;
  const businessCash =
    player.business !== null && player.business.active
      ? (player.business.cashCents as number)
      : 0;
  const debtTotal = sumOutstandingDebtCents(player.debts) as number;
  return asCents(
    (player.cashCents as number) +
      (player.savingsAssetsCents as number) +
      homeEquity +
      businessCash -
      (player.arrearsCents as number) -
      debtTotal
  );
}

/**
 * Scales occupation monthly wages with regional demand conditions and credential attainment.
 */
export function calculateDynamicOccupationWageCents(
  baseWageCents: number,
  regionalDemandIndex: number,
  player: Character
): Cents {
  const demandMultiplier = 0.88 + 0.12 * Math.max(0.6, Math.min(1.4, regionalDemandIndex));
  const educationBonus = player.educationStage === "left-early" && !player.credentials.includes("cred.ged")
    ? 0.94
    : 1.0;
  const scaled = Math.round((baseWageCents * demandMultiplier * educationBonus) / 100) * 100;
  return asCents(Math.max(50000, scaled));
}

export type CoResidentSupportTransfer = Readonly<{
  characterId: Character["id"];
  incomeCents: Cents;
  supportCents: Cents;
}>;

export function calculateCoResidentSupportTransfers(
  player: Character,
  household: Household,
  characters: Readonly<Record<string, Character>>,
  baseLivingCostCents: number,
  currentMonth: MonthIndex
): readonly CoResidentSupportTransfer[] {
  const employedCoResidents: Array<
    Readonly<{
      characterId: Character["id"];
      incomeCents: Cents;
      maxSupportCents: Cents;
    }>
  > = [];
  for (const memberId of [...household.memberIds].sort((a, b) => a.localeCompare(b))) {
    if (memberId === player.id || household.guardianIds.includes(memberId)) {
      continue;
    }
    const member = characters[memberId];
    if (
      member === undefined ||
      member.householdId !== household.id ||
      member.resolution !== "active" ||
      member.survival.kind !== "alive" ||
      deriveAgeYears(member.birthMonth, currentMonth) < 18 ||
      member.incarceratedMonthsRemaining > 0 ||
      member.employment.kind === "unemployed"
    ) {
      continue;
    }
    const netIncome = calculateAdultNetMonthlyIncomeSettlement(member).netLivingIncomeCents;
    employedCoResidents.push({
      characterId: member.id,
      incomeCents: netIncome,
      maxSupportCents: asCents(Math.round((netIncome as number) * 0.3))
    });
  }

  const totalSupportCapacity = employedCoResidents.reduce(
    (total, member) => total + (member.maxSupportCents as number),
    0
  );
  const nonOffsettableEssentialCost = Math.max(0, Math.round(baseLivingCostCents) - 15000);
  let remainingSupport = Math.min(
    Math.round(Math.max(0, baseLivingCostCents) * 0.4),
    nonOffsettableEssentialCost,
    totalSupportCapacity
  );
  let remainingCapacity = totalSupportCapacity;

  return employedCoResidents.map((member, index) => {
    const capacity = member.maxSupportCents as number;
    const contribution =
      index === employedCoResidents.length - 1
        ? Math.min(capacity, remainingSupport)
        : Math.min(
            capacity,
            remainingCapacity > 0
              ? Math.round((remainingSupport * capacity) / remainingCapacity)
              : 0
          );
    remainingSupport -= contribution;
    remainingCapacity -= capacity;
    return {
      characterId: member.characterId,
      incomeCents: member.incomeCents,
      supportCents: asCents(contribution)
    };
  });
}

/**
 * Computes the monthly support paid by employed or retired non-guardian adult household members.
 */
export function calculateCoResidentSupportCents(
  player: Character,
  household: Household,
  characters: Readonly<Record<string, Character>>,
  baseLivingCostCents: number,
  currentMonth: MonthIndex
): Cents {
  const transfers = calculateCoResidentSupportTransfers(
    player,
    household,
    characters,
    baseLivingCostCents,
    currentMonth
  );
  return asCents(
    transfers.reduce((total, transfer) => total + (transfer.supportCents as number), 0)
  );
}

export function calculateAdultEssentialCostBeforeSupportCents(params: Readonly<{
  housingTier: HousingTier;
  adultMonthlyEssentialCostCents: number;
  householdMonthlyEssentialCostCents: number;
  costFactor: number;
  benefits: BenefitsState;
  health: HealthState;
  sharedShockCostCents?: number;
}>): Cents {
  const singleAdultBaseline = calculateSingleAdultBaselineCostCents(
    params.housingTier,
    params.adultMonthlyEssentialCostCents
  ) as number;
  const rentCost =
    singleAdultBaseline - Math.max(10000, Math.round(params.adultMonthlyEssentialCostCents * 0.45));
  const sharedHouseholdCostDelta = Math.max(
    0,
    params.householdMonthlyEssentialCostCents - singleAdultBaseline
  );
  const nonRentBase = Math.round(
    params.adultMonthlyEssentialCostCents * 0.45 * params.costFactor
  );
  const foodDiscount = params.benefits.foodAssistanceActive ? 22000 : 0;
  const healthDiscount = params.benefits.healthSubsidyActive ? 12000 : 0;
  const medicalCost = calculateOutOfPocketMedicalCostCents(
    params.health,
    params.benefits.healthSubsidyActive
  ) as number;
  return asCents(
    rentCost +
      Math.max(10000, nonRentBase - foodDiscount - healthDiscount) +
      Math.round(sharedHouseholdCostDelta * params.costFactor) +
      medicalCost +
      (params.sharedShockCostCents ?? 0)
  );
}

export const MONTHLY_ACTIVE_TIME_HOURS = 240;

export type MonthlyTimeBudget = Readonly<{
  totalHours: number;
  workHours: number;
  businessHours: number;
  trainingHours: number;
  childcareHours: number;
  recoveryHours: number;
  discretionaryHoursUsed: number;
  usedHours: number;
  remainingHours: number;
  overbookedHours: number;
  discretionaryFactor: number;
  businessCapacityFactor: number;
}>;

/**
 * Computes competing monthly time commitments across paid work, business operation,
 * vocational training, dependent childcare, illness recovery, and discretionary life actions.
 */
export function calculateMonthlyTimeBudget(
  player: Character,
  household: Household,
  characters: Readonly<Record<string, Character>>,
  month: MonthIndex,
  discretionaryHoursUsed: number = 0
): MonthlyTimeBudget {
  if (player.incarceratedMonthsRemaining > 0 || player.survival.kind === "deceased") {
    return {
      totalHours: MONTHLY_ACTIVE_TIME_HOURS,
      workHours: 0,
      businessHours: 0,
      trainingHours: 0,
      childcareHours: 0,
      recoveryHours: 0,
      discretionaryHoursUsed: 0,
      usedHours: 0,
      remainingHours: 0,
      overbookedHours: 0,
      discretionaryFactor: 0.2,
      businessCapacityFactor: 0
    };
  }

  const playerAgeYears = deriveAgeYears(player.birthMonth, month);
  const workHours = player.employment.kind === "employed" ? 160 : 0;
  const businessHours =
    player.business !== null && player.business.active ? (workHours > 0 ? 50 : 90) : 0;
  const trainingHours =
    player.training !== null && player.health.condition !== "acute-illness" ? 60 : 0;

  let dependentChildCount = 0;
  let adultCoPartnerCount = 0;
  if (playerAgeYears >= 18) {
    for (const mid of household.memberIds) {
      if (mid === player.id) {
        continue;
      }
      const member = characters[mid];
      if (member === undefined || member.survival.kind !== "alive") {
        continue;
      }
      const mAge = deriveAgeYears(member.birthMonth, month);
      if (mAge < 18 && !household.guardianIds.includes(member.id) && (member.birthMonth as number) >= (player.birthMonth as number)) {
        dependentChildCount += 1;
      } else if (mAge >= 18 && !household.guardianIds.includes(member.id)) {
        adultCoPartnerCount += 1;
      }
    }
  }

  const hoursPerChild = adultCoPartnerCount > 0 ? 25 : 45;
  const childcareHours = dependentChildCount * hoursPerChild;
  const recoveryHours =
    player.health.condition === "acute-illness"
      ? 60
      : player.health.condition === "chronic-strain"
        ? 30
        : 0;

  const fixedUsedHours = workHours + businessHours + trainingHours + childcareHours + recoveryHours;
  const safeDiscretionaryUsed = Math.max(0, Math.round(discretionaryHoursUsed));
  const usedHours = fixedUsedHours + safeDiscretionaryUsed;
  const remainingHours = Math.max(0, MONTHLY_ACTIVE_TIME_HOURS - usedHours);
  const overbookedHours = Math.max(0, fixedUsedHours - MONTHLY_ACTIVE_TIME_HOURS);
  const discretionaryFactor = clampUnit(remainingHours / 120);
  const businessCapacityFactor =
    workHours > 0
      ? overbookedHours > 0
        ? 0.55
        : 0.72
      : overbookedHours > 0
        ? Math.max(0.5, 1 - overbookedHours / 160)
        : 1.0;

  return {
    totalHours: MONTHLY_ACTIVE_TIME_HOURS,
    workHours,
    businessHours,
    trainingHours,
    childcareHours,
    recoveryHours,
    discretionaryHoursUsed: safeDiscretionaryUsed,
    usedHours,
    remainingHours,
    overbookedHours,
    discretionaryFactor,
    businessCapacityFactor
  };
}
