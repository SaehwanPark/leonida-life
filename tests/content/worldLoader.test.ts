import { describe, expect, it } from "vitest";
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import {
  loadDefaultWorld,
  validateCalibrationAlignment,
  validateWorldAndCatalog
} from "../../src/content/worldLoader.js";
import type { DomainEvent } from "../../src/domain/events.js";
import { asCents, asCharacterId, asChoiceId, asEncounterId, asEncounterInstanceId, asHouseholdId, asMonthIndex, asRegionId } from "../../src/domain/types.js";
import { formatCommandError, formatDomainEvent } from "../../src/presentation/formatters.js";
import type { CommandError } from "../../src/simulation/engine.js";

describe("World pack & Korean localization validation (LANG-01)", () => {
  it("loads M6 release-ready world pack with all 6 regions and clean Korean catalog", () => {
    const world = loadDefaultWorld();
    expect(world.pack.version).toBe("0.6.0-m6");
    expect(world.pack.regions).toHaveLength(6);
    expect(world.pack.routes.length).toBeGreaterThanOrEqual(12);
    expect(world.pack.organizations.length).toBeGreaterThanOrEqual(6);
    expect(world.pack.encounters.length).toBeGreaterThanOrEqual(23);
    expect(Object.keys(world.catalog).length).toBeGreaterThan(320);

    for (const [key, value] of Object.entries(world.catalog)) {
      expect(value, `Placeholder particle left in ${key}`).not.toMatch(
        /\(으\)로|을\(를\)|이\(가\)|은\(는\)/
      );
      expect(value.trim().length, `Empty translation in ${key}`).toBeGreaterThan(0);
    }
  });

  it("formats all domain event types and command errors into complete Korean without unresolved tokens", () => {
    const world = loadDefaultWorld();
    const m = asMonthIndex(2008 * 12 + 2);
    const sampleEvents: readonly DomainEvent[] = [
      {
        kind: "born",
        month: m,
        characterId: asCharacterId("char-player"),
        householdId: asHouseholdId("hh-origin"),
        regionId: asRegionId("port-gellhorn"),
        birthContext: {
          kind: "family",
          stratumId: "pg-single-parent-service",
          fpgYear: 2008,
          familySize: 3,
          fpgThresholdCents: asCents(1760000),
          annualHouseholdIncomeCents: asCents(1368000)
        }
      },
      { kind: "month-advanced", month: m, ageMonths: 12, householdCashCents: asCents(50000), personalCashCents: asCents(0) },
      { kind: "adulthood-reached", month: m, ageMonths: 216, educationStage: "graduated", personalCashCents: asCents(10000), householdCashCents: asCents(20000), skillsSnapshot: {}, unlockedOpportunities: [] },
      { kind: "arrears-incurred", month: m, scope: "personal", shortfallCents: asCents(25000), totalArrearsCents: asCents(25000) },
      { kind: "household-shock", month: m, shockType: "guardian-job-loss", incomeDeltaCents: asCents(-15000), costDeltaCents: asCents(0) },
      { kind: "shared-shock", month: m, shockId: "shock.hurricane-season", shockKind: "hurricane", regionId: asRegionId("port-gellhorn"), householdCostDeltaCents: asCents(35000) },
      { kind: "region-moved", month: m, fromRegionId: asRegionId("port-gellhorn"), toRegionId: asRegionId("vice-city"), moveCostCents: asCents(95000) },
      { kind: "organization-closed", month: m, organizationId: "org-harbor-mart", nameKey: "employer.pg.harbor-mart", affectedPlayer: true },
      { kind: "care-placement-changed", month: m, carePlacement: { kind: "out-of-home-care", careType: "kinship", enteredMonth: m }, newHouseholdId: asHouseholdId("hh-care-1") },
      { kind: "mentor-met", month: m, mentorId: asCharacterId("char-mentor-miguel"), mentorName: "미겔 산토스", skillFocus: "mechanics" },
      { kind: "employment-changed", month: m, status: { kind: "employed", occupationId: "port-retail-clerk", employerNameKey: "employer.pg.harbor-mart", monthlyWageCents: asCents(185000), startedMonth: m } },
      { kind: "job-search-failed", month: m },
      { kind: "training-started", month: m, programId: "prog.auto-tech" },
      { kind: "training-completed", month: m, programId: "prog.auto-tech", credentialId: "cred.auto-tech" },
      { kind: "training-interrupted", month: m, programId: "prog.auto-tech", reason: "unpaid-tuition" },
      { kind: "debt-taken", month: m, debtId: "debt-1", principalCents: asCents(100000) },
      { kind: "debt-defaulted", month: m, debtId: "debt-1", remainingCents: asCents(90000) },
      { kind: "housing-changed", month: m, tier: "studio-rental" },
      { kind: "benefits-updated", month: m, benefits: { foodAssistanceActive: true, healthSubsidyActive: false, independentLivingSupportActive: true } },
      { kind: "business-started", month: m, nameKey: "business.pg.harbor-repair" },
      { kind: "business-closed", month: m, nameKey: "business.pg.harbor-repair" },
      { kind: "legal-outcome", month: m, incarceratedMonths: 4, recordAdded: true },
      { kind: "encounter-presented", month: m, encounterId: asEncounterId("pg.toddler.curiosity"), instanceId: asEncounterInstanceId("enc-1"), narrativeKey: "encounter.pg.toddler.curiosity.body" },
      { kind: "choice-resolved", month: m, encounterId: asEncounterId("pg.toddler.curiosity"), instanceId: asEncounterInstanceId("enc-1"), choiceId: asChoiceId("explore-yard"), outcomeKey: "encounter.pg.toddler.curiosity.outcome.curious-steps", cashDeltaCents: asCents(0) },
      { kind: "policy-changed", month: m, savingsFocus: "frugal", activityFocus: "study", careerFocus: "auto-job-search", lifeFocus: "family-care" },
      { kind: "life-action-taken", month: m, actionKind: "negotiate-arrears", cashDeltaCents: asCents(0), arrearsReliefCents: asCents(45000), summaryKey: "lifeAction.negotiateArrears.installment" },
      { kind: "life-action-taken", month: m, actionKind: "nurture-relationship", targetId: asCharacterId("char-partner-1"), targetName: "마르코 로페즈", cashDeltaCents: asCents(-12000), summaryKey: "lifeAction.nurtureRelationship.supportive" },
      { kind: "life-action-taken", month: m, actionKind: "community-engagement", targetId: asCharacterId("char-neighbor-1"), targetName: "다니엘 카터", cashDeltaCents: asCents(0), summaryKey: "lifeAction.communityEngagement" },
      { kind: "life-action-taken", month: m, actionKind: "enjoy-surplus-experience", targetId: asCharacterId("char-partner-1"), targetName: "마르코 로페즈", cashDeltaCents: asCents(-80000), summaryKey: "lifeAction.enjoySurplusExperience.withCompanion" },
      { kind: "died", month: m, ageMonths: 800, causeKey: "death.cause.aging" },
      { kind: "npc-died", month: m, characterId: asCharacterId("char-guardian-1"), name: "엘레나 고메즈", causeKey: "death.cause.chronic" },
      { kind: "relationship-updated", month: m, targetId: asCharacterId("char-partner-1"), targetName: "마르코 로페즈", relationshipKind: "spouse" },
      { kind: "health-changed", month: m, characterId: asCharacterId("char-player"), characterName: "에밀리 카터", health: { condition: "acute-illness", functionalCapacity: 0.55, recoveryMonthsRemaining: 3, monthlyMedicalCostCents: asCents(28000) } }
    ];

    for (const ev of sampleEvents) {
      const text = formatDomainEvent(ev, m, world);
      expect(text).not.toMatch(/\{[a-zA-Z0-9_]+\}/);
      expect(text).not.toMatch(/\(으\)로|을\(를\)|이\(가\)|은\(는\)/);
    }

    const errors: readonly CommandError[] = [
      "ended", "awaiting-choice", "no-active-encounter", "invalid-choice",
      "invalid-advance-months", "forbidden-for-age", "insufficient-cash",
      "insufficient-savings", "no-arrears", "already-employed",
      "loan-limit-reached", "max-housing-reached", "min-housing-reached",
      "invalid-route", "incarcerated", "retired", "job-search-limit-reached",
      "ineligible-occupation", "insufficient-time", "no-living-relationship",
      "action-cooldown", "insufficient-surplus", "invalid-target"
    ];
    for (const err of errors) {
      const msg = formatCommandError(world.catalog, err);
      expect(msg.length).toBeGreaterThan(0);
      expect(msg).not.toMatch(/error\.|\{[a-zA-Z0-9_]+\}/);
    }
  });

  it("rejects family birth strata with income >= 100% FPG", () => {
    const invalidPack = {
      ...worldPackJson,
      birthStrata: [
        {
          ...worldPackJson.birthStrata[0],
          annualIncomeRatioToFpg: 1.0
        }
      ]
    };
    expect(() => validateWorldAndCatalog(invalidPack, koCatalogJson)).toThrow();
  });

  it("rejects missing required Korean UI keys", () => {
    const incompleteCatalog = { ...koCatalogJson };
    delete (incompleteCatalog as Record<string, string>)["ui.startGame"];
    expect(() => validateWorldAndCatalog(worldPackJson, incompleteCatalog)).toThrow(
      /ui\.startGame/
    );
  });

  it("verifies runtime world pack aligns with empirical calibration baselines", () => {
    const world = loadDefaultWorld();
    expect(() => {
      validateCalibrationAlignment(world);
    }).not.toThrow();

    const driftedCostWorld = validateWorldAndCatalog(
      {
        ...worldPackJson,
        regions: worldPackJson.regions.map((r) =>
          r.id === "port-gellhorn"
            ? { ...r, adultMonthlyEssentialCostCents: r.adultMonthlyEssentialCostCents + 100 }
            : r
        )
      },
      koCatalogJson
    );
    expect(() => {
      validateCalibrationAlignment(driftedCostWorld);
    }).toThrow(/essential cost/i);

    const driftedMortalityWorld = validateWorldAndCatalog(
      {
        ...worldPackJson,
        regions: worldPackJson.regions.map((r) =>
          r.id === "port-gellhorn"
            ? {
                ...r,
                annualMortalityByAgeBand: r.annualMortalityByAgeBand.map((b, idx) =>
                  idx === 0 ? { ...b, annualProbability: 0.02 } : b
                )
              }
            : r
        )
      },
      koCatalogJson
    );
    expect(() => {
      validateCalibrationAlignment(driftedMortalityWorld);
    }).toThrow(/mortality band/i);
  });
});
