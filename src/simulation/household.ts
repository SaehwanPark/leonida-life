import type { LoadedWorld } from "../content/worldLoader.js";
import type { Character, Household, HousingTier } from "../domain/character.js";
import type { DomainEvent } from "../domain/events.js";
import {
  addCents,
  addMonths,
  asCents,
  asHouseholdId,
  deriveAgeMonths,
  fromMonthIndex,
  type Cents,
  type CharacterId,
  type HouseholdId,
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
  deriveIndependentCarePlacement,
  ensureNpcIndependentHousehold,
  isOriginOrCareHousehold,
  moveCharacterToHousehold,
  recordRelationshipObservation,
  settleDissolvedHouseholdResources,
  terminateCharacterEmployment,
  transitionMinorToCareHousehold,
  upsertRelationship
} from "./transitions.js";

export { isOriginOrCareHousehold };

const ADULTHOOD_MONTHS = 216;
const OWNED_HOME_SALE_PROCEEDS_CENTS = 1200000;
const CHILD_MONTHLY_ESSENTIAL_COST_CENTS = 35000;
const ADULT_CORESIDENT_COST_RATIO = 0.25;

function isLivingMinor(character: Character, month: MonthIndex): boolean {
  return (
    character.survival.kind === "alive" &&
    deriveAgeMonths(character.birthMonth, month) < ADULTHOOD_MONTHS
  );
}

function getHouseholdLivingAdults(
  household: Household,
  characters: Readonly<Record<string, Character>>,
  month: MonthIndex,
  excludeId?: CharacterId
): readonly Character[] {
  return household.memberIds
    .filter((mid) => mid !== excludeId)
    .map((mid) => characters[mid])
    .filter(
      (member): member is Character =>
        member !== undefined &&
        member.survival.kind === "alive" &&
        deriveAgeMonths(member.birthMonth, month) >= ADULTHOOD_MONTHS
    );
}

function hasLivingResponsibleGuardianInHousehold(
  minor: Character,
  household: Household,
  characters: Readonly<Record<string, Character>>,
  month: MonthIndex,
  playerId: CharacterId
): boolean {
  const hasPersonalGuardianInHh = minor.guardianIds.some((gid) => {
    const guardian = characters[gid];
    return (
      guardian !== undefined &&
      guardian.survival.kind === "alive" &&
      guardian.householdId === household.id &&
      household.memberIds.includes(gid) &&
      deriveAgeMonths(guardian.birthMonth, month) >= ADULTHOOD_MONTHS
    );
  });
  if (!hasPersonalGuardianInHh) {
    return false;
  }
  if (minor.id === playerId || isOriginOrCareHousehold(household)) {
    return household.guardianIds.some((gid) => {
      const guardian = characters[gid];
      return (
        household.memberIds.includes(gid) &&
        guardian !== undefined &&
        guardian.survival.kind === "alive" &&
        deriveAgeMonths(guardian.birthMonth, month) >= ADULTHOOD_MONTHS
      );
    });
  }
  return true;
}

function applyChildAdulthoodBoundary(params: Readonly<{
  npc: Character;
  previousNpc: Character;
  previousMonth: MonthIndex;
  nextMonth: MonthIndex;
  households: Record<string, Household>;
  characters: Readonly<Record<string, Character>>;
  world: LoadedWorld;
}>): Character {
  const { npc, previousNpc, previousMonth, nextMonth, households, characters, world } = params;
  const prevAgeMonths = deriveAgeMonths(previousNpc.birthMonth, previousMonth);
  const nextAgeMonths = deriveAgeMonths(npc.birthMonth, nextMonth);
  if (prevAgeMonths >= ADULTHOOD_MONTHS || nextAgeMonths < ADULTHOOD_MONTHS) {
    return npc;
  }

  const transitionedNpc: Character =
    npc.carePlacement.kind === "independent-adult"
      ? npc
      : {
          ...npc,
          carePlacement: {
            kind: "independent-adult",
            exitedMonth: nextMonth,
            hadOutOfHomeCare: hasOutOfHomeCareHistory(npc.carePlacement, npc.birthContext)
          }
        };

  const curHh = households[transitionedNpc.householdId];
  if (curHh !== undefined && !isOriginOrCareHousehold(curHh)) {
    const hhRegion = world.regionsById.get(curHh.regionId);
    const adultBaseCost = hhRegion?.adultMonthlyEssentialCostCents ?? 135000;
    const adultCoResidentCost = Math.round(adultBaseCost * ADULT_CORESIDENT_COST_RATIO);
    const remainingAdults = getHouseholdLivingAdults(curHh, characters, nextMonth, transitionedNpc.id);
    const headAdult = remainingAdults[0];
    const minFloor =
      headAdult !== undefined
        ? (calculateSingleAdultBaselineCostCents(headAdult.housingTier, adultBaseCost) as number)
        : 0;
    households[curHh.id] = {
      ...curHh,
      monthlyEssentialCostCents: asCents(
        Math.max(
          minFloor,
          (curHh.monthlyEssentialCostCents as number) -
            CHILD_MONTHLY_ESSENTIAL_COST_CENTS +
            adultCoResidentCost
        )
      )
    };
  }

  return transitionedNpc;
}

function adjustHouseholdOnMemberDeath(params: Readonly<{
  household: Household;
  deceasedBeforeStep: Character;
  deceasedAfterStep: Character;
  characters: Record<string, Character>;
  nextMonth: MonthIndex;
  world: LoadedWorld;
  player: Character;
}>): Readonly<{ household: Household; inheritedJointCashCents: number }> {
  const { household, deceasedBeforeStep, deceasedAfterStep, characters, nextMonth, world, player } =
    params;
  let updatedHh = household;
  if (updatedHh.guardianIds.includes(deceasedAfterStep.id)) {
    updatedHh = {
      ...updatedHh,
      guardianIds: updatedHh.guardianIds.filter((gid) => gid !== deceasedAfterStep.id)
    };
  }

  if (isOriginOrCareHousehold(updatedHh)) {
    return { household: updatedHh, inheritedJointCashCents: 0 };
  }

  const prevInc = calculateCountableMonthlyIncomeCents(deceasedBeforeStep) as number;
  const nextIncome = Math.max(0, (updatedHh.monthlyIncomeCents as number) - prevInc);
  const hhRegion = world.regionsById.get(updatedHh.regionId);
  const adultBaseCost = hhRegion?.adultMonthlyEssentialCostCents ?? 135000;
  const survivingAdults = getHouseholdLivingAdults(
    updatedHh,
    characters,
    nextMonth,
    deceasedAfterStep.id
  );
  const headAdult = survivingAdults[0];
  const minFloor =
    headAdult !== undefined
      ? (calculateSingleAdultBaselineCostCents(headAdult.housingTier, adultBaseCost) as number)
      : 0;
  const memberAgeMonths = deriveAgeMonths(deceasedAfterStep.birthMonth, nextMonth);
  const costReduction =
    memberAgeMonths < ADULTHOOD_MONTHS
      ? CHILD_MONTHLY_ESSENTIAL_COST_CENTS
      : Math.round(adultBaseCost * ADULT_CORESIDENT_COST_RATIO);
  const nextCost = Math.max(minFloor, (updatedHh.monthlyEssentialCostCents as number) - costReduction);

  let inheritedJointCashCents = 0;
  let nextHhCash = updatedHh.cashCents;
  if (
    deceasedAfterStep.id !== player.id &&
    (deceasedAfterStep.cashCents as number) > 0
  ) {
    if (player.survival.kind === "alive" && updatedHh.id === player.householdId) {
      inheritedJointCashCents = deceasedAfterStep.cashCents;
    } else {
      nextHhCash = addCents(nextHhCash, deceasedAfterStep.cashCents);
    }
    characters[deceasedAfterStep.id] = {
      ...deceasedAfterStep,
      cashCents: asCents(0)
    };
  }

  return {
    household: {
      ...updatedHh,
      cashCents: nextHhCash,
      monthlyIncomeCents: asCents(nextIncome),
      monthlyEssentialCostCents: asCents(nextCost)
    },
    inheritedJointCashCents
  };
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

  let nextRelationships = state.relationships;
  for (const rel of state.relationships) {
    if (rel.fromId !== movedPlayer.id) {
      continue;
    }
    const target = nextCharacters[rel.toId];
    if (target === undefined || target.regionId !== toRegionId) {
      continue;
    }
    if (target.survival.kind === "deceased") {
      if (rel.knownSurvival !== "deceased") {
        nextRelationships = recordRelationshipObservation(nextRelationships, {
          playerId: movedPlayer.id,
          targetId: target.id,
          knownSurvival: "deceased",
          observedMonth: state.currentMonth
        });
        emittedEvents.push({
          kind: "npc-died",
          month: state.currentMonth,
          characterId: target.id,
          name: target.name,
          causeKey: target.survival.causeKey
        });
      }
    } else {
      nextRelationships = recordRelationshipObservation(nextRelationships, {
        playerId: movedPlayer.id,
        targetId: target.id,
        knownSurvival: "alive",
        observedMonth: state.currentMonth
      });
    }
  }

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
      relationships: nextRelationships,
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
 * Advances active NPCs, co-resident cost-sharing ledger transfers, adult-child boundary
 * and sibling independence transitions, and per-household minor custody across all
 * households (including final-month player death settlement).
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

  const householdsBefore: Record<string, Household> = { ...nextHouseholds };
  const householdBefore = householdsBefore[params.household.id] ?? params.household;
  const deceasedGuardiansByHh = new Map<HouseholdId, number>();
  let inheritedJointCashCents = 0;
  const playerIsAlive = params.player.survival.kind === "alive";

  if (!playerIsAlive) {
    const playerHh = nextHouseholds[params.player.householdId];
    if (playerHh !== undefined) {
      if (playerHh.guardianIds.includes(params.player.id)) {
        deceasedGuardiansByHh.set(
          playerHh.id,
          (deceasedGuardiansByHh.get(playerHh.id) ?? 0) + 1
        );
      }
      const adjustedPlayerHh = adjustHouseholdOnMemberDeath({
        household: playerHh,
        deceasedBeforeStep: params.player,
        deceasedAfterStep: params.player,
        characters: nextCharacters,
        nextMonth,
        world,
        player: params.player
      });
      nextHouseholds[playerHh.id] = adjustedPlayerHh.household;
    }
  }

  for (const npcId of Object.keys(nextCharacters).sort()) {
    if (npcId === params.player.id) {
      continue;
    }
    const npc = nextCharacters[npcId];
    if (npc === undefined || npc.survival.kind === "deceased" || npc.resolution !== "active") {
      continue;
    }

    const npcHhBefore = householdsBefore[npc.householdId];
    const isInPlayerHousehold = npc.householdId === params.household.id;
    const shockDelta = regionShockCostThisMonth.get(npc.regionId) ?? 0;
    const regionDemand = state.worldRegions[npc.regionId]?.economyDemandIndex ?? 1.0;
    const hhHasLivingMinorBefore =
      npcHhBefore !== undefined &&
      npcHhBefore.memberIds.some((mid) => {
        const m = state.characters[mid];
        return m !== undefined && isLivingMinor(m, nextMonth);
      });
    const isMinorGuardian =
      npcHhBefore !== undefined &&
      npcHhBefore.guardianIds.includes(npc.id) &&
      hhHasLivingMinorBefore;
    const allowEmploymentSearch = !isMinorGuardian;
    const stepOut = stepNpcSingleMonth(
      npc,
      nextMonth,
      world,
      nextNpcRng,
      nextOrganizations,
      shockDelta,
      !isInPlayerHousehold && !isMinorGuardian,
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

    if (!stepOut.diedThisMonth) {
      updatedNpc = applyChildAdulthoodBoundary({
        npc: updatedNpc,
        previousNpc: npc,
        previousMonth: addMonths(nextMonth, -1),
        nextMonth,
        households: nextHouseholds,
        characters: nextCharacters,
        world
      });
    }

    nextCharacters[npcId] = updatedNpc;
    nextNpcRng = stepOut.nextRng;
    nextOrganizations = stepOut.organizations;

    // Employed adult siblings leave origin childhood household for independent households
    const isPlayerSibling =
      updatedNpc.householdId === "hh-origin" &&
      nextRelationships.some(
        (relationship) =>
          relationship.kind === "sibling" &&
          ((relationship.fromId === params.player.id && relationship.toId === updatedNpc.id) ||
            (relationship.fromId === updatedNpc.id && relationship.toId === params.player.id))
      );
    const isSiblingDeparting =
      !stepOut.diedThisMonth &&
      isPlayerSibling &&
      !(npcHhBefore?.guardianIds.includes(updatedNpc.id) ?? false) &&
      deriveAgeMonths(updatedNpc.birthMonth, nextMonth) >= ADULTHOOD_MONTHS &&
      updatedNpc.employment.kind === "employed";

    if (!isInPlayerHousehold) {
      const npcHh = nextHouseholds[updatedNpc.householdId];
      if (npcHh !== undefined && npcHh.memberIds.length === 1) {
        // Single-member adult NPC households keep personal cash/arrears solely on Character.
        nextHouseholds[npcHh.id] = {
          ...npcHh,
          monthlyIncomeCents: calculateCountableMonthlyIncomeCents(updatedNpc)
        };
      } else if (
        npcHh !== undefined &&
        !stepOut.diedThisMonth &&
        !isMinorGuardian &&
        !isOriginOrCareHousehold(npcHh)
      ) {
        const prevNpcInc = calculateCountableMonthlyIncomeCents(npc) as number;
        const nextNpcInc = calculateCountableMonthlyIncomeCents(updatedNpc) as number;
        if (nextNpcInc !== prevNpcInc) {
          nextHouseholds[npcHh.id] = {
            ...npcHh,
            monthlyIncomeCents: asCents(
              Math.max(0, (npcHh.monthlyIncomeCents as number) + (nextNpcInc - prevNpcInc))
            )
          };
        }
      }
    } else if (
      !stepOut.diedThisMonth &&
      !isSiblingDeparting &&
      (ageMonths >= ADULTHOOD_MONTHS || !playerIsAlive)
    ) {
      const prevNpcInc = calculateCountableMonthlyIncomeCents(npc) as number;
      const nextNpcInc = calculateCountableMonthlyIncomeCents(updatedNpc) as number;
      if (nextNpcInc !== prevNpcInc) {
        const curPlayerHh = nextHouseholds[updatedNpc.householdId];
        if (
          curPlayerHh !== undefined &&
          !(isOriginOrCareHousehold(curPlayerHh) && curPlayerHh.guardianIds.includes(updatedNpc.id))
        ) {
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
      playerIsAlive &&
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

    if (isSiblingDeparting) {
      const prevNpcInc = calculateCountableMonthlyIncomeCents(npc) as number;
      const originHhBeforeDepart = nextHouseholds[updatedNpc.householdId];
      if (
        originHhBeforeDepart !== undefined &&
        prevNpcInc > 0 &&
        (ageMonths >= ADULTHOOD_MONTHS || !playerIsAlive)
      ) {
        nextHouseholds[originHhBeforeDepart.id] = {
          ...originHhBeforeDepart,
          monthlyIncomeCents: asCents(
            Math.max(0, (originHhBeforeDepart.monthlyIncomeCents as number) - prevNpcInc)
          )
        };
      }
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
        nextRelationships = [
          ...recordRelationshipObservation(nextRelationships, {
            playerId: params.player.id,
            targetId: stepOut.character.id,
            knownSurvival: "deceased",
            observedMonth: nextMonth
          })
        ];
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
          deceasedGuardiansByHh.set(
            memberHh.id,
            (deceasedGuardiansByHh.get(memberHh.id) ?? 0) + 1
          );
        }
        const adjusted = adjustHouseholdOnMemberDeath({
          household: memberHh,
          deceasedBeforeStep: npc,
          deceasedAfterStep: updatedNpc,
          characters: nextCharacters,
          nextMonth,
          world,
          player: params.player
        });
        nextHouseholds[memberHh.id] = adjusted.household;
        inheritedJointCashCents += adjusted.inheritedJointCashCents;
      }
    }
  }

  let nextPlayer = nextCharacters[params.player.id] ?? params.player;
  if (playerIsAlive && inheritedJointCashCents > 0) {
    nextPlayer = {
      ...nextPlayer,
      cashCents: asCents((nextPlayer.cashCents as number) + inheritedJointCashCents)
    };
    nextCharacters[nextPlayer.id] = nextPlayer;
  }

  // Unified per-household guardian death shock and minor protection pass
  const monthParts = fromMonthIndex(nextMonth);
  const caregiverBirthYear = Math.max(0, monthParts.year - 36);
  const caregiverBirthMonth = monthParts.month;

  for (const hhId of Object.keys(nextHouseholds).sort()) {
    let hh = nextHouseholds[hhId];
    if (hh === undefined) {
      continue;
    }
    const hhBefore = householdsBefore[hhId] ?? hh;
    const deceasedGuardiansInHh = deceasedGuardiansByHh.get(hh.id) ?? 0;

    if (
      deceasedGuardiansInHh > 0 &&
      hhBefore.guardianIds.length > 0 &&
      isOriginOrCareHousehold(hhBefore)
    ) {
      const prevGuardianCount = hhBefore.guardianIds.length;
      const nextGuardianCount = hh.guardianIds.length;
      const prevIncome = hhBefore.monthlyIncomeCents as number;
      const reducedIncome =
        nextGuardianCount <= 0 ? 0 : Math.round((prevIncome * nextGuardianCount) / prevGuardianCount);
      hh = {
        ...hh,
        monthlyIncomeCents: asCents(reducedIncome)
      };
      nextHouseholds[hh.id] = hh;
      if (hh.id === params.household.id && playerIsAlive) {
        emittedEvents.push({
          kind: "household-shock",
          month: nextMonth,
          shockType: "guardian-died",
          incomeDeltaCents: asCents(reducedIncome - prevIncome),
          costDeltaCents: asCents(0)
        });
      }
    }

    const livingMinors = hh.memberIds
      .map((mid) => nextCharacters[mid])
      .filter((member): member is Character => member !== undefined && isLivingMinor(member, nextMonth))
      .sort((a, b) => a.id.localeCompare(b.id));

    if (livingMinors.length === 0) {
      continue;
    }

    const unprotectedMinors = livingMinors.filter(
      (minor) =>
        !hasLivingResponsibleGuardianInHousehold(
          minor,
          hh,
          nextCharacters,
          nextMonth,
          nextPlayer.id
        )
    );
    if (unprotectedMinors.length === 0) {
      continue;
    }

    const leadMinor =
      unprotectedMinors.find((minor) => minor.id === nextPlayer.id) ?? unprotectedMinors[0];
    if (leadMinor === undefined) {
      continue;
    }
    const coResidentMinorIds = unprotectedMinors
      .filter((minor) => minor.id !== leadMinor.id)
      .map((minor) => minor.id);

    const careType = (() => {
      if (
        leadMinor.carePlacement.kind === "out-of-home-care" &&
        leadMinor.carePlacement.careType !== "kinship"
      ) {
        return "foster" as const;
      }
      const careRoll = sampleBernoulli(nextNpcRng, 0.5);
      nextNpcRng = careRoll.next;
      return careRoll.value ? ("kinship" as const) : ("foster" as const);
    })();

    const hhRegion = world.regionsById.get(hh.regionId);
    const baseCareEssentialCost = asCents(
      hhRegion?.monthlyEssentialCostCents ?? hh.monthlyEssentialCostCents
    );
    const careFromHousehold = isOriginOrCareHousehold(hh)
      ? hh
      : { ...hh, monthlyEssentialCostCents: baseCareEssentialCost };

    const careRes = transitionMinorToCareHousehold({
      characters: nextCharacters,
      households: nextHouseholds,
      relationships: nextRelationships,
      player: leadMinor,
      fromHousehold: careFromHousehold,
      coResidentMinorIds,
      careType,
      housingTypeKey:
        careType === "kinship" ? "housing.kinship.home" : "housing.foster.home",
      monthlySupportCents: careType === "kinship" ? 65000 : 75000,
      caregiverName: careType === "kinship" ? "친족 보호자" : "위탁 보호자",
      caregiverBirthYear,
      caregiverBirthMonth,
      month: nextMonth,
      hhIdPrefix: `hh-care-orphan-${String(nextMonth)}`,
      caregiverIdPrefix: `char-caregiver-${String(nextMonth)}`
    });
    nextCharacters = { ...careRes.characters };
    nextHouseholds = { ...careRes.households };
    nextRelationships = [...careRes.relationships];

    // If a non-origin household still retains living adult members (e.g. an adult child),
    // deduct the relocated minor children's cost shares while preserving single-adult baseline.
    const remainingSourceHh = nextHouseholds[hh.id];
    if (
      remainingSourceHh !== undefined &&
      !isOriginOrCareHousehold(hh) &&
      remainingSourceHh.memberIds.some((mid) => nextCharacters[mid]?.survival.kind === "alive")
    ) {
      const adultBaseCost = hhRegion?.adultMonthlyEssentialCostCents ?? 135000;
      const remainingAdults = getHouseholdLivingAdults(remainingSourceHh, nextCharacters, nextMonth);
      const headAdult = remainingAdults[0];
      const minFloor =
        headAdult !== undefined
          ? (calculateSingleAdultBaselineCostCents(headAdult.housingTier, adultBaseCost) as number)
          : 0;
      nextHouseholds[hh.id] = {
        ...remainingSourceHh,
        monthlyEssentialCostCents: asCents(
          Math.max(
            minFloor,
            (remainingSourceHh.monthlyEssentialCostCents as number) -
              unprotectedMinors.length * CHILD_MONTHLY_ESSENTIAL_COST_CENTS
          )
        )
      };
    }

    if (leadMinor.id === nextPlayer.id) {
      nextPlayer = nextCharacters[nextPlayer.id] ?? nextPlayer;
      emittedEvents.push(careRes.event);
    }
  }

  nextPlayer = nextCharacters[nextPlayer.id] ?? nextPlayer;
  const nextHousehold = nextHouseholds[nextPlayer.householdId] ?? householdBefore;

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
