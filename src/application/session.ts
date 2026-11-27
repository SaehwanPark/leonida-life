import type { LoadedWorld } from "../content/worldLoader.js";
import {
  exportSaveJson,
  importSaveJson,
  restoreGameStateFromEnvelope,
  type ImportSaveResult,
  type SaveSlotRecord
} from "../persistence/saveEnvelope.js";
import type { SaveStore } from "../persistence/storage.js";
import { initialize, step, type Command, type GameState, type StepResult } from "../simulation/engine.js";

export const AUTOSAVE_SLOT_NAME = "__autosave__" as const;

export type SessionController = Readonly<{
  world: LoadedWorld;
  startNewLife(seed: string): GameState;
  dispatch(state: GameState, command: Command): StepResult;
  listSaves(): Promise<readonly SaveSlotRecord[]>;
  saveToSlot(slotName: string, state: GameState): Promise<SaveSlotRecord>;
  saveAutosave(state: GameState): Promise<SaveSlotRecord>;
  loadAutosave(): Promise<ImportSaveResult | undefined>;
  loadFromSlot(slotName: string): Promise<ImportSaveResult | undefined>;
  deleteSlot(slotName: string): Promise<void>;
  exportJson(state: GameState, slotName: string): string;
  importJson(rawJson: string): ImportSaveResult;
}>;

export function createSessionController(
  world: LoadedWorld,
  saveStore: SaveStore,
  nowIso: () => string = () => new Date().toISOString()
): SessionController {
  // Serialize async writes so out-of-order storage completions cannot overwrite newer state
  let writeChain: Promise<unknown> = Promise.resolve();

  const enqueueWrite = <T>(op: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(op, op);
    writeChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  return {
    world,
    startNewLife(seed: string): GameState {
      return initialize(seed, world);
    },
    dispatch(state: GameState, command: Command): StepResult {
      return step(state, command, world);
    },
    listSaves(): Promise<readonly SaveSlotRecord[]> {
      return saveStore.listSlots();
    },
    saveToSlot(slotName: string, state: GameState): Promise<SaveSlotRecord> {
      const savedAt = nowIso();
      return enqueueWrite(() => saveStore.saveSlot(slotName, state, savedAt));
    },
    saveAutosave(state: GameState): Promise<SaveSlotRecord> {
      const savedAt = nowIso();
      return enqueueWrite(() => saveStore.saveSlot(AUTOSAVE_SLOT_NAME, state, savedAt));
    },
    async loadAutosave(): Promise<ImportSaveResult | undefined> {
      const record = await saveStore.loadSlot(AUTOSAVE_SLOT_NAME);
      if (record === undefined) {
        return undefined;
      }
      return restoreGameStateFromEnvelope(record.envelope, world);
    },
    async loadFromSlot(slotName: string): Promise<ImportSaveResult | undefined> {
      const record = await saveStore.loadSlot(slotName);
      if (record === undefined) {
        return undefined;
      }
      return restoreGameStateFromEnvelope(record.envelope, world);
    },
    deleteSlot(slotName: string): Promise<void> {
      return enqueueWrite(() => saveStore.deleteSlot(slotName));
    },
    exportJson(state: GameState, slotName: string): string {
      return exportSaveJson(state, slotName, nowIso());
    },
    importJson(rawJson: string): ImportSaveResult {
      return importSaveJson(rawJson, world);
    }
  };
}
