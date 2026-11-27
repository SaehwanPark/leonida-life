import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import { createSaveEnvelope, importSaveJson } from "../../src/persistence/saveEnvelope.js";
import { MemorySaveStore } from "../../src/persistence/storage.js";
import { initialize } from "../../src/simulation/engine.js";

const world = loadDefaultWorld();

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

  it("migrates legacy v1 save envelope cleanly into current schema", () => {
    const state = initialize("v1-migration-seed", world);
    const v5Env = createSaveEnvelope(state, "legacy-v1", "2026-11-27T00:00:00.000Z");
    const v1LikeState: Record<string, unknown> = {
      engineVersion: "0.0.1",
      worldPackVersion: world.pack.version,
      seed: v5Env.seed,
      currentMonth: v5Env.state.currentMonth,
      phase: { kind: "advancing" },
      policy: { savingsFocus: "balanced" },
      playerId: v5Env.state.playerId,
      characters: Object.fromEntries(
        Object.entries(v5Env.state.characters).map(([id, char]) => [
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
        ])
      ),
      households: Object.fromEntries(
        Object.entries(v5Env.state.households).map(([id, hh]) => [
          id,
          {
            id: hh.id,
            regionId: hh.regionId,
            memberIds: hh.memberIds,
            guardianIds: hh.guardianIds,
            cashCents: hh.cashCents,
            monthlyIncomeCents: hh.monthlyIncomeCents,
            monthlyEssentialCostCents: hh.monthlyEssentialCostCents
          }
        ])
      ),
      triggeredEncounterIds: [],
      nextEncounterSeq: 1,
      notableChoices: [],
      lifeLog: [],
      rng: v5Env.state.rng
    };

    const legacyEnvelope = {
      schemaVersion: 1,
      engineVersion: "0.0.1",
      worldPackVersion: world.pack.version,
      rngAlgorithm: v5Env.rngAlgorithm,
      seed: v5Env.seed,
      slotName: "legacy-v1",
      savedAtIso: v5Env.savedAtIso,
      state: v1LikeState
    };

    const restored = importSaveJson(JSON.stringify(legacyEnvelope), world);
    expect(restored.kind).toBe("ok");
    if (restored.kind === "ok") {
      const player = restored.state.characters[restored.state.playerId];
      expect(player?.housingTier).toBe("shared-room");
      expect(player?.debts).toEqual([]);
      expect(restored.state.policy.careerFocus).toBe("steady");
    }
  });
});
