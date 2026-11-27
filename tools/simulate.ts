import { loadDefaultWorld, type LoadedWorld } from "../src/content/worldLoader.js";
import type { ChoiceId } from "../src/domain/types.js";
import {
  formatDomainEvent,
  formatEmployment,
  formatText,
  formatUsdCents
} from "../src/presentation/formatters.js";
import { initialize, step, type GameState } from "../src/simulation/engine.js";

type CliOptions = Readonly<{
  seed: string;
  policy: "first-choice" | "frugal-first";
  json: boolean;
}>;

function parseArgs(argv: readonly string[]): CliOptions {
  let seed = "leonida-demo-001";
  let policy: CliOptions["policy"] = "first-choice";
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--seed") {
      const next = argv[i + 1];
      if (next !== undefined) {
        seed = next;
        i += 1;
      }
    } else if (arg === "--policy") {
      const next = argv[i + 1];
      if (next === "first-choice" || next === "frugal-first") {
        policy = next;
        i += 1;
      } else {
        throw new Error(`Unsupported policy: ${String(next)}`);
      }
    } else if (arg === "--json") {
      json = true;
    }
  }

  return { seed, policy, json };
}

export function runHeadlessLife(
  seed: string,
  policy: CliOptions["policy"],
  world: LoadedWorld
): GameState {
  let state = initialize(seed, world);

  if (policy === "frugal-first") {
    const res = step(
      state,
      {
        kind: "set-policy",
        policy: { savingsFocus: "frugal", activityFocus: "balanced", careerFocus: "auto-job-search" }
      },
      world
    );
    if (res.kind === "accepted") {
      state = res.transition.state;
    }
  }

  let guard = 0;
  while (state.phase.kind !== "ended" && guard < 2000) {
    guard += 1;
    if (state.phase.kind === "awaiting-choice") {
      const choiceId: ChoiceId | undefined = state.phase.encounter.availableChoiceIds[0];
      if (choiceId === undefined) {
        throw new Error("Active encounter has no available choices");
      }
      const chosen = step(
        state,
        { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId },
        world
      );
      if (chosen.kind === "rejected") {
        throw new Error(`Choice rejected unexpectedly: ${chosen.reason}`);
      }
      state = chosen.transition.state;
    } else {
      const adv = step(state, { kind: "advance", maxMonths: 12 }, world);
      if (adv.kind === "rejected") {
        throw new Error(`Advance rejected unexpectedly: ${adv.reason}`);
      }
      state = adv.transition.state;
    }
  }

  if (state.phase.kind !== "ended") {
    throw new Error("Simulation did not reach ended state within guard limit");
  }
  return state;
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const world = loadDefaultWorld();
  const finalState = runHeadlessLife(options.seed, options.policy, world);
  const player = finalState.characters[finalState.playerId];
  if (finalState.phase.kind !== "ended" || player === undefined) {
    throw new Error("Unexpected terminal state");
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          engineVersion: finalState.engineVersion,
          worldPackVersion: finalState.worldPackVersion,
          seed: finalState.seed,
          policy: options.policy,
          summary: finalState.phase.summary,
          lifeLogCount: finalState.lifeLog.length,
          lifeLog: finalState.lifeLog
        },
        null,
        2
      )
    );
    return;
  }

  const summary = finalState.phase.summary;
  console.log(`=== ${summary.playerName} (${options.seed}) ===`);
  for (const ev of finalState.lifeLog) {
    console.log(formatDomainEvent(ev, player.birthMonth, world));
  }
  console.log("--- 결산 ---");
  console.log(`수명: ${String(summary.ageYearsAtDeath)}세 ${String(summary.ageMonthsAtDeath % 12)}개월`);
  console.log(`사망 원인: ${formatText(world.catalog, summary.causeKey)}`);
  console.log(`성인기 도달: ${summary.reachedAdulthood ? "예" : "아니오"}`);
  console.log(`최종 학력: ${formatText(world.catalog, `education.${summary.finalEducationStage}`)}`);
  console.log(`최종 고용: ${formatEmployment(world.catalog, summary.finalEmployment)}`);
  console.log(`최종 개인 현금: ${formatUsdCents(summary.finalCashCents)}`);
  console.log(`최종 가구 현금: ${formatUsdCents(summary.finalHouseholdCashCents)}`);
  console.log(`최종 미납금: ${formatUsdCents(summary.finalArrearsCents)}`);
}

const isEntrypoint =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith("simulate.ts");

if (isEntrypoint) {
  main();
}
