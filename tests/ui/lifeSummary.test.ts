import { describe, expect, it } from "vitest";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import { asHouseholdId, asRegionId } from "../../src/domain/types.js";
import { initialize } from "../../src/simulation/engine.js";
import { getLifeSummaryRelationships } from "../../src/ui/lifeSummary.js";

const world = loadDefaultWorld();

describe("life summary relationships", () => {
  it("includes actual early-life family relationships from the player state", () => {
    const state = initialize("ux-audit-131", world);
    const relationships = getLifeSummaryRelationships(state);

    expect(relationships.map((relationship) => relationship.kind)).toContain("parent");
    expect(relationships.map((relationship) => relationship.kind)).toContain("sibling");
    expect(relationships.every((relationship) => relationship.name.length > 0)).toBe(true);
  });

  it("does not expose closeness or trust for remotely unobserved relationships", () => {
    const state = initialize("ux-audit-131", world);
    const player = state.characters[state.playerId];
    const relationship = state.relationships.find(
      (candidate) => candidate.fromId === state.playerId
    );
    const target = relationship === undefined ? undefined : state.characters[relationship.toId];
    if (player === undefined || relationship === undefined || target === undefined) {
      throw new Error("Expected the early-life fixture to include a family relationship");
    }

    const remoteState = {
      ...state,
      characters: {
        ...state.characters,
        [target.id]: {
          ...target,
          householdId: asHouseholdId("remote-household"),
          regionId: asRegionId("vice-city"),
          resolution: "dormant" as const
        }
      }
    };
    const summaryRelationship = getLifeSummaryRelationships(remoteState).find(
      (candidate) => candidate.id === relationship.id
    );

    expect(summaryRelationship?.isRemoteUnobserved).toBe(true);
    expect(summaryRelationship).not.toHaveProperty("closeness");
    expect(summaryRelationship).not.toHaveProperty("trust");
  });
});
