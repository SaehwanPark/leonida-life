import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

type JsonRecord = Record<string, unknown>;
type EncounterChoice = Readonly<{ id: string; label: string; preview: string }>;
type RelationshipView = Readonly<{ targetId: string; name: string; status: string }>;
type RouteView = Readonly<{ regionId: string; region: string; cost: string }>;
type OccupationView = Readonly<{ id: string; label: string; monthlyWage: string }>;
type ActionView = Readonly<{
  id: string;
  available: boolean;
  reason?: string;
  hoursRequired: number;
  cost: string;
  cooldownMonthsRemaining: number;
  opportunityCostWarning: boolean;
}>;
type StateView = Readonly<{
  seed: string;
  date: string;
  phase: string;
  player: Readonly<{
    age: string;
    ageYears: number;
    regionId: string;
    region: string;
    employment: string;
    cash: string;
    savings: string;
    arrears: string;
    debt: string;
    netWorth: string;
    relationships: readonly RelationshipView[];
  }>;
  household: Readonly<{ cash: string; arrears: string }>;
  policy: Readonly<Record<string, unknown>>;
  availableRoutes: readonly RouteView[];
  availableOccupations: readonly OccupationView[];
  actionAvailability?: Readonly<{
    timeBudget: Readonly<{
      remainingHours: number;
      usedHours: number;
      totalHours: number;
      discretionaryHoursUsed: number;
    }>;
    actions: readonly ActionView[];
  }>;
  encounter?: Readonly<{
    id: string;
    choices: readonly EncounterChoice[];
    unavailableChoices: readonly Readonly<{ id: string; label: string; reason: string }>[];
  }>;
  lifeLogEventCount: number;
  lifeSummary?: JsonRecord;
}>;
type ToolCallRecord = Readonly<{
  tool: string;
  arguments: JsonRecord;
  isError: boolean;
  result: JsonRecord;
}>;
type ToolResponse = Readonly<{
  isError: boolean;
  payload: JsonRecord;
  state?: StateView;
}>;
type ScenarioTrace = {
  id: string;
  purpose: string;
  calls: ToolCallRecord[];
  observations: JsonRecord[];
};

function asRecord(value: unknown, name: string): JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected ${name} to be an object`);
  }
  return value as JsonRecord;
}

function asString(record: JsonRecord, key: string): string {
  const value = record[key];
  if (typeof value !== "string") {
    throw new Error(`Expected ${key} to be a string`);
  }
  return value;
}

function optionalString(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function asNumber(record: JsonRecord, key: string): number {
  const value = record[key];
  if (typeof value !== "number") {
    throw new Error(`Expected ${key} to be a number`);
  }
  return value;
}

function asBoolean(record: JsonRecord, key: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") {
    throw new Error(`Expected ${key} to be a boolean`);
  }
  return value;
}

function asArray(value: unknown, name: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected ${name} to be an array`);
  }
  return value as readonly unknown[];
}

function optionalRecord(record: JsonRecord, key: string): JsonRecord | undefined {
  const value = record[key];
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

function moneyValue(formatted: string): number {
  const value = Number(formatted.replace(/[^\d.-]/g, ""));
  return Number.isFinite(value) ? value : 0;
}

function readStateView(payload: JsonRecord): StateView | undefined {
  const rawState = optionalRecord(payload, "state");
  if (rawState === undefined) {
    return undefined;
  }
  const player = asRecord(rawState.player, "state.player");
  const household = asRecord(rawState.household, "state.household");
  const relationships = asArray(player.relationships, "player.relationships").map((item) => {
    const relationship = asRecord(item, "relationship");
    return {
      targetId: asString(relationship, "targetId"),
      name: asString(relationship, "name"),
      status: asString(relationship, "status")
    };
  });
  const routes = asArray(rawState.availableRoutes, "availableRoutes").map((item) => {
    const route = asRecord(item, "route");
    return {
      regionId: asString(route, "regionId"),
      region: asString(route, "region"),
      cost: asString(route, "cost")
    };
  });
  const occupations = asArray(rawState.availableOccupations, "availableOccupations").map((item) => {
    const occupation = asRecord(item, "occupation");
    return {
      id: asString(occupation, "id"),
      label: asString(occupation, "label"),
      monthlyWage: asString(occupation, "monthlyWage")
    };
  });
  const rawAvailability = optionalRecord(rawState, "actionAvailability");
  const rawEncounter = optionalRecord(rawState, "encounter");
  const rawSummary = optionalRecord(rawState, "lifeSummary");
  const rawPolicy = optionalRecord(rawState, "policy") ?? {};

  return {
    seed: asString(rawState, "seed"),
    date: asString(rawState, "date"),
    phase: asString(rawState, "phase"),
    player: {
      age: asString(player, "age"),
      ageYears: asNumber(player, "ageYears"),
      regionId: asString(player, "regionId"),
      region: asString(player, "region"),
      employment: asString(player, "employment"),
      cash: asString(player, "cash"),
      savings: asString(player, "savings"),
      arrears: asString(player, "arrears"),
      debt: asString(player, "debt"),
      netWorth: asString(player, "netWorth"),
      relationships
    },
    household: {
      cash: asString(household, "cash"),
      arrears: asString(household, "arrears")
    },
    policy: rawPolicy,
    availableRoutes: routes,
    availableOccupations: occupations,
    ...(rawAvailability !== undefined
      ? {
          actionAvailability: {
            timeBudget: (() => {
              const budget = asRecord(rawAvailability.timeBudget, "timeBudget");
              return {
                remainingHours: asNumber(budget, "remainingHours"),
                usedHours: asNumber(budget, "usedHours"),
                totalHours: asNumber(budget, "totalHours"),
                discretionaryHoursUsed: asNumber(budget, "discretionaryHoursUsed")
              };
            })(),
            actions: asArray(rawAvailability.actions, "actionAvailability.actions").map((item) => {
              const action = asRecord(item, "action");
              return {
                id: asString(action, "id"),
                available: asBoolean(action, "available"),
                ...(optionalString(action, "reason") !== undefined
                  ? { reason: optionalString(action, "reason") }
                  : {}),
                hoursRequired: asNumber(action, "hoursRequired"),
                cost: asString(action, "cost"),
                cooldownMonthsRemaining: asNumber(action, "cooldownMonthsRemaining"),
                opportunityCostWarning: asBoolean(action, "opportunityCostWarning")
              };
            })
          }
        }
      : {}),
    ...(rawEncounter !== undefined
      ? {
          encounter: {
            id: asString(rawEncounter, "id"),
            choices: asArray(rawEncounter.choices, "encounter.choices").map((item) => {
              const choice = asRecord(item, "encounter choice");
              return {
                id: asString(choice, "id"),
                label: asString(choice, "label"),
                preview: asString(choice, "preview")
              };
            }),
            unavailableChoices: asArray(rawEncounter.unavailableChoices, "encounter.unavailableChoices").map(
              (item) => {
                const choice = asRecord(item, "unavailable choice");
                return {
                  id: asString(choice, "id"),
                  label: asString(choice, "label"),
                  reason: asString(choice, "reason")
                };
              }
            )
          }
        }
      : {}),
    lifeLogEventCount: asNumber(rawState, "lifeLogEventCount"),
    ...(rawSummary !== undefined ? { lifeSummary: rawSummary } : {})
  };
}

function traceState(state: StateView, tool: string): JsonRecord {
  const compact = {
    seed: state.seed,
    date: state.date,
    phase: state.phase,
    player: {
      age: state.player.age,
      ageYears: state.player.ageYears,
      regionId: state.player.regionId,
      employment: state.player.employment,
      cash: state.player.cash,
      arrears: state.player.arrears,
      debt: state.player.debt
    },
    household: state.household,
    lifeLogEventCount: state.lifeLogEventCount,
    ...(state.lifeSummary !== undefined ? { lifeSummary: state.lifeSummary } : {}),
    ...(state.encounter !== undefined ? { encounter: state.encounter } : {})
  };
  return ["start_life", "get_state", "perform_action", "move_region", "import_life_save"].includes(tool)
    ? { ...compact, stateDetail: state }
    : compact;
}

function resultSummary(payload: JsonRecord, state: StateView | undefined, tool: string): JsonRecord {
  const summary: JsonRecord = {};
  for (const key of ["ok", "error", "message", "eventCount", "events", "filter", "offset", "total", "entries"]) {
    const value = payload[key];
    if (value !== undefined) {
      summary[key] =
        tool === "advance_life" && key === "events" && Array.isArray(value)
          ? { sample: value.slice(0, 5), omitted: Math.max(0, value.length - 5) }
          : value;
    }
  }
  if (state !== undefined) {
    summary.state = traceState(state, tool);
  }
  const saveJson = optionalString(payload, "saveJson");
  if (saveJson !== undefined) {
    summary.save = {
      bytes: Buffer.byteLength(saveJson),
      sha256: createHash("sha256").update(saveJson).digest("hex")
    };
  }
  return summary;
}

function safeArguments(args: JsonRecord): JsonRecord {
  const saveJson = optionalString(args, "saveJson");
  if (saveJson === undefined) {
    return args;
  }
  return {
    ...args,
    saveJson: {
      bytes: Buffer.byteLength(saveJson),
      sha256: createHash("sha256").update(saveJson).digest("hex")
    }
  };
}

class McpPlay {
  private readonly client = new Client({ name: "leonida-ai-playtest-runner", version: "1.0.0" });
  private readonly trace: ScenarioTrace;
  private transport: StdioClientTransport | undefined;

  constructor(id: string, purpose: string) {
    this.trace = { id, purpose, calls: [], observations: [] };
  }

  async connect(): Promise<void> {
    this.transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "tools/playtest-mcp.ts"],
      cwd: process.cwd(),
      stderr: "pipe"
    });
    await this.client.connect(this.transport);
    const listed = await this.client.listTools();
    this.trace.observations.push({
      kind: "mcp-tool-discovery",
      toolNames: listed.tools.map((tool) => tool.name)
    });
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async call(tool: string, args: JsonRecord): Promise<ToolResponse> {
    const response = await this.client.callTool({ name: tool, arguments: args });
    const textBlock = response.content.find((item) => item.type === "text");
    if (textBlock === undefined) {
      throw new Error(`${tool} returned no text content`);
    }
    const payload = asRecord(JSON.parse(textBlock.text) as unknown, `${tool} response`);
    const state = readStateView(payload);
    this.trace.calls.push({
      tool,
      arguments: safeArguments(args),
      isError: response.isError === true,
      result: resultSummary(payload, state, tool)
    });
    return { isError: response.isError === true, payload, ...(state !== undefined ? { state } : {}) };
  }

  observe(kind: string, details: JsonRecord): void {
    this.trace.observations.push({ kind, ...details });
  }

  snapshot(): ScenarioTrace {
    return this.trace;
  }
}

function firstChoice(state: StateView): EncounterChoice {
  const choice = state.encounter?.choices[0];
  if (choice === undefined) {
    throw new Error(`No MCP-presented choice at ${state.date}`);
  }
  return choice;
}

function actionById(state: StateView, id: string): ActionView | undefined {
  return state.actionAvailability?.actions.find((action) => action.id === id);
}

function pushObservation(play: McpPlay, kind: string, details: JsonRecord): void {
  play.observe(kind, details);
}

async function playUntilAge(play: McpPlay, initial: StateView, targetAge: number): Promise<StateView> {
  let state = initial;
  let turns = 0;
  while (state.phase !== "ended" && turns < 400) {
    if (state.phase === "awaiting-choice") {
      const choice = firstChoice(state);
      pushObservation(play, "encounter-choice", {
        date: state.date,
        encounterId: state.encounter?.id,
        choiceId: choice.id,
        choiceLabel: choice.label
      });
      const response = await play.call("choose_encounter", { choiceId: choice.id });
      state = response.state ?? state;
    } else if (state.player.ageYears >= targetAge) {
      return state;
    } else {
      const response = await play.call("advance_life", { maxMonths: 120 });
      state = response.state ?? state;
    }
    turns += 1;
  }
  return state;
}

async function runScenarioA(): Promise<ScenarioTrace> {
  const play = new McpPlay("A-poverty-employment-arrears", "빈곤·직업·공적 지원·연체의 실제 MCP 경로");
  await play.connect();
  try {
    const start = await play.call("start_life", { seed: "playtest-goal-beta" });
    if (start.state === undefined) throw new Error("A failed to start");
    await play.call("set_policy", {
      savingsFocus: "frugal",
      activityFocus: "study",
      careerFocus: "prioritize-training",
      lifeFocus: "career-craft"
    });
    let state = await playUntilAge(play, start.state, 18);
    if (state.phase === "ended") {
      pushObservation(play, "ended-before-adulthood", { ageYears: state.player.ageYears, lifeSummary: state.lifeSummary });
      return play.snapshot();
    }

    const occupation = state.availableOccupations[0];
    if (occupation !== undefined) {
      const employed = await play.call("perform_action", {
        action: "seek-adult-employment",
        occupationId: occupation.id
      });
      state = employed.state ?? state;
      pushObservation(play, "occupation-attempt", {
        occupationId: occupation.id,
        occupationLabel: occupation.label,
        accepted: !employed.isError
      });
    } else {
      pushObservation(play, "occupation-unavailable", {
        ageYears: state.player.ageYears,
        employment: state.player.employment
      });
    }

    const benefits = await play.call("perform_action", { action: "apply-benefits" });
    state = benefits.state ?? state;
    pushObservation(play, "benefits-attempt", {
      accepted: !benefits.isError,
      error: optionalString(benefits.payload, "error"),
      message: optionalString(benefits.payload, "message")
    });
    const beforeNegotiation = JSON.stringify(state);
    const negotiation = await play.call("perform_action", { action: "negotiate-arrears" });
    if (negotiation.state !== undefined) state = negotiation.state;
    pushObservation(play, "initial-arrears-negotiation", {
      accepted: !negotiation.isError,
      error: optionalString(negotiation.payload, "error"),
      statePreservedOnRejection:
        negotiation.isError && JSON.stringify(negotiation.state) === beforeNegotiation
    });

    let negotiationCount = negotiation.isError ? 0 : 1;
    let payCount = 0;
    let noArrearsRejectionTested = false;
    let lastNegotiationDate = state.date;
    let lastPayDate: string | undefined;
    let turns = 0;
    while (state.phase !== "ended" && turns < 1600) {
      if (state.phase === "awaiting-choice") {
        const choice = firstChoice(state);
        pushObservation(play, "encounter-choice", {
          date: state.date,
          encounterId: state.encounter?.id,
          choiceId: choice.id,
          choiceLabel: choice.label
        });
        const response = await play.call("choose_encounter", { choiceId: choice.id });
        state = response.state ?? state;
        turns += 1;
        continue;
      }
      if (state.player.ageYears >= 18) {
        const arrears = moneyValue(state.player.arrears) + moneyValue(state.household.arrears);
        if (arrears === 0 && !noArrearsRejectionTested) {
          const before = JSON.stringify(state);
          const response = await play.call("perform_action", { action: "negotiate-arrears" });
          state = response.state ?? state;
          noArrearsRejectionTested = true;
          pushObservation(play, "no-arrears-rejection", {
            rejected: response.isError,
            error: optionalString(response.payload, "error"),
            statePreserved: response.isError && JSON.stringify(response.state) === before
          });
          turns += 1;
          continue;
        }
        const negotiated = actionById(state, "negotiate-arrears");
        if (arrears > 0 && negotiated?.available === true && state.date !== lastNegotiationDate) {
          const response = await play.call("perform_action", { action: "negotiate-arrears" });
          state = response.state ?? state;
          if (!response.isError) negotiationCount += 1;
          lastNegotiationDate = state.date;
          turns += 1;
          continue;
        }
        const playerArrears = moneyValue(state.player.arrears);
        if (
          playerArrears > 0 &&
          moneyValue(state.player.cash) >= 300 &&
          payCount < 12 &&
          state.date !== lastPayDate
        ) {
          const response = await play.call("perform_action", { action: "pay-arrears" });
          state = response.state ?? state;
          payCount += 1;
          lastPayDate = state.date;
          turns += 1;
          continue;
        }
      }
      const response = await play.call("advance_life", { maxMonths: 120 });
      state = response.state ?? state;
      turns += 1;
    }
    pushObservation(play, "poverty-path-finish", {
      phase: state.phase,
      ageYears: state.player.ageYears,
      cash: state.player.cash,
      arrears: state.player.arrears,
      householdArrears: state.household.arrears,
      debt: state.player.debt,
      negotiationCount,
      payCount,
      lifeSummary: state.lifeSummary
    });
    return play.snapshot();
  } finally {
    await play.close();
  }
}

async function reachCash(play: McpPlay, initial: StateView, minimumCash: number): Promise<StateView> {
  let state = initial;
  let turns = 0;
  while (
    state.phase !== "ended" &&
    (state.phase === "awaiting-choice" || moneyValue(state.player.cash) < minimumCash) &&
    turns < 240
  ) {
    if (state.phase === "awaiting-choice") {
      const choice = firstChoice(state);
      pushObservation(play, "encounter-choice", {
        date: state.date,
        encounterId: state.encounter?.id,
        choiceId: choice.id,
        choiceLabel: choice.label
      });
      const response = await play.call("choose_encounter", { choiceId: choice.id });
      state = response.state ?? state;
    } else {
      const response = await play.call("advance_life", { maxMonths: 120 });
      state = response.state ?? state;
    }
    turns += 1;
  }
  return state;
}

async function runScenarioB(): Promise<ScenarioTrace> {
  const play = new McpPlay("B-time-nurture-migration-remote-knowledge", "시간 예산·돌봄 방식 비용·이주 후 원거리 사실 재관측");
  await play.connect();
  try {
    const start = await play.call("start_life", { seed: "playtest-goal-alpha" });
    if (start.state === undefined) throw new Error("B failed to start");
    let state = await playUntilAge(play, start.state, 18);
    if (state.phase === "ended") {
      pushObservation(play, "ended-before-adulthood", { ageYears: state.player.ageYears, lifeSummary: state.lifeSummary });
      return play.snapshot();
    }
    const occupation = state.availableOccupations[0];
    if (occupation !== undefined) {
      const hired = await play.call("perform_action", {
        action: "seek-adult-employment",
        occupationId: occupation.id
      });
      state = hired.state ?? state;
      pushObservation(play, "occupation-attempt", {
        occupationId: occupation.id,
        occupationLabel: occupation.label,
        accepted: !hired.isError
      });
    }

    state = await reachCash(play, state, 500);
    if (state.phase === "ended") {
      pushObservation(play, "ended-before-resource-scenario", { ageYears: state.player.ageYears, lifeSummary: state.lifeSummary });
      return play.snapshot();
    }
    const relationship = state.player.relationships[0];
    const exportResult = await play.call("export_life_save", {});
    const saveJson = optionalString(exportResult.payload, "saveJson");
    if (saveJson === undefined) throw new Error("B baseline save was not exported");
    const beforeBudget = state.actionAvailability?.timeBudget;
    const modes = ["contact", "gift-support", "shared-outing"] as const;
    for (const nurtureMode of modes) {
      await play.call("import_life_save", { saveJson });
      const before = await play.call("get_state", {});
      const action = await play.call("perform_action", {
        action: "nurture-relationship",
        ...(relationship !== undefined ? { targetCharacterId: relationship.targetId } : {}),
        nurtureMode
      });
      const after = action.state;
      pushObservation(play, "nurture-mode-result", {
        nurtureMode,
        targetId: relationship?.targetId,
        accepted: !action.isError,
        error: optionalString(action.payload, "error"),
        beforeCash: before.state?.player.cash,
        afterCash: after?.player.cash,
        beforeTimeBudget: before.state?.actionAvailability?.timeBudget,
        afterTimeBudget: after?.actionAvailability?.timeBudget,
        actionStateAfter: actionById(after ?? state, "nurture-relationship")
      });
    }

    const restored = await play.call("import_life_save", { saveJson });
    state = restored.state ?? state;
    const route = state.availableRoutes
      .map((item) => ({ item, price: moneyValue(item.cost) }))
      .sort((a, b) => a.price - b.price)[0];
    if (route !== undefined && moneyValue(state.player.cash) >= route.price) {
      const move = await play.call("move_region", { regionId: route.item.regionId });
      state = move.state ?? state;
      pushObservation(play, "migration-result", {
        regionId: route.item.regionId,
        region: route.item.region,
        cost: route.item.cost,
        accepted: !move.isError,
        error: optionalString(move.payload, "error")
      });
    } else {
      pushObservation(play, "migration-not-affordable", {
        cash: state.player.cash,
        cheapestRoute: route?.item
      });
    }

    if (state.player.regionId !== "port-gellhorn") {
      let remote = state.player.relationships.find(
        (item) =>
          item.status.includes("원거리") ||
          item.status.includes("확인되지") ||
          item.status.includes("최근 소식 없음") ||
          item.status.includes("타 지역")
      );
      let turns = 0;
      while (remote === undefined && state.phase !== "ended" && turns < 80) {
        if (state.phase === "awaiting-choice") {
          const choice = firstChoice(state);
          const chosen = await play.call("choose_encounter", { choiceId: choice.id });
          state = chosen.state ?? state;
        } else {
          const advanced = await play.call("advance_life", { maxMonths: 12 });
          state = advanced.state ?? state;
        }
        remote = state.player.relationships.find(
          (item) =>
            item.status.includes("원거리") ||
            item.status.includes("확인되지") ||
            item.status.includes("최근 소식 없음") ||
            item.status.includes("타 지역")
        );
        turns += 1;
      }
      const beforeStatus = remote?.status;
      if (remote !== undefined) {
        const observation = await play.call("perform_action", {
          action: "nurture-relationship",
          targetCharacterId: remote.targetId,
          nurtureMode: "contact"
        });
        state = observation.state ?? state;
        const afterRelationship = state.player.relationships.find((item) => item.targetId === remote.targetId);
        pushObservation(play, "remote-relationship-reobservation", {
          targetId: remote.targetId,
          beforeStatus,
          accepted: !observation.isError,
          error: optionalString(observation.payload, "error"),
          afterStatus: afterRelationship?.status,
          eventCount: observation.payload.eventCount
        });
        const returnRoute = state.availableRoutes.find((item) => item.regionId === "port-gellhorn");
        if (returnRoute !== undefined && moneyValue(state.player.cash) >= moneyValue(returnRoute.cost)) {
          const revisit = await play.call("move_region", { regionId: returnRoute.regionId });
          state = revisit.state ?? state;
          const revisitedRelationship = state.player.relationships.find(
            (item) => item.targetId === remote.targetId
          );
          pushObservation(play, "remote-relationship-region-revisit", {
            targetId: remote.targetId,
            regionId: returnRoute.regionId,
            accepted: !revisit.isError,
            error: optionalString(revisit.payload, "error"),
            statusAfterRevisit: revisitedRelationship?.status,
            eventCount: revisit.payload.eventCount
          });
        }
      } else {
        pushObservation(play, "remote-relationship-unavailable", {
          regionId: state.player.regionId,
          relationships: state.player.relationships
        });
      }
    }
    pushObservation(play, "adult-time-budget", {
      initialBudget: beforeBudget,
      currentBudget: state.actionAvailability?.timeBudget,
      regionId: state.player.regionId
    });
    return play.snapshot();
  } finally {
    await play.close();
  }
}

async function runSurplusLife(seed: string): Promise<ScenarioTrace> {
  const play = new McpPlay("C-surplus-log-death-summary", "여유 경험 행동의 비용·시간·쿨타임, 생애 기록 필터, 사망 결산");
  await play.connect();
  try {
    const start = await play.call("start_life", { seed });
    if (start.state === undefined) throw new Error("C failed to start");
    await play.call("set_policy", {
      savingsFocus: "frugal",
      activityFocus: "balanced",
      careerFocus: "auto-job-search",
      lifeFocus: "personal-freedom"
    });
    let state = start.state;
    let encounters = 0;
    let surplusActions = 0;
    let turns = 0;
    while (state.phase !== "ended" && turns < 1800) {
      if (state.phase === "awaiting-choice") {
        const choice = firstChoice(state);
        encounters += 1;
        pushObservation(play, "encounter-choice", {
          date: state.date,
          encounterId: state.encounter?.id,
          choiceId: choice.id,
          choiceLabel: choice.label
        });
        const response = await play.call("choose_encounter", { choiceId: choice.id });
        state = response.state ?? state;
      } else {
        const surplus = actionById(state, "enjoy-surplus-experience");
        if (state.player.ageYears >= 18 && surplus?.available === true) {
          const before = state;
          const action = await play.call("perform_action", { action: "enjoy-surplus-experience" });
          state = action.state ?? state;
          if (!action.isError) surplusActions += 1;
          const cooldown = actionById(state, "enjoy-surplus-experience");
          pushObservation(play, "surplus-action", {
            date: before.date,
            availableBefore: surplus.available,
            hoursRequired: surplus.hoursRequired,
            cashCost: surplus.cost,
            opportunityCostWarning: surplus.opportunityCostWarning,
            accepted: !action.isError,
            error: optionalString(action.payload, "error"),
            cashBefore: before.player.cash,
            cashAfter: state.player.cash,
            budgetBefore: before.actionAvailability?.timeBudget,
            budgetAfter: state.actionAvailability?.timeBudget,
            cooldownAfter: cooldown?.cooldownMonthsRemaining,
            availableAfter: cooldown?.available
          });
        } else {
          const advanced = await play.call("advance_life", { maxMonths: 120 });
          state = advanced.state ?? state;
        }
      }
      turns += 1;
    }
    for (const filter of ["all", "compact", "milestones"] as const) {
      const firstPage = await play.call("read_life_log", { filter, offset: 0, limit: 5 });
      const total = typeof firstPage.payload.total === "number" ? firstPage.payload.total : 0;
      if (total > 5) {
        await play.call("read_life_log", { filter, offset: total - 5, limit: 5 });
      }
    }
    pushObservation(play, "life-finish", {
      phase: state.phase,
      ageYears: state.player.ageYears,
      regionId: state.player.regionId,
      cash: state.player.cash,
      savings: state.player.savings,
      netWorth: state.player.netWorth,
      lifeSummary: state.lifeSummary,
      encounters,
      surplusActions,
      callsToDeath: turns
    });
    return play.snapshot();
  } finally {
    await play.close();
  }
}

async function runScenarioD(): Promise<ScenarioTrace> {
  const play = new McpPlay("D-mcp-save-replay", "MCP 세이브 내보내기·가져오기·동일 명령 재현 및 실패 상태 보존");
  await play.connect();
  try {
    const start = await play.call("start_life", { seed: "ai-playtest-save-replay-2026-11-28" });
    if (start.state === undefined) throw new Error("D failed to start");
    const baseline = await play.call("export_life_save", {});
    const saveJson = optionalString(baseline.payload, "saveJson");
    if (saveJson === undefined) throw new Error("D save export did not return JSON");

    const firstAdvance = await play.call("advance_life", { maxMonths: 120 });
    let firstTerminal = firstAdvance;
    if (firstAdvance.state?.phase === "awaiting-choice") {
      const choice = firstChoice(firstAdvance.state);
      firstTerminal = await play.call("choose_encounter", { choiceId: choice.id });
      pushObservation(play, "save-replay-choice", { choiceId: choice.id, choiceLabel: choice.label });
    }
    const restore = await play.call("import_life_save", { saveJson });
    const replayAdvance = await play.call("advance_life", { maxMonths: 120 });
    let replayTerminal = replayAdvance;
    if (replayAdvance.state?.phase === "awaiting-choice") {
      const choice = firstChoice(replayAdvance.state);
      replayTerminal = await play.call("choose_encounter", { choiceId: choice.id });
    }
    pushObservation(play, "deterministic-save-replay", {
      baselineRestored:
        restore.state !== undefined &&
        restore.state.date === start.state.date &&
        restore.state.phase === start.state.phase,
      firstTerminal: firstTerminal.state,
      replayTerminal: replayTerminal.state,
      identicalOutcome: JSON.stringify(firstTerminal.payload) === JSON.stringify(replayTerminal.payload)
    });

    const beforeRejectedImport = replayTerminal.state;
    const rejectedImport = await play.call("import_life_save", { saveJson: "{corrupt" });
    const current = await play.call("get_state", {});
    pushObservation(play, "invalid-import-preserves-state", {
      rejected: rejectedImport.isError,
      error: optionalString(rejectedImport.payload, "error"),
      statePreserved: JSON.stringify(beforeRejectedImport) === JSON.stringify(current.state)
    });
    return play.snapshot();
  } finally {
    await play.close();
  }
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  console.error("MCP AI 테스트플레이 A 시작");
  const a = await runScenarioA();
  console.error("MCP AI 테스트플레이 B 시작");
  const b = await runScenarioB();
  console.error("MCP AI 테스트플레이 C 시작");
  let c = await runSurplusLife("playtest-pg-steady");
  const surplusCount = c.observations.filter((item) => item.kind === "surplus-action").length;
  if (surplusCount === 0) {
    console.error("C 대체 자산 축적 시드 재시도: playtest-kalaga");
    c = await runSurplusLife("playtest-kalaga");
  }
  console.error("MCP AI 테스트플레이 D 저장 경계 시작");
  const d = await runScenarioD();

  const report = {
    metadata: {
      startedAt,
      finishedAt: new Date().toISOString(),
      baseRevision: "37edf8542f4f1cd9681c9e4db515fd445b62941f",
      productVersion: "0.9.20",
      engineVersion: "0.5.14",
      worldPackVersion: "0.6.0-m6",
      transport: "@modelcontextprotocol/client StdioClientTransport -> node --import tsx tools/playtest-mcp.ts",
      saveJsonHandling: "Save JSON bodies are excluded; byte length and SHA-256 are recorded."
    },
    scenarios: [a, b, c, d]
  };
  const outputDir = new URL("../docs/reports/", import.meta.url);
  await mkdir(outputDir, { recursive: true });
  const outputPath = new URL("2026-11-28-ai-playtest-trace.json", outputDir);
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  const summary = report.scenarios.map((scenario) => ({
    id: scenario.id,
    calls: scenario.calls.length,
    observations: scenario.observations.length
  }));
  console.log(JSON.stringify({ output: outputPath.pathname, scenarios: summary }, null, 2));
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
