import type { LoadedWorld } from "../content/worldLoader.js";
import type { CarePlacement, EmploymentStatus } from "../domain/character.js";
import type { DomainEvent } from "../domain/events.js";
import { asCents, fromMonthIndex, type Cents, type MonthIndex } from "../domain/types.js";
import type { CommandError } from "../simulation/engine.js";

const USD_FORMATTER = new Intl.NumberFormat("ko-KR", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0
});

type KoreanCatalog = LoadedWorld["catalog"];

export function hasFinalConsonant(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const lastChar = trimmed.charAt(trimmed.length - 1);
  const code = lastChar.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    return (code - 0xac00) % 28 !== 0;
  }
  if (lastChar >= "0" && lastChar <= "9") {
    return "013678".includes(lastChar);
  }
  return false;
}

export function selectParticle(
  text: string,
  pair: "이/가" | "을/를" | "은/는" | "으로/로" | "와/과"
): string {
  const batchim = hasFinalConsonant(text);
  switch (pair) {
    case "이/가":
      return batchim ? "이" : "가";
    case "을/를":
      return batchim ? "을" : "를";
    case "은/는":
      return batchim ? "은" : "는";
    case "와/과":
      return batchim ? "과" : "와";
    case "으로/로": {
      const code = text.trim().charCodeAt(text.trim().length - 1);
      const jong = code >= 0xac00 && code <= 0xd7a3 ? (code - 0xac00) % 28 : 0;
      if (!batchim || jong === 8) {
        return "로";
      }
      return "으로";
    }
  }
}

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

export function formatCarePlacement(catalog: KoreanCatalog, care: CarePlacement): string {
  if (care.kind === "family") {
    return formatText(catalog, "carePlacement.family");
  }
  if (care.kind === "independent-adult") {
    return formatText(
      catalog,
      care.hadOutOfHomeCare
        ? "carePlacement.independent-adult-from-care"
        : "carePlacement.independent-adult"
    );
  }
  return formatText(catalog, "carePlacement.out-of-home-care", {
    careType: formatText(catalog, `care.type.${care.careType}`)
  });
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
      if (event.birthContext.kind === "out-of-home-care") {
        const careLabel = formatText(world.catalog, `care.type.${event.birthContext.careType}`);
        return `[${dateLabel}] ${formatText(world.catalog, "birth.care.log", {
          region: regionName,
          careType: careLabel
        })}`;
      }
      return `[${dateLabel}] ${regionName}`;
    }
    case "month-advanced":
      return `[${dateLabel}] ${formatAge(world.catalog, event.ageMonths)}`;
    case "adulthood-reached":
      return `[${dateLabel}] ${formatText(world.catalog, "adulthood.reached.log", {
        education: formatText(world.catalog, `education.${event.educationStage}`),
        personalCash: formatUsdCents(event.personalCashCents),
        householdCash: formatUsdCents(event.householdCashCents)
      })}`;
    case "arrears-incurred": {
      const shortfall = formatUsdCents(event.shortfallCents);
      return `[${dateLabel}] ${formatText(world.catalog, "arrears.incurred.log", {
        scope: formatText(world.catalog, `arrears.scope.${event.scope}`),
        shortfall,
        shortfallParticle: selectParticle(shortfall, "이/가"),
        totalArrears: formatUsdCents(event.totalArrearsCents)
      })}`;
    }
    case "household-shock":
      return `[${dateLabel}] ${formatText(world.catalog, `household.shock.${event.shockType}`)}`;
    case "shared-shock":
      return `[${dateLabel}] ${formatText(world.catalog, `shock.${event.shockKind}`, {
        region: formatRegionName(world, event.regionId)
      })}`;
    case "region-moved": {
      const toRegion = formatRegionName(world, event.toRegionId);
      return `[${dateLabel}] ${formatText(world.catalog, "region.moved.log", {
        fromRegion: formatRegionName(world, event.fromRegionId),
        toRegion,
        regionParticle: selectParticle(toRegion, "으로/로"),
        cost: formatUsdCents(event.moveCostCents)
      })}`;
    }
    case "organization-closed": {
      const orgName = formatText(world.catalog, event.nameKey);
      return `[${dateLabel}] ${formatText(world.catalog, "organization.closed.log", {
        orgName,
        orgParticle: selectParticle(orgName, "이/가"),
        impactNote: event.affectedPlayer
          ? formatText(world.catalog, "organization.closed.affectedPlayer")
          : ""
      })}`;
    }
    case "organization-reopened": {
      const orgName = formatText(world.catalog, event.nameKey);
      return `[${dateLabel}] ${formatText(world.catalog, "organization.reopened.log", {
        orgName,
        orgParticle: selectParticle(orgName, "이/가")
      })}`;
    }
    case "education-changed":
      return `[${dateLabel}] ${formatText(world.catalog, "education.changed.log", {
        stage: formatText(world.catalog, `education.${event.stage}`),
        reason: formatText(world.catalog, `education.reason.${event.reason}`)
      })}`;
    case "care-placement-changed": {
      const careTypeLabel =
        event.carePlacement.kind === "family"
          ? formatText(world.catalog, "carePlacement.family")
          : event.carePlacement.kind === "independent-adult"
            ? formatText(world.catalog, "carePlacement.independent-adult")
            : formatText(world.catalog, `care.type.${event.carePlacement.careType}`);
      return `[${dateLabel}] ${formatText(world.catalog, "carePlacement.changed.log", {
        careType: careTypeLabel,
        careParticle: selectParticle(careTypeLabel, "으로/로")
      })}`;
    }
    case "mentor-met": {
      const skillLabel = world.catalog[`skill.${event.skillFocus}`] ?? event.skillFocus;
      return `[${dateLabel}] ${formatText(world.catalog, "mentor.met.log", {
        mentorName: event.mentorName,
        mentorParticle: selectParticle(event.mentorName, "을/를"),
        skillFocus: skillLabel
      })}`;
    }
    case "employment-changed":
      if (event.status.kind === "employed") {
        const occupation = formatText(world.catalog, `occupation.${event.status.occupationId}`);
        return `[${dateLabel}] ${formatText(world.catalog, "employment.hired.log", {
          employer: formatText(world.catalog, event.status.employerNameKey),
          occupation,
          occupationParticle: selectParticle(occupation, "으로/로"),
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
    case "training-started":
      return `[${dateLabel}] ${formatText(world.catalog, "training.started.log", {
        program: formatText(world.catalog, `training.${event.programId}`)
      })}`;
    case "training-completed":
      return `[${dateLabel}] ${formatText(world.catalog, "training.completed.log", {
        program: formatText(world.catalog, `training.${event.programId}`),
        credential: formatText(world.catalog, `credential.${event.credentialId}`)
      })}`;
    case "training-interrupted":
      return `[${dateLabel}] ${formatText(world.catalog, "training.interrupted.log", {
        program: formatText(world.catalog, `training.${event.programId}`),
        reason: formatText(
          world.catalog,
          event.reason === "incarcerated"
            ? "training.interrupted.reason.incarcerated"
            : "training.interrupted.reason.unpaidTuition"
        )
      })}`;
    case "debt-taken":
      return `[${dateLabel}] ${formatText(world.catalog, "debt.taken.log", {
        lender: formatText(world.catalog, "lender.pg.credit-union"),
        principal: formatUsdCents(event.principalCents)
      })}`;
    case "debt-defaulted":
      return `[${dateLabel}] ${formatText(world.catalog, "debt.defaulted.log", {
        debtId: event.debtId,
        remaining: formatUsdCents(event.remainingCents)
      })}`;
    case "housing-changed": {
      const tier = formatText(world.catalog, `housingTier.${event.tier}`);
      const key = event.reason === "eviction" ? "housing.changed.eviction.log" : "housing.changed.log";
      return `[${dateLabel}] ${formatText(world.catalog, key, {
        tier,
        tierParticle: selectParticle(tier, "으로/로")
      })}`;
    }
    case "benefits-updated": {
      const parts: string[] = [];
      if (event.benefits.foodAssistanceActive) {
        parts.push(formatText(world.catalog, "benefits.food"));
      }
      if (event.benefits.healthSubsidyActive) {
        parts.push(formatText(world.catalog, "benefits.health"));
      }
      if (event.benefits.independentLivingSupportActive) {
        parts.push(formatText(world.catalog, "benefits.independentLiving"));
      }
      return `[${dateLabel}] ${formatText(world.catalog, "benefits.updated.log", {
        summary: parts.length > 0 ? parts.join(", ") : formatText(world.catalog, "benefits.summary.none")
      })}`;
    }
    case "business-started":
      return `[${dateLabel}] ${formatText(world.catalog, "business.started.log", {
        name: formatText(world.catalog, event.nameKey)
      })}`;
    case "business-closed":
      return `[${dateLabel}] ${formatText(world.catalog, "business.closed.log", {
        name: formatText(world.catalog, event.nameKey)
      })}`;
    case "legal-outcome":
      return `[${dateLabel}] ${formatText(world.catalog, "legal.outcome.log", {
        months: event.incarceratedMonths,
        recordNote: event.recordAdded ? formatText(world.catalog, "legal.recordAdded") : ""
      })}`;
    case "encounter-presented":
      return `[${dateLabel}] ${formatText(world.catalog, event.narrativeKey)}`;
    case "choice-resolved":
      return `[${dateLabel}] ${formatText(world.catalog, event.outcomeKey)}`;
    case "policy-changed": {
      const savings = formatText(world.catalog, `policy.${event.savingsFocus}`);
      const activity = formatText(world.catalog, `activity.${event.activityFocus}`);
      const career = formatText(world.catalog, `career.${event.careerFocus}`);
      if (event.lifeFocus !== undefined) {
        const lifeFocus = formatText(world.catalog, `lifeFocus.${event.lifeFocus}`);
        return `[${dateLabel}] ${formatText(world.catalog, "policy.changed.withGoal.log", {
          savings,
          activity,
          career,
          lifeFocus,
          particle: selectParticle(lifeFocus, "으로/로")
        })}`;
      }
      return `[${dateLabel}] ${formatText(world.catalog, "policy.changed.log", {
        savings,
        activity,
        career,
        particle: selectParticle(career, "으로/로")
      })}`;
    }
    case "life-action-taken": {
      const cashAmount = formatUsdCents(asCents(Math.abs(event.cashDeltaCents)));
      const reliefCents = event.arrearsReliefCents ?? asCents(0);
      const relief = formatUsdCents(reliefCents);
      const targetName = event.targetName ?? "";
      return `[${dateLabel}] ${formatText(world.catalog, event.summaryKey, {
        cash: cashAmount,
        relief,
        reliefParticle: selectParticle(relief, "을/를"),
        targetName,
        targetParticle: targetName.length > 0 ? selectParticle(targetName, "와/과") : ""
      })}`;
    }
    case "died": {
      const ageLabel = formatAge(world.catalog, (event.month as number) - (birthMonth as number));
      const causeLabel = formatText(world.catalog, event.causeKey);
      return `[${dateLabel}] ${formatText(world.catalog, "death.log", {
        age: ageLabel,
        cause: causeLabel
      })}`;
    }
    case "npc-died": {
      const causeLabel = formatText(world.catalog, event.causeKey);
      return `[${dateLabel}] ${formatText(world.catalog, "npc.died.log", {
        name: event.name,
        particle: selectParticle(event.name, "이/가"),
        cause: causeLabel
      })}`;
    }
    case "relationship-updated": {
      const kindLabel = formatText(world.catalog, `relationship.${event.relationshipKind}`);
      return `[${dateLabel}] ${formatText(world.catalog, "relationship.updated.log", {
        targetName: event.targetName,
        kind: kindLabel,
        kindParticle: selectParticle(kindLabel, "으로/로")
      })}`;
    }
    case "health-changed": {
      const conditionLabel = formatText(world.catalog, `health.condition.${event.health.condition}`);
      return `[${dateLabel}] ${formatText(world.catalog, "health.changed.log", {
        name: event.characterName,
        nameParticle: selectParticle(event.characterName, "이/가"),
        condition: conditionLabel,
        capacityPct: Math.round(event.health.functionalCapacity * 100)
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
    case "insufficient-savings":
      return formatText(catalog, "error.commandRejected.insufficientSavings");
    case "no-arrears":
      return formatText(catalog, "error.commandRejected.noArrears");
    case "already-employed":
      return formatText(catalog, "error.commandRejected.alreadyEmployed");
    case "loan-limit-reached":
      return formatText(catalog, "error.commandRejected.loanLimitReached");
    case "max-housing-reached":
      return formatText(catalog, "error.commandRejected.maxHousingReached");
    case "min-housing-reached":
      return formatText(catalog, "error.commandRejected.minHousingReached");
    case "invalid-route":
      return formatText(catalog, "error.commandRejected.invalidRoute");
    case "incarcerated":
      return formatText(catalog, "error.commandRejected.incarcerated");
    case "retired":
      return formatText(catalog, "error.commandRejected.retired");
    case "job-search-limit-reached":
      return formatText(catalog, "error.commandRejected.jobSearchLimitReached");
    case "ineligible-occupation":
      return formatText(catalog, "error.commandRejected.ineligibleOccupation");
    case "insufficient-time":
      return formatText(catalog, "error.commandRejected.insufficientTime");
    case "no-living-relationship":
      return formatText(catalog, "error.commandRejected.noLivingRelationship");
    case "action-cooldown":
      return formatText(catalog, "error.commandRejected.actionCooldown");
    case "insufficient-surplus":
      return formatText(catalog, "error.commandRejected.insufficientSurplus");
    case "invalid-target":
      return formatText(catalog, "error.commandRejected.invalidTarget");
  }
}

export function isMilestoneEvent(ev: DomainEvent): boolean {
  switch (ev.kind) {
    case "month-advanced":
    case "encounter-presented":
    case "job-search-failed":
    case "policy-changed":
    case "benefits-updated":
    case "organization-reopened":
      return false;
    case "organization-closed":
      return ev.affectedPlayer;
    case "born":
    case "adulthood-reached":
    case "arrears-incurred":
    case "household-shock":
    case "shared-shock":
    case "region-moved":
    case "care-placement-changed":
    case "mentor-met":
    case "employment-changed":
    case "training-started":
    case "training-completed":
    case "training-interrupted":
    case "debt-taken":
    case "debt-defaulted":
    case "housing-changed":
    case "business-started":
    case "business-closed":
    case "legal-outcome":
    case "choice-resolved":
    case "died":
    case "npc-died":
    case "relationship-updated":
    case "health-changed":
    case "education-changed":
    case "life-action-taken":
      return true;
  }
}

export type LogDisplayItem = Readonly<{
  id: string;
  text: string;
  isMilestone: boolean;
}>;

/**
 * Compacts `lifeLog` for readability without mutating `GameState`: skips duplicate
 * `encounter-presented` prompts already paired with `choice-resolved` and folds
 * runs of 2+ consecutive routine non-milestone events into a single period summary.
 */
export function buildCompactLifeLog(
  events: readonly DomainEvent[],
  birthMonth: MonthIndex,
  world: LoadedWorld
): readonly LogDisplayItem[] {
  const resolvedInstanceIds = new Set<string>();
  for (const ev of events) {
    if (ev.kind === "choice-resolved") {
      resolvedInstanceIds.add(ev.instanceId);
    }
  }

  const items: LogDisplayItem[] = [];
  let quietStartEv: DomainEvent | null = null;
  let quietEndEv: DomainEvent | null = null;
  let quietStartIdx = -1;
  let quietCount = 0;

  const flushQuietRun = (): void => {
    if (quietStartEv === null || quietEndEv === null || quietCount === 0) {
      return;
    }
    if (quietCount === 1) {
      items.push({
        id: `quiet-${String(quietStartEv.month)}-${String(quietStartIdx)}`,
        text: formatDomainEvent(quietStartEv, birthMonth, world),
        isMilestone: false
      });
    } else {
      items.push({
        id: `streak-${String(quietStartEv.month)}-${String(quietEndEv.month)}-${String(quietStartIdx)}`,
        text: formatText(world.catalog, "ui.logStreakSummary", {
          start: formatCalendarMonth(quietStartEv.month),
          end: formatCalendarMonth(quietEndEv.month),
          count: quietCount
        }),
        isMilestone: false
      });
    }
    quietStartEv = null;
    quietEndEv = null;
    quietStartIdx = -1;
    quietCount = 0;
  };

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev === undefined) {
      continue;
    }
    if (ev.kind === "encounter-presented" && resolvedInstanceIds.has(ev.instanceId)) {
      continue;
    }
    if (!isMilestoneEvent(ev) && ev.kind !== "encounter-presented") {
      if (quietStartEv === null) {
        quietStartEv = ev;
        quietStartIdx = i;
      }
      quietEndEv = ev;
      quietCount += 1;
      continue;
    }
    flushQuietRun();
    items.push({
      id: `${ev.kind}-${String(ev.month)}-${String(i)}`,
      text: formatDomainEvent(ev, birthMonth, world),
      isMilestone: isMilestoneEvent(ev)
    });
  }
  flushQuietRun();
  return items;
}

export function formatEncounterChoicePreview(
  catalog: KoreanCatalog,
  choice: Readonly<{
    minCashCents?: number | undefined;
    minSkill?: Readonly<{ skillId: string; level: number }> | undefined;
    outcomes: readonly Readonly<{
      arrearsDeltaCents?: number | undefined;
      legalPenalty?: Readonly<{ incarceratedMonths: number }> | undefined;
      healthEffect?: Readonly<{ condition?: string | undefined }> | undefined;
      relationshipEffect?: Readonly<Record<string, unknown>> | undefined;
      startTrainingProgramId?: string | undefined;
    }>[];
  }>
): string {
  const hints: string[] = [];
  if (choice.minCashCents !== undefined && choice.minCashCents > 0) {
    hints.push(`필요 현금 ${formatUsdCents(choice.minCashCents as Cents)}`);
  }
  if (choice.minSkill !== undefined) {
    const skLabel = catalog[`skill.${choice.minSkill.skillId}`] ?? choice.minSkill.skillId;
    hints.push(`요구 ${skLabel} ${String(Math.round(choice.minSkill.level * 100))}%`);
  }
  if (choice.outcomes.some((o) => o.startTrainingProgramId !== undefined)) {
    hints.push("훈련 연계");
  }
  if (choice.outcomes.some((o) => o.relationshipEffect !== undefined)) {
    hints.push("인물·관계 변화");
  }
  if (choice.outcomes.some((o) => (o.arrearsDeltaCents ?? 0) < 0)) {
    hints.push("미납 경감");
  }
  if (choice.outcomes.some((o) => (o.legalPenalty?.incarceratedMonths ?? 0) > 0)) {
    hints.push("법적 위험 있음");
  }
  if (
    choice.outcomes.some(
      (o) => o.healthEffect?.condition === "chronic-strain" || o.healthEffect?.condition === "acute-illness"
    )
  ) {
    hints.push("건강 부담 우려");
  }
  return hints.length > 0 ? ` [${hints.join(" · ")}]` : "";
}
