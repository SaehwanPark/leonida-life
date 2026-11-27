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
  "education.none",
  "education.preschool",
  "education.elementary",
  "education.middle",
  "education.high",
  "education.graduated",
  "education.left-early",
  "employment.unemployed",
  "employment.retired",
  "relationship.parent",
  "relationship.guardian",
  "relationship.sibling",
  "relationship.friend",
  "relationship.mentor",
  "carePlacement.family",
  "carePlacement.out-of-home-care",
  "birth.family.log",
  "birth.care.log",
  "care.type.foster",
  "care.type.kinship",
  "care.type.residential",
  "orphan.status.not-orphan",
  "orphan.status.single-parent-deceased",
  "orphan.status.both-parents-deceased",
  "adulthood.reached.log",
  "arrears.incurred.log",
  "arrears.paid.log",
  "arrears.scope.household",
  "arrears.scope.personal",
  "household.shock.guardian-job-loss",
  "household.shock.guardian-rehired",
  "household.shock.rent-increase",
  "carePlacement.changed.log",
  "mentor.met.log",
  "employment.hired.log",
  "employment.retired.log",
  "employment.searchFailed.log",
  "employer.pg.local-labor",
  "occupation.local-laborer",
  "death.log",
  "policy.changed.log",
  "policy.balanced",
  "policy.frugal",
  "activity.balanced",
  "activity.study",
  "activity.workshop",
  "activity.social",
  "activity.household-help",
  "skill.mechanics",
  "skill.literacy",
  "skill.retail",
  "skill.caregiving",
  "encounter.choiceLocked.cash",
  "encounter.choiceLocked.skill",
  "ui.tab.log",
  "ui.tab.character",
  "ui.tab.household",
  "ui.tab.finance",
  "ui.newLife",
  "ui.seedLabel",
  "ui.randomSeed",
  "ui.startGame",
  "ui.advance1Month",
  "ui.advance12Months",
  "ui.advanceToChoice",
  "ui.seekEmployment",
  "ui.payArrears",
  "ui.ageFormat",
  "ui.personalCash",
  "ui.householdCash",
  "ui.personalArrears",
  "ui.householdArrears",
  "ui.educationLabel",
  "ui.employmentLabel",
  "ui.housingLabel",
  "ui.carePlacementLabel",
  "ui.policyLabel",
  "ui.activityFocusLabel",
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
  "error.commandRejected.forbiddenForAge",
  "error.commandRejected.insufficientCash",
  "error.commandRejected.noArrears",
  "error.commandRejected.alreadyEmployed"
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
    if (!(stratum.housingTypeKey in catalog)) {
      throw new Error(`Missing Korean key for housing type: ${stratum.housingTypeKey}`);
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
        if (outcome.grantEmployment !== undefined) {
          if (!(outcome.grantEmployment.employerNameKey in catalog)) {
            throw new Error(
              `Missing Korean key for employer: ${outcome.grantEmployment.employerNameKey}`
            );
          }
          const occKey = `occupation.${outcome.grantEmployment.occupationId}`;
          if (!(occKey in catalog)) {
            throw new Error(`Missing Korean key for occupation: ${occKey}`);
          }
        }
        if (outcome.carePlacementChange !== undefined) {
          if (!(outcome.carePlacementChange.housingTypeKey in catalog)) {
            throw new Error(
              `Missing Korean key for care placement housing: ${outcome.carePlacementChange.housingTypeKey}`
            );
          }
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
