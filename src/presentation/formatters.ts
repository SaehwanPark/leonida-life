import type { LoadedWorld } from "../content/worldLoader.js";
import type { EmploymentStatus } from "../domain/character.js";
import type { DomainEvent } from "../domain/events.js";
import { fromMonthIndex, type Cents, type MonthIndex } from "../domain/types.js";
import type { CommandError } from "../simulation/engine.js";

const USD_FORMATTER = new Intl.NumberFormat("ko-KR", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0
});

export function formatText(
  catalog: KoreanCatalog,
  key: string,
  params: Readonly<Record<string, string | number>> = {}
): string {
  const template = catalog[key];
  if (template === undefined) {
    throw new Error(`Missing Korean catalog key: ${key}`);
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, name: string) => {
    const value = params[name];
    return value === undefined ? `{${name}}` : String(value);
  });
}

type KoreanCatalog = LoadedWorld["catalog"];

export function formatUsdCents(cents: Cents): string {
  const dollars = Math.round((cents as number) / 100);
  return USD_FORMATTER.format(dollars);
}

export function formatCalendarMonth(monthIndex: MonthIndex): string {
  const { year, month } = fromMonthIndex(monthIndex);
  return `${String(year)}년 ${String(month)}월`;
}

export function formatAge(catalog: KoreanCatalog, totalMonths: number): string {
  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;
  return formatText(catalog, "ui.ageFormat", { years, months });
}

export function formatRegionName(world: LoadedWorld, regionId: string): string {
  const region = world.regionsById.get(regionId);
  if (region === undefined) {
    return regionId;
  }
  return formatText(world.catalog, region.nameKey);
}

export function formatEmployment(catalog: KoreanCatalog, status: EmploymentStatus): string {
  switch (status.kind) {
    case "unemployed":
      return formatText(catalog, "employment.unemployed");
    case "employed":
      return `${formatText(catalog, status.employerNameKey)} · ${formatText(
        catalog,
        `occupation.${status.occupationId}`
      )}`;
    case "retired":
      return formatText(catalog, "employment.retired");
  }
}

export function formatDomainEvent(
  event: DomainEvent,
  birthMonth: MonthIndex,
  world: LoadedWorld
): string {
  const dateLabel = formatCalendarMonth(event.month);
  switch (event.kind) {
    case "born": {
      const regionName = formatRegionName(world, event.regionId);
      if (event.birthContext.kind === "family") {
        return `[${dateLabel}] ${formatText(world.catalog, "birth.family.log", {
          region: regionName,
          familySize: event.birthContext.familySize,
          income: formatUsdCents(event.birthContext.annualHouseholdIncomeCents),
          fpg: formatUsdCents(event.birthContext.fpgThresholdCents)
        })}`;
      }
      const careLabel = formatText(world.catalog, `care.type.${event.birthContext.careType}`);
      return `[${dateLabel}] ${formatText(world.catalog, "birth.care.log", {
        region: regionName,
        careType: careLabel
      })}`;
    }
    case "month-advanced":
      return `[${dateLabel}] ${formatAge(world.catalog, event.ageMonths)}`;
    case "adulthood-reached":
      return `[${dateLabel}] ${formatText(world.catalog, "adulthood.reached.log", {
        education: formatText(world.catalog, `education.${event.educationStage}`),
        personalCash: formatUsdCents(event.personalCashCents),
        householdCash: formatUsdCents(event.householdCashCents)
      })}`;
    case "arrears-incurred":
      return `[${dateLabel}] ${formatText(world.catalog, "arrears.incurred.log", {
        scope: formatText(world.catalog, `arrears.scope.${event.scope}`),
        shortfall: formatUsdCents(event.shortfallCents),
        totalArrears: formatUsdCents(event.totalArrearsCents)
      })}`;
    case "employment-changed":
      if (event.status.kind === "employed") {
        return `[${dateLabel}] ${formatText(world.catalog, "employment.hired.log", {
          employer: formatText(world.catalog, event.status.employerNameKey),
          occupation: formatText(world.catalog, `occupation.${event.status.occupationId}`),
          wage: formatUsdCents(event.status.monthlyWageCents)
        })}`;
      }
      if (event.status.kind === "retired") {
        return `[${dateLabel}] ${formatText(world.catalog, "employment.retired.log", {
          pension: formatUsdCents(event.status.monthlyPensionCents)
        })}`;
      }
      return `[${dateLabel}] ${formatText(world.catalog, "employment.unemployed")}`;
    case "job-search-failed":
      return `[${dateLabel}] ${formatText(world.catalog, "employment.searchFailed.log")}`;
    case "encounter-presented":
      return `[${dateLabel}] ${formatText(world.catalog, event.narrativeKey)}`;
    case "choice-resolved":
      return `[${dateLabel}] ${formatText(world.catalog, event.outcomeKey)}`;
    case "policy-changed": {
      const policyLabel = formatText(world.catalog, `policy.${event.savingsFocus}`);
      return `[${dateLabel}] ${formatText(world.catalog, "policy.changed.log", { policy: policyLabel })}`;
    }
    case "died": {
      const ageLabel = formatAge(world.catalog, (event.month as number) - (birthMonth as number));
      const causeLabel = formatText(world.catalog, event.causeKey);
      return `[${dateLabel}] ${formatText(world.catalog, "death.log", {
        age: ageLabel,
        cause: causeLabel
      })}`;
    }
  }
}

export function formatCommandError(catalog: KoreanCatalog, reason: CommandError): string {
  switch (reason) {
    case "ended":
      return formatText(catalog, "error.commandRejected.ended");
    case "awaiting-choice":
      return formatText(catalog, "error.commandRejected.awaitingChoice");
    case "no-active-encounter":
      return formatText(catalog, "error.commandRejected.noActiveEncounter");
    case "invalid-choice":
      return formatText(catalog, "error.commandRejected.invalidChoice");
    case "invalid-advance-months":
      return formatText(catalog, "error.commandRejected.invalidAdvanceMonths");
    case "forbidden-for-age":
      return formatText(catalog, "error.commandRejected.forbiddenForAge");
    case "insufficient-cash":
      return formatText(catalog, "error.commandRejected.insufficientCash");
    case "no-arrears":
      return formatText(catalog, "error.commandRejected.noArrears");
    case "already-employed":
      return formatText(catalog, "error.commandRejected.alreadyEmployed");
  }
}
