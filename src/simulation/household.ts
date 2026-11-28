import type { LoadedWorld } from "../content/worldLoader.js";
import type { CarePlacement, Character, Household, HousingTier } from "../domain/character.js";
import type { DomainEvent } from "../domain/events.js";
import {
  addCents,
  asCents,
  asHouseholdId,
  deriveAgeMonths,
  type Cents,
  type MonthIndex,
  type RegionId
} from "../domain/types.js";
import {
  calculateCountableMonthlyIncomeCents,
  calculateSingleAdultBaselineCostCents,
  hasOutOfHomeCareHistory,
  type CoResidentSupportTransfer
} from "./economy.js";
import type { GameState } from "./engine.js";
import { reactivateNpc, setNpcDormant, stepNpcSingleMonth } from "./population.js";
import { sampleBernoulli } from "./prng.js";
import {
  allocateUniqueId,
  buildIndependentAdultHousehold,
  ensureNpcIndependentHousehold,
  moveCharacterToHousehold,
  terminateCharacterEmployment,
  transitionMinorToCareHousehold,
  upsertRelationship
} from "./transitions.js";

const ADULTHOOD_MONTHS = 216;
const OWNED_HOME_SALE_PROCEEDS_CENTS = 1200000;

/**
 * Returns true when a household is a childhood origin or out-of-home care household
 * rather than the player's own independent or joint family household.
 */
export function isOriginOrCareHousehold(household: Household): boolean {
  return household.guardianIds.length > 0 || household.id === "hh-origin";
}

/**
 * Recomputes household essential living cost across housing tier or regional changes
 * while preserving any co-resident adult/child cost increments above single-adult baseline.
 */
export function calculateAdjustedHouseholdEssentialCostCents(params: Readonly<{
  currentHousehold: Household;
  fromTier: HousingTier;
  fromAdultBaseCostCents: number;
  toTier: HousingTier;
  toAdultBaseCostCents: number;
}>): Cents {
  const fromBaseline = calculateSingleAdultBaselineCostCents(
    params.fromTier,
    params.fromAdultBaseCostCents
  ) as number;
  const toBaseline = calculateSingleAdultBaselineCostCents(
    params.toTier,
    params.toAdultBaseCostCents
  ) as number;
  const sharedDelta = Math.max(
    0,
    (params.currentHousehold.monthlyEssentialCostCents as number) - fromBaseline
  );
  return asCents(toBaseline + sharedDelta);
}

/**
 * Selects living co-resident household members who accompany the player when moving
 * or upgrading out of a shared household.
 */
export function getAccompanyingHouseholdMemberIds(
  household: Household,
  playerId: Character["id"],
  characters: Readonly<Record<string, Character>>,
  currentMonth: MonthIndex
): readonly Character["id"][] {
  const originOrCare = isOriginOrCareHousehold(household);
  const accompanying: Character["id"][] = [];
  for (const memberId of [...household.memberIds].sort((a, b) => a.localeCompare(b))) {
    if (memberId === playerId) {
      continue;
    }
    const member = characters[memberId];
    if (member === undefined || member.survival.kind !== "alive") {
      continue;
    }
    if (originOrCare) {
      if (
        deriveAgeMonths(member.birthMonth, currentMonth) < ADULTHOOD_MONTHS &&
        member.guardianIds.includes(playerId)
      ) {
        accompanying.push(memberId);
      }
      continue;
    }
    accompanying.push(memberId);
  }
  return accompanying;
}

function settleDissolvedHouseholdResources(params: Readonly<{
  households: Readonly<Record<string, Household>>;
  characters: Readonly<Record<string, Character>>;
  fromHousehold: Household;
  player: Character;
}>): Readonly<{
  households: Readonly<Record<string, Household>>;
  player: Character;
}> {
  const remaining = params.households[params.fromHousehold.id];
  if (remaining === undefined) {
    return {
      households: params.households,
      player: {
        ...params.player,
        cashCents: addCents(params.player.cashCents, params.fromHousehold.cashCents),
        arrearsCents: addCents(params.player.arrearsCents, params.fromHousehold.arrearsCents)
      }
    };
  }

  const hasLivingMember = remaining.memberIds.some(
    (memberId) => params.characters[memberId]?.survival.kind === "alive"
  );
  if (hasLivingMember) {
    return {
      households: params.households,
      player: params.player
    };
  }

  return {
    households: {
      ...params.households,
      [remaining.id]: {
        ...remaining,
        cashCents: asCents(0),
        arrearsCents: asCents(0),
        monthlyIncomeCents: asCents(0),
        monthlyEssentialCostCents: asCents(0)
      }
    },
    player: {
      ...params.player,
      cashCents: addCents(params.player.cashCents, remaining.cashCents),
      arrearsCents: addCents(params.player.arrearsCents, remaining.arrearsCents)
    }
  };
}

function deriveIndependentCarePlacement(
  player: Character,
  month: MonthIndex
): CarePlacement {
  if (player.carePlacement.kind === "independent-adult") {
    return player.carePlacement;
  }
  return {
    kind: "independent-adult",
    exitedMonth: month,
    hadOutOfHomeCare: hasOutOfHomeCareHistory(player.carePlacement, player.birthContext)
  };
}

/**
 * Applies a housing tier change atomically across the player, household metadata,
 * household essential cost, and all living co-resident family members.
 */
export function applyHouseholdHousingTierChange(params: Readonly<{
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  player: Character;
  currentHousehold: Household;
  nextTier: HousingTier;
  adultBaseCostCents: number;
  cashDeltaCents: number;
  month: MonthIndex;
  lifeLogLength: number;
  allowOriginDeparture: boolean;
}>): Readonly<{
  characters: Readonly<Record<string, Character>>;
  households: Readonly<Record<string, Household>>;
  player: Character;
  household: Household;
}> {
  const {
    player,
    currentHousehold,
    nextTier,
    adultBaseCostCents,
    cashDeltaCents,
    month,
    lifeLogLength,
    allowOriginDeparture
  } = params;
  const originOrCare = isOriginOrCareHousehold(currentHousehold);

  if (allowOriginDeparture && originOrCare) {
    const accompanyingIds = getAccompanyingHouseholdMemberIds(
      currentHousehold,
      player.id,
      params.characters,
      month
    );
    const nextHouseholdId = allocateUniqueId(
      `hh-ind-${String(month)}-${String(lifeLogLength)}`,
      params.households,
      asHouseholdId
    );
    const baseCost = calculateSingleAdultBaselineCostCents(nextTier, adultBaseCostCents) as number;
    const initialCost = asCents(baseCost + accompanyingIds.length * 35000);
    const baseHousehold = buildIndependentAdultHousehold(
      nextHouseholdId,
      player.id,
      player.regionId,
      nextTier,
      initialCost
    );

    const nextCharacters: Record<string, Character> = { ...params.characters };
    let nextHouseholds = moveCharacterToHousehold(
      params.households,
      player.id,
      currentHousehold.id,
      baseHousehold
    );
    let combinedIncome = calculateCountableMonthlyIncomeCents(player) as number;

    for (const memberId of accompanyingIds) {
      const member = nextCharacters[memberId];
      if (member === undefined) {
        continue;
      }
      const targetHh = nextHouseholds[nextHouseholdId] ?? baseHousehold;
      nextHouseholds = moveCharacterToHousehold(
        nextHouseholds,
        memberId,
        member.householdId,
        targetHh
      );
      const updatedMember: Character = {
        ...member,
        householdId: nextHouseholdId,
        housingTier: nextTier
      };
      nextCharacters[memberId] = updatedMember;
      combinedIncome += calculateCountableMonthlyIncomeCents(updatedMember) as number;
    }

    const formedHousehold = nextHouseholds[nextHouseholdId] ?? baseHousehold;
    nextHouseholds = {
      ...nextHouseholds,
      [nextHouseholdId]: {
        ...formedHousehold,
        monthlyIncomeCents: asCents(combinedIncome)
      }
    };

    const settled = settleDissolvedHouseholdResources({
      households: nextHouseholds,
      characters: nextCharacters,
      fromHousehold: currentHousehold,
      player
    });
    nextHouseholds = { ...settled.households };

    const updatedPlayer: Character = {
      ...settled.player,
      householdId: nextHouseholdId,
      housingTier: nextTier,
      carePlacement: deriveIndependentCarePlacement(settled.player, month),
      cashCents: asCents((settled.player.cashCents as number) + cashDeltaCents)
    };
    nextCharacters[updatedPlayer.id] = updatedPlayer;

    return {
      characters: nextCharacters,
      households: nextHouseholds,
      player: updatedPlayer,
      household: nextHouseholds[nextHouseholdId] ?? formedHousehold
    };
  }

  if (!originOrCare) {
    const nextCharacters: Record<string, Character> = { ...params.characters };
    const updatedHousehold: Household = {
      ...currentHousehold,
      housingTypeKey: `housingTier.${nextTier}`,
      monthlyEssentialCostCents: calculateAdjustedHouseholdEssentialCostCents({
        currentHousehold,
        fromTier: player.housingTier,
        fromAdultBaseCostCents: adultBaseCostCents,
        toTier: nextTier,
        toAdultBaseCostCents: adultBaseCostCents
      })
    };
    for (const memberId of currentHousehold.memberIds) {
      if (memberId === player.id) {
        continue;
      }
      const member = nextCharacters[memberId];
      if (member !== undefined && member.survival.kind === "alive") {
        nextCharacters[memberId] = {
          ...member,
          housingTier: nextTier
        };
      }
    }
    const updatedPlayer: Character = {
      ...player,
      housingTier: nextTier,
      carePlacement: deriveIndependentCarePlacement(player, month),
      cashCents: asCents((player.cashCents as number) + cashDeltaCents)
    };
    nextCharacters[updatedPlayer.id] = updatedPlayer;

    return {
      characters: nextCharacters,
      households: {
        ...params.households,
        [updatedHousehold.id]: updatedHousehold
      },
      player: updatedPlayer,
      household: updatedHousehold
    };
  }

  const updatedPlayer: Character = {
    ...player,
    housingTier: nextTier,
    cashCents: asCents((player.cashCents as number) + cashDeltaCents)
  };
  return {
    characters: {
      ...params.characters,
      [updatedPlayer.id]: updatedPlayer
    },
    households: params.households,
    player: updatedPlayer,
    household: currentHousehold
  };
}

/**
 * Migrates the player and any co-resident spouse/partner and dependent children together,
 * releasing local regional employment slots and settling dissolved household balances.
 */
export function applyFamilyRegionMigration(params: Readonly<{
  state: GameState;
  player: Character;
  toRegionId: RegionId;
  moveCostCents: number;
  world: LoadedWorld;
}>): Readonly<{
  state: GameState;
  events: readonly DomainEvent[];
}> {
  const { state, player, toRegionId, moveCostCents, world } = params;
  const fromRegionId = player.regionId;
  const currentHousehold = state.households[player.householdId];
  if (currentHousehold === undefined) {
    throw new Error(`Missing household: ${player.householdId}`);
  }

  const accompanyingIds = getAccompanyingHouseholdMemberIds(
    currentHousehold,
    player.id,
    state.characters,
    state.currentMonth
  );
  const accompanyingSet = new Set<string>(accompanyingIds);

  let nextNpcRng = state.rng.npc;
  let nextOrganizations = state.organizations;
  const nextCharacters: Record<string, Character> = { ...state.characters };

  for (const [id, char] of Object.entries(nextCharacters)) {
    if (id === player.id || accompanyingSet.has(id)) {
      continue;
    }
    const hasPersistentTie =
      player.guardianIds.includes(char.id) ||
      state.relationships.some(
        (rel) =>
          (rel.fromId === player.id && rel.toId === char.id) ||
          (rel.toId === player.id && rel.fromId === char.id)
      );
    if (char.regionId === fromRegionId && char.resolution === "active" && !hasPersistentTie) {
      nextCharacters[id] = setNpcDormant(char, state.currentMonth);
    } else if (char.regionId === toRegionId && char.resolution === "dormant") {
      const reactivated = reactivateNpc(
        char,
        state.currentMonth,
        world,
        nextNpcRng,
        state.appliedShocks,
        nextOrganizations,
        state.seed
      );
      nextCharacters[id] = reactivated.character;
      nextNpcRng = reactivated.nextRng;
      nextOrganizations = reactivated.organizations;
    }
  }

  const fromRegion = world.regionsById.get(fromRegionId);
  const destRegion = world.regionsById.get(toRegionId);
  const fromAdultBaseCost = fromRegion?.adultMonthlyEssentialCostCents ?? 135000;
  const destAdultBaseCost = destRegion?.adultMonthlyEssentialCostCents ?? 135000;
  const nextHousingTier: HousingTier = "studio-rental";
  const newHouseholdId = allocateUniqueId(
    `hh-move-${toRegionId}-${String(state.currentMonth)}-${String(state.lifeLog.length)}`,
    state.households,
    asHouseholdId
  );

  const originOrCare = isOriginOrCareHousehold(currentHousehold);
  const destEssentialCost =
    originOrCare && accompanyingIds.length === 0
      ? calculateSingleAdultBaselineCostCents(nextHousingTier, destAdultBaseCost)
      : originOrCare
        ? asCents(
            (calculateSingleAdultBaselineCostCents(nextHousingTier, destAdultBaseCost) as number) +
              accompanyingIds.length * 35000
          )
        : calculateAdjustedHouseholdEssentialCostCents({
            currentHousehold,
            fromTier: player.housingTier,
            fromAdultBaseCostCents: fromAdultBaseCost,
            toTier: nextHousingTier,
            toAdultBaseCostCents: destAdultBaseCost
          });

  const baseDestinationHousehold = buildIndependentAdultHousehold(
    newHouseholdId,
    player.id,
    toRegionId,
    nextHousingTier,
    destEssentialCost
  );

  let nextHouseholds = moveCharacterToHousehold(
    state.households,
    player.id,
    player.householdId,
    baseDestinationHousehold
  );

  const emittedEvents: DomainEvent[] = [];
  let nextEmployment = player.employment;
  if (player.employment.kind === "employed") {
    const termRes = terminateCharacterEmployment(
      player,
      nextOrganizations,
      state.currentMonth,
      { kind: "unemployed" }
    );
    nextEmployment = termRes.character.employment;
    nextOrganizations = termRes.organizations;
    if (termRes.event !== null) {
      emittedEvents.push(termRes.event);
    }
  }

  const saleProceedsCents =
    player.housingTier === "owned-home" ? OWNED_HOME_SALE_PROCEEDS_CENTS : 0;
  let movedPlayer: Character = {
    ...player,
    regionId: toRegionId,
    householdId: newHouseholdId,
    housingTier: nextHousingTier,
    carePlacement: deriveIndependentCarePlacement(player, state.currentMonth),
    employment: nextEmployment
  };
  let combinedIncome = calculateCountableMonthlyIncomeCents(movedPlayer) as number;

  for (const memberId of accompanyingIds) {
    const member = nextCharacters[memberId];
    if (member === undefined) {
      continue;
    }
    let memberEmployment = member.employment;
    if (member.employment.kind === "employed") {
      const memberTerm = terminateCharacterEmployment(
        member,
        nextOrganizations,
        state.currentMonth,
        { kind: "unemployed" }
      );
      memberEmployment = memberTerm.character.employment;
      nextOrganizations = memberTerm.organizations;
    }
    const targetHh = nextHouseholds[newHouseholdId] ?? baseDestinationHousehold;
    nextHouseholds = moveCharacterToHousehold(
      nextHouseholds,
      memberId,
      member.householdId,
      targetHh
    );
    const movedMember: Character = {
      ...member,
      regionId: toRegionId,
      householdId: newHouseholdId,
      housingTier: nextHousingTier,
      employment: memberEmployment
    };
    nextCharacters[memberId] = movedMember;
    combinedIncome += calculateCountableMonthlyIncomeCents(movedMember) as number;
  }

  const destinationHh = nextHouseholds[newHouseholdId] ?? baseDestinationHousehold;
  nextHouseholds = {
    ...nextHouseholds,
    [newHouseholdId]: {
      ...destinationHh,
      monthlyIncomeCents: asCents(combinedIncome)
    }
  };

  const settled = settleDissolvedHouseholdResources({
    households: nextHouseholds,
    characters: nextCharacters,
    fromHousehold: currentHousehold,
    player: movedPlayer
  });
  nextHouseholds = { ...settled.households };
  movedPlayer = {
    ...settled.player,
    cashCents: asCents(
      (settled.player.cashCents as number) + saleProceedsCents - moveCostCents
    )
  };
  nextCharacters[movedPlayer.id] = movedPlayer;

  const movedEvent: DomainEvent = {
    kind: "region-moved",
    month: state.currentMonth,
    fromRegionId,
    toRegionId,
    moveCostCents: asCents(moveCostCents)
  };
  const allEvents = [movedEvent, ...emittedEvents];

  return {
    state: {
      ...state,
      characters: nextCharacters,
      households: nextHouseholds,
      organizations: nextOrganizations,
      lifeLog: [...state.lifeLog, ...allEvents],
      rng: {
        ...state.rng,
        npc: nextNpcRng
      }
    },
    events: allEvents
  };
}

/**
 * Advances active NPCs, co-resident cost-sharing ledger transfers, sibling household
 * independence transitions, and childhood guardian mortality transitions for one month.
 */
export function advanceActiveNpcsAndGuardians(params: Readonly<{
  state: GameState;
  player: Character;
  household: Household;
  nextMonth: MonthIndex;
  ageMonths: number;
  world: LoadedWorld;
  regionShockCostThisMonth: ReadonlyMap<RegionId, number>;
  coResidentTransfers: readonly CoResidentSupportTransfer[];
}>): Readonly<{
  state: GameState;
  player: Character;
  household: Household;
  events: readonly DomainEvent[];
}> {
  const { state, nextMonth, ageMonths, world, regionShockCostThisMonth } = params;
  let nextCharacters: Record<string, Character> = { ...state.characters };
  let nextHouseholds: Record<string, Household> = { ...state.households };
  let nextOrganizations = state.organizations;
  let nextRelationships = [...state.relationships];
  let nextNpcRng = state.rng.npc;
  const emittedEvents: DomainEvent[] = [];
  const coResidentTransferById = new Map(
    params.coResidentTransfers.map((transfer) => [transfer.characterId, transfer])
  );

  const householdBefore = nextHouseholds[params.household.id] ?? params.household;
  let deceasedGuardiansInPlayerHh = 0;
  let inheritedJointCashCents = 0;

  for (const npcId of Object.keys(nextCharacters).sort()) {
    if (npcId === params.player.id) {
      continue;
    }
    const npc = nextCharacters[npcId];
    if (npc === undefined || npc.survival.kind === "deceased" || npc.resolution !== "active") {
      continue;
    }

    const isInPlayerHousehold = npc.householdId === params.household.id;
    const shockDelta = regionShockCostThisMonth.get(npc.regionId) ?? 0;
    const regionDemand = state.worldRegions[npc.regionId]?.economyDemandIndex ?? 1.0;
    const isMinorGuardian =
      isInPlayerHousehold &&
      ageMonths < ADULTHOOD_MONTHS &&
      householdBefore.guardianIds.includes(npc.id);
    const allowEmploymentSearch = !isMinorGuardian;
    const stepOut = stepNpcSingleMonth(
      npc,
      nextMonth,
      world,
      nextNpcRng,
      nextOrganizations,
      shockDelta,
      !isInPlayerHousehold,
      regionDemand,
      allowEmploymentSearch,
      state.seed
    );
    let updatedNpc = stepOut.character;
    const coResidentTransfer = coResidentTransferById.get(npc.id);
    if (isInPlayerHousehold && coResidentTransfer !== undefined) {
      updatedNpc = {
        ...updatedNpc,
        cashCents: addCents(
          updatedNpc.cashCents,
          asCents(
            (coResidentTransfer.incomeCents as number) -
              (coResidentTransfer.supportCents as number)
          )
        )
      };
    }
    nextCharacters[npcId] = updatedNpc;
    nextNpcRng = stepOut.nextRng;
    nextOrganizations = stepOut.organizations;

    if (!isInPlayerHousehold) {
      const npcHh = nextHouseholds[updatedNpc.householdId];
      if (npcHh !== undefined && npcHh.memberIds.length === 1) {
        nextHouseholds[npcHh.id] = {
          ...npcHh,
          cashCents: updatedNpc.cashCents,
          arrearsCents: updatedNpc.arrearsCents,
          monthlyIncomeCents: calculateCountableMonthlyIncomeCents(updatedNpc)
        };
      }
    } else if (!stepOut.diedThisMonth && ageMonths >= ADULTHOOD_MONTHS) {
      const prevNpcInc = calculateCountableMonthlyIncomeCents(npc) as number;
      const nextNpcInc = calculateCountableMonthlyIncomeCents(updatedNpc) as number;
      if (nextNpcInc !== prevNpcInc) {
        const curPlayerHh = nextHouseholds[updatedNpc.householdId];
        if (curPlayerHh !== undefined) {
          nextHouseholds[curPlayerHh.id] = {
            ...curPlayerHh,
            monthlyIncomeCents: asCents(
              Math.max(0, (curPlayerHh.monthlyIncomeCents as number) + (nextNpcInc - prevNpcInc))
            )
          };
        }
      }
    }

    if (
      !stepOut.diedThisMonth &&
      params.player.employment.kind === "employed" &&
      params.player.employment.employerOrgId !== undefined &&
      updatedNpc.employment.kind === "employed" &&
      updatedNpc.employment.employerOrgId === params.player.employment.employerOrgId &&
      !nextRelationships.some((r) => r.fromId === params.player.id && r.toId === updatedNpc.id)
    ) {
      nextRelationships = [
        ...upsertRelationship(
          upsertRelationship(nextRelationships, {
            fromId: params.player.id,
            toId: updatedNpc.id,
            kind: "coworker",
            closenessDelta: 0.05,
            trustDelta: 0.05,
            month: nextMonth
          }),
          {
            fromId: updatedNpc.id,
            toId: params.player.id,
            kind: "coworker",
            closenessDelta: 0.05,
            trustDelta: 0.05,
            month: nextMonth
          }
        )
      ];
    }

    // Employed adult siblings leave origin childhood household for independent households
    const isPlayerSibling =
      isInPlayerHousehold &&
      nextRelationships.some(
        (relationship) =>
          relationship.kind === "sibling" &&
          ((relationship.fromId === params.player.id && relationship.toId === updatedNpc.id) ||
            (relationship.fromId === updatedNpc.id && relationship.toId === params.player.id))
      );
    if (
      !stepOut.diedThisMonth &&
      isPlayerSibling &&
      !householdBefore.guardianIds.includes(updatedNpc.id) &&
      deriveAgeMonths(updatedNpc.birthMonth, nextMonth) >= ADULTHOOD_MONTHS &&
      updatedNpc.employment.kind === "employed"
    ) {
      const sibRegion = world.regionsById.get(updatedNpc.regionId);
      const indHhRes = ensureNpcIndependentHousehold(
        nextHouseholds,
        updatedNpc.id,
        updatedNpc.regionId,
        asCents(sibRegion?.adultMonthlyEssentialCostCents ?? 135000)
      );
      const sibHh = indHhRes.households[indHhRes.householdId];
      if (sibHh !== undefined) {
        const updatedSibHh: Household = {
          ...sibHh,
          monthlyIncomeCents: calculateCountableMonthlyIncomeCents(updatedNpc)
        };
        nextHouseholds = {
          ...moveCharacterToHousehold(
            indHhRes.households,
            updatedNpc.id,
            updatedNpc.householdId,
            updatedSibHh
          )
        };
        nextCharacters[npcId] = {
          ...updatedNpc,
          householdId: indHhRes.householdId
        };
      }
    }

    const isLocallyObservable =
      isInPlayerHousehold || updatedNpc.regionId === params.player.regionId;
    if (stepOut.healthChangedThisMonth && updatedNpc.health.condition !== "healthy") {
      const hasPlayerTie =
        isInPlayerHousehold ||
        nextRelationships.some((r) => r.toId === npc.id || r.fromId === npc.id);
      if (hasPlayerTie && isLocallyObservable) {
        emittedEvents.push({
          kind: "health-changed",
          month: nextMonth,
          characterId: updatedNpc.id,
          characterName: updatedNpc.name,
          health: updatedNpc.health
        });
      }
    }

    if (stepOut.diedThisMonth) {
      const hasPlayerTie =
        isInPlayerHousehold ||
        nextRelationships.some((r) => r.toId === npc.id || r.fromId === npc.id);
      if (hasPlayerTie && isLocallyObservable) {
        emittedEvents.push({
          kind: "npc-died",
          month: nextMonth,
          characterId: stepOut.character.id,
          name: stepOut.character.name,
          causeKey: stepOut.causeKey ?? "death.cause.aging"
        });
      }

      const memberHh = nextHouseholds[updatedNpc.householdId];
      if (memberHh !== undefined) {
        if (memberHh.guardianIds.includes(updatedNpc.id)) {
          if (memberHh.id === householdBefore.id) {
            deceasedGuardiansInPlayerHh += 1;
          }
          nextHouseholds[memberHh.id] = {
            ...memberHh,
            guardianIds: memberHh.guardianIds.filter((gid) => gid !== updatedNpc.id)
          };
        }

        if (isInPlayerHousehold && ageMonths >= ADULTHOOD_MONTHS) {
          const refreshedHh = nextHouseholds[memberHh.id] ?? memberHh;
          const prevNpcInc = calculateCountableMonthlyIncomeCents(npc) as number;
          const nextIncome = Math.max(0, (refreshedHh.monthlyIncomeCents as number) - prevNpcInc);
          let nextCost = refreshedHh.monthlyEssentialCostCents as number;
          if (!isOriginOrCareHousehold(refreshedHh)) {
            const playerRegion = world.regionsById.get(params.player.regionId);
            const adultBaseCost = playerRegion?.adultMonthlyEssentialCostCents ?? 135000;
            const baseline = calculateSingleAdultBaselineCostCents(
              params.player.housingTier,
              adultBaseCost
            ) as number;
            const npcAgeMonths = deriveAgeMonths(npc.birthMonth, nextMonth);
            const costReduction =
              npcAgeMonths < ADULTHOOD_MONTHS ? 35000 : Math.round(adultBaseCost * 0.25);
            nextCost = Math.max(baseline, nextCost - costReduction);
            if ((updatedNpc.cashCents as number) > 0) {
              inheritedJointCashCents += updatedNpc.cashCents as number;
              nextCharacters[npcId] = {
                ...updatedNpc,
                cashCents: asCents(0)
              };
            }
          }
          nextHouseholds[refreshedHh.id] = {
            ...refreshedHh,
            monthlyIncomeCents: asCents(nextIncome),
            monthlyEssentialCostCents: asCents(nextCost)
          };
        }
      }
    }
  }

  let nextPlayer = nextCharacters[params.player.id] ?? params.player;
  if (inheritedJointCashCents > 0) {
    nextPlayer = {
      ...nextPlayer,
      cashCents: asCents((nextPlayer.cashCents as number) + inheritedJointCashCents)
    };
    nextCharacters[nextPlayer.id] = nextPlayer;
  }
  let nextHousehold = nextHouseholds[nextPlayer.householdId] ?? householdBefore;

  if (
    deceasedGuardiansInPlayerHh > 0 &&
    ageMonths < ADULTHOOD_MONTHS &&
    householdBefore.guardianIds.length > 0
  ) {
    const prevGuardianCount = householdBefore.guardianIds.length;
    const nextGuardianCount = nextHousehold.guardianIds.length;
    const prevIncome = householdBefore.monthlyIncomeCents as number;
    const reducedIncome =
      nextGuardianCount <= 0 ? 0 : Math.round((prevIncome * nextGuardianCount) / prevGuardianCount);
    nextHousehold = {
      ...nextHousehold,
      monthlyIncomeCents: asCents(reducedIncome)
    };
    nextHouseholds[nextHousehold.id] = nextHousehold;
    emittedEvents.push({
      kind: "household-shock",
      month: nextMonth,
      shockType: "guardian-died",
      incomeDeltaCents: asCents(reducedIncome - prevIncome),
      costDeltaCents: asCents(0)
    });

    if (nextGuardianCount === 0 && nextPlayer.carePlacement.kind !== "independent-adult") {
      const careType = (() => {
        if (
          nextPlayer.carePlacement.kind === "out-of-home-care" &&
          nextPlayer.carePlacement.careType !== "kinship"
        ) {
          return "foster" as const;
        }
        const careRoll = sampleBernoulli(nextNpcRng, 0.5);
        nextNpcRng = careRoll.next;
        return careRoll.value ? ("kinship" as const) : ("foster" as const);
      })();
      const coResidentMinorIds = nextHousehold.memberIds.filter((mid) => {
        if (mid === nextPlayer.id) {
          return false;
        }
        const member = nextCharacters[mid];
        return (
          member !== undefined &&
          member.survival.kind === "alive" &&
          deriveAgeMonths(member.birthMonth, nextMonth) < ADULTHOOD_MONTHS
        );
      });

      const careRes = transitionMinorToCareHousehold({
        characters: nextCharacters,
        households: nextHouseholds,
        relationships: nextRelationships,
        player: nextPlayer,
        fromHousehold: nextHousehold,
        coResidentMinorIds,
        careType,
        housingTypeKey: careType === "kinship" ? "housing.kinship" : "housing.foster",
        monthlySupportCents: careType === "kinship" ? 65000 : 75000,
        caregiverName: careType === "kinship" ? "친족 보호자" : "위탁 보호자",
        caregiverBirthYear: world.pack.baseBirthYear - 36,
        caregiverBirthMonth: world.pack.baseBirthMonth,
        month: nextMonth,
        hhIdPrefix: `hh-care-orphan-${String(nextMonth)}`,
        caregiverIdPrefix: `char-caregiver-${String(nextMonth)}`
      });
      nextCharacters = { ...careRes.characters };
      nextHouseholds = { ...careRes.households };
      nextRelationships = [...careRes.relationships];
      nextPlayer = nextCharacters[nextPlayer.id] ?? nextPlayer;
      nextHousehold = nextHouseholds[careRes.careHouseholdId] ?? nextHousehold;
      emittedEvents.push(careRes.event);
    }
  }

  return {
    state: {
      ...state,
      characters: nextCharacters,
      households: nextHouseholds,
      organizations: nextOrganizations,
      relationships: nextRelationships,
      rng: {
        ...state.rng,
        npc: nextNpcRng
      }
    },
    player: nextPlayer,
    household: nextHousehold,
    events: emittedEvents
  };
}
