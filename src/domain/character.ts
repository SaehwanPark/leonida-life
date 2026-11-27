import type {
  Cents,
  CharacterId,
  HouseholdId,
  MonthIndex,
  Origin,
  RegionId,
  Resolution
} from "./types.js";

export type CareType = "foster" | "kinship" | "residential";
export type OrphanStatus = "not-orphan" | "single-parent-deceased" | "both-parents-deceased";

export type BirthContext =
  | Readonly<{
      kind: "family";
      stratumId: string;
      fpgYear: number;
      familySize: number;
      fpgThresholdCents: Cents;
      annualHouseholdIncomeCents: Cents;
    }>
  | Readonly<{
      kind: "out-of-home-care";
      stratumId: string;
      careType: CareType;
      orphanStatus: OrphanStatus;
    }>;

export type SurvivalState =
  | Readonly<{ kind: "alive" }>
  | Readonly<{
      kind: "deceased";
      deathMonth: MonthIndex;
      causeKey: string;
    }>;

export type CharacterAttributes = Readonly<{
  problemSolving: number;
  practical: number;
  social: number;
  selfRegulation: number;
  physical: number;
  creativity: number;
}>;

export type Character = Readonly<{
  id: CharacterId;
  name: string;
  birthMonth: MonthIndex;
  origin: Origin;
  resolution: Resolution;
  survival: SurvivalState;
  regionId: RegionId;
  householdId: HouseholdId;
  birthContext: BirthContext;
  cashCents: Cents;
  attributes: CharacterAttributes;
  skills: Readonly<Record<string, number>>;
  guardianIds: readonly CharacterId[];
}>;

export type Household = Readonly<{
  id: HouseholdId;
  regionId: RegionId;
  memberIds: readonly CharacterId[];
  guardianIds: readonly CharacterId[];
  cashCents: Cents;
  monthlyIncomeCents: Cents;
  monthlyEssentialCostCents: Cents;
}>;
