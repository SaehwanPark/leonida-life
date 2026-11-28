import type { Relationship } from "../domain/character.js";
import { getRelationshipObservationState } from "../simulation/transitions.js";
import type { GameState } from "../simulation/engine.js";

export type LifeSummaryRelationship = Readonly<{
  id: string;
  name: string;
  kind: Relationship["kind"];
  knownDeceased: boolean;
  isRemoteUnobserved: boolean;
  closeness?: number;
  trust?: number;
}>;

export function getLifeSummaryRelationships(state: GameState): readonly LifeSummaryRelationship[] {
  const player = state.characters[state.playerId];
  if (player === undefined) {
    return [];
  }

  const relationshipsByTarget = new Map<string, Relationship>();
  for (const relationship of state.relationships) {
    if (relationship.fromId !== player.id) {
      continue;
    }
    const previous = relationshipsByTarget.get(relationship.toId);
    if (
      previous === undefined ||
      relationship.closeness + relationship.trust > previous.closeness + previous.trust
    ) {
      relationshipsByTarget.set(relationship.toId, relationship);
    }
  }

  return [...relationshipsByTarget.values()]
    .filter((relationship) => state.characters[relationship.toId] !== undefined)
    .sort(
      (a, b) =>
        b.closeness + b.trust - (a.closeness + a.trust) || a.toId.localeCompare(b.toId)
    )
    .slice(0, 5)
    .map((relationship) => {
      const target = state.characters[relationship.toId];
      if (target === undefined) {
        return undefined;
      }
      const observation = getRelationshipObservationState(player, relationship, state.characters);
      return {
        id: relationship.id,
        name: target.name,
        kind: relationship.kind,
        knownDeceased: observation.knownDeceased,
        isRemoteUnobserved: observation.isRemoteUnobserved,
        ...(!observation.isRemoteUnobserved
          ? { closeness: relationship.closeness, trust: relationship.trust }
          : {})
      };
    })
    .filter((relationship): relationship is LifeSummaryRelationship => relationship !== undefined);
}
