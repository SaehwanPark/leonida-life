import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createSessionController } from "../../src/application/session.js";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import {
  createSaveEnvelope,
  importSaveJson,
  restoreGameStateFromEnvelope,
  SaveEnvelopeSchema,
  type SaveSlotRecord
} from "../../src/persistence/saveEnvelope.js";
import { MemorySaveStore, type SaveStore } from "../../src/persistence/storage.js";
import { ENGINE_VERSION, initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import { serializeRngStreams } from "../../src/simulation/prng.js";

const world = loadDefaultWorld();
const LEGACY_ENGINE_VERSION_BY_SCHEMA = {
  1: "0.0.1",
  2: "0.1.0",
  3: "0.2.0",
  4: "0.3.0"
} as const;

function buildLegacySnapshot(schemaVersion: 1 | 2 | 3 | 4, state: GameState) {
  const v5Env = createSaveEnvelope(state, `legacy-v${String(schemaVersion)}`, "2026-11-27T00:00:00.000Z");
  const baseChars = Object.fromEntries(
    Object.entries(v5Env.state.characters).map(([id, char]) => {
      if (schemaVersion === 1) {
        return [
          id,
          {
            id: char.id,
            name: char.name,
            birthMonth: char.birthMonth,
            origin: char.origin,
            resolution: char.resolution,
            survival: char.survival,
            regionId: char.regionId,
            householdId: char.householdId,
            birthContext: char.birthContext,
            cashCents: char.cashCents,
            attributes: char.attributes,
            skills: char.skills,
            guardianIds: char.guardianIds
          }
        ];
      }
      if (schemaVersion === 2) {
        return [
          id,
          {
            ...char,
            housingTier: undefined,
            debts: undefined,
            training: undefined,
            business: undefined,
            benefits: undefined
          }
        ];
      }
      return [id, char];
    })
  );

  const legacyState: Record<string, unknown> = {
    engineVersion: LEGACY_ENGINE_VERSION_BY_SCHEMA[schemaVersion],
    worldPackVersion: world.pack.version,
    seed: v5Env.seed,
    currentMonth: v5Env.state.currentMonth,
    phase: v5Env.state.phase,
    policy:
      schemaVersion === 1
        ? { savingsFocus: v5Env.state.policy.savingsFocus }
        : v5Env.state.policy,
    playerId: v5Env.state.playerId,
    characters: baseChars,
    households: v5Env.state.households,
    ...(schemaVersion >= 4 ? { organizations: v5Env.state.organizations } : {}),
    ...(schemaVersion >= 4 ? { worldRegions: v5Env.state.worldRegions } : {}),
    relationships: v5Env.state.relationships,
    adulthoodSummaryEmitted: v5Env.state.adulthoodSummaryEmitted,
    triggeredEncounterIds: v5Env.state.triggeredEncounterIds,
    nextEncounterSeq: v5Env.state.nextEncounterSeq,
    notableChoices: v5Env.state.notableChoices,
    lifeLog: v5Env.state.lifeLog,
    rng: v5Env.state.rng
  };

  return {
    schemaVersion,
    engineVersion: LEGACY_ENGINE_VERSION_BY_SCHEMA[schemaVersion],
    worldPackVersion: world.pack.version,
    rngAlgorithm: v5Env.rngAlgorithm,
    seed: v5Env.seed,
    slotName: `legacy-v${String(schemaVersion)}`,
    savedAtIso: v5Env.savedAtIso,
    state: legacyState
  };
}

function readHistoricalSave(fileName: string): unknown {
  const fixtureUrl = new URL(`../fixtures/saves/${fileName}`, import.meta.url);
  return JSON.parse(readFileSync(fixtureUrl, "utf8")) as unknown;
}

describe("Save envelope, migration & storage validation (SAVE-01)", () => {
  it("rejects malformed JSON, unsupported version, and mismatched world pack without touching store", async () => {
    const store = new MemorySaveStore();
    const state = initialize("save-test-seed", world);
    await store.saveSlot("existing", state, "2026-11-27T00:00:00.000Z");

    expect(importSaveJson("{broken json", world)).toEqual({
      kind: "error",
      reason: "invalid-format"
    });

    const validEnv = createSaveEnvelope(state, "existing", "2026-11-27T00:00:00.000Z");

    const badSchemaVersion = { ...validEnv, schemaVersion: 999 };
    expect(importSaveJson(JSON.stringify(badSchemaVersion), world)).toEqual({
      kind: "error",
      reason: "unsupported-version"
    });

    const badWorldPack = { ...validEnv, worldPackVersion: "9.9.9-unknown" };
    expect(importSaveJson(JSON.stringify(badWorldPack), world)).toEqual({
      kind: "error",
      reason: "world-pack-mismatch"
    });

    const existingSlots = await store.listSlots();
    expect(existingSlots).toHaveLength(1);
    expect(existingSlots[0]?.slotName).toBe("existing");
  });

  it("migrates legacy v1-v4 saves and preserves their engine provenance across re-save", () => {
    const state = initialize("legacy-fixture-seed", world);
    for (const version of [1, 2, 3, 4] as const) {
      const legacyEnv = buildLegacySnapshot(version, state);
      const restored = importSaveJson(JSON.stringify(legacyEnv), world);
      expect(restored.kind).toBe("ok");
      if (restored.kind === "ok") {
        expect(restored.migratedFromSchemaVersion).toBe(version);
        expect(restored.crossEngineVersion).toBe(true);
        expect(restored.state.engineVersion).toBe(ENGINE_VERSION);
        expect(restored.state.migratedFromEngineVersion).toBe(legacyEnv.engineVersion);
        expect(validateGameState(restored.state, world)).toEqual([]);

        const resaved = createSaveEnvelope(restored.state, "migrated", "2026-11-27T00:00:00.000Z");
        expect(resaved.schemaVersion).toBe(6);
        expect(resaved.engineVersion).toBe(ENGINE_VERSION);
        expect(resaved.migratedFromEngineVersion).toBe(legacyEnv.engineVersion);
        const restoredAgain = restoreGameStateFromEnvelope(resaved, world);
        expect(restoredAgain.kind).toBe("ok");
        if (restoredAgain.kind === "ok") {
          expect(restoredAgain.state.engineVersion).toBe(ENGINE_VERSION);
          expect(restoredAgain.state.migratedFromEngineVersion).toBe(legacyEnv.engineVersion);
          expect(restoredAgain.crossEngineVersion).toBe(true);
        }
      }
    }

    const currentEnv = createSaveEnvelope(state, "v6-current", "2026-11-27T00:00:00.000Z");
    const restoredV6 = restoreGameStateFromEnvelope(currentEnv, world);
    expect(restoredV6.kind).toBe("ok");
    if (restoredV6.kind === "ok") {
      expect(restoredV6.migratedFromSchemaVersion).toBeUndefined();
      expect(restoredV6.crossEngineVersion).toBe(false);
    }
  });

  it("resumes known schema-v6 engine versions with provenance and keeps it on re-save", () => {
    const state = initialize("schema-v6-engine-compatibility", world);
    const currentEnvelope = createSaveEnvelope(
      state,
      "prior-engine-v6",
      "2026-11-27T00:00:00.000Z"
    );

    for (const priorEngineVersion of [
      "0.5.0",
      "0.5.1",
      "0.5.2",
      "0.5.3",
      "0.5.4",
      "0.5.5",
      "0.5.6",
      "0.5.7",
      "0.5.8",
      "0.5.9",
      "0.5.10",
      "0.5.11",
      "0.5.12",
      "0.5.13",
      "0.5.14"
    ]) {
      const priorEnvelope = {
        ...currentEnvelope,
        engineVersion: priorEngineVersion,
        state: {
          ...currentEnvelope.state,
          engineVersion: priorEngineVersion
        }
      };
      const restored = restoreGameStateFromEnvelope(priorEnvelope, world);
      expect(restored.kind).toBe("ok");
      if (restored.kind !== "ok") {
        return;
      }

      expect(restored.migratedFromSchemaVersion).toBeUndefined();
      expect(restored.crossEngineVersion).toBe(true);
      expect(restored.state.engineVersion).toBe(ENGINE_VERSION);
      expect(restored.state.migratedFromEngineVersion).toBe(priorEngineVersion);
      expect(validateGameState(restored.state, world)).toEqual([]);

      const resaved = createSaveEnvelope(
        restored.state,
        "resaved-prior-engine-v6",
        "2026-11-27T00:00:00.000Z"
      );
      expect(resaved.schemaVersion).toBe(6);
      expect(resaved.engineVersion).toBe(ENGINE_VERSION);
      expect(resaved.migratedFromEngineVersion).toBe(priorEngineVersion);
      const restoredAgain = restoreGameStateFromEnvelope(resaved, world);
      expect(restoredAgain.kind).toBe("ok");
      if (restoredAgain.kind === "ok") {
        expect(restoredAgain.state.migratedFromEngineVersion).toBe(priorEngineVersion);
        expect(restoredAgain.crossEngineVersion).toBe(true);
      }
    }
  });

  it("migrates the recognized late schema-v5 shape and rejects ambiguous v0.6.0 saves", async () => {
    const store = new MemorySaveStore();
    const currentState = initialize("current-slot", world);
    await store.saveSlot("existing", currentState, "2026-11-27T00:00:00.000Z");
    const savedSlotBefore = await store.loadSlot("existing");

    const v060Save = readHistoricalSave("v0.6.0-schema5.json");
    expect(restoreGameStateFromEnvelope(v060Save, world)).toEqual({
      kind: "error",
      reason: "engine-version-mismatch"
    });

    const v091Save = readHistoricalSave("v0.9.1-schema5.json");
    const v091Envelope = SaveEnvelopeSchema.parse(v091Save);
    const scheduledV091Save = {
      ...v091Envelope,
      state: {
        ...v091Envelope.state,
        scheduledEncounters: [
          {
            encounterId: "pg.adult.clinic-followup",
            triggerMonth: v091Envelope.state.currentMonth + 1,
            expiresMonth: v091Envelope.state.currentMonth + 3,
            participantId: v091Envelope.state.playerId
          }
        ]
      }
    };
    const migratedV091 = restoreGameStateFromEnvelope(scheduledV091Save, world);
    expect(migratedV091.kind).toBe("ok");
    if (migratedV091.kind === "ok") {
      expect(migratedV091.migratedFromSchemaVersion).toBe(5);
      expect(migratedV091.state.engineVersion).toBe(ENGINE_VERSION);
      expect(migratedV091.state.migratedFromEngineVersion).toBe("0.4.0");
      expect(migratedV091.crossEngineVersion).toBe(true);
      expect(migratedV091.state.relationships).toEqual(v091Envelope.state.relationships);
      expect(migratedV091.state.characters[migratedV091.state.playerId]?.health).toEqual(
        v091Envelope.state.characters[v091Envelope.state.playerId]?.health
      );
      expect(serializeRngStreams(migratedV091.state.rng)).toEqual(v091Envelope.state.rng);
      expect(migratedV091.state.scheduledEncounters).toEqual(scheduledV091Save.state.scheduledEncounters);
      expect(validateGameState(migratedV091.state, world)).toEqual([]);

      const resaved = createSaveEnvelope(migratedV091.state, "migrated-v091", "2026-11-27T00:00:00.000Z");
      const restoredAgain = restoreGameStateFromEnvelope(resaved, world);
      expect(restoredAgain.kind).toBe("ok");
      if (restoredAgain.kind === "ok") {
        expect(restoredAgain.state.engineVersion).toBe(ENGINE_VERSION);
        expect(restoredAgain.state.migratedFromEngineVersion).toBe("0.4.0");
        expect(restoredAgain.crossEngineVersion).toBe(true);
        expect(restoredAgain.state.scheduledEncounters).toEqual(
          scheduledV091Save.state.scheduledEncounters
        );
      }
    }

    expect(await store.loadSlot("existing")).toEqual(savedSlotBefore);
    expect((await store.listSlots()).map((slot) => slot.slotName)).toEqual(["existing"]);
  });

  it("keeps an incompatible schema-v5 slot unchanged when loading it", async () => {
    const state = initialize("legacy-slot", world);
    const current = createSaveEnvelope(state, "legacy-slot", "2026-11-27T00:00:00.000Z");
    const oldEngineEnvelope = {
      ...current,
      schemaVersion: 5,
      engineVersion: "0.4.0",
      state: { ...current.state, engineVersion: "0.4.0" }
    };
    Reflect.deleteProperty(oldEngineEnvelope.state, "scheduledEncounters");
    const record: SaveSlotRecord = {
      slotName: "legacy-slot",
      savedAtIso: current.savedAtIso,
      seed: current.seed,
      playerName: "legacy",
      ageYears: 0,
      ended: false,
      envelope: oldEngineEnvelope
    };
    const store: SaveStore = {
      listSlots: () => Promise.resolve([record]),
      saveSlot: () => Promise.resolve(record),
      loadSlot: (slotName) => Promise.resolve(slotName === record.slotName ? record : undefined),
      deleteSlot: () => Promise.resolve()
    };
    const controller = createSessionController(world, store);

    expect(await controller.loadFromSlot(record.slotName)).toEqual({
      kind: "error",
      reason: "engine-version-mismatch"
    });
    expect(await controller.listSaves()).toEqual([record]);
  });

  it("rejects semantically corrupted current saves without touching existing save slots", async () => {
    const store = new MemorySaveStore();
    const state = initialize("semantic-corrupt-seed", world);
    await store.saveSlot("safe-slot", state, "2026-11-27T00:00:00.000Z");

    const validEnv = createSaveEnvelope(state, "corrupt", "2026-11-27T00:00:00.000Z");

    // 1. Seed mismatch between envelope and state
    const seedMismatch = structuredClone(validEnv);
    seedMismatch.state.seed = "different-seed";
    expect(restoreGameStateFromEnvelope(seedMismatch, world)).toEqual({
      kind: "error",
      reason: "invalid-format"
    });

    // 2. Character ID/key mismatch
    const charKeyMismatch = structuredClone(validEnv);
    const p = charKeyMismatch.state.characters[charKeyMismatch.state.playerId];
    if (p !== undefined) {
      p.id = "wrong-id";
    }
    expect(restoreGameStateFromEnvelope(charKeyMismatch, world)).toEqual({
      kind: "error",
      reason: "invalid-format"
    });

    // 3. Unidirectional household reference (player removed from household memberIds)
    const brokenHousehold = structuredClone(validEnv);
    const hh = brokenHousehold.state.households["hh-origin"];
    if (hh !== undefined) {
      hh.memberIds = hh.memberIds.filter((id) => id !== brokenHousehold.state.playerId);
    }
    expect(restoreGameStateFromEnvelope(brokenHousehold, world)).toEqual({
      kind: "error",
      reason: "invalid-format"
    });

    // 4. Deceased player with advancing phase contradiction
    const deadAdvancing = structuredClone(validEnv);
    const deadP = deadAdvancing.state.characters[deadAdvancing.state.playerId];
    if (deadP !== undefined) {
      deadP.survival = {
        kind: "deceased",
        deathMonth: deadAdvancing.state.currentMonth,
        causeKey: "death.cause.accident"
      };
      deadP.resolution = "archived";
    }
    expect(restoreGameStateFromEnvelope(deadAdvancing, world)).toEqual({
      kind: "error",
      reason: "invalid-format"
    });

    // 5. Organization slot overflow
    const orgOverflow = structuredClone(validEnv);
    const org = orgOverflow.state.organizations["org-bayside-garage"];
    if (org !== undefined) {
      org.anonymousMemberCount = org.capacity + 1;
    }
    expect(restoreGameStateFromEnvelope(orgOverflow, world)).toEqual({
      kind: "error",
      reason: "invalid-format"
    });

    // 6. Unknown triggeredEncounterIds
    const badTriggered = structuredClone(validEnv);
    badTriggered.state.triggeredEncounterIds.push("non.existent.encounter");
    expect(restoreGameStateFromEnvelope(badTriggered, world)).toEqual({
      kind: "error",
      reason: "invalid-format"
    });

    // 7. Future lastUpdatedMonth timestamp
    const futureUpdate = structuredClone(validEnv);
    const fp = futureUpdate.state.characters[futureUpdate.state.playerId];
    if (fp !== undefined) {
      fp.lastUpdatedMonth = futureUpdate.state.currentMonth + 10;
    }
    expect(restoreGameStateFromEnvelope(futureUpdate, world)).toEqual({
      kind: "error",
      reason: "invalid-format"
    });

    const slots = await store.listSlots();
    expect(slots).toHaveLength(1);
    expect(slots[0]?.slotName).toBe("safe-slot");
  });

  it("serializes async save writes so slower older writes never overwrite newer state", async () => {
    const writtenMonths: number[] = [];
    const inner = new MemorySaveStore();
    let callIdx = 0;

    const delayedStore: SaveStore = {
      listSlots: () => inner.listSlots(),
      loadSlot: (name) => inner.loadSlot(name),
      deleteSlot: (name) => inner.deleteSlot(name),
      async saveSlot(slotName: string, st: GameState, iso: string): Promise<SaveSlotRecord> {
        const myCall = ++callIdx;
        // First call intentionally takes longer than second call
        await new Promise((resolve) => setTimeout(resolve, myCall === 1 ? 30 : 2));
        writtenMonths.push(st.currentMonth);
        return inner.saveSlot(slotName, st, iso);
      }
    };

    const controller = createSessionController(world, delayedStore);
    const s0 = initialize("async-order-seed", world);
    const step1 = step(s0, { kind: "advance", maxMonths: 1 }, world);
    expect(step1.kind).toBe("accepted");
    if (step1.kind !== "accepted") {
      return;
    }
    const s1 = step1.transition.state;

    await Promise.all([
      controller.saveAutosave(s0),
      controller.saveAutosave(s1)
    ]);

    expect(writtenMonths).toEqual([s0.currentMonth, s1.currentMonth]);
    const loaded = await controller.loadAutosave();
    expect(loaded?.kind).toBe("ok");
    if (loaded?.kind === "ok") {
      expect(loaded.state.currentMonth).toBe(s1.currentMonth);
    }
  });
});
