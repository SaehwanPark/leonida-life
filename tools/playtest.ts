import { loadDefaultWorld, type LoadedWorld } from "../src/content/worldLoader.js";
import { asRegionId } from "../src/domain/types.js";
import { formatDomainEvent, isMilestoneEvent } from "../src/presentation/formatters.js";
import { calculateNetWorthCents } from "../src/simulation/economy.js";
import { initialize, step, type GameState, type PlayerPolicy } from "../src/simulation/engine.js";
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
  credentialsCount: number;
  legalRecordCount: number;
  untranslatedIssues: number;
  invariantViolations: number;
}>;

export const REPRESENTATIVE_PROFILES: readonly PlaytestProfileSpec[] = [
  {
    name: "stable-port-worker",
    seed: "playtest-pg-steady",
    policy: { savingsFocus: "frugal", activityFocus: "balanced", careerFocus: "auto-job-search" },
    choiceMode: "safe-legal"
  },
  {
    name: "study-and-training-climb",
    seed: "playtest-study-train",
    policy: { savingsFocus: "invest-savings", activityFocus: "study", careerFocus: "prioritize-training" },
    choiceMode: "ambitious"
  },
  {
    name: "workshop-to-vice-city-migrant",
    seed: "playtest-vc-migrant",
    policy: { savingsFocus: "balanced", activityFocus: "workshop", careerFocus: "auto-job-search" },
    migrateAtAgeMonths: 228,
    targetRegionId: "vice-city",
    choiceMode: "ambitious"
  },
  {
    name: "keys-marina-life",
    seed: "playtest-keys-season",
    policy: { savingsFocus: "balanced", activityFocus: "workshop", careerFocus: "auto-job-search" },
    migrateAtAgeMonths: 228,
    targetRegionId: "leonida-keys",
    choiceMode: "safe-legal"
  },
  {
    name: "grassrivers-rural-path",
    seed: "playtest-gr-path",
    policy: { savingsFocus: "frugal", activityFocus: "study", careerFocus: "auto-job-search" },
    migrateAtAgeMonths: 228,
    targetRegionId: "grassrivers",
    choiceMode: "safe-legal"
  },
  {
    name: "kalaga-frontier-worker",
    seed: "playtest-kalaga",
    policy: { savingsFocus: "balanced", activityFocus: "workshop", careerFocus: "auto-job-search" },
    migrateAtAgeMonths: 240,
    targetRegionId: "mount-kalaga",
    choiceMode: "first"
  },
  {
    name: "family-care-helper",
    seed: "playtest-care-helper",
    policy: { savingsFocus: "frugal", activityFocus: "household-help", careerFocus: "auto-job-search" },
    choiceMode: "safe-legal"
  },
  {
    name: "high-variance-hustle",
    seed: "playtest-risk-path",
    policy: { savingsFocus: "balanced", activityFocus: "social", careerFocus: "steady" },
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
        if ((curPlayer.arrearsCents as number) > 0 && (curPlayer.cashCents as number) >= 30000) {
          const pay = step(state, { kind: "perform-action", action: "pay-arrears" }, world);
          if (pay.kind === "accepted") {
            state = pay.transition.state;
            invariantViolations += validateGameState(state, world).length;
          }
        } else if (
          (curPlayer.arrearsCents as number) === 0 &&
          curPlayer.employment.kind === "employed" &&
          ((curPlayer.housingTier === "shared-room" && (curPlayer.cashCents as number) >= 350000) ||
            (curPlayer.housingTier === "studio-rental" && (curPlayer.cashCents as number) >= 650000) ||
            (curPlayer.housingTier === "one-bedroom" && (curPlayer.cashCents as number) >= 2800000))
        ) {
          const upg = step(state, { kind: "perform-action", action: "upgrade-housing" }, world);
          if (upg.kind === "accepted") {
            state = upg.transition.state;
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

  return {
    profile: spec.name,
    seed: spec.seed,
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
    relationshipCount: state.relationships.filter((r) => r.fromId === finalPlayer.id).length,
    credentialsCount: finalPlayer.credentials.length,
    legalRecordCount: finalPlayer.legalRecordCount,
    untranslatedIssues,
    invariantViolations
  };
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
  const reports = runPlaytestSuite(world);
  console.log(JSON.stringify(reports, null, 2));
}
