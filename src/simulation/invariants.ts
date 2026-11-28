import type { LoadedWorld } from "../content/worldLoader.js";
import { computeFpgThresholdCents } from "../content/worldSchema.js";
import { addCents, deriveAgeMonths, deriveAgeYears } from "../domain/types.js";
import type { GameState } from "./engine.js";
import { getTotalOccupiedSlots } from "./population.js";
import { RETIREMENT_AGE_YEARS } from "./transitions.js";

export type StateInvariantViolation = Readonly<{
  code: string;
  message: string;
}>;

const ADULTHOOD_MONTHS = 216;

function isUnitNumber(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function isNonNegativeSafeInt(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Pure shared state invariant validator for simulation contracts, property tests,
 * and save restoration boundaries.
 */
export function validateGameState(
  state: GameState,
  world: LoadedWorld
): readonly StateInvariantViolation[] {
  const violations: StateInvariantViolation[] = [];
  const push = (code: string, message: string): void => {
    violations.push({ code, message });
  };

  if (state.seed.trim().length === 0) {
    push("empty-seed", "Seed must be non-empty");
  }
  if (!Number.isSafeInteger(state.nextEncounterSeq) || state.nextEncounterSeq < 1) {
    push("invalid-encounter-seq", "nextEncounterSeq must be >= 1");
  }
  if (
    state.lastJobSearchMonth !== null &&
    (state.lastJobSearchMonth as number) > (state.currentMonth as number)
  ) {
    push("future-job-search", "lastJobSearchMonth cannot exceed currentMonth");
  }
  if (
    state.discretionaryHoursUsedThisMonth !== undefined &&
    !isNonNegativeSafeInt(state.discretionaryHoursUsedThisMonth)
  ) {
    push(
      "invalid-discretionary-hours",
      "discretionaryHoursUsedThisMonth must be a non-negative integer"
    );
  }

  const player = state.characters[state.playerId];
  if (player === undefined) {
    push("missing-player", `Missing player character ${state.playerId}`);
    return violations;
  }

  if ((state.currentMonth as number) < (player.birthMonth as number)) {
    push("month-before-birth", "currentMonth precedes player birthMonth");
  }
  if (player.birthContext.kind === "family") {
    const expectedFpg = computeFpgThresholdCents(
      world.pack.fpgGuidelines,
      player.birthContext.familySize
    );
    if ((player.birthContext.fpgThresholdCents as number) !== expectedFpg) {
      push(
        "birth-fpg-threshold-mismatch",
        `Player birthContext FPG ${String(player.birthContext.fpgThresholdCents)} !== expected ${String(expectedFpg)}`
      );
    }
    if (
      (player.birthContext.annualHouseholdIncomeCents as number) >=
      (player.birthContext.fpgThresholdCents as number)
    ) {
      push(
        "ineligible-family-birth",
        `Player family birth income ${String(player.birthContext.annualHouseholdIncomeCents)} >= FPG ${String(player.birthContext.fpgThresholdCents)}`
      );
    }
  }

  // Phase vs player survival
  if (player.survival.kind === "deceased") {
    if (state.phase.kind !== "ended") {
      push("dead-player-not-ended", "Deceased player must have phase.kind === ended");
    } else {
      const summary = state.phase.summary;
      if (summary.deathMonth !== player.survival.deathMonth) {
        push("summary-death-month-mismatch", "LifeSummary deathMonth mismatches player survival");
      }
      if (summary.reachedAdulthood !== state.adulthoodSummaryEmitted) {
        push("summary-adulthood-mismatch", "LifeSummary reachedAdulthood mismatches adulthoodSummaryEmitted");
      }
      if (summary.finalCashCents !== player.cashCents) {
        push("summary-cash-mismatch", "LifeSummary finalCashCents mismatches player cashCents");
      }
      const playerHh = state.households[player.householdId];
      if (playerHh !== undefined) {
        if (summary.finalHouseholdCashCents !== playerHh.cashCents) {
          push(
            "summary-household-cash-mismatch",
            "LifeSummary finalHouseholdCashCents mismatches player household cashCents"
          );
        }
        if (summary.finalArrearsCents !== addCents(player.arrearsCents, playerHh.arrearsCents)) {
          push(
            "summary-arrears-mismatch",
            "LifeSummary finalArrearsCents mismatches player and household arrears"
          );
        }
      }
    }
    if (player.resolution !== "archived") {
      push("dead-player-not-archived", "Deceased player must have archived resolution");
    }
  } else {
    if (state.phase.kind === "ended") {
      push("alive-player-ended", "Alive player cannot have phase.kind === ended");
    }
    if (player.resolution !== "active") {
      push("alive-player-not-active", "Alive player must have active resolution");
    }
  }

  if (state.phase.kind === "awaiting-choice") {
    const enc = state.phase.encounter;
    const def = world.encountersById.get(enc.encounterId);
    if (def === undefined) {
      push("unknown-active-encounter", `Unknown encounter ${enc.encounterId}`);
    } else {
      for (const choiceId of enc.availableChoiceIds) {
        if (!def.choices.some((c) => c.id === choiceId)) {
          push("unknown-available-choice", `Unknown choice ${choiceId} on ${enc.encounterId}`);
        }
      }
    }
    if (enc.availableChoiceIds.length === 0) {
      push("empty-available-choices", "Active encounter must have at least one available choice");
    }
    const unavailableSet = new Set(enc.unavailableChoices.map((u) => u.choiceId));
    for (const choiceId of enc.availableChoiceIds) {
      if (unavailableSet.has(choiceId)) {
        push("overlapping-choice-availability", `Choice ${choiceId} in both available and unavailable`);
      }
    }
    if (enc.participantIds.length === 0) {
      push("empty-participants", "Active encounter must have at least one participant");
    }
    for (const pid of enc.participantIds) {
      if (!(pid in state.characters)) {
        push("missing-participant", `Missing encounter participant ${pid}`);
      }
    }
    if ((enc.presentedMonth as number) > (state.currentMonth as number)) {
      push("future-encounter-month", "Active encounter presentedMonth exceeds currentMonth");
    }
    if (enc.sourceEncounterId !== undefined && !world.encountersById.has(enc.sourceEncounterId)) {
      push("unknown-active-source", `Active encounter source ${enc.sourceEncounterId} does not exist`);
    }
  }

  if (
    state.adulthoodSummaryEmitted &&
    deriveAgeMonths(player.birthMonth, state.currentMonth) < ADULTHOOD_MONTHS
  ) {
    push("premature-adulthood-summary", "adulthoodSummaryEmitted set before age 18");
  }

  if (new Set(state.triggeredEncounterIds).size !== state.triggeredEncounterIds.length) {
    push("duplicate-triggered-encounter", "triggeredEncounterIds contains duplicates");
  }

  // Characters
  for (const [key, char] of Object.entries(state.characters)) {
    if (char.id !== key) {
      push("character-key-mismatch", `Character key ${key} mismatches id ${char.id}`);
    }
    if (!world.regionsById.has(char.regionId)) {
      push("unknown-character-region", `Character ${char.id} has unknown region ${char.regionId}`);
    }
    if ((char.lastUpdatedMonth as number) > (state.currentMonth as number)) {
      push("future-character-update", `Character ${char.id} lastUpdatedMonth exceeds currentMonth`);
    }

    if (char.survival.kind === "deceased") {
      if (char.resolution !== "archived") {
        push("deceased-not-archived", `Deceased character ${char.id} must be archived`);
      }
      if (
        (char.survival.deathMonth as number) < (char.birthMonth as number) ||
        (char.survival.deathMonth as number) > (state.currentMonth as number)
      ) {
        push("invalid-death-month", `Character ${char.id} has out-of-range deathMonth`);
      }
      if (char.incarceratedMonthsRemaining !== 0) {
        push("deceased-incarcerated", `Deceased character ${char.id} still incarcerated`);
      }
    }

    if (
      !isNonNegativeSafeInt(char.cashCents) ||
      !isNonNegativeSafeInt(char.savingsAssetsCents) ||
      !isNonNegativeSafeInt(char.arrearsCents) ||
      !isNonNegativeSafeInt(char.legalRecordCount) ||
      !isNonNegativeSafeInt(char.incarceratedMonthsRemaining)
    ) {
      push("invalid-character-numbers", `Character ${char.id} has invalid negative/non-int balance`);
    }

    if (
      !isUnitNumber(char.health.functionalCapacity) ||
      !isNonNegativeSafeInt(char.health.recoveryMonthsRemaining) ||
      !isNonNegativeSafeInt(char.health.monthlyMedicalCostCents)
    ) {
      push("invalid-health-state", `Character ${char.id} has invalid health fields`);
    }
    if (
      char.health.condition === "healthy" &&
      (char.health.recoveryMonthsRemaining !== 0 ||
        (char.health.monthlyMedicalCostCents as number) !== 0 ||
        char.health.functionalCapacity !== 1)
    ) {
      push("inconsistent-healthy-state", `Healthy character ${char.id} has residual illness metrics`);
    }

    const attrs = char.attributes;
    if (
      !isUnitNumber(attrs.problemSolving) ||
      !isUnitNumber(attrs.practical) ||
      !isUnitNumber(attrs.social) ||
      !isUnitNumber(attrs.selfRegulation) ||
      !isUnitNumber(attrs.physical) ||
      !isUnitNumber(attrs.creativity)
    ) {
      push("invalid-attributes", `Character ${char.id} has out-of-range attributes`);
    }
    for (const [skillId, val] of Object.entries(char.skills)) {
      if (!isUnitNumber(val)) {
        push("invalid-skill", `Character ${char.id} skill ${skillId} out of [0,1]`);
      }
    }

    if (char.training !== null) {
      if (!world.trainingProgramsById.has(char.training.programId)) {
        push("unknown-training", `Character ${char.id} has unknown training ${char.training.programId}`);
      }
      if (
        !Number.isSafeInteger(char.training.remainingMonths) ||
        char.training.remainingMonths < 1
      ) {
        push("invalid-training-months", `Character ${char.id} training remainingMonths must be >= 1`);
      }
    }

    if (char.business !== null) {
      if (!isNonNegativeSafeInt(char.business.cashCents)) {
        push("invalid-business-cash", `Character ${char.id} business cash must be non-negative`);
      }
    }

    for (const debt of char.debts) {
      if (
        !isNonNegativeSafeInt(debt.principalCents) ||
        !isNonNegativeSafeInt(debt.remainingCents) ||
        !isNonNegativeSafeInt(debt.minimumMonthlyPaymentCents) ||
        !isNonNegativeSafeInt(debt.missedMonths)
      ) {
        push("invalid-debt-numbers", `Character ${char.id} debt ${debt.id} has invalid integers`);
      }
      if (debt.status === "paid" && (debt.remainingCents as number) !== 0) {
        push("paid-debt-nonzero", `Paid debt ${debt.id} has remainingCents > 0`);
      }
    }

    const hh = state.households[char.householdId];
    if (hh === undefined) {
      push("missing-household", `Character ${char.id} references missing household ${char.householdId}`);
    } else {
      if (!hh.memberIds.includes(char.id)) {
        push(
          "unidirectional-household-ref",
          `Character ${char.id} points to ${hh.id} without being in memberIds`
        );
      }
      if (hh.regionId !== char.regionId) {
        push(
          "character-household-region-mismatch",
          `Character ${char.id} region ${char.regionId} mismatches household ${hh.id} region ${hh.regionId}`
        );
      }
      if (
        char.id === state.playerId &&
        hh.housingTypeKey.startsWith("housingTier.") &&
        char.survival.kind === "alive"
      ) {
        const expectedTier = hh.housingTypeKey.slice("housingTier.".length);
        if (char.housingTier !== expectedTier) {
          push(
            "household-housing-tier-mismatch",
            `Player ${char.id} housingTier ${char.housingTier} mismatches household ${hh.id} ${hh.housingTypeKey}`
          );
        }
      }
    }

    if (new Set(char.guardianIds).size !== char.guardianIds.length) {
      push("duplicate-guardian-ref", `Character ${char.id} has duplicate guardianIds`);
    }
    for (const gid of char.guardianIds) {
      if (gid === char.id || !(gid in state.characters)) {
        push("invalid-guardian-ref", `Character ${char.id} has invalid guardianId ${gid}`);
      }
    }

    if (char.survival.kind === "alive" && deriveAgeYears(char.birthMonth, state.currentMonth) < 18) {
      const livingGuardians = char.guardianIds.filter(
        (gid) => state.characters[gid]?.survival.kind === "alive"
      );
      if (
        livingGuardians.length > 0 &&
        !livingGuardians.some((gid) => state.characters[gid]?.householdId === char.householdId)
      ) {
        push(
          "minor-separated-from-living-guardian",
          `Minor ${char.id} in household ${char.householdId} has no living guardian in the same household`
        );
      }
      const hasLivingAdultGuardianInHh = livingGuardians.some((gid) => {
        const guardian = state.characters[gid];
        return (
          guardian !== undefined &&
          guardian.householdId === char.householdId &&
          deriveAgeYears(guardian.birthMonth, state.currentMonth) >= 18
        );
      });
      if (!hasLivingAdultGuardianInHh) {
        push(
          "minor-without-living-guardian",
          `Minor ${char.id} in household ${char.householdId} has no living adult guardian in the same household`
        );
      }
      if (hh !== undefined) {
        const hasLivingAdultInHousehold = hh.memberIds.some((mid) => {
          const member = state.characters[mid];
          return (
            member !== undefined &&
            member.survival.kind === "alive" &&
            deriveAgeYears(member.birthMonth, state.currentMonth) >= 18
          );
        });
        if (!hasLivingAdultInHousehold) {
          push(
            "minor-without-household-adult",
            `Minor ${char.id} in household ${hh.id} has no living adult member`
          );
        }
        if (char.id === state.playerId || hh.id === "hh-origin" || hh.guardianIds.length > 0) {
          const hasLivingHhGuardian = hh.guardianIds.some((gid) => {
            const guardian = state.characters[gid];
            return (
              hh.memberIds.includes(gid) &&
              guardian !== undefined &&
              guardian.survival.kind === "alive" &&
              deriveAgeYears(guardian.birthMonth, state.currentMonth) >= 18
            );
          });
          if (!hasLivingHhGuardian) {
            push(
              "minor-player-without-household-guardian",
              `Minor ${char.id} in origin/care household ${hh.id} has no living household guardian`
            );
          }
        }
      }
    }

    if (char.survival.kind === "alive") {
      const ageYears = deriveAgeYears(char.birthMonth, state.currentMonth);
      if (char.id === state.playerId && ageYears < 18 && char.employment.kind !== "unemployed") {
        push("underage-employed", `Underage player ${char.id} has employment ${char.employment.kind}`);
      }
      if (char.incarceratedMonthsRemaining > 0 && char.employment.kind === "employed") {
        push("incarcerated-employed", `Incarcerated character ${char.id} cannot remain employed`);
      }
      if (char.employment.kind === "retired" && ageYears < RETIREMENT_AGE_YEARS) {
        push("underage-retired", `Character ${char.id} retired before age ${String(RETIREMENT_AGE_YEARS)}`);
      }
      if (char.employment.kind === "employed" && char.employment.employerOrgId !== undefined) {
        const org = state.organizations[char.employment.employerOrgId];
        if (org === undefined) {
          push(
            "missing-employer-org",
            `Character ${char.id} employed at missing org ${char.employment.employerOrgId}`
          );
        } else {
          if (org.status !== "operating") {
            push("employed-at-closed-org", `Character ${char.id} employed at closed org ${org.id}`);
          }
          if (org.regionId !== char.regionId) {
            push(
              "employed-org-region-mismatch",
              `Character ${char.id} in ${char.regionId} employed at org ${org.id} in ${org.regionId}`
            );
          }
          if (!org.knownMemberIds.includes(char.id)) {
            push(
              "missing-org-member-slot",
              `Character ${char.id} employed at ${org.id} but missing from knownMemberIds`
            );
          }
        }
      }
    }
  }

  // Households
  for (const [key, hh] of Object.entries(state.households)) {
    if (hh.id !== key) {
      push("household-key-mismatch", `Household key ${key} mismatches id ${hh.id}`);
    }
    if (!world.regionsById.has(hh.regionId)) {
      push("unknown-household-region", `Household ${hh.id} has unknown region ${hh.regionId}`);
    }
    if (hh.memberIds.length === 0) {
      push("empty-household", `Household ${hh.id} has no members`);
    }
    if (new Set(hh.memberIds).size !== hh.memberIds.length) {
      push("duplicate-household-members", `Household ${hh.id} has duplicate memberIds`);
    }
    if (new Set(hh.guardianIds).size !== hh.guardianIds.length) {
      push("duplicate-household-guardians", `Household ${hh.id} has duplicate guardianIds`);
    }
    for (const mid of hh.memberIds) {
      const member = state.characters[mid];
      if (member === undefined) {
        push("missing-household-member", `Household ${hh.id} lists missing member ${mid}`);
      } else if (member.householdId !== hh.id) {
        push(
          "household-member-mismatch",
          `Household ${hh.id} lists ${mid}, whose householdId is ${member.householdId}`
        );
      }
    }
    for (const gid of hh.guardianIds) {
      if (!hh.memberIds.includes(gid)) {
        push("household-guardian-not-member", `Household ${hh.id} guardian ${gid} not in memberIds`);
      } else {
        const guardian = state.characters[gid];
        if (guardian !== undefined && guardian.survival.kind !== "alive") {
          push(
            "deceased-household-guardian",
            `Household ${hh.id} still lists deceased guardian ${gid}`
          );
        } else if (
          guardian !== undefined &&
          deriveAgeYears(guardian.birthMonth, state.currentMonth) < 18
        ) {
          push(
            "underage-household-guardian",
            `Household ${hh.id} lists minor ${gid} as a guardian`
          );
        }
      }
    }
    if (
      !isNonNegativeSafeInt(hh.cashCents) ||
      !isNonNegativeSafeInt(hh.arrearsCents) ||
      !Number.isSafeInteger(hh.monthlyIncomeCents) ||
      !isNonNegativeSafeInt(hh.monthlyEssentialCostCents)
    ) {
      push("invalid-household-numbers", `Household ${hh.id} has invalid balance integers`);
    }
  }

  // Organizations
  for (const [key, org] of Object.entries(state.organizations)) {
    if (org.id !== key) {
      push("org-key-mismatch", `Organization key ${key} mismatches id ${org.id}`);
    }
    if (!world.regionsById.has(org.regionId)) {
      push("unknown-org-region", `Organization ${org.id} has unknown region ${org.regionId}`);
    }
    if (!Number.isSafeInteger(org.capacity) || org.capacity <= 0) {
      push("invalid-org-capacity", `Organization ${org.id} capacity must be positive`);
    }
    if (!isNonNegativeSafeInt(org.anonymousMemberCount)) {
      push("invalid-org-anonymous-count", `Organization ${org.id} anonymousMemberCount must be >= 0`);
    }
    if (new Set(org.knownMemberIds).size !== org.knownMemberIds.length) {
      push("duplicate-org-members", `Organization ${org.id} has duplicate knownMemberIds`);
    }
    if (getTotalOccupiedSlots(org) > org.capacity) {
      push("org-over-capacity", `Organization ${org.id} occupied slots exceed capacity`);
    }
    if (org.status === "closed") {
      if (org.resolution !== "archived") {
        push("closed-org-not-archived", `Closed org ${org.id} must have archived resolution`);
      }
      if (org.knownMemberIds.length > 0) {
        push("closed-org-retains-members", `Closed org ${org.id} must not retain knownMemberIds`);
      }
    }
    for (const mid of org.knownMemberIds) {
      const member = state.characters[mid];
      if (member === undefined) {
        push("missing-org-member", `Organization ${org.id} lists missing member ${mid}`);
      } else {
        if (member.survival.kind !== "alive") {
          push("deceased-org-member", `Organization ${org.id} retains deceased member ${mid}`);
        }
        if (member.regionId !== org.regionId) {
          push("org-member-region-mismatch", `Organization ${org.id} member ${mid} in different region`);
        }
        if (member.employment.kind !== "employed" || member.employment.employerOrgId !== org.id) {
          push("org-member-employment-mismatch", `Organization ${org.id} member ${mid} not employed there`);
        }
      }
    }
  }

  // Relationships
  const relIds = new Set<string>();
  for (const rel of state.relationships) {
    if (relIds.has(rel.id)) {
      push("duplicate-relationship-id", `Duplicate relationship id ${rel.id}`);
    }
    relIds.add(rel.id);
    if (rel.fromId === rel.toId) {
      push("self-relationship", `Relationship ${rel.id} links character to itself`);
    }
    if (!(rel.fromId in state.characters) || !(rel.toId in state.characters)) {
      push("missing-relationship-character", `Relationship ${rel.id} references missing character`);
    }
    if (!isUnitNumber(rel.closeness) || !isUnitNumber(rel.trust)) {
      push("invalid-relationship-scores", `Relationship ${rel.id} scores out of [0,1]`);
    }
    if ((rel.lastInteractionMonth as number) > (state.currentMonth as number)) {
      push("future-relationship-month", `Relationship ${rel.id} lastInteractionMonth exceeds currentMonth`);
    }
    if (
      rel.lastObservedMonth !== undefined &&
      (rel.lastObservedMonth as number) > (state.currentMonth as number)
    ) {
      push("future-relationship-observed-month", `Relationship ${rel.id} lastObservedMonth exceeds currentMonth`);
    }
  }

  // World regions & shocks
  for (const region of world.pack.regions) {
    const regState = state.worldRegions[region.id];
    if (regState === undefined) {
      push("missing-region-state", `Missing worldRegion ${region.id}`);
    } else if (
      !Number.isSafeInteger(regState.backgroundPopulation) ||
      regState.backgroundPopulation <= 0 ||
      !Number.isFinite(regState.economyDemandIndex) ||
      regState.economyDemandIndex <= 0
    ) {
      push("invalid-region-state", `Invalid metrics for region ${region.id}`);
    }
  }

  const shockKeys = new Set<string>();
  for (const shock of state.appliedShocks) {
    if (!world.regionsById.has(shock.regionId)) {
      push("unknown-shock-region", `Shock ${shock.shockId} references unknown region ${shock.regionId}`);
    }
    if ((shock.month as number) > (state.currentMonth as number)) {
      push("future-shock-month", `Shock ${shock.shockId} month exceeds currentMonth`);
    }
    const key = `${shock.shockId}:${shock.regionId}:${String(shock.month)}`;
    if (shockKeys.has(key)) {
      push("duplicate-shock", `Duplicate shared shock ${key}`);
    }
    shockKeys.add(key);
  }

  for (const encId of Object.keys(state.encounterCooldownUntilMonth)) {
    if (!world.encountersById.has(encId)) {
      push("unknown-cooldown-encounter", `Cooldown references unknown encounter ${encId}`);
    }
  }
  for (const sched of state.scheduledEncounters) {
    if (!world.encountersById.has(sched.encounterId)) {
      push("unknown-scheduled-encounter", `Scheduled encounter ${sched.encounterId} does not exist`);
    }
    if ((sched.expiresMonth as number) < (sched.triggerMonth as number)) {
      push("invalid-scheduled-window", `Scheduled encounter ${sched.encounterId} expires before trigger`);
    }
    if (sched.participantId !== undefined && !(sched.participantId in state.characters)) {
      push(
        "missing-scheduled-participant",
        `Scheduled encounter ${sched.encounterId} references missing participant ${sched.participantId}`
      );
    }
    if (sched.sourceEncounterId !== undefined && !world.encountersById.has(sched.sourceEncounterId)) {
      push(
        "unknown-scheduled-source",
        `Scheduled encounter source ${sched.sourceEncounterId} does not exist`
      );
    }
  }

  return violations;
}
