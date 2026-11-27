import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import {
  KoreanCatalogSchema,
  WorldPackSchema,
  type BirthStratum,
  type EncounterDefinition,
  type KoreanCatalog,
  type RegionDefinition,
  type WorldPackData
} from "./worldSchema.js";

export type LoadedWorld = Readonly<{
  pack: WorldPackData;
  catalog: KoreanCatalog;
  regionsById: ReadonlyMap<string, RegionDefinition>;
  encountersById: ReadonlyMap<string, EncounterDefinition>;
}>;

export const REQUIRED_UI_KEYS = [
  "app.title",
  "app.subtitle",
  "birth.family.log",
  "birth.care.log",
  "care.type.foster",
  "care.type.kinship",
  "care.type.residential",
  "orphan.status.not-orphan",
  "orphan.status.single-parent-deceased",
  "orphan.status.both-parents-deceased",
  "death.log",
  "policy.changed.log",
  "policy.balanced",
  "policy.frugal",
  "ui.newLife",
  "ui.seedLabel",
  "ui.randomSeed",
  "ui.startGame",
  "ui.advance1Month",
  "ui.advance12Months",
  "ui.advanceToChoice",
  "ui.ageFormat",
  "ui.personalCash",
  "ui.householdCash",
  "ui.policyLabel",
  "ui.lifeLogTitle",
  "ui.currentActionTitle",
  "ui.awaitingChoiceHint",
  "ui.lifeSummaryTitle",
  "ui.replayButton",
  "ui.saveSectionTitle",
  "ui.slotNameLabel",
  "ui.saveButton",
  "ui.loadButton",
  "ui.deleteButton",
  "ui.exportButton",
  "ui.importButton",
  "ui.noSavedSlots",
  "ui.keyboardHint",
  "error.invalidSeed",
  "error.invalidSaveFile",
  "error.unsupportedSaveVersion",
  "error.worldPackMismatch",
  "error.commandRejected.ended",
  "error.commandRejected.awaitingChoice",
  "error.commandRejected.noActiveEncounter",
  "error.commandRejected.invalidChoice",
  "error.commandRejected.invalidAdvanceMonths",
  "error.commandRejected.forbiddenForAge"
] as const;

export function validateWorldAndCatalog(
  rawPack: unknown,
  rawCatalog: unknown
): LoadedWorld {
  const pack = WorldPackSchema.parse(rawPack);
  const catalog = KoreanCatalogSchema.parse(rawCatalog);

  const regionsById = new Map<string, RegionDefinition>();
  for (const region of pack.regions) {
    if (regionsById.has(region.id)) {
      throw new Error(`Duplicate region ID: ${region.id}`);
    }
    if (!(region.nameKey in catalog)) {
      throw new Error(`Missing Korean key for region name: ${region.nameKey}`);
    }
    for (const band of region.annualMortalityByAgeBand) {
      if (!(band.causeKey in catalog)) {
        throw new Error(`Missing Korean key for death cause: ${band.causeKey}`);
      }
    }
    regionsById.set(region.id, region);
  }

  let totalBirthWeight = 0;
  for (const stratum of pack.birthStrata) {
    if (!regionsById.has(stratum.regionId)) {
      throw new Error(`Birth stratum ${stratum.id} references unknown region ${stratum.regionId}`);
    }
    totalBirthWeight += stratum.weight;
  }
  if (totalBirthWeight <= 0) {
    throw new Error("Total birth strata weight must be positive");
  }

  const encountersById = new Map<string, EncounterDefinition>();
  for (const encounter of pack.encounters) {
    if (encountersById.has(encounter.id)) {
      throw new Error(`Duplicate encounter ID: ${encounter.id}`);
    }
    if (!(encounter.narrativeKey in catalog)) {
      throw new Error(`Missing Korean key for encounter narrative: ${encounter.narrativeKey}`);
    }
    for (const choice of encounter.choices) {
      if (!(choice.labelKey in catalog)) {
        throw new Error(`Missing Korean key for choice label: ${choice.labelKey}`);
      }
      for (const outcome of choice.outcomes) {
        if (!(outcome.outcomeKey in catalog)) {
          throw new Error(`Missing Korean key for outcome: ${outcome.outcomeKey}`);
        }
      }
    }
    encountersById.set(encounter.id, encounter);
  }

  for (const key of REQUIRED_UI_KEYS) {
    if (!(key in catalog)) {
      throw new Error(`Missing required Korean UI key: ${key}`);
    }
  }

  return {
    pack,
    catalog,
    regionsById,
    encountersById
  };
}

export function loadDefaultWorld(): LoadedWorld {
  return validateWorldAndCatalog(worldPackJson, koCatalogJson);
}

export function getBirthStratumById(
  pack: WorldPackData,
  stratumId: string
): BirthStratum | undefined {
  return pack.birthStrata.find((s) => s.id === stratumId);
}
