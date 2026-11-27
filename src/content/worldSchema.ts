import { z } from "zod";

export const EvidenceClassificationSchema = z.enum([
  "canon",
  "inferred",
  "empirical",
  "designed"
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
  classification: EvidenceClassificationSchema,
  monthlyEssentialCostCents: z.number().int().min(0),
  annualMortalityByAgeBand: z.array(AgeMortalityBandSchema).min(1)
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
  annualIncomeRatioToFpg: z.number().min(-0.5).lt(1.0),
  guardianMonthlyIncomeCents: z.number().int().min(0),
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
  monthlySupportCents: z.number().int().min(0),
  initialHouseholdCashCents: z.number().int().min(0),
  classification: EvidenceClassificationSchema
});

export const BirthStratumSchema = z.discriminatedUnion("originKind", [
  FamilyBirthStratumSchema,
  OutOfHomeCareBirthStratumSchema
]);

export const EncounterOutcomeDefinitionSchema = z.object({
  id: z.string().min(1),
  weight: z.number().positive(),
  outcomeKey: z.string().min(1),
  cashDeltaCents: z.number().int(),
  skillDelta: z
    .object({
      skillId: z.string().min(1),
      amount: z.number().min(-1).max(1)
    })
    .optional()
});

export const EncounterChoiceDefinitionSchema = z.object({
  id: z.string().min(1),
  labelKey: z.string().min(1),
  minCashCents: z.number().int().min(0).optional(),
  outcomes: z.array(EncounterOutcomeDefinitionSchema).min(1)
});

export const EncounterDefinitionSchema = z.object({
  id: z.string().min(1),
  scope: z.enum(["personal", "household", "regional"]),
  minAgeMonths: z.number().int().min(0),
  maxAgeMonthsInclusive: z.number().int().min(0),
  monthlyProbability: z.number().gt(0).lte(1),
  repeat: z.enum(["once-per-character", "repeatable"]),
  narrativeKey: z.string().min(1),
  choices: z.array(EncounterChoiceDefinitionSchema).min(1),
  classification: EvidenceClassificationSchema
}).refine((enc) => enc.minAgeMonths <= enc.maxAgeMonthsInclusive, {
  message: "minAgeMonths must be <= maxAgeMonthsInclusive"
});

export const WorldPackSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  baseBirthYear: z.number().int().min(1950).max(2050),
  baseBirthMonth: z.number().int().min(1).max(12),
  fpgGuidelines: FpgGuidelineSchema,
  regions: z.array(RegionDefinitionSchema).min(1),
  birthStrata: z.array(BirthStratumSchema).min(1),
  namePool: z.object({
    givenNames: z.array(z.string().min(1)).min(1),
    familyNames: z.array(z.string().min(1)).min(1)
  }),
  encounters: z.array(EncounterDefinitionSchema).min(1)
});

export const KoreanCatalogSchema = z.record(z.string().min(1), z.string().min(1));

export type WorldPackData = z.infer<typeof WorldPackSchema>;
export type RegionDefinition = z.infer<typeof RegionDefinitionSchema>;
export type BirthStratum = z.infer<typeof BirthStratumSchema>;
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
