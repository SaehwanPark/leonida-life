import { describe, expect, it } from "vitest";
import { createSessionController } from "../../src/application/session.js";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import {
  createSaveEnvelope,
  importSaveJson,
  restoreGameStateFromEnvelope,
  type SaveSlotRecord
} from "../../src/persistence/saveEnvelope.js";
import { MemorySaveStore, type SaveStore } from "../../src/persistence/storage.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";

const world = loadDefaultWorld();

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
    engineVersion: `0.${String(schemaVersion - 1)}.0`,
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
    engineVersion: `0.${String(schemaVersion - 1)}.0`,
    worldPackVersion: world.pack.version,
    rngAlgorithm: v5Env.rngAlgorithm,
    seed: v5Env.seed,
    slotName: `legacy-v${String(schemaVersion)}`,
    savedAtIso: v5Env.savedAtIso,
    state: legacyState
  };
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

  it("migrates legacy v1-v4 save fixtures and flags cross-engine-version provenance", () => {
    const state = initialize("legacy-fixture-seed", world);
    for (const version of [1, 2, 3, 4] as const) {
      const legacyEnv = buildLegacySnapshot(version, state);
      const restored = importSaveJson(JSON.stringify(legacyEnv), world);
      expect(restored.kind).toBe("ok");
      if (restored.kind === "ok") {
        expect(restored.migratedFromSchemaVersion).toBe(version);
        expect(restored.crossEngineVersion).toBe(true);
        expect(validateGameState(restored.state, world)).toEqual([]);
      }
    }

    // Current v5 save has no migration and matches engineVersion
    const currentEnv = createSaveEnvelope(state, "v5-current", "2026-11-27T00:00:00.000Z");
    const restoredV5 = restoreGameStateFromEnvelope(currentEnv, world);
    expect(restoredV5.kind).toBe("ok");
    if (restoredV5.kind === "ok") {
      expect(restoredV5.migratedFromSchemaVersion).toBeUndefined();
      expect(restoredV5.crossEngineVersion).toBe(false);
    }
  });

  it("rejects semantically corrupted v5 saves without touching existing save slots", async () => {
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
