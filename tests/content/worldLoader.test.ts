import { describe, expect, it } from "vitest";
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import { loadDefaultWorld, validateWorldAndCatalog } from "../../src/content/worldLoader.js";

describe("World pack & Korean localization validation (LANG-01)", () => {
  it("loads M2 childhood & household world pack and complete Korean catalog", () => {
    const world = loadDefaultWorld();
    expect(world.pack.version).toBe("0.2.0-m2");
    expect(world.pack.encounters.length).toBeGreaterThanOrEqual(14);
    expect(Object.keys(world.catalog).length).toBeGreaterThan(150);
  });

  it("rejects family birth strata with income >= 100% FPG", () => {
    const invalidPack = {
      ...worldPackJson,
      birthStrata: [
        {
          ...worldPackJson.birthStrata[0],
          annualIncomeRatioToFpg: 1.0
        }
      ]
    };
    expect(() => validateWorldAndCatalog(invalidPack, koCatalogJson)).toThrow();
  });

  it("rejects missing required Korean UI keys", () => {
    const incompleteCatalog = { ...koCatalogJson };
    delete (incompleteCatalog as Record<string, string>)["ui.startGame"];
    expect(() => validateWorldAndCatalog(worldPackJson, incompleteCatalog)).toThrow(
      /ui\.startGame/
    );
  });
});
