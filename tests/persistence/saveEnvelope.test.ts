import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import { createSaveEnvelope, importSaveJson } from "../../src/persistence/saveEnvelope.js";
import { MemorySaveStore } from "../../src/persistence/storage.js";
import { initialize } from "../../src/simulation/engine.js";

const world = loadDefaultWorld();

describe("Save envelope & storage validation (SAVE-01)", () => {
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
});
