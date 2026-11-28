import { loadDefaultWorld, type LoadedWorld } from "../src/content/worldLoader.js";
import type { LifeActionKind, LifeFocus } from "../src/domain/events.js";
import { asRegionId } from "../src/domain/types.js";
import { formatDomainEvent, isMilestoneEvent } from "../src/presentation/formatters.js";
import { calculateNetWorthCents } from "../src/simulation/economy.js";
import {
  ENGINE_VERSION,
  initialize,
  step,
  type GameState,
  type PlayerPolicy
} from "../src/simulation/engine.js";
import { validateGameState } from "../src/simulation/invariants.js";

export type PlaytestProfileSpec = Readonly<{
  name: string;
  seed: string;
  policy: PlayerPolicy;
  migrateAtAgeMonths?: number;
  targetRegionId?: string;
  choiceMode: "first" | "safe-legal" | "ambitious";
}>;

export type PlaytestTraceReport = Readonly<{
  profile: string;
  seed: string;
  lifeFocus: LifeFocus;
  birthRegion: string;
  finalRegion: string;
  birthOrigin: string;
  ageYearsAtDeath: number;
  causeKey: string;
  totalEncounters: number;
  uniqueEncounterIds: number;
  childhoodEncounters: number;
  childhoodEncounterShare: number;
  totalLogEvents: number;
  milestoneLogEvents: number;
  finalEducation: string;
  finalEmploymentKind: string;
  finalHousingTier: string;
  finalNetWorthDollars: number;
  relationshipCount: number;
  livingRelationshipCount: number;
  closeRelationshipCount: number;
  socialPct: number;
  creativityPct: number;
  lifeActionCounts: Readonly<Record<LifeActionKind, number>>;
  unmetGoals: readonly string[];
  credentialsCount: number;
  legalRecordCount: number;
  untranslatedIssues: number;
  invariantViolations: number;
}>;

export const REPRESENTATIVE_PROFILES: readonly PlaytestProfileSpec[] = [
  {
    name: "stable-port-worker",
    seed: "playtest-pg-steady",
    policy: {
      savingsFocus: "frugal",
      activityFocus: "balanced",
      careerFocus: "auto-job-search",
      lifeFocus: "balanced"
    },
    choiceMode: "safe-legal"
  },
  {
    name: "study-and-training-climb",
    seed: "playtest-study-train",
    policy: {
      savingsFocus: "invest-savings",
      activityFocus: "study",
      careerFocus: "prioritize-training",
      lifeFocus: "career-craft"
    },
    choiceMode: "ambitious"
  },
  {
    name: "workshop-to-vice-city-migrant",
    seed: "playtest-vc-migrant",
    policy: {
      savingsFocus: "balanced",
      activityFocus: "workshop",
      careerFocus: "auto-job-search",
      lifeFocus: "career-craft"
    },
    migrateAtAgeMonths: 228,
    targetRegionId: "vice-city",
    choiceMode: "ambitious"
  },
  {
    name: "keys-marina-life",
    seed: "playtest-keys-season",
    policy: {
      savingsFocus: "balanced",
      activityFocus: "workshop",
      careerFocus: "auto-job-search",
      lifeFocus: "personal-freedom"
    },
    migrateAtAgeMonths: 228,
    targetRegionId: "leonida-keys",
    choiceMode: "safe-legal"
  },
  {
    name: "grassrivers-rural-path",
    seed: "playtest-gr-path",
    policy: {
      savingsFocus: "frugal",
      activityFocus: "study",
      careerFocus: "auto-job-search",
      lifeFocus: "community-roots"
    },
    migrateAtAgeMonths: 228,
    targetRegionId: "grassrivers",
    choiceMode: "safe-legal"
  },
  {
    name: "kalaga-frontier-worker",
    seed: "playtest-kalaga",
    policy: {
      savingsFocus: "balanced",
      activityFocus: "workshop",
      careerFocus: "auto-job-search",
      lifeFocus: "personal-freedom"
    },
    migrateAtAgeMonths: 240,
    targetRegionId: "mount-kalaga",
    choiceMode: "first"
  },
  {
    name: "family-care-helper",
    seed: "playtest-care-helper",
    policy: {
      savingsFocus: "frugal",
      activityFocus: "household-help",
      careerFocus: "auto-job-search",
      lifeFocus: "family-care"
    },
    choiceMode: "safe-legal"
  },
  {
    name: "high-variance-hustle",
    seed: "playtest-risk-path",
    policy: {
      savingsFocus: "balanced",
      activityFocus: "social",
      careerFocus: "steady",
      lifeFocus: "community-roots"
    },
    choiceMode: "first"
  }
];

function pickChoiceId(
  state: GameState,
  mode: PlaytestProfileSpec["choiceMode"],
  world: LoadedWorld
): ReturnType<typeof step> extends never ? never : string {
  if (state.phase.kind !== "awaiting-choice") {
    throw new Error("Expected awaiting-choice phase");
  }
  const available = state.phase.encounter.availableChoiceIds;
  const first = available[0];
  if (first === undefined) {
    throw new Error("No available choice");
  }
  if (mode === "first" || available.length === 1) {
    return first;
  }
  const encDef = world.encountersById.get(state.phase.encounter.encounterId);
  if (encDef === undefined) {
    return first;
  }
  if (mode === "safe-legal") {
    for (const cid of available) {
      const cDef = encDef.choices.find((c) => c.id === cid);
      const hasRisk = cDef?.outcomes.some((o) => (o.legalPenalty?.incarceratedMonths ?? 0) > 0) ?? false;
      if (!hasRisk) {
        return cid;
      }
    }
    return first;
  }
  // Ambitious: prefer skill/training/diploma/wage advancement without legal penalty when available
  for (const cid of available) {
    const cDef = encDef.choices.find((c) => c.id === cid);
    const advances =
      cDef?.outcomes.some(
        (o) =>
          o.startTrainingProgramId !== undefined ||
          o.grantEmployment !== undefined ||
          (o.skillDelta?.amount ?? 0) > 0
      ) ?? false;
    const hasRisk = cDef?.outcomes.some((o) => (o.legalPenalty?.incarceratedMonths ?? 0) > 0) ?? false;
    if (advances && !hasRisk) {
      return cid;
    }
  }
  return available[available.length - 1] ?? first;
}

function findNextMigrationRoute(
  world: LoadedWorld,
  fromRegionId: string,
  targetRegionId: string
) {
  const direct = (world.routesFromRegion.get(fromRegionId) ?? []).find(
    (r) => r.toRegionId === targetRegionId
  );
  if (direct !== undefined) {
    return direct;
  }
  const visited = new Set<string>([fromRegionId]);
  const queue: Array<
    Readonly<{ regionId: string; firstRoute: NonNullable<ReturnType<LoadedWorld["routesFromRegion"]["get"]>>[number] }>
  > = [];
  for (const r of world.routesFromRegion.get(fromRegionId) ?? []) {
    if (!visited.has(r.toRegionId)) {
      visited.add(r.toRegionId);
      queue.push({ regionId: r.toRegionId, firstRoute: r });
    }
  }
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    if (current.regionId === targetRegionId) {
      return current.firstRoute;
    }
    for (const next of world.routesFromRegion.get(current.regionId) ?? []) {
      if (!visited.has(next.toRegionId)) {
        visited.add(next.toRegionId);
        queue.push({ regionId: next.toRegionId, firstRoute: current.firstRoute });
      }
    }
  }
  return undefined;
}

export function runRepresentativePlaytestProfile(
  spec: PlaytestProfileSpec,
  world: LoadedWorld
): PlaytestTraceReport {
  let state = initialize(spec.seed, world);
  const policyRes = step(state, { kind: "set-policy", policy: spec.policy }, world);
  if (policyRes.kind === "accepted") {
    state = policyRes.transition.state;
  }

  const player0 = state.characters[state.playerId];
  if (player0 === undefined) {
    throw new Error("Missing player at birth");
  }
  const birthRegion = player0.regionId;
  const birthOrigin = player0.birthContext.kind;

  let totalEncounters = 0;
  let childhoodEncounters = 0;
  const uniqueEncIds = new Set<string>();
  let migrated = false;
  let lastLifeGoalActionMonth: number | null = null;
  let invariantViolations = validateGameState(state, world).length;

  let guard = 0;
  while (state.phase.kind !== "ended" && guard < 2000) {
    guard += 1;
    const curPlayer = state.characters[state.playerId];
    if (curPlayer === undefined) {
      break;
    }
    const ageMonths = (state.currentMonth as number) - (curPlayer.birthMonth as number);

    if (
      !migrated &&
      spec.migrateAtAgeMonths !== undefined &&
      spec.targetRegionId !== undefined &&
      ageMonths >= spec.migrateAtAgeMonths &&
      state.phase.kind === "advancing" &&
      curPlayer.regionId !== spec.targetRegionId
    ) {
      const nextRoute = findNextMigrationRoute(world, curPlayer.regionId, spec.targetRegionId);
      if (nextRoute !== undefined && (curPlayer.cashCents as number) >= nextRoute.moveCostCents) {
        const mv = step(
          state,
          { kind: "move-region", toRegionId: asRegionId(nextRoute.toRegionId) },
          world
        );
        if (mv.kind === "accepted") {
          state = mv.transition.state;
          if (nextRoute.toRegionId === spec.targetRegionId) {
            migrated = true;
          }
          invariantViolations += validateGameState(state, world).length;
          continue;
        }
      }
    }

    if (state.phase.kind === "awaiting-choice") {
      totalEncounters += 1;
      if (ageMonths < 216) {
        childhoodEncounters += 1;
      }
      uniqueEncIds.add(state.phase.encounter.encounterId);
      const cid = pickChoiceId(state, spec.choiceMode, world);
      const chosen = step(
        state,
        {
          kind: "choose",
          encounterId: state.phase.encounter.encounterId,
          choiceId: cid as typeof state.phase.encounter.availableChoiceIds[number]
        },
        world
      );
      if (chosen.kind === "accepted") {
        state = chosen.transition.state;
        invariantViolations += validateGameState(state, world).length;
      }
    } else {
      if (spec.policy.careerFocus !== "steady" && curPlayer.incarceratedMonthsRemaining === 0 && ageMonths >= 216) {
        if ((curPlayer.arrearsCents as number) >= 40000) {
          const neg = step(state, { kind: "perform-action", action: "negotiate-arrears" }, world);
          if (neg.kind === "accepted") {
            state = neg.transition.state;
            invariantViolations += validateGameState(state, world).length;
          }
        }
        const postNegPlayer = state.characters[state.playerId] ?? curPlayer;
        if ((postNegPlayer.arrearsCents as number) > 0 && (postNegPlayer.cashCents as number) >= 30000) {
          const pay = step(state, { kind: "perform-action", action: "pay-arrears" }, world);
          if (pay.kind === "accepted") {
            state = pay.transition.state;
            invariantViolations += validateGameState(state, world).length;
          }
        } else if (
          (postNegPlayer.arrearsCents as number) === 0 &&
          postNegPlayer.employment.kind === "employed" &&
          ((postNegPlayer.housingTier === "shared-room" && (postNegPlayer.cashCents as number) >= 350000) ||
            (postNegPlayer.housingTier === "studio-rental" && (postNegPlayer.cashCents as number) >= 650000) ||
            (postNegPlayer.housingTier === "one-bedroom" && (postNegPlayer.cashCents as number) >= 2800000))
        ) {
          const upg = step(state, { kind: "perform-action", action: "upgrade-housing" }, world);
          if (upg.kind === "accepted") {
            state = upg.transition.state;
            invariantViolations += validateGameState(state, world).length;
          }
        }
      }
      const focusNow = state.policy.lifeFocus ?? "balanced";
      const curAfterEcon = state.characters[state.playerId];
      if (
        curAfterEcon !== undefined &&
        curAfterEcon.incarceratedMonthsRemaining === 0 &&
        ageMonths >= 216 &&
        (lastLifeGoalActionMonth === null ||
          (state.currentMonth as number) - lastLifeGoalActionMonth >= 12)
      ) {
        if (focusNow === "family-care") {
          const relRes = step(
            state,
            { kind: "perform-action", action: "nurture-relationship" },
            world
          );
          if (relRes.kind === "accepted") {
            state = relRes.transition.state;
            lastLifeGoalActionMonth = state.currentMonth;
            invariantViolations += validateGameState(state, world).length;
          }
        } else if (focusNow === "community-roots") {
          const commRes = step(
            state,
            { kind: "perform-action", action: "community-engagement" },
            world
          );
          if (commRes.kind === "accepted") {
            state = commRes.transition.state;
            lastLifeGoalActionMonth = state.currentMonth;
            invariantViolations += validateGameState(state, world).length;
          }
        } else if (focusNow === "personal-freedom") {
          const expRes = step(
            state,
            { kind: "perform-action", action: "enjoy-surplus-experience" },
            world
          );
          if (expRes.kind === "accepted") {
            state = expRes.transition.state;
            lastLifeGoalActionMonth = state.currentMonth;
            invariantViolations += validateGameState(state, world).length;
          }
        }
      }
      const adv = step(state, { kind: "advance", maxMonths: 120 }, world);
      if (adv.kind === "accepted") {
        state = adv.transition.state;
        invariantViolations += validateGameState(state, world).length;
      } else {
        break;
      }
    }
  }

  const finalPlayer = state.characters[state.playerId];
  if (finalPlayer === undefined || state.phase.kind !== "ended") {
    throw new Error(`Playtest profile ${spec.name} did not terminate within guard limit`);
  }

  let untranslatedIssues = 0;
  for (const ev of state.lifeLog) {
    const rendered = formatDomainEvent(ev, finalPlayer.birthMonth, world);
    if (
      /ui\.|encounter\.|error\.|\{[a-zA-Z0-9_]+\}/.test(rendered) ||
      /\(으\)로|을\(를\)|이\(가\)|은\(는\)/.test(rendered)
    ) {
      untranslatedIssues += 1;
    }
  }

  const lifeActionCounts = state.phase.summary.lifeActionCounts ?? {
    "negotiate-arrears": 0,
    "nurture-relationship": 0,
    "community-engagement": 0,
    "enjoy-surplus-experience": 0
  };
  const closeRelationshipCount = state.phase.summary.closeRelationshipCount ?? 0;
  const finalFocus = state.policy.lifeFocus ?? "balanced";
  const unmetGoals: string[] = [];
  if (state.phase.summary.ageYearsAtDeath < 18) {
    unmetGoals.push("early-death-before-adulthood");
  }
  if ((finalPlayer.arrearsCents as number) > 0) {
    unmetGoals.push("ended-with-unpaid-arrears");
  }
  if (finalFocus === "family-care" && closeRelationshipCount === 0) {
    unmetGoals.push("no-close-bond-formed");
  }
  if (finalFocus === "career-craft" && finalPlayer.credentials.length === 0) {
    unmetGoals.push("no-vocational-credential-earned");
  }
  if (finalFocus === "community-roots" && lifeActionCounts["community-engagement"] === 0) {
    unmetGoals.push("no-community-participation-logged");
  }
  if (finalFocus === "personal-freedom" && lifeActionCounts["enjoy-surplus-experience"] === 0) {
    unmetGoals.push("insufficient-surplus-for-freedom-experiences");
  }

  return {
    profile: spec.name,
    seed: spec.seed,
    lifeFocus: finalFocus,
    birthRegion,
    finalRegion: finalPlayer.regionId,
    birthOrigin,
    ageYearsAtDeath: state.phase.summary.ageYearsAtDeath,
    causeKey: state.phase.summary.causeKey,
    totalEncounters,
    uniqueEncounterIds: uniqueEncIds.size,
    childhoodEncounters,
    childhoodEncounterShare:
      totalEncounters > 0 ? Number((childhoodEncounters / totalEncounters).toFixed(3)) : 0,
    totalLogEvents: state.lifeLog.length,
    milestoneLogEvents: state.lifeLog.filter(isMilestoneEvent).length,
    finalEducation: finalPlayer.educationStage,
    finalEmploymentKind: finalPlayer.employment.kind,
    finalHousingTier: finalPlayer.housingTier,
    finalNetWorthDollars: Math.round((calculateNetWorthCents(finalPlayer) as number) / 100),
    relationshipCount: state.phase.summary.relationshipCount,
    livingRelationshipCount:
      state.phase.summary.livingRelationshipCount ??
      new Set(
        state.relationships
          .filter(
            (r) =>
              r.fromId === finalPlayer.id && state.characters[r.toId]?.survival.kind === "alive"
          )
          .map((r) => r.toId)
      ).size,
    closeRelationshipCount,
    socialPct: Math.round(finalPlayer.attributes.social * 100),
    creativityPct: Math.round(finalPlayer.attributes.creativity * 100),
    lifeActionCounts,
    unmetGoals,
    credentialsCount: finalPlayer.credentials.length,
    legalRecordCount: finalPlayer.legalRecordCount,
    untranslatedIssues,
    invariantViolations
  };
}

export const PLAYTEST_SHARED_SEEDS = ["playtest-goal-alpha", "playtest-goal-beta"] as const;

const COMPARED_LIFE_FOCUSES: readonly LifeFocus[] = [
  "family-care",
  "career-craft",
  "community-roots",
  "personal-freedom"
];

/**
 * Representative play-style comparison across shared seeds: varies savingsFocus,
 * activityFocus, careerFocus, and choiceMode alongside lifeFocus (package comparison,
 * not an isolated single-factor effect of lifeFocus).
 */
export function runGoalComparisonTraces(world: LoadedWorld): readonly PlaytestTraceReport[] {
  const reports: PlaytestTraceReport[] = [];
  for (const seed of PLAYTEST_SHARED_SEEDS) {
    for (const lifeFocus of COMPARED_LIFE_FOCUSES) {
      reports.push(
        runRepresentativePlaytestProfile(
          {
            name: `${seed}-${lifeFocus}`,
            seed,
            policy: {
              savingsFocus: lifeFocus === "personal-freedom" ? "balanced" : "frugal",
              activityFocus:
                lifeFocus === "career-craft"
                  ? "study"
                  : lifeFocus === "community-roots"
                    ? "social"
                    : "household-help",
              careerFocus:
                lifeFocus === "career-craft" ? "prioritize-training" : "auto-job-search",
              lifeFocus
            },
            choiceMode: lifeFocus === "career-craft" ? "ambitious" : "safe-legal"
          },
          world
        )
      );
    }
  }
  return reports;
}

/**
 * Single-factor paired comparison on the same shared seeds: holds savingsFocus,
 * activityFocus, careerFocus, and choiceMode fixed while varying only lifeFocus.
 */
export function runSingleFactorLifeFocusComparison(
  world: LoadedWorld
): readonly PlaytestTraceReport[] {
  const reports: PlaytestTraceReport[] = [];
  for (const seed of PLAYTEST_SHARED_SEEDS) {
    for (const lifeFocus of COMPARED_LIFE_FOCUSES) {
      reports.push(
        runRepresentativePlaytestProfile(
          {
            name: `${seed}-single-${lifeFocus}`,
            seed,
            policy: {
              savingsFocus: "balanced",
              activityFocus: "balanced",
              careerFocus: "auto-job-search",
              lifeFocus
            },
            choiceMode: "safe-legal"
          },
          world
        )
      );
    }
  }
  return reports;
}

export function runPlaytestSuite(world: LoadedWorld): readonly PlaytestTraceReport[] {
  return REPRESENTATIVE_PROFILES.map((spec) => runRepresentativePlaytestProfile(spec, world));
}

const isEntrypoint =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith("playtest.ts");

if (isEntrypoint) {
  const world = loadDefaultWorld();
  const profiles = runPlaytestSuite(world);
  const goalComparisons = runGoalComparisonTraces(world);
  const singleFactorLifeFocus = runSingleFactorLifeFocusComparison(world);
  console.log(
    JSON.stringify(
      {
        meta: {
          engineVersion: ENGINE_VERSION,
          worldPackVersion: world.pack.version,
          sharedSeeds: [...PLAYTEST_SHARED_SEEDS],
          comparisonKinds: {
            goalComparisons:
              "representative-playstyle-bundle (varies savingsFocus, activityFocus, careerFocus, choiceMode with lifeFocus)",
            singleFactorLifeFocus:
              "single-factor-paired (fixes savingsFocus=balanced, activityFocus=balanced, careerFocus=auto-job-search, choiceMode=safe-legal)"
          }
        },
        profiles,
        goalComparisons,
        singleFactorLifeFocus
      },
      null,
      2
    )
  );
}
