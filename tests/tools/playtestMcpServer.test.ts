import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { describe, expect, it } from "vitest";
import { createPlaytestMcpServer } from "../../tools/playtestMcpServer.js";

function parseResult(result: Awaited<ReturnType<Client["callTool"]>>): unknown {
  const textBlock = result.content.find((item) => item.type === "text");
  if (textBlock === undefined) {
    throw new Error("MCP tool returned no text result");
  }
  return JSON.parse(textBlock.text) as unknown;
}

function readField(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object" || !(key in value)) {
    throw new Error(`MCP result is missing field: ${key}`);
  }
  return (value as Record<string, unknown>)[key];
}

function readNumber(value: unknown, key: string): number {
  const field = readField(value, key);
  if (typeof field !== "number") {
    throw new Error(`MCP result field is not a number: ${key}`);
  }
  return field;
}

function readString(value: unknown, key: string): string {
  const field = readField(value, key);
  if (typeof field !== "string") {
    throw new Error(`MCP result field is not a string: ${key}`);
  }
  return field;
}

function readFirstItem(value: unknown): unknown {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("MCP result array has no first item");
  }
  return value[0];
}

describe("AI playtest MCP server", () => {
  it("supports deterministic tool-driven play, rejects invalid commands, and restores saves", async () => {
    const server = createPlaytestMcpServer();
    const client = new Client({ name: "leonida-life-contract-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining([
          "start_life",
          "get_state",
          "advance_life",
          "choose_encounter",
          "set_policy",
          "perform_action",
          "move_region",
          "read_life_log",
          "export_life_save",
          "import_life_save"
        ])
      );

      const beforeStart = await client.callTool({ name: "get_state", arguments: {} });
      expect(beforeStart.isError).toBe(true);

      const started = await client.callTool({
        name: "start_life",
        arguments: { seed: "mcp-choice-0" }
      });
      expect(started.isError).toBeFalsy();
      const startPayload = parseResult(started);
      expect(readField(readField(startPayload, "state"), "phase")).toBe("advancing");
      expect(JSON.stringify(startPayload)).not.toContain('"rng"');
      expect(JSON.stringify(startPayload)).not.toContain('"appliedShocks"');

      const policySet = await client.callTool({
        name: "set_policy",
        arguments: {
          savingsFocus: "frugal",
          activityFocus: "balanced",
          careerFocus: "auto-job-search",
          lifeFocus: "balanced"
        }
      });
      expect(policySet.isError).toBeFalsy();

      const ageRejected = await client.callTool({
        name: "perform_action",
        arguments: { action: "community-engagement" }
      });
      expect(ageRejected.isError).toBe(true);
      expect(readField(parseResult(ageRejected), "error")).toBe("forbidden-for-age");

      const advanced = await client.callTool({
        name: "advance_life",
        arguments: { maxMonths: 120 }
      });
      expect(advanced.isError).toBeFalsy();
      const choiceState = readField(parseResult(advanced), "state");
      expect(readField(choiceState, "phase")).toBe("awaiting-choice");
      const encounter = readField(choiceState, "encounter");
      const choices = readField(encounter, "choices");
      expect(Array.isArray(choices)).toBe(true);
      if (!Array.isArray(choices) || choices.length === 0) {
        throw new Error("Expected an available encounter choice");
      }
      const choiceId = readField(choices[0], "id");
      if (typeof choiceId !== "string") {
        throw new Error("Encounter choice has no string ID");
      }

      const invalidChoice = await client.callTool({
        name: "choose_encounter",
        arguments: { choiceId: "not-a-presented-choice" }
      });
      expect(invalidChoice.isError).toBe(true);
      expect(readField(parseResult(invalidChoice), "error")).toBe("invalid-choice");
      expect(readField(parseResult(invalidChoice), "state")).toEqual(choiceState);

      const chosen = await client.callTool({
        name: "choose_encounter",
        arguments: { choiceId }
      });
      expect(chosen.isError).toBeFalsy();
      expect(readField(readField(parseResult(chosen), "state"), "phase")).not.toBe("awaiting-choice");

      const rejectedImport = await client.callTool({
        name: "import_life_save",
        arguments: { saveJson: "{}" }
      });
      expect(rejectedImport.isError).toBe(true);
      const unchangedAfterImport = await client.callTool({ name: "get_state", arguments: {} });
      expect(readField(parseResult(unchangedAfterImport), "state")).toEqual(
        readField(parseResult(chosen), "state")
      );

      const exported = await client.callTool({ name: "export_life_save", arguments: {} });
      const saveJson = readField(parseResult(exported), "saveJson");
      expect(typeof saveJson).toBe("string");
      if (typeof saveJson !== "string") {
        throw new Error("MCP save export did not return JSON text");
      }

      const firstAdvance = await client.callTool({
        name: "advance_life",
        arguments: { maxMonths: 12 }
      });
      const firstAdvancePayload = parseResult(firstAdvance);
      const restored = await client.callTool({
        name: "import_life_save",
        arguments: { saveJson }
      });
      expect(restored.isError).toBeFalsy();
      const repeatedAdvance = await client.callTool({
        name: "advance_life",
        arguments: { maxMonths: 12 }
      });
      expect(parseResult(repeatedAdvance)).toEqual(firstAdvancePayload);

      const logPage = await client.callTool({
        name: "read_life_log",
        arguments: { filter: "compact", offset: 0, limit: 10 }
      });
      expect(readField(parseResult(logPage), "total")).toBeGreaterThan(0);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("renders foster and kinship housing after protection transitions and restores prior labels", async () => {
    const cases = [
      {
        seed: "ux-audit-10",
        housingKey: "housing.foster.home",
        legacyHousingKey: "housing.foster",
        housingLabel: "위탁 가정 주택"
      },
      {
        seed: "ux-audit-110",
        housingKey: "housing.kinship.home",
        legacyHousingKey: "housing.kinship",
        housingLabel: "친족 보호 가구"
      }
    ] as const;

    for (const testCase of cases) {
      const server = createPlaytestMcpServer();
      const client = new Client({ name: "issue-62-care-transition-test", version: "1.0.0" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

      try {
        await server.connect(serverTransport);
        await client.connect(clientTransport);

        const started = await client.callTool({
          name: "start_life",
          arguments: { seed: testCase.seed }
        });
        expect(started.isError).toBeFalsy();

        const advanced = await client.callTool({
          name: "advance_life",
          arguments: { maxMonths: 120 }
        });
        expect(advanced.isError).toBeFalsy();
        const state = readField(parseResult(advanced), "state");
        const player = readField(state, "player");
        expect(readString(state, "phase")).toMatch(/^(advancing|awaiting-choice)$/);
        expect(readString(player, "carePlacement")).toContain("가정 외 보호");
        expect(readField(readField(state, "household"), "housing")).toBe(testCase.housingLabel);

        const relationships = readField(player, "relationships");
        expect(
          Array.isArray(relationships) &&
            relationships.some((relationship) => readString(relationship, "kind") === "보호자")
        ).toBe(true);

        const log = await client.callTool({
          name: "read_life_log",
          arguments: { filter: "milestones", offset: 0, limit: 100 }
        });
        const logEntries = readField(parseResult(log), "entries");
        expect(
          Array.isArray(logEntries)
            ? logEntries.filter((entry) => readString(entry, "kind") === "care-placement-changed")
                .length
            : 0
        ).toBe(1);

        const exported = await client.callTool({ name: "export_life_save", arguments: {} });
        const saveJson = readField(parseResult(exported), "saveJson");
        expect(typeof saveJson).toBe("string");
        if (typeof saveJson !== "string") {
          throw new Error("MCP save export did not return JSON text");
        }
        const priorSave = JSON.parse(saveJson) as {
          engineVersion: string;
          state: {
            engineVersion: string;
            playerId: string;
            characters: Record<string, { householdId: string }>;
            households: Record<string, { housingTypeKey: string }>;
          };
        };
        const savedPlayer = priorSave.state.characters[priorSave.state.playerId];
        if (savedPlayer === undefined) {
          throw new Error("MCP save is missing its player");
        }
        const savedHousehold = priorSave.state.households[savedPlayer.householdId];
        if (savedHousehold === undefined) {
          throw new Error("MCP save is missing the player's household");
        }
        expect(savedHousehold.housingTypeKey).toBe(testCase.housingKey);
        savedHousehold.housingTypeKey = testCase.legacyHousingKey;
        priorSave.engineVersion = "0.5.14";
        priorSave.state.engineVersion = "0.5.14";

        const imported = await client.callTool({
          name: "import_life_save",
          arguments: { saveJson: JSON.stringify(priorSave) }
        });
        expect(imported.isError).toBeFalsy();
        const restoredState = readField(parseResult(imported), "state");
        expect(readString(restoredState, "phase")).toBe(readString(state, "phase"));
        expect(readField(readField(restoredState, "household"), "housing")).toBe(
          testCase.housingLabel
        );

        const advancedAgain = await client.callTool({
          name:
            readString(restoredState, "phase") === "awaiting-choice"
              ? "choose_encounter"
              : "advance_life",
          arguments:
            readString(restoredState, "phase") === "awaiting-choice"
              ? {
                  choiceId: readString(
                    readFirstItem(readField(readField(restoredState, "encounter"), "choices")),
                    "id"
                  )
                }
              : { maxMonths: 1 }
        });
        expect(advancedAgain.isError).toBeFalsy();
      } finally {
        await client.close();
        await server.close();
      }
    }
  });

  it("serves the configured stdio entrypoint without corrupting the protocol stream", async () => {
    const client = new Client({ name: "leonida-life-stdio-contract-test", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "tools/playtest-mcp.ts"],
      cwd: process.cwd(),
      stderr: "pipe"
    });

    try {
      await client.connect(transport);
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toContain("start_life");

      const started = await client.callTool({
        name: "start_life",
        arguments: { seed: "mcp-adult-action" }
      });
      expect(started.isError).toBeFalsy();
      let state = readField(parseResult(started), "state");
      let calls = 0;

      while (
        (readNumber(readField(state, "player"), "ageYears") < 18 ||
          readString(state, "phase") === "awaiting-choice") &&
        readString(state, "phase") !== "ended" &&
        calls < 80
      ) {
        const result =
          readString(state, "phase") === "awaiting-choice"
            ? await client.callTool({
                name: "choose_encounter",
                arguments: {
                  choiceId: readString(
                    readFirstItem(readField(readField(state, "encounter"), "choices")),
                    "id"
                  )
                }
              })
            : await client.callTool({ name: "advance_life", arguments: { maxMonths: 120 } });
        expect(result.isError).toBeFalsy();
        state = readField(parseResult(result), "state");
        calls++;
      }

      expect(readNumber(readField(state, "player"), "ageYears")).toBeGreaterThanOrEqual(18);
      expect(readString(state, "phase")).toBe("advancing");
      const action = await client.callTool({
        name: "perform_action",
        arguments: { action: "community-engagement" }
      });
      expect(action.isError).toBeFalsy();
      expect(readField(parseResult(action), "ok")).toBe(true);

      const afterAction = readField(parseResult(action), "state");
      const routes = readField(afterAction, "availableRoutes");
      const firstRoute = readFirstItem(routes);
      const move = await client.callTool({
        name: "move_region",
        arguments: { regionId: readString(firstRoute, "regionId") }
      });
      expect(move.isError).toBe(true);
      expect(readField(parseResult(move), "state")).toEqual(afterAction);
    } finally {
      await client.close();
    }
  });
});
