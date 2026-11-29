import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import empiricalCalibrationJson from "../../world/leonida/empirical-calibration.json" with { type: "json" };
import {
  CalibrationArtifactSchema,
  type CalibrationArtifact
} from "./calibrationSchema.js";
import {
  KoreanCatalogSchema,
  WorldPackSchema,
  computeFpgThresholdCents,
  type BirthStratum,
  type EncounterDefinition,
  type KoreanCatalog,
  type OccupationDefinition,
  type OrganizationDefinition,
  type RegionDefinition,
  type RegionRouteDefinition,
  type TrainingProgramDefinition,
  type WorldPackData
} from "./worldSchema.js";

export type LoadedWorld = Readonly<{
  pack: WorldPackData;
  catalog: KoreanCatalog;
  calibration: CalibrationArtifact;
  regionsById: ReadonlyMap<string, RegionDefinition>;
  routesFromRegion: ReadonlyMap<string, readonly RegionRouteDefinition[]>;
  organizationsById: ReadonlyMap<string, OrganizationDefinition>;
  occupationsById: ReadonlyMap<string, OccupationDefinition>;
  trainingProgramsById: ReadonlyMap<string, TrainingProgramDefinition>;
  encountersById: ReadonlyMap<string, EncounterDefinition>;
}>;

export const REQUIRED_UI_KEYS = [
  "app.title",
  "app.subtitle",
  "housingTier.shared-room",
  "housingTier.studio-rental",
  "housingTier.one-bedroom",
  "housingTier.owned-home",
  "lender.pg.credit-union",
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
  "relationship.acquaintance",
  "relationship.partner",
  "relationship.spouse",
  "relationship.child",
  "relationship.coworker",
  "relationship.updated.log",
  "carePlacement.family",
  "carePlacement.out-of-home-care",
  "carePlacement.independent-adult",
  "carePlacement.independent-adult-from-care",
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
  "household.shock.guardian-died",
  "shock.hurricane",
  "shock.recession",
  "shock.tourism-boom",
  "region.moved.log",
  "organization.closed.log",
  "organization.closed.affectedPlayer",
  "organization.reopened.log",
  "education.changed.log",
  "education.reason.household-hardship",
  "education.reason.health-strain",
  "education.reason.ged-completed",
  "carePlacement.changed.log",
  "mentor.met.log",
  "employment.hired.log",
  "employment.retired.log",
  "employment.searchFailed.log",
  "training.started.log",
  "training.completed.log",
  "training.interrupted.log",
  "training.interrupted.reason.incarcerated",
  "training.interrupted.reason.unpaidTuition",
  "debt.taken.log",
  "debt.defaulted.log",
  "housing.changed.log",
  "housing.changed.eviction.log",
  "benefits.updated.log",
  "benefits.summary.none",
  "benefits.food",
  "benefits.health",
  "benefits.independentLiving",
  "business.started.log",
  "business.closed.log",
  "legal.outcome.log",
  "legal.recordAdded",
  "death.log",
  "npc.died.log",
  "health.changed.log",
  "health.condition.healthy",
  "health.condition.acute-illness",
  "health.condition.chronic-strain",
  "ui.healthLabel",
  "policy.changed.log",
  "policy.balanced",
  "policy.frugal",
  "policy.invest-savings",
  "career.steady",
  "career.auto-job-search",
  "career.prioritize-training",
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
  "encounter.choiceLocked.unavailable",
  "ui.tab.log",
  "ui.tab.character",
  "ui.tab.household",
  "ui.tab.finance",
  "ui.tab.world",
  "ui.newLife",
  "ui.birthPreviewTitle",
  "ui.birthPreviewIntro",
  "ui.birthPreviewReady",
  "ui.birthPreviewRerolled",
  "ui.birthPreviewUnavailable",
  "ui.birthPreviewKnownTitle",
  "ui.birthPreviewFactsNote",
  "ui.birthPreviewName",
  "ui.birthPreviewBirthDate",
  "ui.birthPreviewRegion",
  "ui.birthPreviewPath",
  "ui.birthPreviewFamily",
  "ui.birthPreviewCare",
  "ui.birthPreviewGeneralPopulation",
  "ui.birthPreviewHouseholdSize",
  "ui.birthPreviewHouseholdSizeValue",
  "ui.birthPreviewAnnualIncome",
  "ui.birthPreviewFpg",
  "ui.birthPreviewFpgValue",
  "ui.birthPreviewFpgNote",
  "ui.birthPreviewCareType",
  "ui.birthPreviewOrphanStatus",
  "ui.birthPreviewHousing",
  "ui.birthPreviewHouseholdCash",
  "ui.birthPreviewMonthlyIncome",
  "ui.birthPreviewMonthlyCosts",
  "ui.birthPreviewEffectsTitle",
  "ui.birthPreviewBudgetSurplus",
  "ui.birthPreviewBudgetShortfall",
  "ui.birthPreviewBudgetEven",
  "ui.birthPreviewAgencyEffect",
  "ui.birthPreviewScoreNote",
  "ui.birthPreviewAcceptTitle",
  "ui.birthPreviewReplaceAutosave",
  "ui.birthPreviewEndedRecordRetention",
  "ui.birthPreviewEndedAutosaveRetention",
  "ui.birthPreviewReviewEnding",
  "ui.birthPreviewReviewAutosave",
  "ui.birthPreviewFirstLife",
  "ui.birthPreviewStart",
  "ui.birthPreviewReroll",
  "ui.birthPreviewBack",
  "ui.seedLabel",
  "ui.randomSeed",
  "ui.startGame",
  "ui.advance1Month",
  "ui.advance12Months",
  "ui.advanceToChoice",
  "ui.advanceMonths",
  "ui.progressRecommendation",
  "ui.progressOptions",
  "ui.progressResult",
  "ui.progressStoppedForChoice",
  "ui.progressStoppedForDeath",
  "ui.progressDurationComplete",
  "ui.progressReachedLimit",
  "ui.policyOptions",
  "ui.additionalAdultActions",
  "ui.actionAvailabilityDetails",
  "ui.financialHousingActions",
  "ui.relationshipExperienceActions",
  "ui.seekEmployment",
  "ui.occupationChoiceLabel",
  "ui.occupationChoiceAuto",
  "ui.payArrears",
  "ui.takeLoan",
  "ui.applyBenefits",
  "ui.upgradeHousing",
  "ui.downgradeHousing",
  "ui.depositSavings",
  "ui.withdrawSavings",
  "ui.moveRegion",
  "ui.unknownFact",
  "ui.ageFormat",
  "ui.personalCash",
  "ui.savingsAssets",
  "ui.netWorthLabel",
  "ui.householdCash",
  "ui.personalArrears",
  "ui.householdArrears",
  "ui.debtRemaining",
  "ui.educationLabel",
  "ui.employmentLabel",
  "ui.healthLabel",
  "ui.timeBudgetLabel",
  "ui.housingLabel",
  "ui.carePlacementLabel",
  "ui.policyLabel",
  "ui.activityFocusLabel",
  "ui.careerFocusLabel",
  "ui.lifeFocusLabel",
  "ui.negotiateArrears",
  "ui.nurtureRelationship",
  "ui.communityEngagement",
  "ui.enjoySurplusExperience",
  "lifeFocus.balanced",
  "lifeFocus.family-care",
  "lifeFocus.career-craft",
  "lifeFocus.community-roots",
  "lifeFocus.personal-freedom",
  "policy.changed.withGoal.log",
  "lifeAction.negotiateArrears.installment",
  "lifeAction.negotiateArrears.hardship",
  "lifeAction.nurtureRelationship.supportive",
  "lifeAction.nurtureRelationship.outing",
  "lifeAction.nurtureRelationship.time",
  "lifeAction.nurtureRelationship.remoteDeceased",
  "lifeAction.communityEngagement",
  "lifeAction.enjoySurplusExperience",
  "lifeAction.enjoySurplusExperience.withCompanion",
  "ui.lifeLogTitle",
  "ui.logFilterAll",
  "ui.logFilterCompact",
  "ui.logFilterMilestones",
  "ui.logStreakSummary",
  "ui.followupContext",
  "ui.targetRelationshipLabel",
  "ui.targetRelationshipAuto",
  "ui.nurtureModeLabel",
  "ui.nurtureMode.contact",
  "ui.nurtureMode.gift-support",
  "ui.nurtureMode.shared-outing",
  "ui.lifeSummaryGoalLabel",
  "ui.lifeSummaryRelationshipsLabel",
  "ui.lifeSummaryExperiencesLabel",
  "ui.lifeSummaryBornLabel",
  "ui.lifeSummaryRegionLabel",
  "ui.lifeSummaryBeforeAdulthood",
  "ui.lifeSummaryHouseholdCash",
  "ui.lifeSummaryPersonalDebtRemaining",
  "ui.lifeSummaryCombinedArrears",
  "ui.lifeSummaryKnownPeopleTitle",
  "ui.lifeSummaryNoKnownPeople",
  "ui.lifeSummaryKnownDeceased",
  "ui.lifeSummaryBondStatus",
  "ui.lifeSummaryViewRecord",
  "ui.lifeSummaryRecordNote",
  "ui.lifeSummaryNoMilestones",
  "ui.lifeSummaryReturnToCandidate",
  "ui.lifeSummaryBackToTitle",
  "ui.encounterParticipants",
  "ui.unknownRemoteFact",
  "ui.currentActionTitle",
  "ui.awaitingChoiceHint",
  "ui.lifeSummaryTitle",
  "ui.replayButton",
  "ui.saveSectionTitle",
  "ui.autosaveTitle",
  "ui.resumeAutosave",
  "ui.endedLifeSessionAvailable",
  "ui.reviewLifeSummary",
  "ui.reviewSavedEnding",
  "ui.slotNameLabel",
  "ui.saveButton",
  "ui.loadButton",
  "ui.deleteButton",
  "ui.exportButton",
  "ui.importButton",
  "ui.noSavedSlots",
  "ui.keyboardHint",
  "ui.helpToggle",
  "ui.helpTitle",
  "ui.helpBody1",
  "ui.helpBody2",
  "ui.helpBody3",
  "error.invalidSeed",
  "error.invalidSaveFile",
  "error.unsupportedSaveVersion",
  "error.engineVersionMismatch",
  "error.worldPackMismatch",
  "error.saveFailed",
  "error.loadFailed",
  "error.saveNotEnded",
  "error.emptySlotName",
  "error.commandRejected.ended",
  "error.commandRejected.awaitingChoice",
  "error.commandRejected.noActiveEncounter",
  "error.commandRejected.invalidChoice",
  "error.commandRejected.invalidAdvanceMonths",
  "error.commandRejected.forbiddenForAge",
  "error.commandRejected.insufficientCash",
  "error.commandRejected.insufficientSavings",
  "error.commandRejected.noArrears",
  "error.commandRejected.alreadyEmployed",
  "error.commandRejected.loanLimitReached",
  "error.commandRejected.maxHousingReached",
  "error.commandRejected.minHousingReached",
  "error.commandRejected.invalidRoute",
  "error.commandRejected.incarcerated",
  "error.commandRejected.retired",
  "error.commandRejected.jobSearchLimitReached",
  "error.commandRejected.ineligibleOccupation",
  "error.commandRejected.insufficientTime",
  "error.commandRejected.noLivingRelationship",
  "error.commandRejected.actionCooldown",
  "error.commandRejected.insufficientSurplus",
  "error.commandRejected.invalidTarget"
] as const;

export function validateWorldAndCatalog(
  rawPack: unknown,
  rawCatalog: unknown,
  rawCalibration: unknown = empiricalCalibrationJson
): LoadedWorld {
  const pack = WorldPackSchema.parse(rawPack);
  const catalog = KoreanCatalogSchema.parse(rawCatalog);
  const calibration = CalibrationArtifactSchema.parse(rawCalibration);

  if (
    pack.fpgGuidelines.year !== calibration.fpgGuidelines.year ||
    pack.fpgGuidelines.baseCents !== calibration.fpgGuidelines.baseCents ||
    pack.fpgGuidelines.perAdditionalPersonCents !== calibration.fpgGuidelines.perAdditionalPersonCents
  ) {
    throw new Error("World pack FPG guidelines diverge from empirical calibration baseline");
  }

  const regionsById = new Map<string, RegionDefinition>();
  for (const region of pack.regions) {
    if (regionsById.has(region.id)) {
      throw new Error(`Duplicate region ID: ${region.id}`);
    }
    if (!(region.nameKey in catalog) || !(region.descriptionKey in catalog)) {
      throw new Error(`Missing Korean key for region: ${region.id}`);
    }
    for (const band of region.annualMortalityByAgeBand) {
      if (!(band.causeKey in catalog)) {
        throw new Error(`Missing Korean key for death cause: ${band.causeKey}`);
      }
    }
    regionsById.set(region.id, region);
  }

  const routesFromRegion = new Map<string, RegionRouteDefinition[]>();
  for (const route of pack.routes) {
    if (!regionsById.has(route.fromRegionId) || !regionsById.has(route.toRegionId)) {
      throw new Error(`Route ${route.id} references unknown region`);
    }
    const existing = routesFromRegion.get(route.fromRegionId) ?? [];
    existing.push(route);
    routesFromRegion.set(route.fromRegionId, existing);
  }

  const organizationsById = new Map<string, OrganizationDefinition>();
  for (const org of pack.organizations) {
    if (organizationsById.has(org.id)) {
      throw new Error(`Duplicate organization ID: ${org.id}`);
    }
    if (!regionsById.has(org.regionId)) {
      throw new Error(`Organization ${org.id} references unknown region ${org.regionId}`);
    }
    if (!(org.nameKey in catalog)) {
      throw new Error(`Missing Korean key for organization: ${org.nameKey}`);
    }
    organizationsById.set(org.id, org);
  }

  for (const npc of pack.authoredNpcs) {
    if (!regionsById.has(npc.regionId)) {
      throw new Error(`Authored NPC ${npc.id} references unknown region ${npc.regionId}`);
    }
    if (!(npc.preCampaignFactKey in catalog)) {
      throw new Error(`Missing Korean key for authored NPC fact: ${npc.preCampaignFactKey}`);
    }
  }

  for (const shock of pack.sharedShocks) {
    for (const rid of shock.regionIds) {
      if (!regionsById.has(rid)) {
        throw new Error(`Shared shock ${shock.id} references unknown region ${rid}`);
      }
    }
    const shockKey = `shock.${shock.kind}`;
    if (!(shockKey in catalog)) {
      throw new Error(`Missing Korean key for shock: ${shockKey}`);
    }
  }

  let totalBirthWeight = 0;
  for (const stratum of pack.birthStrata) {
    if (!regionsById.has(stratum.regionId)) {
      throw new Error(`Birth stratum ${stratum.id} references unknown region ${stratum.regionId}`);
    }
    if (!(stratum.housingTypeKey in catalog)) {
      throw new Error(`Missing Korean key for housing type: ${stratum.housingTypeKey}`);
    }
    if (stratum.originKind === "family") {
      const minActualSize = 1 + stratum.guardianCount + stratum.siblingCountMin;
      const minFpg = computeFpgThresholdCents(pack.fpgGuidelines, minActualSize);
      const annualCashIncome = stratum.guardianMonthlyIncomeCents * 12;
      if (annualCashIncome >= minFpg) {
        throw new Error(
          `Family birth stratum ${stratum.id} annual income ${String(annualCashIncome)} >= FPG ${String(minFpg)} for family size ${String(minActualSize)}`
        );
      }
    }
    totalBirthWeight += stratum.weight;
  }
  if (totalBirthWeight <= 0) {
    throw new Error("Total birth strata weight must be positive");
  }

  const occupationsById = new Map<string, OccupationDefinition>();
  for (const occ of pack.occupations) {
    if (occupationsById.has(occ.id)) {
      throw new Error(`Duplicate occupation ID: ${occ.id}`);
    }
    if (!(occ.titleKey in catalog) || !(occ.employerNameKey in catalog)) {
      throw new Error(`Missing Korean key for occupation: ${occ.id}`);
    }
    if (occ.employerOrgId !== undefined && !organizationsById.has(occ.employerOrgId)) {
      throw new Error(`Occupation ${occ.id} references unknown org ${occ.employerOrgId}`);
    }
    occupationsById.set(occ.id, occ);
  }

  const trainingProgramsById = new Map<string, TrainingProgramDefinition>();
  for (const prog of pack.trainingPrograms) {
    if (trainingProgramsById.has(prog.id)) {
      throw new Error(`Duplicate training program ID: ${prog.id}`);
    }
    if (!(prog.titleKey in catalog)) {
      throw new Error(`Missing Korean key for training title: ${prog.titleKey}`);
    }
    const credKey = `credential.${prog.grantedCredential}`;
    if (!(credKey in catalog)) {
      throw new Error(`Missing Korean key for credential: ${credKey}`);
    }
    trainingProgramsById.set(prog.id, prog);
  }

  const encountersById = new Map<string, EncounterDefinition>();
  for (const encounter of pack.encounters) {
    if (encountersById.has(encounter.id)) {
      throw new Error(`Duplicate encounter ID: ${encounter.id}`);
    }
    if (!(encounter.narrativeKey in catalog)) {
      throw new Error(`Missing Korean key for encounter narrative: ${encounter.narrativeKey}`);
    }
    if (encounter.regionIds !== undefined) {
      for (const rid of encounter.regionIds) {
        if (!regionsById.has(rid)) {
          throw new Error(`Encounter ${encounter.id} references unknown region ${rid}`);
        }
      }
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
        if (
          outcome.startTrainingProgramId !== undefined &&
          !trainingProgramsById.has(outcome.startTrainingProgramId)
        ) {
          throw new Error(
            `Unknown training program ID: ${outcome.startTrainingProgramId}`
          );
        }
        if (outcome.startBusiness !== undefined && !(outcome.startBusiness.nameKey in catalog)) {
          throw new Error(`Missing Korean key for business: ${outcome.startBusiness.nameKey}`);
        }
      }
    }
    encountersById.set(encounter.id, encounter);
  }

  for (const encounter of pack.encounters) {
    for (const choice of encounter.choices) {
      for (const outcome of choice.outcomes) {
        if (
          outcome.scheduleFollowup !== undefined &&
          !encountersById.has(outcome.scheduleFollowup.encounterId)
        ) {
          throw new Error(
            `Encounter ${encounter.id} schedules unknown follow-up encounter ${outcome.scheduleFollowup.encounterId}`
          );
        }
      }
    }
  }

  for (const key of REQUIRED_UI_KEYS) {
    if (!(key in catalog)) {
      throw new Error(`Missing required Korean UI key: ${key}`);
    }
  }

  return {
    pack,
    catalog,
    calibration,
    regionsById,
    routesFromRegion,
    organizationsById,
    occupationsById,
    trainingProgramsById,
    encountersById
  };
}

export function validateCalibrationAlignment(world: LoadedWorld): void {
  const { pack, calibration, regionsById } = world;
  const totalBirthWeight = pack.birthStrata.reduce((sum, s) => sum + s.weight, 0);
  const weightByRegion = new Map<string, number>();
  for (const stratum of pack.birthStrata) {
    weightByRegion.set(
      stratum.regionId,
      (weightByRegion.get(stratum.regionId) ?? 0) + stratum.weight
    );
  }

  for (const baseline of calibration.regionalBaselines) {
    const region = regionsById.get(baseline.regionId);
    if (region === undefined) {
      throw new Error(`Calibration baseline references unknown region: ${baseline.regionId}`);
    }
    if (region.adultMonthlyEssentialCostCents !== baseline.calibratedAdultMonthlyCostCents) {
      throw new Error(
        `Region ${baseline.regionId} essential cost ${String(region.adultMonthlyEssentialCostCents)} diverges from calibration ${String(baseline.calibratedAdultMonthlyCostCents)}`
      );
    }
    const actualShare =
      totalBirthWeight > 0 ? (weightByRegion.get(baseline.regionId) ?? 0) / totalBirthWeight : 0;
    if (Math.abs(actualShare - baseline.birthShare) > 1e-6) {
      throw new Error(
        `Region ${baseline.regionId} birth share ${actualShare.toFixed(6)} diverges from calibration ${String(baseline.birthShare)}`
      );
    }
  }

  const baselineRegion = regionsById.get("port-gellhorn");
  if (baselineRegion === undefined) {
    throw new Error("Default mortality baseline region port-gellhorn missing");
  }
  const expectedBands = calibration.mortalityBaseline.bands;
  if (baselineRegion.annualMortalityByAgeBand.length !== expectedBands.length) {
    throw new Error("port-gellhorn mortality band count diverges from calibration artifact");
  }
  for (let i = 0; i < expectedBands.length; i += 1) {
    const actual = baselineRegion.annualMortalityByAgeBand[i];
    const expected = expectedBands[i];
    if (
      actual === undefined ||
      expected === undefined ||
      actual.minAgeYears !== expected.minAgeYears ||
      actual.maxAgeYearsInclusive !== expected.maxAgeYearsInclusive ||
      Math.abs(actual.annualProbability - expected.calibratedAnnualProb) > 1e-9
    ) {
      throw new Error(`port-gellhorn mortality band ${String(i)} diverges from calibration artifact`);
    }
  }
}

export function loadDefaultWorld(): LoadedWorld {
  const world = validateWorldAndCatalog(worldPackJson, koCatalogJson, empiricalCalibrationJson);
  validateCalibrationAlignment(world);
  return world;
}

export function getBirthStratumById(
  pack: WorldPackData,
  stratumId: string
): BirthStratum | undefined {
  return pack.birthStrata.find((s) => s.id === stratumId);
}
