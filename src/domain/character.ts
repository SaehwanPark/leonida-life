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

export type EducationStage =
  | "none"
  | "preschool"
  | "elementary"
  | "middle"
  | "high"
  | "graduated"
  | "left-early";

export type HousingTier =
  | "shared-room"
  | "studio-rental"
  | "one-bedroom"
  | "owned-home";

export type EmploymentStatus =
  | Readonly<{ kind: "unemployed" }>
  | Readonly<{
      kind: "employed";
      occupationId: string;
      employerNameKey: string;
      employerOrgId?: string;
      monthlyWageCents: Cents;
      startedMonth: MonthIndex;
    }>
  | Readonly<{
      kind: "retired";
      retiredMonth: MonthIndex;
      monthlyPensionCents: Cents;
    }>;

export type CarePlacement =
  | Readonly<{ kind: "family" }>
  | Readonly<{
      kind: "out-of-home-care";
      careType: CareType;
      enteredMonth: MonthIndex;
    }>
  | Readonly<{
      kind: "independent-adult";
      exitedMonth: MonthIndex;
      hadOutOfHomeCare: boolean;
    }>;

export type DebtContract = Readonly<{
  id: string;
  lenderKey: string;
  principalCents: Cents;
  remainingCents: Cents;
  monthlyInterestBps: number;
  minimumMonthlyPaymentCents: Cents;
  missedMonths: number;
  status: "active" | "paid" | "defaulted";
}>;

export type TrainingEnrollment = Readonly<{
  programId: string;
  remainingMonths: number;
  monthlyTuitionCents: Cents;
  missedPaymentMonths?: number;
}>;

export type SmallBusiness = Readonly<{
  id: string;
  nameKey: string;
  cashCents: Cents;
  monthlyBaseRevenueCents: Cents;
  monthlyOperatingCostCents: Cents;
  active: boolean;
}>;

export type BenefitsState = Readonly<{
  foodAssistanceActive: boolean;
  healthSubsidyActive: boolean;
  independentLivingSupportActive: boolean;
}>;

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
    }>
  | Readonly<{
      kind: "general-population";
      originRegionId: RegionId;
    }>;

export type SurvivalState =
  | Readonly<{ kind: "alive" }>
  | Readonly<{
      kind: "deceased";
      deathMonth: MonthIndex;
      causeKey: string;
    }>;

export type HealthConditionKind = "healthy" | "acute-illness" | "chronic-strain";

export type HealthState = Readonly<{
  condition: HealthConditionKind;
  functionalCapacity: number;
  recoveryMonthsRemaining: number;
  monthlyMedicalCostCents: Cents;
}>;

export type CharacterAttributes = Readonly<{
  problemSolving: number;
  practical: number;
  social: number;
  selfRegulation: number;
  physical: number;
  creativity: number;
}>;

export type RelationshipKind =
  | "parent"
  | "guardian"
  | "sibling"
  | "friend"
  | "mentor"
  | "acquaintance"
  | "partner"
  | "spouse"
  | "child"
  | "coworker";

export type Relationship = Readonly<{
  id: string;
  fromId: CharacterId;
  toId: CharacterId;
  kind: RelationshipKind;
  closeness: number;
  trust: number;
  lastInteractionMonth: MonthIndex;
  knownSurvival?: "alive" | "deceased";
  lastObservedMonth?: MonthIndex;
}>;

export type Character = Readonly<{
  id: CharacterId;
  name: string;
  birthMonth: MonthIndex;
  origin: Origin;
  resolution: Resolution;
  lastUpdatedMonth: MonthIndex;
  survival: SurvivalState;
  health: HealthState;
  regionId: RegionId;
  householdId: HouseholdId;
  birthContext: BirthContext;
  carePlacement: CarePlacement;
  educationStage: EducationStage;
  housingTier: HousingTier;
  employment: EmploymentStatus;
  cashCents: Cents;
  savingsAssetsCents: Cents;
  arrearsCents: Cents;
  debts: readonly DebtContract[];
  credentials: readonly string[];
  training: TrainingEnrollment | null;
  business: SmallBusiness | null;
  benefits: BenefitsState;
  legalRecordCount: number;
  incarceratedMonthsRemaining: number;
  attributes: CharacterAttributes;
  skills: Readonly<Record<string, number>>;
  guardianIds: readonly CharacterId[];
}>;

export type Household = Readonly<{
  id: HouseholdId;
  regionId: RegionId;
  housingTypeKey: string;
  memberIds: readonly CharacterId[];
  guardianIds: readonly CharacterId[];
  cashCents: Cents;
  arrearsCents: Cents;
  monthlyIncomeCents: Cents;
  monthlyEssentialCostCents: Cents;
}>;
