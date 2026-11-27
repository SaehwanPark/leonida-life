import { describe, expect, it } from "vitest";
import worldPackJson from "../../world/leonida/world-pack.json" with { type: "json" };
import koCatalogJson from "../../world/leonida/ko-KR.json" with { type: "json" };
import { loadDefaultWorld, validateWorldAndCatalog } from "../../src/content/worldLoader.js";

describe("World pack & Korean localization validation (LANG-01)", () => {
  it("loads M6 release-ready world pack with all 6 regions and clean Korean catalog", () => {
    const world = loadDefaultWorld();
    expect(world.pack.version).toBe("0.6.0-m6");
    expect(world.pack.regions).toHaveLength(6);
    expect(world.pack.routes.length).toBeGreaterThanOrEqual(12);
    expect(world.pack.organizations.length).toBeGreaterThanOrEqual(6);
    expect(world.pack.encounters.length).toBeGreaterThanOrEqual(23);
    expect(Object.keys(world.catalog).length).toBeGreaterThan(310);

    for (const [key, value] of Object.entries(world.catalog)) {
      expect(value, `Placeholder particle left in ${key}`).not.toMatch(
        /\(으\)로|을\(를\)|이\(가\)|은\(는\)/
      );
    }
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
