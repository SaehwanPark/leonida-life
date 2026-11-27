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

export type SessionController = Readonly<{
  world: LoadedWorld;
  startNewLife(seed: string): GameState;
  dispatch(state: GameState, command: Command): StepResult;
  listSaves(): Promise<readonly SaveSlotRecord[]>;
  saveToSlot(slotName: string, state: GameState): Promise<SaveSlotRecord>;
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
      return saveStore.saveSlot(slotName, state, nowIso());
    },
    async loadFromSlot(slotName: string): Promise<ImportSaveResult | undefined> {
      const record = await saveStore.loadSlot(slotName);
      if (record === undefined) {
        return undefined;
      }
      return restoreGameStateFromEnvelope(record.envelope, world);
    },
    deleteSlot(slotName: string): Promise<void> {
      return saveStore.deleteSlot(slotName);
    },
    exportJson(state: GameState, slotName: string): string {
      return exportSaveJson(state, slotName, nowIso());
    },
    importJson(rawJson: string): ImportSaveResult {
      return importSaveJson(rawJson, world);
    }
  };
}
