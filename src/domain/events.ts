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
import type { BirthContext } from "./character.js";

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
      savingsFocus: "balanced" | "frugal";
    }>
  | Readonly<{
      kind: "died";
      month: MonthIndex;
      ageMonths: number;
      causeKey: string;
    }>;

export type ActiveEncounter = Readonly<{
  instanceId: EncounterInstanceId;
  encounterId: EncounterId;
  presentedMonth: MonthIndex;
  narrativeKey: string;
  participantIds: readonly CharacterId[];
  availableChoiceIds: readonly ChoiceId[];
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
  finalCashCents: Cents;
  finalHouseholdCashCents: Cents;
  resolvedEncounterCount: number;
  notableChoices: readonly Readonly<{
    month: MonthIndex;
    encounterId: EncounterId;
    choiceId: ChoiceId;
    outcomeKey: string;
  }>[];
}>;
