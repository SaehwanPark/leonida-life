import { z } from "zod";
import { EvidenceClassificationSchema } from "./worldSchema.js";

export const CalibrationArtifactSchema = z.object({
  calibrationVersion: z.string().min(1),
  sourceManifestSha256: z.string().regex(/^[0-9a-f]{64}$/),
  mortalitySourceSha256: z.string().regex(/^[0-9a-f]{64}$/),
  fpgGuidelines: z.object({
    year: z.number().int(),
    baseCents: z.number().int().positive(),
    perAdditionalPersonCents: z.number().int().nonnegative(),
    classification: EvidenceClassificationSchema,
    thresholdsByFamilySize: z
      .array(
        z.object({
          familySize: z.number().int().positive(),
          fpgThresholdCents: z.number().int().positive(),
          classification: EvidenceClassificationSchema
        })
      )
      .min(1)
  }),
  mortalityBaseline: z.object({
    classification: EvidenceClassificationSchema,
    gameCalibrationClassification: EvidenceClassificationSchema,
    officialPublishedLifeExpectancyYears: z.number().positive(),
    empiricalSingleYearLifeExpectancyYears: z.number().positive(),
    empiricalLifeExpectancyYears: z.number().positive(),
    analyticalLifeExpectancyYears: z.number().positive(),
    bands: z
      .array(
        z.object({
          minAgeYears: z.number().int().min(0),
          maxAgeYearsInclusive: z.number().int().min(0),
          empiricalAnnualProb: z.number().min(0).max(1),
          leonidaAdjustment: z.number(),
          calibratedAnnualProb: z.number().min(0).max(1),
          causeKey: z.string().min(1)
        })
      )
      .min(1)
  }),
  regionalBaselines: z
    .array(
      z.object({
        regionId: z.string().min(1),
        empiricalAdultMonthlyCostCents: z.number().int().positive(),
        leonidaAdjustmentCents: z.number().int(),
        calibratedAdultMonthlyCostCents: z.number().int().positive(),
        birthShare: z.number().min(0).max(1),
        classification: EvidenceClassificationSchema
      })
    )
    .min(1),
  validationTargets: z.object({
    cohortSampleSize: z.number().int().positive(),
    maxIneligibleFamilyStarts: z.number().int().min(0),
    fosterStratumTargetWeight: z.number().min(0).max(1),
    fosterStratum99PctCountRange: z.tuple([z.number().int(), z.number().int()]),
    expectedLifeExpectancyYears: z.number().positive(),
    lifeExpectancyToleranceYears: z.number().positive()
  })
});

export type CalibrationArtifact = z.infer<typeof CalibrationArtifactSchema>;
