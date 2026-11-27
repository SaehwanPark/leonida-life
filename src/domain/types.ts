export type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type CharacterId = Brand<string, "CharacterId">;
export type HouseholdId = Brand<string, "HouseholdId">;
export type RegionId = Brand<string, "RegionId">;
export type EncounterId = Brand<string, "EncounterId">;
export type EncounterInstanceId = Brand<string, "EncounterInstanceId">;
export type ChoiceId = Brand<string, "ChoiceId">;
export type WorldPackId = Brand<string, "WorldPackId">;
export type Cents = Brand<number, "Cents">;
export type MonthIndex = Brand<number, "MonthIndex">;

export type EvidenceClassification = "canon" | "inferred" | "empirical" | "designed";
export type Origin = "canonical" | "authored" | "procedural";
export type Resolution = "aggregate" | "active" | "dormant" | "archived";

export function asCharacterId(value: string): CharacterId {
  return value as CharacterId;
}

export function asHouseholdId(value: string): HouseholdId {
  return value as HouseholdId;
}

export function asRegionId(value: string): RegionId {
  return value as RegionId;
}

export function asEncounterId(value: string): EncounterId {
  return value as EncounterId;
}

export function asEncounterInstanceId(value: string): EncounterInstanceId {
  return value as EncounterInstanceId;
}

export function asChoiceId(value: string): ChoiceId {
  return value as ChoiceId;
}

export function asWorldPackId(value: string): WorldPackId {
  return value as WorldPackId;
}

export function asCents(value: number): Cents {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Cents must be a safe integer, received: ${String(value)}`);
  }
  return value as Cents;
}

export function addCents(a: Cents, b: Cents): Cents {
  return asCents((a as number) + (b as number));
}

export function subtractCents(a: Cents, b: Cents): Cents {
  return asCents((a as number) - (b as number));
}

export function asMonthIndex(value: number): MonthIndex {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`MonthIndex must be a non-negative safe integer, received: ${String(value)}`);
  }
  return value as MonthIndex;
}

export function addMonths(month: MonthIndex, delta: number): MonthIndex {
  if (!Number.isSafeInteger(delta)) {
    throw new RangeError(`Month delta must be a safe integer, received: ${String(delta)}`);
  }
  return asMonthIndex((month as number) + delta);
}

export function toMonthIndex(year: number, monthOfYear: number): MonthIndex {
  if (!Number.isSafeInteger(year) || year < 0) {
    throw new RangeError(`Year must be a non-negative integer, received: ${String(year)}`);
  }
  if (!Number.isSafeInteger(monthOfYear) || monthOfYear < 1 || monthOfYear > 12) {
    throw new RangeError(`Month of year must be 1..12, received: ${String(monthOfYear)}`);
  }
  return asMonthIndex(year * 12 + (monthOfYear - 1));
}

export function fromMonthIndex(monthIndex: MonthIndex): Readonly<{ year: number; month: number }> {
  const raw = monthIndex as number;
  return {
    year: Math.floor(raw / 12),
    month: (raw % 12) + 1
  };
}

export function deriveAgeMonths(birthMonth: MonthIndex, currentMonth: MonthIndex): number {
  return Math.max(0, (currentMonth as number) - (birthMonth as number));
}

export function deriveAgeYears(birthMonth: MonthIndex, currentMonth: MonthIndex): number {
  return Math.floor(deriveAgeMonths(birthMonth, currentMonth) / 12);
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Expected finite number for unit interval, received: ${String(value)}`);
  }
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}
