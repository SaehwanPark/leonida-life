import { deriveAgeYears } from "../domain/types.js";
import type { GameState } from "../simulation/engine.js";
import { createSaveEnvelope, type SaveSlotRecord } from "./saveEnvelope.js";

export interface SaveStore {
  listSlots(): Promise<readonly SaveSlotRecord[]>;
  saveSlot(slotName: string, state: GameState, savedAtIso: string): Promise<SaveSlotRecord>;
  loadSlot(slotName: string): Promise<SaveSlotRecord | undefined>;
  deleteSlot(slotName: string): Promise<void>;
}

function buildRecord(
  slotName: string,
  state: GameState,
  savedAtIso: string
): SaveSlotRecord {
  const player = state.characters[state.playerId];
  const playerName = player?.name ?? "알 수 없음";
  const ageYears =
    player !== undefined ? deriveAgeYears(player.birthMonth, state.currentMonth) : 0;
  return {
    slotName,
    savedAtIso,
    seed: state.seed,
    playerName,
    ageYears,
    ended: state.phase.kind === "ended",
    envelope: createSaveEnvelope(state, slotName, savedAtIso)
  };
}

function sortSavedSlots(slots: readonly unknown[]): SaveSlotRecord[] {
  return slots.filter(isSaveSlotRecord).sort((a, b) => {
    return savedAtForSort(b).localeCompare(savedAtForSort(a));
  });
}

function isSaveSlotRecord(value: unknown): value is SaveSlotRecord {
  return isObjectRecord(value) && typeof value["slotName"] === "string";
}

function savedAtForSort(value: unknown): string {
  if (!isObjectRecord(value)) {
    return "";
  }
  const savedAt = value["savedAtIso"];
  return typeof savedAt === "string" ? savedAt : "";
}

function isObjectRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

export class MemorySaveStore implements SaveStore {
  private readonly slots = new Map<string, SaveSlotRecord>();

  listSlots(): Promise<readonly SaveSlotRecord[]> {
    return Promise.resolve(sortSavedSlots([...this.slots.values()]));
  }

  saveSlot(
    slotName: string,
    state: GameState,
    savedAtIso: string
  ): Promise<SaveSlotRecord> {
    const record = buildRecord(slotName, state, savedAtIso);
    this.slots.set(slotName, record);
    return Promise.resolve(record);
  }

  loadSlot(slotName: string): Promise<SaveSlotRecord | undefined> {
    return Promise.resolve(this.slots.get(slotName));
  }

  deleteSlot(slotName: string): Promise<void> {
    this.slots.delete(slotName);
    return Promise.resolve();
  }
}

const DB_NAME = "leonida-life-saves";
const STORE_NAME = "slots";
const DB_VERSION = 1;

function openSaveDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "slotName" });
      }
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB open failed"));
    };
  });
}

export class IndexedDbSaveStore implements SaveStore {
  async listSlots(): Promise<readonly SaveSlotRecord[]> {
    const db = await openSaveDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = Array.isArray(req.result) ? sortSavedSlots(req.result) : [];
        db.close();
        resolve(items);
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error("Failed to list slots"));
      };
    });
  }

  async saveSlot(
    slotName: string,
    state: GameState,
    savedAtIso: string
  ): Promise<SaveSlotRecord> {
    const record = buildRecord(slotName, state, savedAtIso);
    const db = await openSaveDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(record);
      req.onsuccess = () => {
        db.close();
        resolve(record);
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error("Failed to save slot"));
      };
    });
  }

  async loadSlot(slotName: string): Promise<SaveSlotRecord | undefined> {
    const db = await openSaveDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(slotName);
      req.onsuccess = () => {
        db.close();
        resolve(req.result as SaveSlotRecord | undefined);
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error("Failed to load slot"));
      };
    });
  }

  async deleteSlot(slotName: string): Promise<void> {
    const db = await openSaveDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(slotName);
      req.onsuccess = () => {
        db.close();
        resolve();
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error("Failed to delete slot"));
      };
    });
  }
}

export function createBrowserSaveStore(): SaveStore {
  if (typeof window !== "undefined" && "indexedDB" in window) {
    return new IndexedDbSaveStore();
  }
  return new MemorySaveStore();
}
