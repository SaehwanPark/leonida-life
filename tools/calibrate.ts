import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadDefaultWorld, type LoadedWorld } from "../src/content/worldLoader.js";
import { deriveAgeMonths, type Cents, type ChoiceId } from "../src/domain/types.js";
import { SAVE_SCHEMA_VERSION } from "../src/persistence/saveEnvelope.js";
import {
  OWNED_HOME_EQUITY_CENTS,
  calculateCountableMonthlyIncomeCents,
  calculateNetWorthCents,
  sumOutstandingDebtCents
} from "../src/simulation/economy.js";
import { initialize, step, type GameState, type PlayerPolicy } from "../src/simulation/engine.js";
import { annualToMonthlyProbability, createRngStreams, sampleBernoulli } from "../src/simulation/prng.js";

export type SimulationPolicyName =
  | "first-choice"
  | "frugal-first"
  | "study-focused"
  | "workshop-focused";

export type ValidationCheck = Readonly<{
  name: string;
  passed: boolean;
  detail: string;
}>;

export type QuantileSummary = Readonly<{
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
  iqr: number;
}>;

export type AgeMilestoneMetrics = Readonly<{
  ageYears: 18 | 30 | 50 | 65;
  aliveCount: number;
  denominatorCount: number;
  survivalRate: number;
  cashDollars: QuantileSummary;
  arrearsDollars: QuantileSummary;
  debtDollars: QuantileSummary;
  netWorthDollars: QuantileSummary;
  inArrearsRate: number;
  meanHouseholdSize: number;
  employedCount: number;
  employedRate: number;
  meanCredentials: number;
  housingShares: Readonly<{
    sharedRoom: number;
    studioRental: number;
    oneBedroom: number;
    ownedHome: number;
  }>;
  healthShares: Readonly<{
    healthy: number;
    chronicStrain: number;
    acuteIllness: number;
  }>;
}>;

export type SurvivalComparisonPoint = Readonly<{
  ageYears: number;
  aliveCount: number;
  denominatorCount: number;
  observedRate: number;
  analyticalRate: number;
  standardError: number;
  zScore: number;
}>;

export type OutlierSummary = Readonly<{
  earliestDeathSeed: string;
  earliestDeathAgeYears: number;
  maxNetWorthSeed: string;
  maxNetWorthDollars: number;
  maxArrearsSeed: string;
  maxArrearsDollars: number;
}>;

export type PolicyMetrics = Readonly<{
  policy: SimulationPolicyName;
  sampleCount: number;
  ineligibleFamilyStarts: number;
  fosterCareStarts: number;
  earlyDeathsBefore18: number;
  earlyDeathRateBefore18: number;
  meanLifespanYears: number;
  lifespanSeYears: number;
  medianLifespanYears: number;
  lifespanIqrYears: number;
  meanPersonalCashDollars: number;
  meanSavingsDollars: number;
  meanArrearsDollars: number;
  meanFinalDebtDollars: number;
  meanFinalNetWorthDollars: number;
  medianFinalNetWorthDollars: number;
  meanMechanicsSkill: number;
  meanLiteracySkill: number;
  meanMonthsWithArrears: number;
  meanAdultUnemployedMonths: number;
  meanAdultEmployedMonths: number;
  everAppliedBenefitsRate: number;
  everOwnedHomeRate: number;
  everIncarceratedRate: number;
  meanResolvedEncounters: number;
  meanNotableChoices: number;
  educationDistribution: Readonly<{ graduated: number; leftEarly: number }>;
  peakOccupationCounts: Readonly<Record<string, number>>;
  survivalByAge: readonly SurvivalComparisonPoint[];
  ageMilestones: readonly AgeMilestoneMetrics[];
  outliers: OutlierSummary;
  elapsedMs: number;
  msPerLife: number;
}>;

export type PairedExperimentComparison = Readonly<{
  experimentId: string;
  factorChanged: string;
  seedPrefix: string;
  sampleCount: number;
  policyA: Readonly<{ label: string; policy: PlayerPolicy }>;
  policyB: Readonly<{ label: string; policy: PlayerPolicy }>;
  deltaNetWorthAt50Dollars: number;
  deltaArrearsMonths: number;
  deltaEmployedRateAt30: number;
  deltaLiteracy: number;
  deltaMechanics: number;
  deltaMeanCredentialsAt30: number;
}>;

export type BaseMortalitySamplerReport = Readonly<{
  sampleCount: number;
  seedPrefix: string;
  analyticalMonthlyLifeExpectancyYears: number;
  meanLifespanYears: number;
  lifespanSeYears: number;
  survivalByAge: readonly SurvivalComparisonPoint[];
  elapsedMs: number;
}>;

export type CalibrationReport = Readonly<{
  productVersion: string;
  engineVersion: string;
  worldPackVersion: string;
  calibrationVersion: string;
  saveSchemaVersion: number;
  sourceCommit: string;
  seedPrefix: string;
  sampleCount: number;
  notRealWorldCausalEstimate: true;
  designNotes: readonly string[];
  officialPublishedLifeExpectancyYears: number;
  empiricalSingleYearLifeExpectancyYears: number;
  analyticalLifeExpectancyYears: number;
  empiricalLifeExpectancyYears: number;
  baseMortalitySampler: BaseMortalitySamplerReport;
  policies: readonly PolicyMetrics[];
  pairedSingleFactorExperiments: readonly PairedExperimentComparison[];
  validation: Readonly<{
    passed: boolean;
    implementationChecks: readonly ValidationCheck[];
    eligibilityChecks: readonly ValidationCheck[];
    gameModelChecks: readonly ValidationCheck[];
    checks: readonly ValidationCheck[];
  }>;
}>;

function readProductVersion(): string {
  const packageJson: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8")
  );
  if (
    typeof packageJson !== "object" ||
    packageJson === null ||
    !("version" in packageJson) ||
    typeof packageJson.version !== "string"
  ) {
    throw new Error("package.json is missing a string version");
  }
  return packageJson.version;
}

function readSourceCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim() || "unknown";
  } catch {
    return "unknown";
  }
}

const MILESTONE_AGES = [18, 30, 50, 65] as const;
const SURVIVAL_CHECK_AGES = [18, 30, 50, 65, 85] as const;

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function centsToDollars(cents: Cents): number {
  return (cents as number) / 100;
}

function quantileAtSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const loVal = sorted[lo] ?? 0;
  const hiVal = sorted[hi] ?? loVal;
  return loVal + (hiVal - loVal) * (idx - lo);
}

function computeQuantiles(values: readonly number[], decimals: number = 0): QuantileSummary {
  if (values.length === 0) {
    return { min: 0, p25: 0, median: 0, p75: 0, max: 0, iqr: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const min = roundTo(sorted[0] ?? 0, decimals);
  const p25 = roundTo(quantileAtSorted(sorted, 0.25), decimals);
  const median = roundTo(quantileAtSorted(sorted, 0.5), decimals);
  const p75 = roundTo(quantileAtSorted(sorted, 0.75), decimals);
  const max = roundTo(sorted[sorted.length - 1] ?? 0, decimals);
  return {
    min,
    p25,
    median,
    p75,
    max,
    iqr: roundTo(p75 - p25, decimals)
  };
}

function computeMeanAndSe(values: readonly number[]): Readonly<{ mean: number; se: number }> {
  const n = values.length;
  if (n === 0) {
    return { mean: 0, se: 0 };
  }
  const mean = values.reduce((acc, v) => acc + v, 0) / n;
  if (n === 1) {
    return { mean, se: 0 };
  }
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1);
  return { mean, se: Math.sqrt(variance / n) };
}

function computeAnalyticalMortalitySummary(
  world: LoadedWorld,
  ages: readonly number[]
): Readonly<{ survivalMap: Map<number, number>; monthlyExpectedYears: number }> {
  const bands = world.calibration.mortalityBaseline.bands;
  const targetMonths = new Map<number, number>(ages.map((a) => [a * 12, a]));
  const survivalMap = new Map<number, number>();
  let survival = 1.0;
  let monthlyExpectedYears = 0;

  // Engine draws monthly death at ageMonths = 1..maxMonth where ageYears = floor(ageMonths / 12)
  for (let ageMonth = 1; ageMonth <= 120 * 12; ageMonth += 1) {
    const ageYears = Math.floor(ageMonth / 12);
    const band =
      bands.find((b) => ageYears >= b.minAgeYears && ageYears <= b.maxAgeYearsInclusive) ??
      bands[bands.length - 1];
    if (band === undefined) {
      throw new Error("Calibration mortality baseline has no bands");
    }
    const monthlyProb = annualToMonthlyProbability(band.calibratedAnnualProb);
    survival *= 1 - monthlyProb;
    monthlyExpectedYears += survival / 12;
    const milestoneAge = targetMonths.get(ageMonth);
    if (milestoneAge !== undefined) {
      survivalMap.set(milestoneAge, survival);
    }
  }
  return { survivalMap, monthlyExpectedYears: roundTo(monthlyExpectedYears, 2) };
}

function runBaseMortalitySampler(
  world: LoadedWorld,
  count: number,
  seedPrefix: string
): BaseMortalitySamplerReport {
  const startMs = performance.now();
  const bands = world.calibration.mortalityBaseline.bands;
  const { survivalMap, monthlyExpectedYears } = computeAnalyticalMortalitySummary(
    world,
    SURVIVAL_CHECK_AGES
  );
  const aliveCounts = new Map<number, number>(SURVIVAL_CHECK_AGES.map((a) => [a, 0]));
  const lifespans: number[] = [];

  for (let i = 0; i < count; i += 1) {
    const seed = `${seedPrefix}-base-${String(i).padStart(4, "0")}`;
    let healthRng = createRngStreams(seed).health;
    let deathMonth = 120 * 12;
    for (let ageMonth = 1; ageMonth <= 120 * 12; ageMonth += 1) {
      const ageYears = Math.floor(ageMonth / 12);
      const band =
        bands.find((b) => ageYears >= b.minAgeYears && ageYears <= b.maxAgeYearsInclusive) ??
        bands[bands.length - 1];
      if (band === undefined) {
        throw new Error("Calibration mortality baseline has no bands");
      }
      const roll = sampleBernoulli(healthRng, annualToMonthlyProbability(band.calibratedAnnualProb));
      healthRng = roll.next;
      if (roll.value) {
        deathMonth = ageMonth;
        break;
      }
    }
    lifespans.push(deathMonth / 12);
    for (const checkAge of SURVIVAL_CHECK_AGES) {
      if (deathMonth > checkAge * 12) {
        aliveCounts.set(checkAge, (aliveCounts.get(checkAge) ?? 0) + 1);
      }
    }
  }

  const denom = Math.max(1, count);
  const stats = computeMeanAndSe(lifespans);
  const survivalByAge: SurvivalComparisonPoint[] = SURVIVAL_CHECK_AGES.map((ageYears) => {
    const aliveCount = aliveCounts.get(ageYears) ?? 0;
    const observedRate = aliveCount / denom;
    const analyticalRate = survivalMap.get(ageYears) ?? 0;
    const standardError = Math.sqrt((analyticalRate * (1 - analyticalRate)) / denom);
    const zScore = standardError > 0 ? (observedRate - analyticalRate) / standardError : 0;
    return {
      ageYears,
      aliveCount,
      denominatorCount: count,
      observedRate: roundTo(observedRate, 4),
      analyticalRate: roundTo(analyticalRate, 4),
      standardError: roundTo(standardError, 4),
      zScore: roundTo(zScore, 2)
    };
  });

  return {
    sampleCount: count,
    seedPrefix,
    analyticalMonthlyLifeExpectancyYears: monthlyExpectedYears,
    meanLifespanYears: roundTo(stats.mean, 2),
    lifespanSeYears: roundTo(stats.se, 2),
    survivalByAge,
    elapsedMs: roundTo(performance.now() - startMs, 1)
  };
}

function policyConfig(name: SimulationPolicyName): PlayerPolicy {
  switch (name) {
    case "first-choice":
      return { savingsFocus: "balanced", activityFocus: "balanced", careerFocus: "steady" };
    case "frugal-first":
      return { savingsFocus: "frugal", activityFocus: "balanced", careerFocus: "auto-job-search" };
    case "study-focused":
      return {
        savingsFocus: "invest-savings",
        activityFocus: "study",
        careerFocus: "auto-job-search"
      };
    case "workshop-focused":
      return {
        savingsFocus: "invest-savings",
        activityFocus: "workshop",
        careerFocus: "auto-job-search"
      };
  }
}

function selectChoiceForPolicy(
  useStudyEncounterPreference: boolean,
  available: readonly ChoiceId[]
): ChoiceId {
  const first = available[0];
  if (first === undefined) {
    throw new Error("No available choices");
  }
  if (useStudyEncounterPreference && available.length > 1) {
    const second = available[1];
    // Prefer study/library options when paired against workshop/errand first options
    if (
      second !== undefined &&
      (second === "library-reading" ||
        second === "ask-teacher-elena" ||
        second === "focus-graduation" ||
        second === "picture-books")
    ) {
      return second;
    }
  }
  return first;
}

type CohortRunSpec = Readonly<{
  policyName: SimulationPolicyName;
  policy: PlayerPolicy;
  useStudyEncounterPreference: boolean;
  useAutonomousAdultActions: boolean;
}>;

function applyAutonomousAdultStepActions(state: GameState, world: LoadedWorld): GameState {
  if (state.phase.kind !== "advancing") {
    return state;
  }
  const player = state.characters[state.playerId];
  if (player === undefined || player.incarceratedMonthsRemaining > 0) {
    return state;
  }
  const ageMonths = deriveAgeMonths(player.birthMonth, state.currentMonth);
  if (ageMonths < 216) {
    return state;
  }
  let cur = state;

  if ((player.arrearsCents as number) > 0 && (player.cashCents as number) >= 30000) {
    const payRes = step(cur, { kind: "perform-action", action: "pay-arrears" }, world);
    if (payRes.kind === "accepted") {
      cur = payRes.transition.state;
    }
  }

  const pAfterPay = cur.characters[cur.playerId];
  if (pAfterPay !== undefined && !pAfterPay.benefits.foodAssistanceActive) {
    const monthlyFpg = world.pack.fpgGuidelines.baseCents / 12;
    const countable = calculateCountableMonthlyIncomeCents(pAfterPay) as number;
    if (countable <= monthlyFpg * 1.3) {
      const benRes = step(cur, { kind: "perform-action", action: "apply-benefits" }, world);
      if (benRes.kind === "accepted") {
        cur = benRes.transition.state;
      }
    }
  }

  const pAfterBen = cur.characters[cur.playerId];
  if (
    pAfterBen !== undefined &&
    (pAfterBen.arrearsCents as number) === 0 &&
    pAfterBen.employment.kind === "employed"
  ) {
    const cash = pAfterBen.cashCents as number;
    const shouldUpgrade =
      (pAfterBen.housingTier === "shared-room" && cash >= 300000) ||
      (pAfterBen.housingTier === "studio-rental" && cash >= 550000) ||
      (pAfterBen.housingTier === "one-bedroom" && cash >= 2500000);
    if (shouldUpgrade) {
      const upgRes = step(cur, { kind: "perform-action", action: "upgrade-housing" }, world);
      if (upgRes.kind === "accepted") {
        cur = upgRes.transition.state;
      }
    }
  }

  return cur;
}

function computeNetWorthDollars(state: GameState): number {
  const player = state.characters[state.playerId];
  if (player === undefined) {
    return 0;
  }
  return (calculateNetWorthCents(player) as number) / 100;
}

function runCohortWithSpec(
  world: LoadedWorld,
  spec: CohortRunSpec,
  count: number,
  seedPrefix: string
): PolicyMetrics {
  const startMs = performance.now();
  const { survivalMap: analyticalSurvival } = computeAnalyticalMortalitySummary(
    world,
    SURVIVAL_CHECK_AGES
  );
  let ineligibleFamilyStarts = 0;
  let fosterCareStarts = 0;
  let earlyDeathsBefore18 = 0;
  const lifespans: number[] = [];
  const finalCashDollars: number[] = [];
  const finalSavingsDollars: number[] = [];
  const finalArrearsDollars: number[] = [];
  const finalDebtDollars: number[] = [];
  const finalNetWorthDollars: number[] = [];
  const mechanicsSkills: number[] = [];
  const literacySkills: number[] = [];
  const monthsWithArrearsList: number[] = [];
  const adultUnemployedMonthsList: number[] = [];
  const adultEmployedMonthsList: number[] = [];
  const resolvedEncountersList: number[] = [];
  const notableChoicesList: number[] = [];
  let everAppliedBenefitsCount = 0;
  let everOwnedHomeCount = 0;
  let everIncarceratedCount = 0;
  let graduatedCount = 0;
  let leftEarlyCount = 0;
  const peakOccupationCounts: Record<string, number> = {};

  const survivalAliveCounts = new Map<number, number>(SURVIVAL_CHECK_AGES.map((a) => [a, 0]));
  const milestoneSnapshots = new Map<
    number,
    {
      cashDollars: number[];
      arrearsDollars: number[];
      debtDollars: number[];
      netWorthDollars: number[];
      inArrearsCount: number;
      householdSizeTotal: number;
      employedCount: number;
      credentialsTotal: number;
      aliveCount: number;
      housingCounts: { sharedRoom: number; studioRental: number; oneBedroom: number; ownedHome: number };
      healthCounts: { healthy: number; chronicStrain: number; acuteIllness: number };
    }
  >(
    MILESTONE_AGES.map((a) => [
      a,
      {
        cashDollars: [],
        arrearsDollars: [],
        debtDollars: [],
        netWorthDollars: [],
        inArrearsCount: 0,
        householdSizeTotal: 0,
        employedCount: 0,
        credentialsTotal: 0,
        aliveCount: 0,
        housingCounts: { sharedRoom: 0, studioRental: 0, oneBedroom: 0, ownedHome: 0 },
        healthCounts: { healthy: 0, chronicStrain: 0, acuteIllness: 0 }
      }
    ])
  );

  let earliestDeathSeed = `${seedPrefix}-0000`;
  let earliestDeathAgeYears = Infinity;
  let maxNetWorthSeed = `${seedPrefix}-0000`;
  let maxNetWorthDollars = -Infinity;
  let maxArrearsSeed = `${seedPrefix}-0000`;
  let maxArrearsDollars = -Infinity;

  const targetStepAges = new Set<number>([...MILESTONE_AGES, ...SURVIVAL_CHECK_AGES]);
  const sortedTargetMonths = [...targetStepAges].map((a) => a * 12).sort((a, b) => a - b);

  for (let i = 0; i < count; i += 1) {
    const seed = `${seedPrefix}-${String(i).padStart(4, "0")}`;
    let state: GameState = initialize(seed, world);
    const startPlayer = state.characters[state.playerId];
    if (startPlayer?.birthContext.kind === "family") {
      if (
        startPlayer.birthContext.annualHouseholdIncomeCents >=
        startPlayer.birthContext.fpgThresholdCents
      ) {
        ineligibleFamilyStarts += 1;
      }
    } else if (startPlayer?.birthContext.kind === "out-of-home-care") {
      fosterCareStarts += 1;
    }

    const polRes = step(state, { kind: "set-policy", policy: spec.policy }, world);
    if (polRes.kind === "accepted") {
      state = polRes.transition.state;
    }

    let monthsWithArrears = 0;
    let adultUnemployedMonths = 0;
    let adultEmployedMonths = 0;
    let everAppliedBenefits = false;
    let everOwnedHome = false;
    let everIncarcerated = false;
    let lastKnownOccupation = "unemployed";
    const recordedTargetMonths = new Set<number>();

    let guard = 0;
    while (state.phase.kind !== "ended" && guard < 4000) {
      guard += 1;
      if (state.phase.kind === "awaiting-choice") {
        const chosenId = selectChoiceForPolicy(
          spec.useStudyEncounterPreference,
          state.phase.encounter.availableChoiceIds
        );
        const res = step(
          state,
          {
            kind: "choose",
            encounterId: state.phase.encounter.encounterId,
            choiceId: chosenId
          },
          world
        );
        if (res.kind === "rejected") {
          throw new Error(`Choice rejected: ${res.reason}`);
        }
        state = res.transition.state;
      } else {
        if (spec.useAutonomousAdultActions) {
          state = applyAutonomousAdultStepActions(state, world);
        }
        const playerBefore = state.characters[state.playerId];
        const ageMonthsNow =
          playerBefore === undefined ? 0 : deriveAgeMonths(playerBefore.birthMonth, state.currentMonth);
        const nextTargetMonth = sortedTargetMonths.find((m) => m > ageMonthsNow);
        const stepSize =
          nextTargetMonth !== undefined ? Math.min(12, nextTargetMonth - ageMonthsNow) : 12;

        const prevLogLen = state.lifeLog.length;
        const res = step(state, { kind: "advance", maxMonths: Math.max(1, stepSize) }, world);
        if (res.kind === "rejected") {
          throw new Error(`Advance rejected: ${res.reason}`);
        }
        state = res.transition.state;

        // Track monthly indicators across the newly emitted events
        for (let k = prevLogLen; k < state.lifeLog.length; k += 1) {
          const ev = state.lifeLog[k];
          if (ev === undefined) {
            continue;
          }
          if (ev.kind === "housing-changed" && ev.tier === "owned-home") {
            everOwnedHome = true;
          } else if (ev.kind === "benefits-updated" && ev.benefits.foodAssistanceActive) {
            everAppliedBenefits = true;
          } else if (ev.kind === "legal-outcome" && ev.incarceratedMonths > 0) {
            everIncarcerated = true;
          } else if (ev.kind === "arrears-incurred" && ev.scope === "personal") {
            monthsWithArrears += 1;
          } else if (ev.kind === "month-advanced") {
            const curP = state.characters[state.playerId];
            if (ev.ageMonths >= 216 && ev.ageMonths < 65 * 12) {
              if (curP?.employment.kind === "unemployed") {
                adultUnemployedMonths += 1;
              } else if (curP?.employment.kind === "employed") {
                adultEmployedMonths += 1;
                lastKnownOccupation = curP.employment.occupationId;
              }
            }
          }
        }

        const pAfter = state.characters[state.playerId];
        if (pAfter !== undefined && state.phase.kind !== "ended") {
          if (pAfter.employment.kind === "employed") {
            lastKnownOccupation = pAfter.employment.occupationId;
          }
          const ageM = deriveAgeMonths(pAfter.birthMonth, state.currentMonth);
          if (pAfter.housingTier === "owned-home") {
            everOwnedHome = true;
          }
          if (pAfter.incarceratedMonthsRemaining > 0) {
            everIncarcerated = true;
          }
          if (targetStepAges.has(ageM / 12) && !recordedTargetMonths.has(ageM)) {
            recordedTargetMonths.add(ageM);
            const ageY = ageM / 12;
            const prevSurvival = survivalAliveCounts.get(ageY);
            if (prevSurvival !== undefined) {
              survivalAliveCounts.set(ageY, prevSurvival + 1);
            }
            const bucket = milestoneSnapshots.get(ageY);
            if (bucket !== undefined) {
              bucket.aliveCount += 1;
              bucket.cashDollars.push(centsToDollars(pAfter.cashCents));
              bucket.arrearsDollars.push(centsToDollars(pAfter.arrearsCents));
              bucket.debtDollars.push(centsToDollars(sumOutstandingDebtCents(pAfter.debts)));
              bucket.netWorthDollars.push(computeNetWorthDollars(state));
              if ((pAfter.arrearsCents as number) > 0) {
                bucket.inArrearsCount += 1;
              }
              bucket.householdSizeTotal += state.households[pAfter.householdId]?.memberIds.length ?? 1;
              if (pAfter.employment.kind === "employed") {
                bucket.employedCount += 1;
              }
              bucket.credentialsTotal += pAfter.credentials.length;
              if (pAfter.housingTier === "shared-room") bucket.housingCounts.sharedRoom += 1;
              else if (pAfter.housingTier === "studio-rental") bucket.housingCounts.studioRental += 1;
              else if (pAfter.housingTier === "one-bedroom") bucket.housingCounts.oneBedroom += 1;
              else bucket.housingCounts.ownedHome += 1;
              if (pAfter.health.condition === "healthy") bucket.healthCounts.healthy += 1;
              else if (pAfter.health.condition === "chronic-strain") bucket.healthCounts.chronicStrain += 1;
              else bucket.healthCounts.acuteIllness += 1;
            }
          }
        }
      }
    }

    if (state.phase.kind !== "ended") {
      throw new Error(`Life did not terminate for seed ${seed}`);
    }

    const summary = state.phase.summary;
    const endPlayer = state.characters[state.playerId];
    const ageYearsExact = summary.ageMonthsAtDeath / 12;
    lifespans.push(ageYearsExact);
    if (!summary.reachedAdulthood) {
      earlyDeathsBefore18 += 1;
    }

    const cashD = centsToDollars(summary.finalCashCents);
    const savingsD = centsToDollars(summary.finalSavingsAssetsCents);
    const homeEquityD = summary.finalHousingTier === "owned-home" ? OWNED_HOME_EQUITY_CENTS / 100 : 0;
    const arrearsD = centsToDollars(summary.finalArrearsCents);
    const debtD = centsToDollars(summary.finalDebtRemainingCents);
    const netWorthD = cashD + savingsD + homeEquityD - arrearsD - debtD;

    finalCashDollars.push(cashD);
    finalSavingsDollars.push(savingsD);
    finalArrearsDollars.push(arrearsD);
    finalDebtDollars.push(debtD);
    finalNetWorthDollars.push(netWorthD);
    mechanicsSkills.push(endPlayer?.skills["mechanics"] ?? 0);
    literacySkills.push(endPlayer?.skills["literacy"] ?? 0);
    monthsWithArrearsList.push(monthsWithArrears);
    adultUnemployedMonthsList.push(adultUnemployedMonths);
    adultEmployedMonthsList.push(adultEmployedMonths);
    resolvedEncountersList.push(state.triggeredEncounterIds.length);
    notableChoicesList.push(state.notableChoices.length);
    if (summary.finalEducationStage === "graduated") {
      graduatedCount += 1;
    } else if (summary.finalEducationStage === "left-early") {
      leftEarlyCount += 1;
    }
    peakOccupationCounts[lastKnownOccupation] = (peakOccupationCounts[lastKnownOccupation] ?? 0) + 1;
    if (everAppliedBenefits) {
      everAppliedBenefitsCount += 1;
    }
    if (everOwnedHome) {
      everOwnedHomeCount += 1;
    }
    if (everIncarcerated) {
      everIncarceratedCount += 1;
    }

    if (ageYearsExact < earliestDeathAgeYears) {
      earliestDeathAgeYears = ageYearsExact;
      earliestDeathSeed = seed;
    }
    if (netWorthD > maxNetWorthDollars) {
      maxNetWorthDollars = netWorthD;
      maxNetWorthSeed = seed;
    }
    if (arrearsD > maxArrearsDollars) {
      maxArrearsDollars = arrearsD;
      maxArrearsSeed = seed;
    }
  }

  const elapsedMs = performance.now() - startMs;
  const lifespanStats = computeMeanAndSe(lifespans);
  const lifespanQuantiles = computeQuantiles(lifespans, 2);
  const netWorthQuantiles = computeQuantiles(finalNetWorthDollars, 0);
  const denom = Math.max(1, count);

  const survivalByAge: SurvivalComparisonPoint[] = SURVIVAL_CHECK_AGES.map((ageYears) => {
    const aliveCount = survivalAliveCounts.get(ageYears) ?? 0;
    const observedRate = aliveCount / denom;
    const analyticalRate = analyticalSurvival.get(ageYears) ?? 0;
    const standardError = Math.sqrt((analyticalRate * (1 - analyticalRate)) / denom);
    const zScore = standardError > 0 ? (observedRate - analyticalRate) / standardError : 0;
    return {
      ageYears,
      aliveCount,
      denominatorCount: count,
      observedRate: roundTo(observedRate, 4),
      analyticalRate: roundTo(analyticalRate, 4),
      standardError: roundTo(standardError, 4),
      zScore: roundTo(zScore, 2)
    };
  });

  const ageMilestones: AgeMilestoneMetrics[] = MILESTONE_AGES.map((ageYears) => {
    const bucket = milestoneSnapshots.get(ageYears);
    if (bucket === undefined || bucket.aliveCount === 0) {
      return {
        ageYears,
        aliveCount: 0,
        denominatorCount: count,
        survivalRate: 0,
        cashDollars: computeQuantiles([], 0),
        arrearsDollars: computeQuantiles([], 0),
        debtDollars: computeQuantiles([], 0),
        netWorthDollars: computeQuantiles([], 0),
        inArrearsRate: 0,
        meanHouseholdSize: 0,
        employedCount: 0,
        employedRate: 0,
        meanCredentials: 0,
        housingShares: { sharedRoom: 0, studioRental: 0, oneBedroom: 0, ownedHome: 0 },
        healthShares: { healthy: 0, chronicStrain: 0, acuteIllness: 0 }
      };
    }
    return {
      ageYears,
      aliveCount: bucket.aliveCount,
      denominatorCount: count,
      survivalRate: roundTo(bucket.aliveCount / denom, 4),
      cashDollars: computeQuantiles(bucket.cashDollars, 0),
      arrearsDollars: computeQuantiles(bucket.arrearsDollars, 0),
      debtDollars: computeQuantiles(bucket.debtDollars, 0),
      netWorthDollars: computeQuantiles(bucket.netWorthDollars, 0),
      inArrearsRate: roundTo(bucket.inArrearsCount / bucket.aliveCount, 4),
      meanHouseholdSize: roundTo(bucket.householdSizeTotal / bucket.aliveCount, 2),
      employedCount: bucket.employedCount,
      employedRate: roundTo(bucket.employedCount / bucket.aliveCount, 4),
      meanCredentials: roundTo(bucket.credentialsTotal / bucket.aliveCount, 3),
      housingShares: {
        sharedRoom: roundTo(bucket.housingCounts.sharedRoom / bucket.aliveCount, 4),
        studioRental: roundTo(bucket.housingCounts.studioRental / bucket.aliveCount, 4),
        oneBedroom: roundTo(bucket.housingCounts.oneBedroom / bucket.aliveCount, 4),
        ownedHome: roundTo(bucket.housingCounts.ownedHome / bucket.aliveCount, 4)
      },
      healthShares: {
        healthy: roundTo(bucket.healthCounts.healthy / bucket.aliveCount, 4),
        chronicStrain: roundTo(bucket.healthCounts.chronicStrain / bucket.aliveCount, 4),
        acuteIllness: roundTo(bucket.healthCounts.acuteIllness / bucket.aliveCount, 4)
      }
    };
  });

  return {
    policy: spec.policyName,
    sampleCount: count,
    ineligibleFamilyStarts,
    fosterCareStarts,
    earlyDeathsBefore18,
    earlyDeathRateBefore18: roundTo(earlyDeathsBefore18 / denom, 4),
    meanLifespanYears: roundTo(lifespanStats.mean, 2),
    lifespanSeYears: roundTo(lifespanStats.se, 2),
    medianLifespanYears: lifespanQuantiles.median,
    lifespanIqrYears: lifespanQuantiles.iqr,
    meanPersonalCashDollars: Math.round(computeMeanAndSe(finalCashDollars).mean),
    meanSavingsDollars: Math.round(computeMeanAndSe(finalSavingsDollars).mean),
    meanArrearsDollars: Math.round(computeMeanAndSe(finalArrearsDollars).mean),
    meanFinalDebtDollars: Math.round(computeMeanAndSe(finalDebtDollars).mean),
    meanFinalNetWorthDollars: Math.round(computeMeanAndSe(finalNetWorthDollars).mean),
    medianFinalNetWorthDollars: netWorthQuantiles.median,
    meanMechanicsSkill: roundTo(computeMeanAndSe(mechanicsSkills).mean, 4),
    meanLiteracySkill: roundTo(computeMeanAndSe(literacySkills).mean, 4),
    meanMonthsWithArrears: roundTo(computeMeanAndSe(monthsWithArrearsList).mean, 2),
    meanAdultUnemployedMonths: roundTo(computeMeanAndSe(adultUnemployedMonthsList).mean, 2),
    meanAdultEmployedMonths: roundTo(computeMeanAndSe(adultEmployedMonthsList).mean, 2),
    everAppliedBenefitsRate: roundTo(everAppliedBenefitsCount / denom, 4),
    everOwnedHomeRate: roundTo(everOwnedHomeCount / denom, 4),
    everIncarceratedRate: roundTo(everIncarceratedCount / denom, 4),
    meanResolvedEncounters: roundTo(computeMeanAndSe(resolvedEncountersList).mean, 2),
    meanNotableChoices: roundTo(computeMeanAndSe(notableChoicesList).mean, 2),
    educationDistribution: { graduated: graduatedCount, leftEarly: leftEarlyCount },
    peakOccupationCounts,
    survivalByAge,
    ageMilestones,
    outliers: {
      earliestDeathSeed,
      earliestDeathAgeYears: Number.isFinite(earliestDeathAgeYears)
        ? roundTo(earliestDeathAgeYears, 2)
        : 0,
      maxNetWorthSeed,
      maxNetWorthDollars: Number.isFinite(maxNetWorthDollars) ? Math.round(maxNetWorthDollars) : 0,
      maxArrearsSeed,
      maxArrearsDollars: Number.isFinite(maxArrearsDollars) ? Math.round(maxArrearsDollars) : 0
    },
    elapsedMs: roundTo(elapsedMs, 1),
    msPerLife: roundTo(elapsedMs / denom, 2)
  };
}

export function runPolicyCohort(
  world: LoadedWorld,
  policy: SimulationPolicyName,
  count: number,
  seedPrefix: string
): PolicyMetrics {
  return runCohortWithSpec(
    world,
    {
      policyName: policy,
      policy: policyConfig(policy),
      useStudyEncounterPreference: policy === "study-focused",
      useAutonomousAdultActions: policy !== "first-choice"
    },
    count,
    seedPrefix
  );
}

function runPairedExperiment(
  world: LoadedWorld,
  experimentId: string,
  factorChanged: string,
  seedPrefix: string,
  sampleCount: number,
  labelA: string,
  policyA: PlayerPolicy,
  labelB: string,
  policyB: PlayerPolicy
): PairedExperimentComparison {
  const resA = runCohortWithSpec(
    world,
    {
      policyName: "first-choice",
      policy: policyA,
      useStudyEncounterPreference: false,
      useAutonomousAdultActions: false
    },
    sampleCount,
    seedPrefix
  );
  const resB = runCohortWithSpec(
    world,
    {
      policyName: "first-choice",
      policy: policyB,
      useStudyEncounterPreference: false,
      useAutonomousAdultActions: false
    },
    sampleCount,
    seedPrefix
  );

  const a50 = resA.ageMilestones.find((m) => m.ageYears === 50)?.netWorthDollars.median ?? 0;
  const b50 = resB.ageMilestones.find((m) => m.ageYears === 50)?.netWorthDollars.median ?? 0;
  const a30 = resA.ageMilestones.find((m) => m.ageYears === 30);
  const b30 = resB.ageMilestones.find((m) => m.ageYears === 30);

  return {
    experimentId,
    factorChanged,
    seedPrefix,
    sampleCount,
    policyA: { label: labelA, policy: policyA },
    policyB: { label: labelB, policy: policyB },
    deltaNetWorthAt50Dollars: Math.round(b50 - a50),
    deltaArrearsMonths: roundTo(resB.meanMonthsWithArrears - resA.meanMonthsWithArrears, 2),
    deltaEmployedRateAt30: roundTo((b30?.employedRate ?? 0) - (a30?.employedRate ?? 0), 4),
    deltaLiteracy: roundTo(resB.meanLiteracySkill - resA.meanLiteracySkill, 4),
    deltaMechanics: roundTo(resB.meanMechanicsSkill - resA.meanMechanicsSkill, 4),
    deltaMeanCredentialsAt30: roundTo((b30?.meanCredentials ?? 0) - (a30?.meanCredentials ?? 0), 3)
  };
}

export function generateCalibrationReport(
  world: LoadedWorld,
  sampleCount: number,
  seedPrefix: string = "cal-holdout"
): CalibrationReport {
  const policyNames: readonly SimulationPolicyName[] = [
    "first-choice",
    "frugal-first",
    "study-focused",
    "workshop-focused"
  ];
  const policies = policyNames.map((p) => runPolicyCohort(world, p, sampleCount, seedPrefix));
  const baseline = policies[0];
  const baseMortalitySampler = runBaseMortalitySampler(world, sampleCount, seedPrefix);
  const targets = world.calibration.validationTargets;

  const pairedSeedPrefix = `${seedPrefix}-paired`;
  const activityExp = runPairedExperiment(
    world,
    "activity-study-vs-workshop",
    "activityFocus (workshop -> study)",
    pairedSeedPrefix,
    sampleCount,
    "workshop-only",
    { savingsFocus: "balanced", activityFocus: "workshop", careerFocus: "steady" },
    "study-only",
    { savingsFocus: "balanced", activityFocus: "study", careerFocus: "steady" }
  );
  const careerExp = runPairedExperiment(
    world,
    "career-steady-vs-auto-search",
    "careerFocus (steady -> auto-job-search)",
    pairedSeedPrefix,
    sampleCount,
    "steady-only",
    { savingsFocus: "balanced", activityFocus: "balanced", careerFocus: "steady" },
    "auto-job-search-only",
    { savingsFocus: "balanced", activityFocus: "balanced", careerFocus: "auto-job-search" }
  );
  const savingsExp = runPairedExperiment(
    world,
    "savings-balanced-vs-frugal",
    "savingsFocus (balanced -> frugal)",
    pairedSeedPrefix,
    sampleCount,
    "balanced-only",
    { savingsFocus: "balanced", activityFocus: "balanced", careerFocus: "steady" },
    "frugal-only",
    { savingsFocus: "frugal", activityFocus: "balanced", careerFocus: "steady" }
  );
  const trainingExp = runPairedExperiment(
    world,
    "career-steady-vs-prioritize-training",
    "careerFocus (steady -> prioritize-training)",
    pairedSeedPrefix,
    sampleCount,
    "steady-only",
    { savingsFocus: "balanced", activityFocus: "balanced", careerFocus: "steady" },
    "prioritize-training-only",
    { savingsFocus: "balanced", activityFocus: "balanced", careerFocus: "prioritize-training" }
  );
  const pairedSingleFactorExperiments: readonly PairedExperimentComparison[] = [
    activityExp,
    careerExp,
    savingsExp,
    trainingExp
  ];

  // 1. Mathematical & Base Mortality Sampler Verification Checks (pure hazard sampler without health-strain effects)
  const implementationChecks: ValidationCheck[] = [];
  const baseDiffYears = Math.abs(
    baseMortalitySampler.meanLifespanYears -
      baseMortalitySampler.analyticalMonthlyLifeExpectancyYears
  );
  const baseTol = Math.max(2.5, 3 * baseMortalitySampler.lifespanSeYears + 0.5);
  implementationChecks.push({
    name: "base-sampler-lifespan-matches-analytical",
    passed: baseDiffYears <= baseTol,
    detail: `baseSampler=${String(baseMortalitySampler.meanLifespanYears)}y (SE=${String(baseMortalitySampler.lifespanSeYears)}y) vs monthlyAnalytical=${String(baseMortalitySampler.analyticalMonthlyLifeExpectancyYears)}y`
  });
  for (const point of baseMortalitySampler.survivalByAge) {
    const maxDiff = 3.5 * point.standardError + 1 / Math.max(1, sampleCount);
    implementationChecks.push({
      name: `base-sampler-survival-at-${String(point.ageYears)}`,
      passed: Math.abs(point.observedRate - point.analyticalRate) <= maxDiff,
      detail: `age=${String(point.ageYears)} alive=${String(point.aliveCount)}/${String(point.denominatorCount)} obs=${String(point.observedRate)} analytical=${String(point.analyticalRate)} z=${String(point.zScore)}`
    });
  }

  // 2. Starting Eligibility & Empirical Distribution Checks
  const eligibilityChecks: ValidationCheck[] = [];
  const totalIneligible = policies.reduce((acc, p) => acc + p.ineligibleFamilyStarts, 0);
  eligibilityChecks.push({
    name: "zero-ineligible-family-starts",
    passed: totalIneligible <= targets.maxIneligibleFamilyStarts,
    detail: `ineligible=${String(totalIneligible)} across ${String(policies.length * sampleCount)} runs`
  });
  if (baseline !== undefined) {
    const targetP = targets.fosterStratumTargetWeight;
    const se = Math.sqrt((targetP * (1 - targetP)) / Math.max(1, sampleCount));
    const observedShare = baseline.fosterCareStarts / Math.max(1, sampleCount);
    const tol = 3.0 * se + 0.5 / Math.max(1, sampleCount);
    eligibilityChecks.push({
      name: "foster-share-within-binomial-ci",
      passed: Math.abs(observedShare - targetP) <= tol,
      detail: `foster=${String(baseline.fosterCareStarts)}/${String(sampleCount)} (${String(roundTo(observedShare, 4))}) vs target=${String(targetP)}`
    });
  }

  // 3. Full Game Model Checks (includes health-strain/illness multipliers, economy, and single-factor policy sensitivity)
  const baselineAge18Survival =
    baseline?.survivalByAge.find((s) => s.ageYears === 18)?.observedRate ?? 0;
  const fullGameHealthDeltaYears =
    baseline !== undefined
      ? roundTo(baseline.meanLifespanYears - baseMortalitySampler.meanLifespanYears, 2)
      : 0;
  const gameModelChecks: ValidationCheck[] = [
    {
      name: "full-game-baseline-survival-range",
      passed:
        baseline !== undefined &&
        baselineAge18Survival >= 0.94 &&
        baseline.meanLifespanYears >= 60 &&
        baseline.meanLifespanYears <= 82,
      detail: `fullGameMean=${String(baseline?.meanLifespanYears ?? 0)}y, age18=${String(baselineAge18Survival)}, healthHazardDelta=${String(fullGameHealthDeltaYears)}y vs baseSampler`
    },
    {
      name: "paired-activity-skill-divergence",
      passed: activityExp.deltaLiteracy > 0 && activityExp.deltaMechanics < 0,
      detail: `deltaLiteracy=${String(activityExp.deltaLiteracy)}, deltaMechanics=${String(activityExp.deltaMechanics)}`
    },
    {
      name: "paired-career-auto-search-employment",
      passed: careerExp.deltaEmployedRateAt30 > 0,
      detail: `deltaEmployedRateAt30=${String(careerExp.deltaEmployedRateAt30)}`
    },
    {
      name: "paired-savings-frugal-net-worth",
      passed: savingsExp.deltaNetWorthAt50Dollars > 0,
      detail: `deltaNetWorthAt50=$${String(savingsExp.deltaNetWorthAt50Dollars)}, deltaArrearsMonths=${String(savingsExp.deltaArrearsMonths)}`
    },
    {
      name: "paired-career-training-credentials",
      passed: trainingExp.deltaMeanCredentialsAt30 > 0,
      detail: `deltaMeanCredentialsAt30=${String(trainingExp.deltaMeanCredentialsAt30)}, deltaEmployedRateAt30=${String(trainingExp.deltaEmployedRateAt30)}`
    }
  ];

  const checks: ValidationCheck[] = [
    ...implementationChecks,
    ...eligibilityChecks,
    ...gameModelChecks
  ];
  const passed = checks.every((c) => c.passed);
  const firstState = initialize(`${seedPrefix}-meta`, world);

  return {
    productVersion: readProductVersion(),
    engineVersion: firstState.engineVersion,
    worldPackVersion: firstState.worldPackVersion,
    calibrationVersion: world.calibration.calibrationVersion,
    saveSchemaVersion: SAVE_SCHEMA_VERSION,
    sourceCommit: readSourceCommit(),
    seedPrefix,
    sampleCount,
    notRealWorldCausalEstimate: true,
    designNotes: [
      "Implementation checks verify the pure PCG32 monthly mortality sampler (`baseMortalitySampler`, without game health-strain multipliers) directly against the monthly analytical hazard curve from designed GAME_BANDS (~73.13y annual / ~72.62y monthly discrete vs official CDC US 2010 Table 1 e0 = 78.7y, exact 78.66y, 7-band discrete cap-100 = 76.7y).",
      "Full game cohorts (`policies`) include health strain, acute illness mortality multipliers, economy, and encounters, kept separate from base-hazard sampler verification.",
      "Eligibility checks verify 2008 HHS FPG birth eligibility on actual generated household sizes and incomes, plus out-of-home care share.",
      "Paired single-factor comparisons vary one policy axis on shared seeds; composite policies and paired deltas reflect internal game mechanics, not real-world causal treatment effects."
    ],
    officialPublishedLifeExpectancyYears:
      world.calibration.mortalityBaseline.officialPublishedLifeExpectancyYears,
    empiricalSingleYearLifeExpectancyYears:
      world.calibration.mortalityBaseline.empiricalSingleYearLifeExpectancyYears,
    analyticalLifeExpectancyYears:
      world.calibration.mortalityBaseline.analyticalLifeExpectancyYears,
    empiricalLifeExpectancyYears: world.calibration.mortalityBaseline.empiricalLifeExpectancyYears,
    baseMortalitySampler,
    policies,
    pairedSingleFactorExperiments,
    validation: {
      passed,
      implementationChecks,
      eligibilityChecks,
      gameModelChecks,
      checks
    }
  };
}

function main(): void {
  const args = process.argv.slice(2);
  let count = 200;
  let check = false;
  let writeReport = false;

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--count") {
      const next = Number(args[i + 1]);
      if (Number.isInteger(next) && next > 0) {
        count = next;
        i += 1;
      }
    } else if (args[i] === "--check") {
      check = true;
    } else if (args[i] === "--write-report") {
      writeReport = true;
    }
  }

  const world = loadDefaultWorld();
  const report = generateCalibrationReport(world, count);

  if (writeReport) {
    const outPath = resolve("research/calibration/sim-report.json");
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf-8");
  }

  console.log(JSON.stringify(report, null, 2));
  if (check && !report.validation.passed) {
    process.exit(1);
  }
}

const isEntrypoint =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith("calibrate.ts");

if (isEntrypoint) {
  main();
}
