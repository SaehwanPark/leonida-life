import { z } from "zod";

export const EvidenceClassificationSchema = z.enum([
  "canon",
  "inferred",
  "empirical",
  "designed"
]);

export const RelationshipKindSchema = z.enum([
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
]);

export const AgeMortalityBandSchema = z
  .object({
    minAgeYears: z.number().int().min(0).max(120),
    maxAgeYearsInclusive: z.number().int().min(0).max(120),
    annualProbability: z.number().min(0).max(1),
    causeKey: z.string().min(1),
    classification: EvidenceClassificationSchema
  })
  .refine((band) => band.minAgeYears <= band.maxAgeYearsInclusive, {
    message: "minAgeYears must be <= maxAgeYearsInclusive"
  });

export const RegionDefinitionSchema = z.object({
  id: z.string().min(1),
  nameKey: z.string().min(1),
  descriptionKey: z.string().min(1),
  classification: EvidenceClassificationSchema,
  backgroundPopulation: z.number().int().positive(),
  monthlyEssentialCostCents: z.number().int().min(0),
  adultMonthlyEssentialCostCents: z.number().int().min(0),
  annualMortalityByAgeBand: z.array(AgeMortalityBandSchema).min(1)
});

export const RegionRouteSchema = z.object({
  id: z.string().min(1),
  fromRegionId: z.string().min(1),
  toRegionId: z.string().min(1),
  moveCostCents: z.number().int().min(0),
  travelHours: z.number().positive(),
  classification: EvidenceClassificationSchema
});

export const EducationStageSchema = z.enum([
  "none",
  "preschool",
  "elementary",
  "middle",
  "high",
  "graduated",
  "left-early"
]);

export const OrganizationDefinitionSchema = z
  .object({
    id: z.string().min(1),
    nameKey: z.string().min(1),
    regionId: z.string().min(1),
    origin: z.enum(["canonical", "authored", "procedural"]),
    capacity: z.number().int().positive(),
    initialAnonymousCount: z.number().int().min(0),
    classification: EvidenceClassificationSchema
  })
  .refine((o) => o.initialAnonymousCount <= o.capacity, {
    message: "initialAnonymousCount must be <= capacity"
  });

export const AuthoredNpcDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  birthYear: z.number().int().min(1940).max(2040),
  birthMonth: z.number().int().min(1).max(12),
  regionId: z.string().min(1),
  origin: z.enum(["canonical", "authored"]),
  preCampaignFactKey: z.string().min(1),
  classification: EvidenceClassificationSchema
});

export const SharedShockDefinitionSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["hurricane", "recession", "tourism-boom"]),
  regionIds: z.array(z.string().min(1)).min(1),
  monthlyProbability: z.number().gt(0).lte(1),
  householdCostDeltaCents: z.number().int(),
  demandDelta: z.number().min(-0.5).max(0.5),
  classification: EvidenceClassificationSchema
});

export const FpgGuidelineSchema = z.object({
  year: z.number().int().min(1965).max(2100),
  baseCents: z.number().int().positive(),
  perAdditionalPersonCents: z.number().int().nonnegative(),
  classification: EvidenceClassificationSchema,
  sourceNote: z.string().min(1)
});

const FamilyBirthStratumSchema = z.object({
  id: z.string().min(1),
  weight: z.number().positive(),
  originKind: z.literal("family"),
  regionId: z.string().min(1),
  familySize: z.number().int().min(2).max(12),
  guardianCount: z.union([z.literal(1), z.literal(2)]),
  siblingCountMin: z.number().int().min(0).max(4),
  siblingCountMax: z.number().int().min(0).max(4),
  housingTypeKey: z.string().min(1),
  annualIncomeRatioToFpg: z.number().min(-0.5).lt(1.0),
  guardianMonthlyIncomeCents: z.number().int(),
  initialHouseholdCashCents: z.number().int().min(0),
  classification: EvidenceClassificationSchema
});

const OutOfHomeCareBirthStratumSchema = z.object({
  id: z.string().min(1),
  weight: z.number().positive(),
  originKind: z.literal("out-of-home-care"),
  regionId: z.string().min(1),
  careType: z.enum(["foster", "kinship", "residential"]),
  orphanStatus: z.enum(["not-orphan", "single-parent-deceased", "both-parents-deceased"]),
  housingTypeKey: z.string().min(1),
  monthlySupportCents: z.number().int().min(0),
  initialHouseholdCashCents: z.number().int().min(0),
  classification: EvidenceClassificationSchema
});

export const BirthStratumSchema = z
  .discriminatedUnion("originKind", [
    FamilyBirthStratumSchema,
    OutOfHomeCareBirthStratumSchema
  ])
  .refine(
    (s) => s.originKind !== "family" || s.siblingCountMin <= s.siblingCountMax,
    { message: "siblingCountMin must be <= siblingCountMax" }
  );

export const OccupationDefinitionSchema = z.object({
  id: z.string().min(1),
  titleKey: z.string().min(1),
  employerNameKey: z.string().min(1),
  employerOrgId: z.string().min(1).optional(),
  regionIds: z.array(z.string().min(1)).min(1).optional(),
  monthlyWageCents: z.number().int().positive(),
  requiresHighSchool: z.boolean().optional(),
  requiredCredential: z.string().min(1).optional(),
  requiredSkill: z
    .object({
      skillId: z.string().min(1),
      level: z.number().min(0).max(1)
    })
    .optional(),
  barredByLegalRecord: z.boolean().optional(),
  classification: EvidenceClassificationSchema
});

export const TrainingProgramDefinitionSchema = z.object({
  id: z.string().min(1),
  titleKey: z.string().min(1),
  durationMonths: z.number().int().positive(),
  monthlyTuitionCents: z.number().int().min(0),
  grantedCredential: z.string().min(1),
  skillId: z.string().min(1),
  skillGain: z.number().min(0).max(1),
  classification: EvidenceClassificationSchema
});

export const EncounterOutcomeDefinitionSchema = z.object({
  id: z.string().min(1),
  weight: z.number().positive(),
  outcomeKey: z.string().min(1),
  cashDeltaCents: z.number().int(),
  cashScope: z.enum(["personal", "household"]).optional(),
  arrearsDeltaCents: z.number().int().optional(),
  householdIncomeDeltaCents: z.number().int().optional(),
  skillDelta: z
    .object({
      skillId: z.string().min(1),
      amount: z.number().min(-1).max(1)
    })
    .optional(),
  attributeDelta: z
    .object({
      problemSolving: z.number().min(-1).max(1).optional(),
      practical: z.number().min(-1).max(1).optional(),
      social: z.number().min(-1).max(1).optional(),
      selfRegulation: z.number().min(-1).max(1).optional(),
      physical: z.number().min(-1).max(1).optional(),
      creativity: z.number().min(-1).max(1).optional()
    })
    .optional(),
  introduceMentor: z
    .object({
      mentorId: z.string().min(1),
      name: z.string().min(1),
      skillFocus: z.string().min(1)
    })
    .optional(),
  carePlacementChange: z
    .object({
      careType: z.enum(["foster", "kinship", "residential"]),
      monthlySupportCents: z.number().int().min(0),
      housingTypeKey: z.string().min(1)
    })
    .optional(),
  grantEmployment: z
    .object({
      occupationId: z.string().min(1),
      employerNameKey: z.string().min(1),
      employerOrgId: z.string().min(1).optional(),
      monthlyWageCents: z.number().int().positive()
    })
    .optional(),
  startTrainingProgramId: z.string().min(1).optional(),
  startBusiness: z
    .object({
      nameKey: z.string().min(1),
      initialCashCents: z.number().int().min(0),
      monthlyBaseRevenueCents: z.number().int().positive(),
      monthlyOperatingCostCents: z.number().int().positive()
    })
    .optional(),
  legalPenalty: z
    .object({
      incarceratedMonths: z.number().int().min(0),
      addRecord: z.boolean()
    })
    .optional(),
  setEducationStage: EducationStageSchema.optional(),
  scheduleFollowup: z
    .object({
      encounterId: z.string().min(1),
      delayMonths: z.number().int().min(1).max(120),
      expiresAfterMonths: z.number().int().min(1).max(120).optional(),
      participantPolicy: z.enum(["strict", "rebind"]).optional()
    })
    .optional(),
  relationshipEffect: z
    .object({
      createKind: z.enum(["friend", "partner", "acquaintance"]).optional(),
      newRelationshipKind: RelationshipKindSchema.optional(),
      closenessDelta: z.number().min(-1).max(1).optional(),
      trustDelta: z.number().min(-1).max(1).optional(),
      targetCashDeltaCents: z.number().int().optional(),
      formJointHousehold: z.boolean().optional(),
      haveChild: z.boolean().optional()
    })
    .optional(),
  healthEffect: z
    .object({
      condition: z.enum(["healthy", "acute-illness", "chronic-strain"]).optional(),
      recoveryMonthsDelta: z.number().int().optional()
    })
    .optional()
});

export const EncounterChoiceDefinitionSchema = z.object({
  id: z.string().min(1),
  labelKey: z.string().min(1),
  minCashCents: z.number().int().min(0).optional(),
  cashScope: z.enum(["personal", "household"]).optional(),
  minSkill: z
    .object({
      skillId: z.string().min(1),
      level: z.number().min(0).max(1)
    })
    .optional(),
  outcomes: z.array(EncounterOutcomeDefinitionSchema).min(1)
});

export const EncounterDefinitionSchema = z
  .object({
    id: z.string().min(1),
    scope: z.enum(["personal", "household", "regional"]),
    regionIds: z.array(z.string().min(1)).optional(),
    minAgeMonths: z.number().int().min(0),
    maxAgeMonthsInclusive: z.number().int().min(0),
    monthlyProbability: z.number().gt(0).lte(1),
    weight: z.number().positive().optional(),
    scheduledOnly: z.boolean().optional(),
    cooldownMonths: z.number().int().min(1).max(240).optional(),
    repeat: z.enum(["once-per-character", "repeatable"]),
    requiredSkill: z
      .object({
        skillId: z.string().min(1),
        level: z.number().min(0).max(1)
      })
      .optional(),
    requiredMentor: z.boolean().optional(),
    requiredLivingRelationshipKind: RelationshipKindSchema.optional(),
    requiresUnemployed: z.boolean().optional(),
    requiresEmployment: z.boolean().optional(),
    requiresEducationStages: z.array(EducationStageSchema).min(1).optional(),
    requiresLegalRecord: z.boolean().optional(),
    requiresHealthStrained: z.boolean().optional(),
    narrativeKey: z.string().min(1),
    choices: z.array(EncounterChoiceDefinitionSchema).min(1),
    classification: EvidenceClassificationSchema
  })
  .refine((enc) => enc.minAgeMonths <= enc.maxAgeMonthsInclusive, {
    message: "minAgeMonths must be <= maxAgeMonthsInclusive"
  });

export const WorldPackSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  baseBirthYear: z.number().int().min(1950).max(2050),
  baseBirthMonth: z.number().int().min(1).max(12),
  campaignReferenceYear: z.number().int().min(2020).max(2035),
  fpgGuidelines: FpgGuidelineSchema,
  regions: z.array(RegionDefinitionSchema).min(1),
  routes: z.array(RegionRouteSchema).min(1),
  organizations: z.array(OrganizationDefinitionSchema).min(1),
  authoredNpcs: z.array(AuthoredNpcDefinitionSchema),
  sharedShocks: z.array(SharedShockDefinitionSchema).min(1),
  birthStrata: z.array(BirthStratumSchema).min(1),
  occupations: z.array(OccupationDefinitionSchema).min(1),
  trainingPrograms: z.array(TrainingProgramDefinitionSchema).min(1),
  namePool: z.object({
    givenNames: z.array(z.string().min(1)).min(1),
    familyNames: z.array(z.string().min(1)).min(1)
  }),
  encounters: z.array(EncounterDefinitionSchema).min(1)
});

export const KoreanCatalogSchema = z.record(z.string().min(1), z.string().min(1));

export type WorldPackData = z.infer<typeof WorldPackSchema>;
export type RegionDefinition = z.infer<typeof RegionDefinitionSchema>;
export type RegionRouteDefinition = z.infer<typeof RegionRouteSchema>;
export type OrganizationDefinition = z.infer<typeof OrganizationDefinitionSchema>;
export type AuthoredNpcDefinition = z.infer<typeof AuthoredNpcDefinitionSchema>;
export type SharedShockDefinition = z.infer<typeof SharedShockDefinitionSchema>;
export type BirthStratum = z.infer<typeof BirthStratumSchema>;
export type OccupationDefinition = z.infer<typeof OccupationDefinitionSchema>;
export type TrainingProgramDefinition = z.infer<typeof TrainingProgramDefinitionSchema>;
export type EncounterDefinition = z.infer<typeof EncounterDefinitionSchema>;
export type EncounterChoiceDefinition = z.infer<typeof EncounterChoiceDefinitionSchema>;
export type KoreanCatalog = z.infer<typeof KoreanCatalogSchema>;

export function computeFpgThresholdCents(
  guidelines: z.infer<typeof FpgGuidelineSchema>,
  familySize: number
): number {
  if (!Number.isSafeInteger(familySize) || familySize < 1) {
    throw new RangeError(`familySize must be >= 1, received: ${String(familySize)}`);
  }
  return guidelines.baseCents + (familySize - 1) * guidelines.perAdditionalPersonCents;
}
