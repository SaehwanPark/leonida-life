import type {
  Cents,
  CharacterId,
  ChoiceId,
  EncounterId,
  EncounterInstanceId,
  HouseholdId,
  MonthIndex,
  RegionId
} from "./types.js";
import type {
  BenefitsState,
  BirthContext,
  CarePlacement,
  EducationStage,
  EmploymentStatus,
  HealthState,
  HousingTier,
  RelationshipKind
} from "./character.js";
import type { SharedShockKind } from "./world.js";
import type { ChildhoodActivityFocus } from "../simulation/development.js";

export type CareerFocus = "steady" | "auto-job-search" | "prioritize-training";
export type SavingsFocus = "balanced" | "frugal" | "invest-savings";
export type LifeFocus =
  | "balanced"
  | "family-care"
  | "career-craft"
  | "community-roots"
  | "personal-freedom";

export type LifeActionKind =
  | "negotiate-arrears"
  | "nurture-relationship"
  | "community-engagement"
  | "enjoy-surplus-experience";

export type DomainEvent =
  | Readonly<{
      kind: "born";
      month: MonthIndex;
      characterId: CharacterId;
      householdId: HouseholdId;
      regionId: RegionId;
      birthContext: BirthContext;
    }>
  | Readonly<{
      kind: "month-advanced";
      month: MonthIndex;
      ageMonths: number;
      householdCashCents: Cents;
      personalCashCents: Cents;
    }>
  | Readonly<{
      kind: "adulthood-reached";
      month: MonthIndex;
      ageMonths: number;
      educationStage: EducationStage;
      personalCashCents: Cents;
      householdCashCents: Cents;
      skillsSnapshot: Readonly<Record<string, number>>;
      unlockedOpportunities: readonly string[];
    }>
  | Readonly<{
      kind: "arrears-incurred";
      month: MonthIndex;
      scope: "household" | "personal";
      shortfallCents: Cents;
      totalArrearsCents: Cents;
    }>
  | Readonly<{
      kind: "household-shock";
      month: MonthIndex;
      shockType: "guardian-job-loss" | "guardian-rehired" | "rent-increase" | "guardian-died";
      incomeDeltaCents: Cents;
      costDeltaCents: Cents;
    }>
  | Readonly<{
      kind: "shared-shock";
      month: MonthIndex;
      shockId: string;
      shockKind: SharedShockKind;
      regionId: RegionId;
      householdCostDeltaCents: Cents;
    }>
  | Readonly<{
      kind: "region-moved";
      month: MonthIndex;
      fromRegionId: RegionId;
      toRegionId: RegionId;
      moveCostCents: Cents;
    }>
  | Readonly<{
      kind: "organization-closed";
      month: MonthIndex;
      organizationId: string;
      nameKey: string;
      affectedPlayer: boolean;
    }>
  | Readonly<{
      kind: "organization-reopened";
      month: MonthIndex;
      organizationId: string;
      nameKey: string;
    }>
  | Readonly<{
      kind: "education-changed";
      month: MonthIndex;
      stage: EducationStage;
      reason: "household-hardship" | "health-strain" | "ged-completed";
    }>
  | Readonly<{
      kind: "care-placement-changed";
      month: MonthIndex;
      carePlacement: CarePlacement;
      newHouseholdId: HouseholdId;
    }>
  | Readonly<{
      kind: "mentor-met";
      month: MonthIndex;
      mentorId: CharacterId;
      mentorName: string;
      skillFocus: string;
    }>
  | Readonly<{
      kind: "employment-changed";
      month: MonthIndex;
      status: EmploymentStatus;
    }>
  | Readonly<{
      kind: "job-search-failed";
      month: MonthIndex;
    }>
  | Readonly<{
      kind: "training-started";
      month: MonthIndex;
      programId: string;
    }>
  | Readonly<{
      kind: "training-completed";
      month: MonthIndex;
      programId: string;
      credentialId: string;
    }>
  | Readonly<{
      kind: "training-interrupted";
      month: MonthIndex;
      programId: string;
      reason: "incarcerated" | "unpaid-tuition";
    }>
  | Readonly<{
      kind: "debt-taken";
      month: MonthIndex;
      debtId: string;
      principalCents: Cents;
    }>
  | Readonly<{
      kind: "debt-defaulted";
      month: MonthIndex;
      debtId: string;
      remainingCents: Cents;
    }>
  | Readonly<{
      kind: "housing-changed";
      month: MonthIndex;
      tier: HousingTier;
      reason?: "voluntary" | "eviction";
    }>
  | Readonly<{
      kind: "benefits-updated";
      month: MonthIndex;
      benefits: BenefitsState;
    }>
  | Readonly<{
      kind: "business-started";
      month: MonthIndex;
      nameKey: string;
    }>
  | Readonly<{
      kind: "business-closed";
      month: MonthIndex;
      nameKey: string;
    }>
  | Readonly<{
      kind: "legal-outcome";
      month: MonthIndex;
      incarceratedMonths: number;
      recordAdded: boolean;
    }>
  | Readonly<{
      kind: "encounter-presented";
      month: MonthIndex;
      encounterId: EncounterId;
      instanceId: EncounterInstanceId;
      narrativeKey: string;
    }>
  | Readonly<{
      kind: "choice-resolved";
      month: MonthIndex;
      encounterId: EncounterId;
      instanceId: EncounterInstanceId;
      choiceId: ChoiceId;
      outcomeKey: string;
      cashDeltaCents: Cents;
    }>
  | Readonly<{
      kind: "policy-changed";
      month: MonthIndex;
      savingsFocus: SavingsFocus;
      activityFocus: ChildhoodActivityFocus;
      careerFocus: CareerFocus;
      lifeFocus?: LifeFocus;
    }>
  | Readonly<{
      kind: "life-action-taken";
      month: MonthIndex;
      actionKind: LifeActionKind;
      targetId?: CharacterId;
      targetName?: string;
      cashDeltaCents: Cents;
      arrearsReliefCents?: Cents;
      summaryKey: string;
    }>
  | Readonly<{
      kind: "died";
      month: MonthIndex;
      ageMonths: number;
      causeKey: string;
    }>
  | Readonly<{
      kind: "npc-died";
      month: MonthIndex;
      characterId: CharacterId;
      name: string;
      causeKey: string;
    }>
  | Readonly<{
      kind: "relationship-updated";
      month: MonthIndex;
      targetId: CharacterId;
      targetName: string;
      relationshipKind: RelationshipKind;
    }>
  | Readonly<{
      kind: "health-changed";
      month: MonthIndex;
      characterId: CharacterId;
      characterName: string;
      health: HealthState;
    }>;

export type UnavailableChoice = Readonly<{
  choiceId: ChoiceId;
  reasonKey: string;
}>;

export type ActiveEncounter = Readonly<{
  instanceId: EncounterInstanceId;
  encounterId: EncounterId;
  presentedMonth: MonthIndex;
  narrativeKey: string;
  participantIds: readonly CharacterId[];
  availableChoiceIds: readonly ChoiceId[];
  unavailableChoices: readonly UnavailableChoice[];
  sourceEncounterId?: EncounterId;
  sourceChoiceId?: ChoiceId;
}>;

export type LifeSummary = Readonly<{
  playerName: string;
  birthMonth: MonthIndex;
  deathMonth: MonthIndex;
  ageYearsAtDeath: number;
  ageMonthsAtDeath: number;
  causeKey: string;
  regionId: RegionId;
  birthContext: BirthContext;
  reachedAdulthood: boolean;
  finalEducationStage: EducationStage;
  finalHousingTier: HousingTier;
  finalEmployment: EmploymentStatus;
  finalCashCents: Cents;
  finalSavingsAssetsCents: Cents;
  finalDebtRemainingCents: Cents;
  finalHouseholdCashCents: Cents;
  finalArrearsCents: Cents;
  credentialsCount: number;
  legalRecordCount: number;
  relationshipCount: number;
  livingRelationshipCount?: number;
  resolvedEncounterCount: number;
  finalLifeFocus?: LifeFocus;
  closeRelationshipCount?: number;
  lifeActionCounts?: Readonly<Record<LifeActionKind, number>>;
  notableChoices: readonly Readonly<{
    month: MonthIndex;
    encounterId: EncounterId;
    choiceId: ChoiceId;
    outcomeKey: string;
  }>[];
}>;
