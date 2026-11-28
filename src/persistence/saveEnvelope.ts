import { z } from "zod";
import type { LoadedWorld } from "../content/worldLoader.js";
import {
  asCents,
  asCharacterId,
  asChoiceId,
  asEncounterId,
  asEncounterInstanceId,
  asHouseholdId,
  asMonthIndex,
  asRegionId
} from "../domain/types.js";
import type {
  BirthContext,
  CarePlacement,
  Character,
  DebtContract,
  EmploymentStatus,
  Household,
  Relationship
} from "../domain/character.js";
import type { DomainEvent, LifeSummary } from "../domain/events.js";
import type { Organization, RegionState, SharedShockRecord } from "../domain/world.js";
import { ENGINE_VERSION, type GamePhase, type GameState } from "../simulation/engine.js";
import { validateGameState } from "../simulation/invariants.js";
import {
  RNG_ALGORITHM_VERSION,
  deserializeRngStreams,
  serializeRngStreams
} from "../simulation/prng.js";
import { ensureNpcIndependentHousehold } from "../simulation/transitions.js";

export const SAVE_SCHEMA_VERSION = 6 as const;

const LEGACY_ENGINE_VERSION_BY_SCHEMA = new Map<number, string>([
  [1, "0.0.1"],
  [2, "0.1.0"],
  [3, "0.2.0"],
  [4, "0.3.0"]
]);
const LEGACY_SCHEMA5_ENGINE_VERSION = "0.4.0";
const COMPATIBLE_PRIOR_ENGINE_VERSIONS_BY_SCHEMA = new Map<number, ReadonlySet<string>>([
  [
    6,
    new Set([
      "0.5.0",
      "0.5.1",
      "0.5.2",
      "0.5.3",
      "0.5.4",
      "0.5.5",
      "0.5.6",
      "0.5.7",
      "0.5.8",
      "0.5.9",
      "0.5.10",
      "0.5.11",
      "0.5.12",
      "0.5.13",
      "0.5.14"
    ])
  ]
]);

const SerializedPcg32Schema = z.object({
  state: z.string().regex(/^[0-9a-f]+$/i),
  inc: z.string().regex(/^[0-9a-f]+$/i)
});

const BirthContextSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("family"),
    stratumId: z.string().min(1),
    fpgYear: z.number().int(),
    familySize: z.number().int().min(2),
    fpgThresholdCents: z.number().int(),
    annualHouseholdIncomeCents: z.number().int()
  }),
  z.object({
    kind: z.literal("out-of-home-care"),
    stratumId: z.string().min(1),
    careType: z.enum(["foster", "kinship", "residential"]),
    orphanStatus: z.enum(["not-orphan", "single-parent-deceased", "both-parents-deceased"])
  }),
  z.object({
    kind: z.literal("general-population"),
    originRegionId: z.string().min(1)
  })
]);

const CarePlacementSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("family") }),
  z.object({
    kind: z.literal("out-of-home-care"),
    careType: z.enum(["foster", "kinship", "residential"]),
    enteredMonth: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal("independent-adult"),
    exitedMonth: z.number().int().nonnegative(),
    hadOutOfHomeCare: z.boolean()
  })
]);

const EducationStageSchema = z.enum([
  "none",
  "preschool",
  "elementary",
  "middle",
  "high",
  "graduated",
  "left-early"
]);

const HousingTierSchema = z.enum([
  "shared-room",
  "studio-rental",
  "one-bedroom",
  "owned-home"
]);

const EmploymentStatusSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unemployed") }),
  z.object({
    kind: z.literal("employed"),
    occupationId: z.string().min(1),
    employerNameKey: z.string().min(1),
    employerOrgId: z.string().min(1).optional(),
    monthlyWageCents: z.number().int().nonnegative(),
    startedMonth: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal("retired"),
    retiredMonth: z.number().int().nonnegative(),
    monthlyPensionCents: z.number().int().nonnegative()
  })
]);

const DebtContractSchema = z.object({
  id: z.string().min(1),
  lenderKey: z.string().min(1),
  principalCents: z.number().int().nonnegative(),
  remainingCents: z.number().int().nonnegative(),
  monthlyInterestBps: z.number().int().nonnegative(),
  minimumMonthlyPaymentCents: z.number().int().nonnegative(),
  missedMonths: z.number().int().nonnegative(),
  status: z.enum(["active", "paid", "defaulted"])
});

const TrainingEnrollmentSchema = z.object({
  programId: z.string().min(1),
  remainingMonths: z.number().int().nonnegative(),
  monthlyTuitionCents: z.number().int().nonnegative(),
  missedPaymentMonths: z.number().int().nonnegative().default(0)
});

const SmallBusinessSchema = z.object({
  id: z.string().min(1),
  nameKey: z.string().min(1),
  cashCents: z.number().int().nonnegative(),
  monthlyBaseRevenueCents: z.number().int().nonnegative(),
  monthlyOperatingCostCents: z.number().int().nonnegative(),
  active: z.boolean()
});

const BenefitsStateSchema = z.object({
  foodAssistanceActive: z.boolean(),
  healthSubsidyActive: z.boolean(),
  independentLivingSupportActive: z.boolean()
});

const HealthStateSchema = z.object({
  condition: z.enum(["healthy", "acute-illness", "chronic-strain"]),
  functionalCapacity: z.number().min(0).max(1),
  recoveryMonthsRemaining: z.number().int().nonnegative(),
  monthlyMedicalCostCents: z.number().int().nonnegative()
});

const RelationshipSchema = z.object({
  id: z.string().min(1),
  fromId: z.string().min(1),
  toId: z.string().min(1),
  kind: z.enum([
    "parent",
    "guardian",
    "sibling",
    "friend",
    "mentor",
    "acquaintance",
    "partner",
    "spouse",
    "child",
    "coworker"
  ]),
  closeness: z.number().min(0).max(1),
  trust: z.number().min(0).max(1),
  lastInteractionMonth: z.number().int().nonnegative().default(0),
  knownSurvival: z.enum(["alive", "deceased"]).optional(),
  lastObservedMonth: z.number().int().nonnegative().optional()
});

const CharacterSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  birthMonth: z.number().int().nonnegative(),
  origin: z.enum(["canonical", "authored", "procedural"]),
  resolution: z.enum(["aggregate", "active", "dormant", "archived"]),
  lastUpdatedMonth: z.number().int().nonnegative().default(0),
  survival: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("alive") }),
    z.object({
      kind: z.literal("deceased"),
      deathMonth: z.number().int().nonnegative(),
      causeKey: z.string().min(1)
    })
  ]),
  health: HealthStateSchema.default({
    condition: "healthy",
    functionalCapacity: 1,
    recoveryMonthsRemaining: 0,
    monthlyMedicalCostCents: 0
  }),
  regionId: z.string().min(1),
  householdId: z.string().min(1),
  birthContext: BirthContextSchema,
  carePlacement: CarePlacementSchema.default({ kind: "family" }),
  educationStage: EducationStageSchema.default("none"),
  housingTier: HousingTierSchema.default("shared-room"),
  employment: EmploymentStatusSchema.default({ kind: "unemployed" }),
  cashCents: z.number().int().nonnegative(),
  savingsAssetsCents: z.number().int().nonnegative().default(0),
  arrearsCents: z.number().int().nonnegative().default(0),
  debts: z.array(DebtContractSchema).default([]),
  credentials: z.array(z.string()).default([]),
  training: TrainingEnrollmentSchema.nullable().default(null),
  business: SmallBusinessSchema.nullable().default(null),
  benefits: BenefitsStateSchema.default({
    foodAssistanceActive: false,
    healthSubsidyActive: false,
    independentLivingSupportActive: false
  }),
  legalRecordCount: z.number().int().nonnegative().default(0),
  incarceratedMonthsRemaining: z.number().int().nonnegative().default(0),
  attributes: z.object({
    problemSolving: z.number().min(0).max(1),
    practical: z.number().min(0).max(1),
    social: z.number().min(0).max(1),
    selfRegulation: z.number().min(0).max(1),
    physical: z.number().min(0).max(1),
    creativity: z.number().min(0).max(1)
  }),
  skills: z.record(z.string(), z.number().min(0).max(1)),
  guardianIds: z.array(z.string().min(1))
});

const HouseholdSchema = z.object({
  id: z.string().min(1),
  regionId: z.string().min(1),
  housingTypeKey: z.string().min(1).default("housing.rental.small"),
  memberIds: z.array(z.string().min(1)),
  guardianIds: z.array(z.string().min(1)),
  cashCents: z.number().int().nonnegative(),
  arrearsCents: z.number().int().nonnegative().default(0),
  monthlyIncomeCents: z.number().int(),
  monthlyEssentialCostCents: z.number().int().nonnegative()
});

const RegionStateSchema = z.object({
  regionId: z.string().min(1),
  backgroundPopulation: z.number().int().positive(),
  economyDemandIndex: z.number().positive()
});

const OrganizationSchema = z.object({
  id: z.string().min(1),
  nameKey: z.string().min(1),
  regionId: z.string().min(1),
  origin: z.enum(["canonical", "authored", "procedural"]),
  resolution: z.enum(["aggregate", "active", "dormant", "archived"]),
  status: z.enum(["operating", "closed"]),
  capacity: z.number().int().positive(),
  knownMemberIds: z.array(z.string().min(1)),
  anonymousMemberCount: z.number().int().min(0),
  classification: z.enum(["canon", "inferred", "empirical", "designed"])
});

const SharedShockRecordSchema = z.object({
  shockId: z.string().min(1),
  kind: z.enum(["hurricane", "recession", "tourism-boom"]),
  regionId: z.string().min(1),
  month: z.number().int().nonnegative(),
  householdCostDeltaCents: z.number().int()
});

const NotableChoiceSchema = z.object({
  month: z.number().int().nonnegative(),
  encounterId: z.string().min(1),
  choiceId: z.string().min(1),
  outcomeKey: z.string().min(1)
});

const ActivityFocusSchema = z.enum([
  "balanced",
  "study",
  "workshop",
  "social",
  "household-help"
]);

const SavingsFocusSchema = z.enum(["balanced", "frugal", "invest-savings"]);
const CareerFocusSchema = z.enum(["steady", "auto-job-search", "prioritize-training"]);
const LifeFocusSchema = z.enum([
  "balanced",
  "family-care",
  "career-craft",
  "community-roots",
  "personal-freedom"
]);
const LifeActionKindSchema = z.enum([
  "negotiate-arrears",
  "nurture-relationship",
  "community-engagement",
  "enjoy-surplus-experience"
]);

const DomainEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("born"),
    month: z.number().int().nonnegative(),
    characterId: z.string().min(1),
    householdId: z.string().min(1),
    regionId: z.string().min(1),
    birthContext: BirthContextSchema
  }),
  z.object({
    kind: z.literal("month-advanced"),
    month: z.number().int().nonnegative(),
    ageMonths: z.number().int().nonnegative(),
    householdCashCents: z.number().int(),
    personalCashCents: z.number().int().default(0)
  }),
  z.object({
    kind: z.literal("adulthood-reached"),
    month: z.number().int().nonnegative(),
    ageMonths: z.number().int().nonnegative(),
    educationStage: EducationStageSchema,
    personalCashCents: z.number().int(),
    householdCashCents: z.number().int(),
    skillsSnapshot: z.record(z.string(), z.number()),
    unlockedOpportunities: z.array(z.string()).default([])
  }),
  z.object({
    kind: z.literal("arrears-incurred"),
    month: z.number().int().nonnegative(),
    scope: z.enum(["household", "personal"]),
    shortfallCents: z.number().int(),
    totalArrearsCents: z.number().int()
  }),
  z.object({
    kind: z.literal("household-shock"),
    month: z.number().int().nonnegative(),
    shockType: z.enum([
      "guardian-job-loss",
      "guardian-rehired",
      "rent-increase",
      "guardian-died"
    ]),
    incomeDeltaCents: z.number().int(),
    costDeltaCents: z.number().int()
  }),
  z.object({
    kind: z.literal("shared-shock"),
    month: z.number().int().nonnegative(),
    shockId: z.string().min(1),
    shockKind: z.enum(["hurricane", "recession", "tourism-boom"]),
    regionId: z.string().min(1),
    householdCostDeltaCents: z.number().int()
  }),
  z.object({
    kind: z.literal("region-moved"),
    month: z.number().int().nonnegative(),
    fromRegionId: z.string().min(1),
    toRegionId: z.string().min(1),
    moveCostCents: z.number().int()
  }),
  z.object({
    kind: z.literal("organization-closed"),
    month: z.number().int().nonnegative(),
    organizationId: z.string().min(1),
    nameKey: z.string().min(1),
    affectedPlayer: z.boolean()
  }),
  z.object({
    kind: z.literal("organization-reopened"),
    month: z.number().int().nonnegative(),
    organizationId: z.string().min(1),
    nameKey: z.string().min(1)
  }),
  z.object({
    kind: z.literal("education-changed"),
    month: z.number().int().nonnegative(),
    stage: EducationStageSchema,
    reason: z.enum(["household-hardship", "health-strain", "ged-completed"])
  }),
  z.object({
    kind: z.literal("care-placement-changed"),
    month: z.number().int().nonnegative(),
    carePlacement: CarePlacementSchema,
    newHouseholdId: z.string().min(1)
  }),
  z.object({
    kind: z.literal("mentor-met"),
    month: z.number().int().nonnegative(),
    mentorId: z.string().min(1),
    mentorName: z.string().min(1),
    skillFocus: z.string().min(1)
  }),
  z.object({
    kind: z.literal("employment-changed"),
    month: z.number().int().nonnegative(),
    status: EmploymentStatusSchema
  }),
  z.object({
    kind: z.literal("job-search-failed"),
    month: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal("training-started"),
    month: z.number().int().nonnegative(),
    programId: z.string().min(1)
  }),
  z.object({
    kind: z.literal("training-completed"),
    month: z.number().int().nonnegative(),
    programId: z.string().min(1),
    credentialId: z.string().min(1)
  }),
  z.object({
    kind: z.literal("training-interrupted"),
    month: z.number().int().nonnegative(),
    programId: z.string().min(1),
    reason: z.enum(["incarcerated", "unpaid-tuition"])
  }),
  z.object({
    kind: z.literal("debt-taken"),
    month: z.number().int().nonnegative(),
    debtId: z.string().min(1),
    principalCents: z.number().int()
  }),
  z.object({
    kind: z.literal("debt-defaulted"),
    month: z.number().int().nonnegative(),
    debtId: z.string().min(1),
    remainingCents: z.number().int()
  }),
  z.object({
    kind: z.literal("housing-changed"),
    month: z.number().int().nonnegative(),
    tier: HousingTierSchema,
    reason: z.enum(["voluntary", "eviction"]).optional()
  }),
  z.object({
    kind: z.literal("benefits-updated"),
    month: z.number().int().nonnegative(),
    benefits: BenefitsStateSchema
  }),
  z.object({
    kind: z.literal("business-started"),
    month: z.number().int().nonnegative(),
    nameKey: z.string().min(1)
  }),
  z.object({
    kind: z.literal("business-closed"),
    month: z.number().int().nonnegative(),
    nameKey: z.string().min(1)
  }),
  z.object({
    kind: z.literal("legal-outcome"),
    month: z.number().int().nonnegative(),
    incarceratedMonths: z.number().int().nonnegative(),
    recordAdded: z.boolean()
  }),
  z.object({
    kind: z.literal("encounter-presented"),
    month: z.number().int().nonnegative(),
    encounterId: z.string().min(1),
    instanceId: z.string().min(1),
    narrativeKey: z.string().min(1)
  }),
  z.object({
    kind: z.literal("choice-resolved"),
    month: z.number().int().nonnegative(),
    encounterId: z.string().min(1),
    instanceId: z.string().min(1),
    choiceId: z.string().min(1),
    outcomeKey: z.string().min(1),
    cashDeltaCents: z.number().int()
  }),
  z.object({
    kind: z.literal("policy-changed"),
    month: z.number().int().nonnegative(),
    savingsFocus: SavingsFocusSchema,
    activityFocus: ActivityFocusSchema.default("balanced"),
    careerFocus: CareerFocusSchema.default("steady"),
    lifeFocus: LifeFocusSchema.optional()
  }),
  z.object({
    kind: z.literal("life-action-taken"),
    month: z.number().int().nonnegative(),
    actionKind: LifeActionKindSchema,
    targetId: z.string().min(1).optional(),
    targetName: z.string().min(1).optional(),
    cashDeltaCents: z.number().int(),
    arrearsReliefCents: z.number().int().optional(),
    summaryKey: z.string().min(1)
  }),
  z.object({
    kind: z.literal("died"),
    month: z.number().int().nonnegative(),
    ageMonths: z.number().int().nonnegative(),
    causeKey: z.string().min(1)
  }),
  z.object({
    kind: z.literal("npc-died"),
    month: z.number().int().nonnegative(),
    characterId: z.string().min(1),
    name: z.string().min(1),
    causeKey: z.string().min(1)
  }),
  z.object({
    kind: z.literal("relationship-updated"),
    month: z.number().int().nonnegative(),
    targetId: z.string().min(1),
    targetName: z.string().min(1),
    relationshipKind: z.enum([
      "parent",
      "guardian",
      "sibling",
      "friend",
      "mentor",
      "acquaintance",
      "partner",
      "spouse",
      "child",
      "coworker"
    ])
  }),
  z.object({
    kind: z.literal("health-changed"),
    month: z.number().int().nonnegative(),
    characterId: z.string().min(1),
    characterName: z.string().min(1),
    health: HealthStateSchema
  })
]);

const ActiveEncounterSchema = z.object({
  instanceId: z.string().min(1),
  encounterId: z.string().min(1),
  presentedMonth: z.number().int().nonnegative(),
  narrativeKey: z.string().min(1),
  participantIds: z.array(z.string().min(1)).min(1),
  availableChoiceIds: z.array(z.string().min(1)).min(1),
  unavailableChoices: z
    .array(
      z.object({
        choiceId: z.string().min(1),
        reasonKey: z.string().min(1)
      })
    )
    .default([]),
  sourceEncounterId: z.string().min(1).optional(),
  sourceChoiceId: z.string().min(1).optional()
});

const LifeSummarySchema = z.object({
  playerName: z.string().min(1),
  birthMonth: z.number().int().nonnegative(),
  deathMonth: z.number().int().nonnegative(),
  ageYearsAtDeath: z.number().int().nonnegative(),
  ageMonthsAtDeath: z.number().int().nonnegative(),
  causeKey: z.string().min(1),
  regionId: z.string().min(1),
  birthContext: BirthContextSchema,
  reachedAdulthood: z.boolean().default(false),
  finalEducationStage: EducationStageSchema.default("none"),
  finalHousingTier: HousingTierSchema.default("shared-room"),
  finalEmployment: EmploymentStatusSchema.default({ kind: "unemployed" }),
  finalCashCents: z.number().int(),
  finalSavingsAssetsCents: z.number().int().default(0),
  finalDebtRemainingCents: z.number().int().default(0),
  finalHouseholdCashCents: z.number().int(),
  finalArrearsCents: z.number().int().default(0),
  credentialsCount: z.number().int().nonnegative().default(0),
  legalRecordCount: z.number().int().nonnegative().default(0),
  relationshipCount: z.number().int().nonnegative().default(0),
  livingRelationshipCount: z.number().int().nonnegative().optional(),
  resolvedEncounterCount: z.number().int().nonnegative(),
  finalLifeFocus: LifeFocusSchema.optional(),
  closeRelationshipCount: z.number().int().nonnegative().optional(),
  lifeActionCounts: z
    .object({
      "negotiate-arrears": z.number().int().nonnegative().default(0),
      "nurture-relationship": z.number().int().nonnegative().default(0),
      "community-engagement": z.number().int().nonnegative().default(0),
      "enjoy-surplus-experience": z.number().int().nonnegative().default(0)
    })
    .optional(),
  notableChoices: z.array(NotableChoiceSchema)
});

const GamePhaseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("advancing") }),
  z.object({ kind: z.literal("awaiting-choice"), encounter: ActiveEncounterSchema }),
  z.object({ kind: z.literal("ended"), summary: LifeSummarySchema })
]);

const SaveEnvelopeHeaderSchema = z.object({
  schemaVersion: z.number().int(),
  engineVersion: z.string().min(1),
  worldPackVersion: z.string().min(1)
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasRecognizedLateSchema5Shape(rawEnvelope: unknown): boolean {
  if (!isRecord(rawEnvelope) || !isRecord(rawEnvelope.state)) {
    return false;
  }
  const state = rawEnvelope.state;
  if (
    !Array.isArray(state.scheduledEncounters) ||
    !isRecord(state.encounterCooldownUntilMonth) ||
    !("lastJobSearchMonth" in state) ||
    !isRecord(state.characters) ||
    !isRecord(state.organizations) ||
    !isRecord(state.worldRegions)
  ) {
    return false;
  }
  const characters = Object.values(state.characters);
  return characters.length > 0 && characters.every((character) =>
    isRecord(character) && isRecord(character.health)
  );
}

export const SaveEnvelopeSchema = z.object({
  schemaVersion: z.number().int(),
  engineVersion: z.string().min(1),
  migratedFromEngineVersion: z.string().min(1).optional(),
  worldPackVersion: z.string().min(1),
  rngAlgorithm: z.string().min(1),
  seed: z.string().min(1),
  slotName: z.string().min(1),
  savedAtIso: z.string().min(1),
  state: z.object({
    engineVersion: z.string().min(1),
    worldPackVersion: z.string().min(1),
    seed: z.string().min(1),
    currentMonth: z.number().int().nonnegative(),
    phase: GamePhaseSchema,
    policy: z.object({
      savingsFocus: SavingsFocusSchema,
      activityFocus: ActivityFocusSchema.default("balanced"),
      careerFocus: CareerFocusSchema.default("steady"),
      lifeFocus: LifeFocusSchema.default("balanced")
    }),
    playerId: z.string().min(1),
    characters: z.record(z.string(), CharacterSchema),
    households: z.record(z.string(), HouseholdSchema),
    worldRegions: z.record(z.string(), RegionStateSchema).default({}),
    organizations: z.record(z.string(), OrganizationSchema).default({}),
    appliedShocks: z.array(SharedShockRecordSchema).default([]),
    relationships: z.array(RelationshipSchema).default([]),
    adulthoodSummaryEmitted: z.boolean().default(false),
    lastJobSearchMonth: z.number().int().nonnegative().nullable().default(null),
    discretionaryHoursUsedThisMonth: z.number().int().nonnegative().default(0),
    triggeredEncounterIds: z.array(z.string().min(1)),
    encounterCooldownUntilMonth: z.record(z.string(), z.number().int().nonnegative()).default({}),
    scheduledEncounters: z
      .array(
        z.object({
          encounterId: z.string().min(1),
          triggerMonth: z.number().int().nonnegative(),
          expiresMonth: z.number().int().nonnegative(),
          participantId: z.string().min(1).optional(),
          sourceEncounterId: z.string().min(1).optional(),
          sourceChoiceId: z.string().min(1).optional(),
          participantPolicy: z.enum(["strict", "rebind"]).optional()
        })
      )
      .default([]),
    nextEncounterSeq: z.number().int().positive(),
    notableChoices: z.array(NotableChoiceSchema),
    lifeLog: z.array(DomainEventSchema),
    rng: z.object({
      population: SerializedPcg32Schema,
      economy: SerializedPcg32Schema,
      health: SerializedPcg32Schema,
      encounter: SerializedPcg32Schema,
      npc: SerializedPcg32Schema
    })
  })
});

export type SerializedSaveEnvelope = z.infer<typeof SaveEnvelopeSchema>;

export type SaveSlotRecord = Readonly<{
  slotName: string;
  savedAtIso: string;
  seed: string;
  playerName: string;
  ageYears: number;
  ended: boolean;
  envelope: SerializedSaveEnvelope;
}>;

export type ImportSaveResult =
  | Readonly<{
      kind: "ok";
      state: GameState;
      slotName: string;
      savedAtIso: string;
      migratedFromSchemaVersion?: number;
      crossEngineVersion: boolean;
    }>
  | Readonly<{
      kind: "error";
      reason:
        | "invalid-format"
        | "unsupported-version"
        | "engine-version-mismatch"
        | "world-pack-mismatch";
    }>;

function toBirthContext(raw: z.infer<typeof BirthContextSchema>): BirthContext {
  if (raw.kind === "family") {
    return {
      kind: "family",
      stratumId: raw.stratumId,
      fpgYear: raw.fpgYear,
      familySize: raw.familySize,
      fpgThresholdCents: asCents(raw.fpgThresholdCents),
      annualHouseholdIncomeCents: asCents(raw.annualHouseholdIncomeCents)
    };
  }
  if (raw.kind === "out-of-home-care") {
    return {
      kind: "out-of-home-care",
      stratumId: raw.stratumId,
      careType: raw.careType,
      orphanStatus: raw.orphanStatus
    };
  }
  return {
    kind: "general-population",
    originRegionId: asRegionId(raw.originRegionId)
  };
}

function toCarePlacement(raw: z.infer<typeof CarePlacementSchema>): CarePlacement {
  if (raw.kind === "family") {
    return { kind: "family" };
  }
  if (raw.kind === "out-of-home-care") {
    return {
      kind: "out-of-home-care",
      careType: raw.careType,
      enteredMonth: asMonthIndex(raw.enteredMonth)
    };
  }
  return {
    kind: "independent-adult",
    exitedMonth: asMonthIndex(raw.exitedMonth),
    hadOutOfHomeCare: raw.hadOutOfHomeCare
  };
}

function toEmploymentStatus(raw: z.infer<typeof EmploymentStatusSchema>): EmploymentStatus {
  switch (raw.kind) {
    case "unemployed":
      return { kind: "unemployed" };
    case "employed":
      return {
        kind: "employed",
        occupationId: raw.occupationId,
        employerNameKey: raw.employerNameKey,
        ...(raw.employerOrgId !== undefined ? { employerOrgId: raw.employerOrgId } : {}),
        monthlyWageCents: asCents(raw.monthlyWageCents),
        startedMonth: asMonthIndex(raw.startedMonth)
      };
    case "retired":
      return {
        kind: "retired",
        retiredMonth: asMonthIndex(raw.retiredMonth),
        monthlyPensionCents: asCents(raw.monthlyPensionCents)
      };
  }
}

function toDebtContract(raw: z.infer<typeof DebtContractSchema>): DebtContract {
  return {
    id: raw.id,
    lenderKey: raw.lenderKey,
    principalCents: asCents(raw.principalCents),
    remainingCents: asCents(raw.remainingCents),
    monthlyInterestBps: raw.monthlyInterestBps,
    minimumMonthlyPaymentCents: asCents(raw.minimumMonthlyPaymentCents),
    missedMonths: raw.missedMonths,
    status: raw.status
  };
}

function toDomainEvent(raw: z.infer<typeof DomainEventSchema>): DomainEvent {
  switch (raw.kind) {
    case "born":
      return {
        kind: "born",
        month: asMonthIndex(raw.month),
        characterId: asCharacterId(raw.characterId),
        householdId: asHouseholdId(raw.householdId),
        regionId: asRegionId(raw.regionId),
        birthContext: toBirthContext(raw.birthContext)
      };
    case "month-advanced":
      return {
        kind: "month-advanced",
        month: asMonthIndex(raw.month),
        ageMonths: raw.ageMonths,
        householdCashCents: asCents(raw.householdCashCents),
        personalCashCents: asCents(raw.personalCashCents)
      };
    case "adulthood-reached":
      return {
        kind: "adulthood-reached",
        month: asMonthIndex(raw.month),
        ageMonths: raw.ageMonths,
        educationStage: raw.educationStage,
        personalCashCents: asCents(raw.personalCashCents),
        householdCashCents: asCents(raw.householdCashCents),
        skillsSnapshot: raw.skillsSnapshot,
        unlockedOpportunities: raw.unlockedOpportunities
      };
    case "arrears-incurred":
      return {
        kind: "arrears-incurred",
        month: asMonthIndex(raw.month),
        scope: raw.scope,
        shortfallCents: asCents(raw.shortfallCents),
        totalArrearsCents: asCents(raw.totalArrearsCents)
      };
    case "household-shock":
      return {
        kind: "household-shock",
        month: asMonthIndex(raw.month),
        shockType: raw.shockType,
        incomeDeltaCents: asCents(raw.incomeDeltaCents),
        costDeltaCents: asCents(raw.costDeltaCents)
      };
    case "shared-shock":
      return {
        kind: "shared-shock",
        month: asMonthIndex(raw.month),
        shockId: raw.shockId,
        shockKind: raw.shockKind,
        regionId: asRegionId(raw.regionId),
        householdCostDeltaCents: asCents(raw.householdCostDeltaCents)
      };
    case "region-moved":
      return {
        kind: "region-moved",
        month: asMonthIndex(raw.month),
        fromRegionId: asRegionId(raw.fromRegionId),
        toRegionId: asRegionId(raw.toRegionId),
        moveCostCents: asCents(raw.moveCostCents)
      };
    case "organization-closed":
      return {
        kind: "organization-closed",
        month: asMonthIndex(raw.month),
        organizationId: raw.organizationId,
        nameKey: raw.nameKey,
        affectedPlayer: raw.affectedPlayer
      };
    case "organization-reopened":
      return {
        kind: "organization-reopened",
        month: asMonthIndex(raw.month),
        organizationId: raw.organizationId,
        nameKey: raw.nameKey
      };
    case "education-changed":
      return {
        kind: "education-changed",
        month: asMonthIndex(raw.month),
        stage: raw.stage,
        reason: raw.reason
      };
    case "care-placement-changed":
      return {
        kind: "care-placement-changed",
        month: asMonthIndex(raw.month),
        carePlacement: toCarePlacement(raw.carePlacement),
        newHouseholdId: asHouseholdId(raw.newHouseholdId)
      };
    case "mentor-met":
      return {
        kind: "mentor-met",
        month: asMonthIndex(raw.month),
        mentorId: asCharacterId(raw.mentorId),
        mentorName: raw.mentorName,
        skillFocus: raw.skillFocus
      };
    case "employment-changed":
      return {
        kind: "employment-changed",
        month: asMonthIndex(raw.month),
        status: toEmploymentStatus(raw.status)
      };
    case "job-search-failed":
      return {
        kind: "job-search-failed",
        month: asMonthIndex(raw.month)
      };
    case "training-started":
      return {
        kind: "training-started",
        month: asMonthIndex(raw.month),
        programId: raw.programId
      };
    case "training-completed":
      return {
        kind: "training-completed",
        month: asMonthIndex(raw.month),
        programId: raw.programId,
        credentialId: raw.credentialId
      };
    case "training-interrupted":
      return {
        kind: "training-interrupted",
        month: asMonthIndex(raw.month),
        programId: raw.programId,
        reason: raw.reason
      };
    case "debt-taken":
      return {
        kind: "debt-taken",
        month: asMonthIndex(raw.month),
        debtId: raw.debtId,
        principalCents: asCents(raw.principalCents)
      };
    case "debt-defaulted":
      return {
        kind: "debt-defaulted",
        month: asMonthIndex(raw.month),
        debtId: raw.debtId,
        remainingCents: asCents(raw.remainingCents)
      };
    case "housing-changed":
      return {
        kind: "housing-changed",
        month: asMonthIndex(raw.month),
        tier: raw.tier,
        ...(raw.reason !== undefined ? { reason: raw.reason } : {})
      };
    case "benefits-updated":
      return {
        kind: "benefits-updated",
        month: asMonthIndex(raw.month),
        benefits: raw.benefits
      };
    case "business-started":
      return {
        kind: "business-started",
        month: asMonthIndex(raw.month),
        nameKey: raw.nameKey
      };
    case "business-closed":
      return {
        kind: "business-closed",
        month: asMonthIndex(raw.month),
        nameKey: raw.nameKey
      };
    case "legal-outcome":
      return {
        kind: "legal-outcome",
        month: asMonthIndex(raw.month),
        incarceratedMonths: raw.incarceratedMonths,
        recordAdded: raw.recordAdded
      };
    case "encounter-presented":
      return {
        kind: "encounter-presented",
        month: asMonthIndex(raw.month),
        encounterId: asEncounterId(raw.encounterId),
        instanceId: asEncounterInstanceId(raw.instanceId),
        narrativeKey: raw.narrativeKey
      };
    case "choice-resolved":
      return {
        kind: "choice-resolved",
        month: asMonthIndex(raw.month),
        encounterId: asEncounterId(raw.encounterId),
        instanceId: asEncounterInstanceId(raw.instanceId),
        choiceId: asChoiceId(raw.choiceId),
        outcomeKey: raw.outcomeKey,
        cashDeltaCents: asCents(raw.cashDeltaCents)
      };
    case "policy-changed":
      return {
        kind: "policy-changed",
        month: asMonthIndex(raw.month),
        savingsFocus: raw.savingsFocus,
        activityFocus: raw.activityFocus,
        careerFocus: raw.careerFocus,
        ...(raw.lifeFocus !== undefined ? { lifeFocus: raw.lifeFocus } : {})
      };
    case "life-action-taken":
      return {
        kind: "life-action-taken",
        month: asMonthIndex(raw.month),
        actionKind: raw.actionKind,
        ...(raw.targetId !== undefined ? { targetId: asCharacterId(raw.targetId) } : {}),
        ...(raw.targetName !== undefined ? { targetName: raw.targetName } : {}),
        cashDeltaCents: asCents(raw.cashDeltaCents),
        ...(raw.arrearsReliefCents !== undefined
          ? { arrearsReliefCents: asCents(raw.arrearsReliefCents) }
          : {}),
        summaryKey: raw.summaryKey
      };
    case "died":
      return {
        kind: "died",
        month: asMonthIndex(raw.month),
        ageMonths: raw.ageMonths,
        causeKey: raw.causeKey
      };
    case "npc-died":
      return {
        kind: "npc-died",
        month: asMonthIndex(raw.month),
        characterId: asCharacterId(raw.characterId),
        name: raw.name,
        causeKey: raw.causeKey
      };
    case "relationship-updated":
      return {
        kind: "relationship-updated",
        month: asMonthIndex(raw.month),
        targetId: asCharacterId(raw.targetId),
        targetName: raw.targetName,
        relationshipKind: raw.relationshipKind
      };
    case "health-changed":
      return {
        kind: "health-changed",
        month: asMonthIndex(raw.month),
        characterId: asCharacterId(raw.characterId),
        characterName: raw.characterName,
        health: {
          ...raw.health,
          monthlyMedicalCostCents: asCents(raw.health.monthlyMedicalCostCents)
        }
      };
  }
}

function serializePhase(
  phase: GamePhase
): SerializedSaveEnvelope["state"]["phase"] {
  switch (phase.kind) {
    case "advancing":
      return { kind: "advancing" };
    case "awaiting-choice":
      return {
        kind: "awaiting-choice",
        encounter: {
          ...phase.encounter,
          participantIds: [...phase.encounter.participantIds],
          availableChoiceIds: [...phase.encounter.availableChoiceIds],
          unavailableChoices: phase.encounter.unavailableChoices.map((u) => ({ ...u }))
        }
      };
    case "ended":
      return {
        kind: "ended",
        summary: {
          ...phase.summary,
          notableChoices: phase.summary.notableChoices.map((c) => ({ ...c }))
        }
      };
  }
}

export function createSaveEnvelope(
  state: GameState,
  slotName: string,
  savedAtIso: string
): SerializedSaveEnvelope {
  const characters: SerializedSaveEnvelope["state"]["characters"] = {};
  for (const [id, char] of Object.entries(state.characters)) {
    characters[id] = {
      ...char,
      debts: char.debts.map((d) => ({ ...d })),
      credentials: [...char.credentials],
      training:
        char.training !== null
          ? {
              ...char.training,
              missedPaymentMonths: char.training.missedPaymentMonths ?? 0
            }
          : null,
      business: char.business !== null ? { ...char.business } : null,
      benefits: { ...char.benefits },
      health: { ...char.health },
      skills: { ...char.skills },
      guardianIds: [...char.guardianIds]
    };
  }

  const households: SerializedSaveEnvelope["state"]["households"] = {};
  for (const [id, hh] of Object.entries(state.households)) {
    households[id] = {
      ...hh,
      memberIds: [...hh.memberIds],
      guardianIds: [...hh.guardianIds]
    };
  }

  const organizations: SerializedSaveEnvelope["state"]["organizations"] = {};
  for (const [id, org] of Object.entries(state.organizations)) {
    organizations[id] = {
      ...org,
      knownMemberIds: [...org.knownMemberIds]
    };
  }

  const worldRegions: SerializedSaveEnvelope["state"]["worldRegions"] = {};
  for (const [id, reg] of Object.entries(state.worldRegions)) {
    worldRegions[id] = { ...reg };
  }

  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    engineVersion: state.engineVersion,
    ...(state.migratedFromEngineVersion !== undefined
      ? { migratedFromEngineVersion: state.migratedFromEngineVersion }
      : {}),
    worldPackVersion: state.worldPackVersion,
    rngAlgorithm: RNG_ALGORITHM_VERSION,
    seed: state.seed,
    slotName,
    savedAtIso,
    state: {
      engineVersion: state.engineVersion,
      worldPackVersion: state.worldPackVersion,
      seed: state.seed,
      currentMonth: state.currentMonth,
      phase: serializePhase(state.phase),
      policy: {
        ...state.policy,
        lifeFocus: state.policy.lifeFocus ?? "balanced"
      },
      playerId: state.playerId,
      characters,
      households,
      worldRegions,
      organizations,
      appliedShocks: state.appliedShocks.map((s) => ({ ...s })),
      relationships: state.relationships.map((r) => ({ ...r })),
      adulthoodSummaryEmitted: state.adulthoodSummaryEmitted,
      lastJobSearchMonth: state.lastJobSearchMonth,
      discretionaryHoursUsedThisMonth: state.discretionaryHoursUsedThisMonth ?? 0,
      triggeredEncounterIds: [...state.triggeredEncounterIds],
      encounterCooldownUntilMonth: { ...state.encounterCooldownUntilMonth },
      scheduledEncounters: state.scheduledEncounters.map((s) => ({
        encounterId: s.encounterId,
        triggerMonth: s.triggerMonth,
        expiresMonth: s.expiresMonth,
        ...(s.participantId !== undefined ? { participantId: s.participantId } : {}),
        ...(s.sourceEncounterId !== undefined ? { sourceEncounterId: s.sourceEncounterId } : {}),
        ...(s.sourceChoiceId !== undefined ? { sourceChoiceId: s.sourceChoiceId } : {}),
        ...(s.participantPolicy !== undefined ? { participantPolicy: s.participantPolicy } : {})
      })),
      nextEncounterSeq: state.nextEncounterSeq,
      notableChoices: state.notableChoices.map((c) => ({ ...c })),
      lifeLog: state.lifeLog.map((e) =>
        e.kind === "adulthood-reached"
          ? {
              ...e,
              skillsSnapshot: { ...e.skillsSnapshot },
              unlockedOpportunities: [...e.unlockedOpportunities]
            }
          : { ...e }
      ),
      rng: serializeRngStreams(state.rng)
    }
  };
}

export function exportSaveJson(
  state: GameState,
  slotName: string,
  savedAtIso: string
): string {
  const envelope = createSaveEnvelope(state, slotName, savedAtIso);
  return JSON.stringify(envelope, null, 2);
}

function migrateLegacyEnvelopeState(
  state: GameState,
  schemaVersion: number,
  world: LoadedWorld
): GameState {
  if (schemaVersion >= SAVE_SCHEMA_VERSION) {
    if (state.engineVersion !== ENGINE_VERSION) {
      return {
        ...state,
        engineVersion: ENGINE_VERSION,
        migratedFromEngineVersion:
          state.migratedFromEngineVersion ?? state.engineVersion
      };
    }
    return state;
  }

  const migratedFromEngineVersion =
    state.migratedFromEngineVersion ??
    (state.engineVersion !== ENGINE_VERSION ? state.engineVersion : undefined);

  let nextWorldRegions = { ...state.worldRegions };
  if (schemaVersion < 5) {
    for (const reg of world.pack.regions) {
      if (!(reg.id in nextWorldRegions)) {
        nextWorldRegions = {
          ...nextWorldRegions,
          [reg.id]: {
            regionId: asRegionId(reg.id),
            backgroundPopulation: reg.backgroundPopulation,
            economyDemandIndex: 1.0
          }
        };
      }
    }
  }

  let nextOrganizations = { ...state.organizations };
  if (schemaVersion < 5) {
    for (const orgDef of world.pack.organizations) {
      if (!(orgDef.id in nextOrganizations)) {
        nextOrganizations = {
          ...nextOrganizations,
          [orgDef.id]: {
            id: orgDef.id,
            nameKey: orgDef.nameKey,
            regionId: asRegionId(orgDef.regionId),
            origin: orgDef.origin,
            resolution: "active",
            status: "operating",
            capacity: orgDef.capacity,
            knownMemberIds: [],
            anonymousMemberCount: orgDef.initialAnonymousCount,
            classification: orgDef.classification
          }
        };
      }
    }
  }

  // Pre-v5 authored/mentor NPCs may have pointed to hh-origin without being in memberIds
  let nextHouseholds = { ...state.households };
  const nextCharacters = { ...state.characters };
  for (const [id, char] of Object.entries(nextCharacters)) {
    if (id === state.playerId) {
      continue;
    }
    const hh = nextHouseholds[char.householdId];
    if (hh === undefined || !hh.memberIds.includes(char.id) || hh.regionId !== char.regionId) {
      const regDef = world.regionsById.get(char.regionId);
      const npcHh = ensureNpcIndependentHousehold(
        nextHouseholds,
        char.id,
        char.regionId,
        asCents(regDef?.adultMonthlyEssentialCostCents ?? 135000)
      );
      nextHouseholds = { ...npcHh.households };
      nextCharacters[id] = {
        ...char,
        householdId: npcHh.householdId
      };
    }
  }

  return {
    ...state,
    engineVersion: ENGINE_VERSION,
    ...(migratedFromEngineVersion !== undefined ? { migratedFromEngineVersion } : {}),
    characters: nextCharacters,
    households: nextHouseholds,
    worldRegions: nextWorldRegions,
    organizations: nextOrganizations
  };
}

export function restoreGameStateFromEnvelope(
  rawEnvelope: unknown,
  world: LoadedWorld
): ImportSaveResult {
  const header = SaveEnvelopeHeaderSchema.safeParse(rawEnvelope);
  if (!header.success) {
    return { kind: "error", reason: "invalid-format" };
  }
  if (header.data.schemaVersion < 1 || header.data.schemaVersion > SAVE_SCHEMA_VERSION) {
    return { kind: "error", reason: "unsupported-version" };
  }
  if (header.data.worldPackVersion !== world.pack.version) {
    return { kind: "error", reason: "world-pack-mismatch" };
  }
  const expectedLegacyEngineVersion = LEGACY_ENGINE_VERSION_BY_SCHEMA.get(header.data.schemaVersion);
  const recognizedLateSchema5 =
    header.data.schemaVersion === 5 &&
    header.data.engineVersion === LEGACY_SCHEMA5_ENGINE_VERSION &&
    hasRecognizedLateSchema5Shape(rawEnvelope);
  const compatiblePriorEngineVersions =
    COMPATIBLE_PRIOR_ENGINE_VERSIONS_BY_SCHEMA.get(header.data.schemaVersion);
  if (
    (header.data.schemaVersion < 5 &&
      header.data.engineVersion !== expectedLegacyEngineVersion) ||
    (header.data.schemaVersion >= 5 &&
      header.data.engineVersion !== ENGINE_VERSION &&
      !recognizedLateSchema5 &&
      !compatiblePriorEngineVersions?.has(header.data.engineVersion))
  ) {
    return { kind: "error", reason: "engine-version-mismatch" };
  }

  const parsed = SaveEnvelopeSchema.safeParse(rawEnvelope);
  if (!parsed.success) {
    return { kind: "error", reason: "invalid-format" };
  }
  const env = parsed.data;
  if (env.rngAlgorithm !== RNG_ALGORITHM_VERSION) {
    return { kind: "error", reason: "unsupported-version" };
  }
  if (env.worldPackVersion !== world.pack.version || env.state.worldPackVersion !== world.pack.version) {
    return { kind: "error", reason: "world-pack-mismatch" };
  }

  const rawState = env.state;
  if (
    env.seed !== rawState.seed ||
    env.engineVersion !== rawState.engineVersion ||
    !(rawState.playerId in rawState.characters)
  ) {
    return { kind: "error", reason: "invalid-format" };
  }

  for (const trigId of rawState.triggeredEncounterIds) {
    if (!world.encountersById.has(trigId)) {
      return { kind: "error", reason: "invalid-format" };
    }
  }
  for (const cooldownEncId of Object.keys(rawState.encounterCooldownUntilMonth)) {
    if (!world.encountersById.has(cooldownEncId)) {
      return { kind: "error", reason: "invalid-format" };
    }
  }
  for (const sched of rawState.scheduledEncounters) {
    if (!world.encountersById.has(sched.encounterId)) {
      return { kind: "error", reason: "invalid-format" };
    }
  }

  let rng;
  try {
    rng = deserializeRngStreams(rawState.rng);
  } catch {
    return { kind: "error", reason: "invalid-format" };
  }

  try {
    const characters: Record<string, Character> = {};
    for (const [id, char] of Object.entries(rawState.characters)) {
      if (!(char.householdId in rawState.households) || !world.regionsById.has(char.regionId)) {
        return { kind: "error", reason: "invalid-format" };
      }
      if (char.training !== null && !world.trainingProgramsById.has(char.training.programId)) {
        return { kind: "error", reason: "invalid-format" };
      }
      characters[id] = {
        id: asCharacterId(char.id),
        name: char.name,
        birthMonth: asMonthIndex(char.birthMonth),
        origin: char.origin,
        resolution: char.resolution,
        lastUpdatedMonth: asMonthIndex(char.lastUpdatedMonth),
        survival:
          char.survival.kind === "alive"
            ? { kind: "alive" }
            : {
                kind: "deceased",
                deathMonth: asMonthIndex(char.survival.deathMonth),
                causeKey: char.survival.causeKey
              },
        health: {
          ...char.health,
          monthlyMedicalCostCents: asCents(char.health.monthlyMedicalCostCents)
        },
        regionId: asRegionId(char.regionId),
        householdId: asHouseholdId(char.householdId),
        birthContext: toBirthContext(char.birthContext),
        carePlacement: toCarePlacement(char.carePlacement),
        educationStage: char.educationStage,
        housingTier: char.housingTier,
        employment: toEmploymentStatus(char.employment),
        cashCents: asCents(char.cashCents),
        savingsAssetsCents: asCents(char.savingsAssetsCents),
        arrearsCents: asCents(char.arrearsCents),
        debts: char.debts.map(toDebtContract),
        credentials: char.credentials,
        training:
          char.training !== null
            ? {
                programId: char.training.programId,
                remainingMonths: char.training.remainingMonths,
                monthlyTuitionCents: asCents(char.training.monthlyTuitionCents),
                missedPaymentMonths: char.training.missedPaymentMonths
              }
            : null,
        business:
          char.business !== null
            ? {
                id: char.business.id,
                nameKey: char.business.nameKey,
                cashCents: asCents(char.business.cashCents),
                monthlyBaseRevenueCents: asCents(char.business.monthlyBaseRevenueCents),
                monthlyOperatingCostCents: asCents(char.business.monthlyOperatingCostCents),
                active: char.business.active
              }
            : null,
        benefits: char.benefits,
        legalRecordCount: char.legalRecordCount,
        incarceratedMonthsRemaining: char.incarceratedMonthsRemaining,
        attributes: char.attributes,
        skills: char.skills,
        guardianIds: char.guardianIds.map(asCharacterId)
      };
    }

    const households: Record<string, Household> = {};
    for (const [id, hh] of Object.entries(rawState.households)) {
      if (!world.regionsById.has(hh.regionId)) {
        return { kind: "error", reason: "invalid-format" };
      }
      households[id] = {
        id: asHouseholdId(hh.id),
        regionId: asRegionId(hh.regionId),
        housingTypeKey: hh.housingTypeKey,
        memberIds: hh.memberIds.map(asCharacterId),
        guardianIds: hh.guardianIds.map(asCharacterId),
        cashCents: asCents(hh.cashCents),
        arrearsCents: asCents(hh.arrearsCents),
        monthlyIncomeCents: asCents(hh.monthlyIncomeCents),
        monthlyEssentialCostCents: asCents(hh.monthlyEssentialCostCents)
      };
    }

    const worldRegions: Record<string, RegionState> = {};
    for (const [id, reg] of Object.entries(rawState.worldRegions)) {
      if (!world.regionsById.has(reg.regionId)) {
        return { kind: "error", reason: "invalid-format" };
      }
      worldRegions[id] = {
        regionId: asRegionId(reg.regionId),
        backgroundPopulation: reg.backgroundPopulation,
        economyDemandIndex: reg.economyDemandIndex
      };
    }

    const organizations: Record<string, Organization> = {};
    for (const [id, org] of Object.entries(rawState.organizations)) {
      if (!world.regionsById.has(org.regionId)) {
        return { kind: "error", reason: "invalid-format" };
      }
      organizations[id] = {
        id: org.id,
        nameKey: org.nameKey,
        regionId: asRegionId(org.regionId),
        origin: org.origin,
        resolution: org.resolution,
        status: org.status,
        capacity: org.capacity,
        knownMemberIds: org.knownMemberIds.map(asCharacterId),
        anonymousMemberCount: org.anonymousMemberCount,
        classification: org.classification
      };
    }

    const appliedShocks: SharedShockRecord[] = rawState.appliedShocks.map((s) => ({
      shockId: s.shockId,
      kind: s.kind,
      regionId: asRegionId(s.regionId),
      month: asMonthIndex(s.month),
      householdCostDeltaCents: asCents(s.householdCostDeltaCents)
    }));

    const relationships: Relationship[] = rawState.relationships.map((r) => ({
      id: r.id,
      fromId: asCharacterId(r.fromId),
      toId: asCharacterId(r.toId),
      kind: r.kind,
      closeness: r.closeness,
      trust: r.trust,
      lastInteractionMonth: asMonthIndex(r.lastInteractionMonth),
      ...(r.knownSurvival !== undefined ? { knownSurvival: r.knownSurvival } : {}),
      ...(r.lastObservedMonth !== undefined
        ? { lastObservedMonth: asMonthIndex(r.lastObservedMonth) }
        : {})
    }));

    let phase: GamePhase;
    if (rawState.phase.kind === "advancing") {
      phase = { kind: "advancing" };
    } else if (rawState.phase.kind === "awaiting-choice") {
      const enc = rawState.phase.encounter;
      const def = world.encountersById.get(enc.encounterId);
      if (def === undefined) {
        return { kind: "error", reason: "invalid-format" };
      }
      for (const choiceId of enc.availableChoiceIds) {
        if (!def.choices.some((c) => c.id === choiceId)) {
          return { kind: "error", reason: "invalid-format" };
        }
      }
      for (const locked of enc.unavailableChoices) {
        if (!def.choices.some((c) => c.id === locked.choiceId)) {
          return { kind: "error", reason: "invalid-format" };
        }
      }
      phase = {
        kind: "awaiting-choice",
        encounter: {
          instanceId: asEncounterInstanceId(enc.instanceId),
          encounterId: asEncounterId(enc.encounterId),
          presentedMonth: asMonthIndex(enc.presentedMonth),
          narrativeKey: enc.narrativeKey,
          participantIds: enc.participantIds.map(asCharacterId),
          availableChoiceIds: enc.availableChoiceIds.map(asChoiceId),
          unavailableChoices: enc.unavailableChoices.map((u) => ({
            choiceId: asChoiceId(u.choiceId),
            reasonKey: u.reasonKey
          })),
          ...(enc.sourceEncounterId !== undefined
            ? { sourceEncounterId: asEncounterId(enc.sourceEncounterId) }
            : {}),
          ...(enc.sourceChoiceId !== undefined ? { sourceChoiceId: asChoiceId(enc.sourceChoiceId) } : {})
        }
      };
    } else {
      const s = rawState.phase.summary;
      const summary: LifeSummary = {
        playerName: s.playerName,
        birthMonth: asMonthIndex(s.birthMonth),
        deathMonth: asMonthIndex(s.deathMonth),
        ageYearsAtDeath: s.ageYearsAtDeath,
        ageMonthsAtDeath: s.ageMonthsAtDeath,
        causeKey: s.causeKey,
        regionId: asRegionId(s.regionId),
        birthContext: toBirthContext(s.birthContext),
        reachedAdulthood: s.reachedAdulthood,
        finalEducationStage: s.finalEducationStage,
        finalHousingTier: s.finalHousingTier,
        finalEmployment: toEmploymentStatus(s.finalEmployment),
        finalCashCents: asCents(s.finalCashCents),
        finalSavingsAssetsCents: asCents(s.finalSavingsAssetsCents),
        finalDebtRemainingCents: asCents(s.finalDebtRemainingCents),
        finalHouseholdCashCents: asCents(s.finalHouseholdCashCents),
        finalArrearsCents: asCents(s.finalArrearsCents),
        credentialsCount: s.credentialsCount,
        legalRecordCount: s.legalRecordCount,
        relationshipCount: s.relationshipCount,
        ...(s.livingRelationshipCount !== undefined
          ? { livingRelationshipCount: s.livingRelationshipCount }
          : {}),
        resolvedEncounterCount: s.resolvedEncounterCount,
        ...(s.finalLifeFocus !== undefined ? { finalLifeFocus: s.finalLifeFocus } : {}),
        ...(s.closeRelationshipCount !== undefined
          ? { closeRelationshipCount: s.closeRelationshipCount }
          : {}),
        ...(s.lifeActionCounts !== undefined ? { lifeActionCounts: s.lifeActionCounts } : {}),
        notableChoices: s.notableChoices.map((c) => ({
          month: asMonthIndex(c.month),
          encounterId: asEncounterId(c.encounterId),
          choiceId: asChoiceId(c.choiceId),
          outcomeKey: c.outcomeKey
        }))
      };
      phase = { kind: "ended", summary };
    }

    const baseState: GameState = {
      engineVersion: rawState.engineVersion,
      worldPackVersion: rawState.worldPackVersion,
      ...(env.migratedFromEngineVersion !== undefined
        ? { migratedFromEngineVersion: env.migratedFromEngineVersion }
        : {}),
      seed: rawState.seed,
      currentMonth: asMonthIndex(rawState.currentMonth),
      phase,
      policy: rawState.policy,
      playerId: asCharacterId(rawState.playerId),
      characters,
      households,
      worldRegions,
      organizations,
      appliedShocks,
      relationships,
      adulthoodSummaryEmitted: rawState.adulthoodSummaryEmitted,
      lastJobSearchMonth:
        rawState.lastJobSearchMonth !== null ? asMonthIndex(rawState.lastJobSearchMonth) : null,
      discretionaryHoursUsedThisMonth: rawState.discretionaryHoursUsedThisMonth,
      triggeredEncounterIds: rawState.triggeredEncounterIds,
      encounterCooldownUntilMonth: Object.fromEntries(
        Object.entries(rawState.encounterCooldownUntilMonth).map(([k, v]) => [k, asMonthIndex(v)])
      ),
      scheduledEncounters: rawState.scheduledEncounters.map((s) => ({
        encounterId: asEncounterId(s.encounterId),
        triggerMonth: asMonthIndex(s.triggerMonth),
        expiresMonth: asMonthIndex(s.expiresMonth),
        ...(s.participantId !== undefined ? { participantId: asCharacterId(s.participantId) } : {}),
        ...(s.sourceEncounterId !== undefined
          ? { sourceEncounterId: asEncounterId(s.sourceEncounterId) }
          : {}),
        ...(s.sourceChoiceId !== undefined ? { sourceChoiceId: asChoiceId(s.sourceChoiceId) } : {}),
        ...(s.participantPolicy !== undefined ? { participantPolicy: s.participantPolicy } : {})
      })),
      nextEncounterSeq: rawState.nextEncounterSeq,
      notableChoices: rawState.notableChoices.map((c) => ({
        month: asMonthIndex(c.month),
        encounterId: asEncounterId(c.encounterId),
        choiceId: asChoiceId(c.choiceId),
        outcomeKey: c.outcomeKey
      })),
      lifeLog: rawState.lifeLog.map(toDomainEvent),
      rng
    };

    const migratedState = migrateLegacyEnvelopeState(baseState, env.schemaVersion, world);
    const violations = validateGameState(migratedState, world);
    if (violations.length > 0) {
      return { kind: "error", reason: "invalid-format" };
    }

    return {
      kind: "ok",
      state: migratedState,
      slotName: env.slotName,
      savedAtIso: env.savedAtIso,
      ...(env.schemaVersion < SAVE_SCHEMA_VERSION
        ? { migratedFromSchemaVersion: env.schemaVersion }
        : {}),
      crossEngineVersion: migratedState.migratedFromEngineVersion !== undefined
    };
  } catch {
    return { kind: "error", reason: "invalid-format" };
  }
}

export function importSaveJson(rawJson: string, world: LoadedWorld): ImportSaveResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { kind: "error", reason: "invalid-format" };
  }
  return restoreGameStateFromEnvelope(parsed, world);
}
