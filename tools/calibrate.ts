import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadDefaultWorld, type LoadedWorld } from "../src/content/worldLoader.js";
import type { ChoiceId } from "../src/domain/types.js";
import { initialize, step, type GameState, type PlayerPolicy } from "../src/simulation/engine.js";

export type SimulationPolicyName =
  | "first-choice"
  | "frugal-first"
  | "study-focused"
  | "workshop-focused";

export type PolicyMetrics = Readonly<{
  policy: SimulationPolicyName;
  sampleCount: number;
  ineligibleFamilyStarts: number;
  fosterCareStarts: number;
  earlyDeathsBefore18: number;
  meanLifespanYears: number;
  medianLifespanYears: number;
  meanPersonalCashDollars: number;
  meanSavingsDollars: number;
  meanArrearsDollars: number;
  meanMechanicsSkill: number;
  meanLiteracySkill: number;
  elapsedMs: number;
  msPerLife: number;
}>;

export type CalibrationReport = Readonly<{
  engineVersion: string;
  worldPackVersion: string;
  calibrationVersion: string;
  seedPrefix: string;
  sampleCount: number;
  policies: readonly PolicyMetrics[];
  validation: Readonly<{
    passed: boolean;
    checks: readonly Readonly<{ name: string; passed: boolean; detail: string }>[];
  }>;
}>;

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
  policy: SimulationPolicyName,
  available: readonly ChoiceId[]
): ChoiceId {
  const first = available[0];
  if (first === undefined) {
    throw new Error("No available choices");
  }
  if (policy === "study-focused" && available.length > 1) {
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

export function runPolicyCohort(
  world: LoadedWorld,
  policy: SimulationPolicyName,
  count: number,
  seedPrefix: string
): PolicyMetrics {
  const startMs = performance.now();
  let ineligibleFamilyStarts = 0;
  let fosterCareStarts = 0;
  let earlyDeathsBefore18 = 0;
  const lifespans: number[] = [];
  let sumCash = 0;
  let sumSavings = 0;
  let sumArrears = 0;
  let sumMechanics = 0;
  let sumLiteracy = 0;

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

    const polRes = step(state, { kind: "set-policy", policy: policyConfig(policy) }, world);
    if (polRes.kind === "accepted") {
      state = polRes.transition.state;
    }

    let guard = 0;
    while (state.phase.kind !== "ended" && guard < 2000) {
      guard += 1;
      if (state.phase.kind === "awaiting-choice") {
        const chosenId = selectChoiceForPolicy(
          policy,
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
        const res = step(state, { kind: "advance", maxMonths: 12 }, world);
        if (res.kind === "rejected") {
          throw new Error(`Advance rejected: ${res.reason}`);
        }
        state = res.transition.state;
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
    sumCash += (summary.finalCashCents as number) / 100;
    sumSavings += (summary.finalSavingsAssetsCents as number) / 100;
    sumArrears += (summary.finalArrearsCents as number) / 100;
    sumMechanics += endPlayer?.skills["mechanics"] ?? 0;
    sumLiteracy += endPlayer?.skills["literacy"] ?? 0;
  }

  const elapsedMs = performance.now() - startMs;
  const sorted = [...lifespans].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length === 0
      ? 0
      : sorted.length % 2 === 1
        ? (sorted[mid] ?? 0)
        : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;

  const meanLifespan = lifespans.reduce((a, b) => a + b, 0) / Math.max(1, count);

  return {
    policy,
    sampleCount: count,
    ineligibleFamilyStarts,
    fosterCareStarts,
    earlyDeathsBefore18,
    meanLifespanYears: Number(meanLifespan.toFixed(2)),
    medianLifespanYears: Number(median.toFixed(2)),
    meanPersonalCashDollars: Math.round(sumCash / Math.max(1, count)),
    meanSavingsDollars: Math.round(sumSavings / Math.max(1, count)),
    meanArrearsDollars: Math.round(sumArrears / Math.max(1, count)),
    meanMechanicsSkill: Number((sumMechanics / Math.max(1, count)).toFixed(4)),
    meanLiteracySkill: Number((sumLiteracy / Math.max(1, count)).toFixed(4)),
    elapsedMs: Number(elapsedMs.toFixed(1)),
    msPerLife: Number((elapsedMs / Math.max(1, count)).toFixed(2))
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
  const study = policies.find((p) => p.policy === "study-focused");
  const workshop = policies.find((p) => p.policy === "workshop-focused");

  const targets = world.calibration.validationTargets;
  const checks: { name: string; passed: boolean; detail: string }[] = [];

  const totalIneligible = policies.reduce((acc, p) => acc + p.ineligibleFamilyStarts, 0);
  checks.push({
    name: "zero-ineligible-family-starts",
    passed: totalIneligible <= targets.maxIneligibleFamilyStarts,
    detail: `ineligible=${String(totalIneligible)}`
  });

  if (baseline !== undefined) {
    const diffYears = Math.abs(
      baseline.meanLifespanYears - targets.expectedLifeExpectancyYears
    );
    checks.push({
      name: "lifespan-within-tolerance",
      passed: diffYears <= targets.lifeExpectancyToleranceYears,
      detail: `observed=${String(baseline.meanLifespanYears)}y vs target=${String(
        targets.expectedLifeExpectancyYears
      )}y`
    });
  }

  if (study !== undefined && workshop !== undefined) {
    checks.push({
      name: "policy-skill-divergence",
      passed:
        study.meanLiteracySkill > workshop.meanLiteracySkill &&
        workshop.meanMechanicsSkill > study.meanMechanicsSkill,
      detail: `studyLit=${String(study.meanLiteracySkill)}, workshopMech=${String(
        workshop.meanMechanicsSkill
      )}`
    });
  }

  const passed = checks.every((c) => c.passed);
  const firstState = initialize(`${seedPrefix}-meta`, world);

  return {
    engineVersion: firstState.engineVersion,
    worldPackVersion: firstState.worldPackVersion,
    calibrationVersion: world.calibration.calibrationVersion,
    seedPrefix,
    sampleCount,
    policies,
    validation: {
      passed,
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
