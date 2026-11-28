import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod4";
import packageMetadata from "../package.json" with { type: "json" };
import { loadDefaultWorld, type LoadedWorld } from "../src/content/worldLoader.js";
import {
  asCents,
  asChoiceId,
  asCharacterId,
  asEncounterId,
  asRegionId,
  deriveAgeMonths,
  deriveAgeYears
} from "../src/domain/types.js";
import { exportSaveJson, importSaveJson } from "../src/persistence/saveEnvelope.js";
import {
  buildCompactLifeLog,
  formatAge,
  formatCalendarMonth,
  formatCarePlacement,
  formatCommandError,
  formatDomainEvent,
  formatEmployment,
  formatEncounterChoicePreview,
  formatRegionName,
  formatText,
  formatUsdCents,
  isMilestoneEvent
} from "../src/presentation/formatters.js";
import {
  calculateDynamicOccupationWageCents,
  calculateNetWorthCents,
  selectEligibleOccupations,
  sumOutstandingDebtCents
} from "../src/simulation/economy.js";
import {
  initialize,
  queryAdultActionAvailability,
  step,
  type Command,
  type GameState
} from "../src/simulation/engine.js";
import { getRegionPopulationTotal, getTotalOccupiedSlots } from "../src/simulation/population.js";
import {
  checkEmploymentEligibility,
  getRelationshipObservationState
} from "../src/simulation/transitions.js";

const MCP_SERVER_VERSION = packageMetadata.version;
const INLINE_EVENT_LIMIT = 100;
const ADVANCE_ACTION_LABELS = [
  ["negotiate-arrears", "ui.negotiateArrears"],
  ["nurture-relationship", "ui.nurtureRelationship"],
  ["community-engagement", "ui.communityEngagement"],
  ["enjoy-surplus-experience", "ui.enjoySurplusExperience"]
] as const;

function jsonResult(value: unknown, isError = false) {
  const result = { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
  return isError ? { ...result, isError: true as const } : result;
}

function formatSaveError(reason: "invalid-format" | "unsupported-version" | "engine-version-mismatch" | "world-pack-mismatch", world: LoadedWorld): string {
  const key = {
    "invalid-format": "error.invalidSaveFile",
    "unsupported-version": "error.unsupportedSaveVersion",
    "engine-version-mismatch": "error.engineVersionMismatch",
    "world-pack-mismatch": "error.worldPackMismatch"
  }[reason];
  return formatText(world.catalog, key);
}

function summarizeLifeState(state: GameState, world: LoadedWorld): Readonly<Record<string, unknown>> {
  const player = state.characters[state.playerId];
  if (player === undefined) {
    throw new Error(`Missing player character: ${state.playerId}`);
  }
  const household = state.households[player.householdId];
  if (household === undefined) {
    throw new Error(`Missing player household: ${player.householdId}`);
  }

  const catalog = world.catalog;
  const ageMonths = deriveAgeMonths(player.birthMonth, state.currentMonth);
  const ageYears = deriveAgeYears(player.birthMonth, state.currentMonth);
  const currentRegion = world.regionsById.get(player.regionId);
  const currentRegionState = state.worldRegions[player.regionId];
  const employment = formatEmployment(catalog, player.employment);
  const adultActionAvailability =
    ageYears >= 18
      ? queryAdultActionAvailability(state, world, { nurtureMode: "contact" })
      : undefined;
  const availableOccupations =
    ageYears >= 18 &&
    ageYears < 65 &&
    player.employment.kind === "unemployed" &&
    player.incarceratedMonthsRemaining === 0
      ? selectEligibleOccupations(
          world.pack.occupations,
          player,
          currentRegionState?.economyDemandIndex ?? 1.0
        )
          .filter((occupation) =>
            checkEmploymentEligibility(
              player,
              {
                occupationId: occupation.id,
                employerNameKey: occupation.employerNameKey,
                ...(occupation.employerOrgId !== undefined
                  ? { employerOrgId: occupation.employerOrgId }
                  : {}),
                monthlyWageCents: occupation.monthlyWageCents
              },
              state.currentMonth,
              world,
              state.organizations
            ).ok
          )
          .map((occupation) => ({
            id: occupation.id,
            label: formatText(catalog, occupation.titleKey),
            monthlyWage: formatUsdCents(
              calculateDynamicOccupationWageCents(
                occupation.monthlyWageCents,
                currentRegionState?.economyDemandIndex ?? 1.0,
                player
              )
            )
          }))
      : [];
  const availableRoutes =
    ageYears >= 18 && state.phase.kind === "advancing" && player.incarceratedMonthsRemaining === 0
      ? (world.routesFromRegion.get(player.regionId) ?? []).map((route) => ({
          id: route.id,
          regionId: route.toRegionId,
          region: formatRegionName(world, route.toRegionId),
          cost: formatUsdCents(asCents(route.moveCostCents))
        }))
      : [];

  const relationships = state.relationships
    .filter((relationship) => relationship.fromId === player.id)
    .map((relationship) => {
      const target = state.characters[relationship.toId];
      const observation = getRelationshipObservationState(player, relationship, state.characters);
      const targetStatus =
        target === undefined
          ? formatText(catalog, "ui.unknownFact")
          : observation.knownDeceased
            ? "사망"
            : observation.isRemoteUnobserved
              ? formatText(catalog, "ui.unknownRemoteFact")
              : `유대 ${String(Math.round(relationship.closeness * 100))}% · 신뢰 ${String(
                  Math.round(relationship.trust * 100)
                )}%`;
      return {
        targetId: relationship.toId,
        name: target?.name ?? relationship.toId,
        kind: formatText(catalog, `relationship.${relationship.kind}`),
        status: targetStatus,
        ...(target !== undefined && !observation.isRemoteUnobserved
          ? {
              closenessPercent: Math.round(relationship.closeness * 100),
              trustPercent: Math.round(relationship.trust * 100)
            }
          : {})
      };
    });

  const activeEncounter = state.phase.kind === "awaiting-choice" ? state.phase.encounter : undefined;
  const encounterDefinition =
    activeEncounter !== undefined ? world.encountersById.get(activeEncounter.encounterId) : undefined;
  const encounter =
    activeEncounter !== undefined
      ? {
          id: activeEncounter.encounterId,
          isFollowUp: activeEncounter.sourceEncounterId !== undefined,
          followUpLabel:
            activeEncounter.sourceEncounterId !== undefined
              ? formatText(catalog, "ui.followupContext")
              : undefined,
          narrative: formatText(catalog, activeEncounter.narrativeKey),
          participants: activeEncounter.participantIds.slice(1).map((id) => ({
            name: state.characters[id]?.name ?? id
          })),
          choices: activeEncounter.availableChoiceIds.map((choiceId) => {
            const choice = encounterDefinition?.choices.find((item) => item.id === choiceId);
            return {
              id: choiceId,
              label: choice !== undefined ? formatText(catalog, choice.labelKey) : choiceId,
              preview:
                choice !== undefined ? formatEncounterChoicePreview(catalog, choice).trim() : ""
            };
          }),
          unavailableChoices: activeEncounter.unavailableChoices.map((locked) => {
            const choice = encounterDefinition?.choices.find((item) => item.id === locked.choiceId);
            const label = choice !== undefined ? formatText(catalog, choice.labelKey) : locked.choiceId;
            return {
              id: locked.choiceId,
              label,
              reason: formatText(catalog, locked.reasonKey)
            };
          })
        }
      : undefined;

  const organizations = Object.values(state.organizations)
    .filter((organization) => organization.regionId === player.regionId)
    .map((organization) => ({
      name: formatText(catalog, organization.nameKey),
      status: organization.status === "operating" ? "운영 중" : "운영 종료",
      occupiedSlots: getTotalOccupiedSlots(organization),
      capacity: organization.capacity
    }));

  const base = {
    seed: state.seed,
    engineVersion: state.engineVersion,
    worldPackVersion: state.worldPackVersion,
    date: formatCalendarMonth(state.currentMonth),
    phase: state.phase.kind,
    player: {
      name: player.name,
      age: formatAge(catalog, ageMonths),
      ageYears,
      regionId: player.regionId,
      region: formatRegionName(world, player.regionId),
      education: formatText(catalog, `education.${player.educationStage}`),
      employment,
      health: `${formatText(catalog, `health.condition.${player.health.condition}`)} (기능 ${String(
        Math.round(player.health.functionalCapacity * 100)
      )}%)`,
      carePlacement: formatCarePlacement(catalog, player.carePlacement),
      housing: formatText(catalog, `housingTier.${player.housingTier}`),
      cash: formatUsdCents(player.cashCents),
      savings: formatUsdCents(player.savingsAssetsCents),
      arrears: formatUsdCents(player.arrearsCents),
      debt: formatUsdCents(sumOutstandingDebtCents(player.debts)),
      netWorth: formatUsdCents(calculateNetWorthCents(player)),
      attributes: {
        problemSolvingPercent: Math.round(player.attributes.problemSolving * 100),
        practicalPercent: Math.round(player.attributes.practical * 100),
        socialPercent: Math.round(player.attributes.social * 100),
        selfRegulationPercent: Math.round(player.attributes.selfRegulation * 100)
      },
      skills: Object.fromEntries(
        Object.entries(player.skills).map(([skillId, value]) => [
          world.catalog[`skill.${skillId}`] ?? skillId,
          `${String(Math.round(value * 100))}%`
        ])
      ),
      relationships
    },
    household: {
      members: household.memberIds.map((id) => state.characters[id]?.name ?? id),
      cash: formatUsdCents(household.cashCents),
      arrears: formatUsdCents(household.arrearsCents),
      housing: formatText(catalog, household.housingTypeKey)
    },
    policy: {
      savingsFocus: formatText(catalog, `policy.${state.policy.savingsFocus}`),
      activityFocus: formatText(catalog, `activity.${state.policy.activityFocus}`),
      careerFocus: formatText(catalog, `career.${state.policy.careerFocus}`),
      lifeFocus: formatText(catalog, `lifeFocus.${state.policy.lifeFocus ?? "balanced"}`)
    },
    region: {
      description:
        currentRegion !== undefined ? formatText(catalog, currentRegion.descriptionKey) : undefined,
      estimatedPopulation:
        currentRegionState !== undefined
          ? `${getRegionPopulationTotal(currentRegionState).toLocaleString("ko-KR")}명`
          : undefined,
      economyDemandIndex: currentRegionState?.economyDemandIndex.toFixed(2),
      organizations: organizations.length > 0 ? organizations : formatText(catalog, "ui.unknownFact")
    },
    availableRoutes,
    availableOccupations,
    lifeLogEventCount: state.lifeLog.length,
    encounter
  };

  const actionAvailability =
    adultActionAvailability === undefined
      ? undefined
      : {
          timeBudget: {
            remainingHours: adultActionAvailability.remainingHours,
            usedHours: adultActionAvailability.usedHours,
            totalHours: adultActionAvailability.totalHours,
            discretionaryHoursUsed: adultActionAvailability.discretionaryHoursUsed
          },
          actions: ADVANCE_ACTION_LABELS.map(([id, labelKey]) => {
            const action = adultActionAvailability.actions[id];
            return {
              id,
              label: formatText(catalog, labelKey),
              available: action.available,
              ...(action.reason !== undefined
                ? { reason: formatCommandError(catalog, action.reason) }
                : {}),
              hoursRequired: action.hoursRequired,
              cost: formatUsdCents(action.cashCostCents),
              cooldownMonthsRemaining: action.cooldownMonthsRemaining,
              opportunityCostWarning: action.opportunityCostWarning
            };
          })
        };

  if (state.phase.kind !== "ended") {
    return actionAvailability !== undefined ? { ...base, actionAvailability } : base;
  }

  const summary = state.phase.summary;
  return {
    ...base,
    ...(actionAvailability !== undefined ? { actionAvailability } : {}),
    lifeSummary: {
      headline: `${summary.playerName} — ${formatAge(catalog, summary.ageMonthsAtDeath)} (${formatText(
        catalog,
        summary.causeKey
      )})`,
      education: formatText(catalog, `education.${summary.finalEducationStage}`),
      employment: formatEmployment(catalog, summary.finalEmployment),
      cash: formatUsdCents(summary.finalCashCents),
      savings: formatUsdCents(summary.finalSavingsAssetsCents),
      arrears: formatUsdCents(summary.finalArrearsCents),
      lifeFocus: formatText(catalog, `lifeFocus.${summary.finalLifeFocus ?? "balanced"}`),
      relationships: `평생 ${String(summary.relationshipCount)}명 (생존 ${String(
        summary.livingRelationshipCount ?? summary.relationshipCount
      )}명 · 깊은 유대 ${String(summary.closeRelationshipCount ?? 0)}명, 고인 포함)`,
      resolvedEncounters: summary.resolvedEncounterCount,
      lifeActionCounts: summary.lifeActionCounts
    }
  };
}

export function createPlaytestMcpServer(world: LoadedWorld = loadDefaultWorld()): McpServer {
  const server = new McpServer(
    { name: "leonida-life-playtest", version: MCP_SERVER_VERSION },
    {
      instructions:
        "재현 가능한 기능·논리 테스트플레이 서버입니다. start_life에 명시적 시드를 주고 get_state로 관측하세요. advance_life는 최대 120개월이며 선택 대기나 사망에서 멈춥니다. get_state가 제시한 ID만 사용하고 거부 결과의 상태를 확인하세요. 한 연결은 휘발 세션입니다. 이 도구 결과는 인간의 정성 반응이나 시각 UI 검증을 뜻하지 않습니다."
    }
  );
  let state: GameState | undefined;

  const activeState = (): GameState | undefined => state;
  const missingLife = () =>
    jsonResult({ ok: false, message: "먼저 start_life 도구로 새 생애를 시작하세요." }, true);
  const stateResponse = (current: GameState) => summarizeLifeState(current, world);
  const runCommand = (command: Command, successMessage: string) => {
    const current = activeState();
    if (current === undefined) {
      return missingLife();
    }
    const result = step(current, command, world);
    if (result.kind === "rejected") {
      return jsonResult(
        {
          ok: false,
          error: result.reason,
          message: formatCommandError(world.catalog, result.reason),
          state: stateResponse(current)
        },
        true
      );
    }

    state = result.transition.state;
    const player = state.characters[state.playerId];
    if (player === undefined) {
      throw new Error(`Missing player character after transition: ${state.playerId}`);
    }
    const events = result.transition.events.slice(0, INLINE_EVENT_LIMIT);
    return jsonResult({
      ok: true,
      message: successMessage,
      events: events.map((event) => formatDomainEvent(event, player.birthMonth, world)),
      eventCount: result.transition.events.length,
      eventsTruncated: result.transition.events.length > events.length,
      state: stateResponse(state)
    });
  };

  server.registerTool(
    "start_life",
    {
      title: "새 생애 시작",
      description: "지정한 시드로 생애를 시작합니다. 이 MCP 연결의 기존 생애는 교체됩니다.",
      inputSchema: z.object({ seed: z.string().trim().min(1).max(160).describe("재현 가능한 플레이 시드") })
    },
    ({ seed }) => {
      state = initialize(seed, world);
      const player = state.characters[state.playerId];
      if (player === undefined) {
        throw new Error(`Missing player character after initialization: ${state.playerId}`);
      }
      return jsonResult({
        ok: true,
        message: "새 생애를 시작했습니다.",
        events: state.lifeLog.slice(0, 1).map((event) => formatDomainEvent(event, player.birthMonth, world)),
        state: stateResponse(state)
      });
    }
  );

  server.registerTool(
    "get_state",
    {
      title: "현재 상태 조회",
      description: "현재 생애에서 플레이어가 확인할 수 있는 상태, 선택지, 행동 가능 여부를 조회합니다.",
      inputSchema: z.object({})
    },
    () => {
      const current = activeState();
      if (current === undefined) {
        return missingLife();
      }
      return jsonResult({ ok: true, state: stateResponse(current) });
    }
  );

  server.registerTool(
    "advance_life",
    {
      title: "생애 진행",
      description: "최대 120개월까지 진행합니다. 선택이나 생애 종료가 발생하면 엔진이 해당 지점에서 멈춥니다.",
      inputSchema: z.object({
        maxMonths: z.number().int().min(1).max(120).describe("진행할 최대 개월 수")
      })
    },
    ({ maxMonths }) =>
      runCommand({ kind: "advance", maxMonths }, "시간을 진행했습니다.")
  );

  server.registerTool(
    "choose_encounter",
    {
      title: "인카운터 선택",
      description: "현재 선택 대기 중인 인카운터의 사용 가능한 선택지를 선택합니다. 선택지는 get_state에서 확인하세요.",
      inputSchema: z.object({ choiceId: z.string().min(1).describe("get_state가 반환한 선택지 ID") })
    },
    ({ choiceId }) => {
      const current = activeState();
      if (current === undefined) {
        return missingLife();
      }
      if (current.phase.kind !== "awaiting-choice") {
        return jsonResult(
          {
            ok: false,
            error: "no-active-encounter",
            message: formatCommandError(world.catalog, "no-active-encounter"),
            state: stateResponse(current)
          },
          true
        );
      }
      return runCommand(
        {
          kind: "choose",
          encounterId: asEncounterId(current.phase.encounter.encounterId),
          choiceId: asChoiceId(choiceId)
        },
        "선택을 적용했습니다."
      );
    }
  );

  server.registerTool(
    "set_policy",
    {
      title: "장기 방침 설정",
      description: "저축·활동·직업 및 성인기 삶의 방향 방침을 설정합니다.",
      inputSchema: z.object({
        savingsFocus: z.enum(["balanced", "frugal", "invest-savings"]),
        activityFocus: z.enum(["balanced", "study", "workshop", "social", "household-help"]),
        careerFocus: z.enum(["steady", "auto-job-search", "prioritize-training"]),
        lifeFocus: z.enum(["balanced", "family-care", "career-craft", "community-roots", "personal-freedom"]).optional()
      })
    },
    ({ savingsFocus, activityFocus, careerFocus, lifeFocus }) =>
      runCommand(
        {
          kind: "set-policy",
          policy: { savingsFocus, activityFocus, careerFocus, ...(lifeFocus !== undefined ? { lifeFocus } : {}) }
        },
        "방침을 설정했습니다."
      )
  );

  server.registerTool(
    "perform_action",
    {
      title: "직접 행동 수행",
      description:
        "성인기 직접 행동을 수행합니다. 선택적 필드는 해당 행동에 필요할 때만 전달하고, 거부 결과도 상태 변화 없이 반환됩니다.",
      inputSchema: z.object({
        action: z.enum([
          "seek-adult-employment",
          "pay-arrears",
          "take-loan",
          "apply-benefits",
          "upgrade-housing",
          "downgrade-housing",
          "deposit-savings",
          "withdraw-savings",
          "negotiate-arrears",
          "nurture-relationship",
          "community-engagement",
          "enjoy-surplus-experience"
        ]),
        occupationId: z.string().min(1).optional(),
        targetCharacterId: z.string().min(1).optional(),
        nurtureMode: z.enum(["contact", "gift-support", "shared-outing"]).optional()
      })
    },
    ({ action, occupationId, targetCharacterId, nurtureMode }) =>
      runCommand(
        {
          kind: "perform-action",
          action,
          ...(occupationId !== undefined ? { occupationId } : {}),
          ...(targetCharacterId !== undefined
            ? { targetCharacterId: asCharacterId(targetCharacterId) }
            : {}),
          ...(nurtureMode !== undefined ? { nurtureMode } : {})
        },
        "직접 행동을 처리했습니다."
      )
  );

  server.registerTool(
    "move_region",
    {
      title: "지역 이동",
      description: "현재 지역에서 이용 가능한 경로로 이동합니다. 목적지는 get_state의 availableRoutes에서 확인하세요.",
      inputSchema: z.object({ regionId: z.string().min(1).describe("availableRoutes의 regionId") })
    },
    ({ regionId }) =>
      runCommand({ kind: "move-region", toRegionId: asRegionId(regionId) }, "지역 이동을 처리했습니다.")
  );

  server.registerTool(
    "read_life_log",
    {
      title: "생애 기록 조회",
      description: "플레이 화면의 생애 기록을 페이지 단위로 읽습니다.",
      inputSchema: z.object({
        filter: z.enum(["all", "compact", "milestones"]).default("all"),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(100).default(50)
      })
    },
    ({ filter, offset, limit }) => {
      const current = activeState();
      if (current === undefined) {
        return missingLife();
      }
      const player = current.characters[current.playerId];
      if (player === undefined) {
        throw new Error(`Missing player character: ${current.playerId}`);
      }
      const entries =
        filter === "compact"
          ? buildCompactLifeLog(current.lifeLog, player.birthMonth, world).map((entry) => ({
              text: entry.text,
              isMilestone: entry.isMilestone
            }))
          : (filter === "milestones"
              ? current.lifeLog.filter(isMilestoneEvent)
              : current.lifeLog
            ).map((event) => ({
              kind: event.kind,
              text: formatDomainEvent(event, player.birthMonth, world)
            }));
      return jsonResult({
        ok: true,
        filter,
        offset,
        total: entries.length,
        entries: entries.slice(offset, offset + limit)
      });
    }
  );

  server.registerTool(
    "export_life_save",
    {
      title: "생애 저장 내보내기",
      description: "현재 생애를 게임의 저장 계약에 따라 JSON으로 내보냅니다.",
      inputSchema: z.object({})
    },
    () => {
      const current = activeState();
      if (current === undefined) {
        return missingLife();
      }
      return jsonResult({
        ok: true,
        saveJson: exportSaveJson(current, "mcp-playtest", new Date().toISOString())
      });
    }
  );

  server.registerTool(
    "import_life_save",
    {
      title: "생애 저장 가져오기",
      description: "검증된 게임 저장 JSON을 현재 MCP 연결에 불러옵니다. 실패한 가져오기는 현재 생애를 보존합니다.",
      inputSchema: z.object({ saveJson: z.string().trim().min(1).max(10_000_000) })
    },
    ({ saveJson }) => {
      const imported = importSaveJson(saveJson, world);
      if (imported.kind === "error") {
        const current = activeState();
        return jsonResult(
          {
            ok: false,
            error: imported.reason,
            message: formatSaveError(imported.reason, world),
            ...(current !== undefined ? { state: stateResponse(current) } : {})
          },
          true
        );
      }
      state = imported.state;
      return jsonResult({
        ok: true,
        message: "저장한 생애를 불러왔습니다.",
        state: stateResponse(state)
      });
    }
  );

  return server;
}
