import type {
  Cents,
  CharacterId,
  EvidenceClassification,
  MonthIndex,
  Origin,
  RegionId,
  Resolution
} from "./types.js";

export type OrganizationStatus = "operating" | "closed";

export type Organization = Readonly<{
  id: string;
  nameKey: string;
  regionId: RegionId;
  origin: Origin;
  resolution: Resolution;
  status: OrganizationStatus;
  capacity: number;
  knownMemberIds: readonly CharacterId[];
  anonymousMemberCount: number;
  classification: EvidenceClassification;
}>;

export type RegionState = Readonly<{
  regionId: RegionId;
  backgroundPopulation: number;
  economyDemandIndex: number;
}>;

export type SharedShockKind = "hurricane" | "recession" | "tourism-boom";

export type SharedShockRecord = Readonly<{
  shockId: string;
  kind: SharedShockKind;
  regionId: RegionId;
  month: MonthIndex;
  householdCostDeltaCents: Cents;
}>;
