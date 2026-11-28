import type { BirthContext } from "../domain/character.js";
import type { Cents, MonthIndex, RegionId } from "../domain/types.js";
import type { GameState } from "../simulation/engine.js";

export type BirthPreviewFacts = Readonly<{
  seed: string;
  playerName: string;
  birthMonth: MonthIndex;
  regionId: RegionId;
  birthContext: BirthContext;
  householdSize: number;
  housingTypeKey: string;
  householdCashCents: Cents;
  monthlyIncomeCents: Cents;
  monthlyEssentialCostCents: Cents;
}>;

export function getBirthPreviewFacts(state: GameState): BirthPreviewFacts | undefined {
  const player = state.characters[state.playerId];
  if (player === undefined) {
    return undefined;
  }
  const household = state.households[player.householdId];
  if (household === undefined) {
    return undefined;
  }
  return {
    seed: state.seed,
    playerName: player.name,
    birthMonth: player.birthMonth,
    regionId: player.regionId,
    birthContext: player.birthContext,
    householdSize: household.memberIds.length,
    housingTypeKey: household.housingTypeKey,
    householdCashCents: household.cashCents,
    monthlyIncomeCents: household.monthlyIncomeCents,
    monthlyEssentialCostCents: household.monthlyEssentialCostCents
  };
}
