import { loadDefaultWorld } from "../src/content/worldLoader.js";

function main(): void {
  const world = loadDefaultWorld();
  const familyCount = world.pack.birthStrata.filter((s) => s.originKind === "family").length;
  const careCount = world.pack.birthStrata.filter((s) => s.originKind === "out-of-home-care").length;
  console.log(
    JSON.stringify(
      {
        status: "ok",
        worldPackId: world.pack.id,
        worldPackVersion: world.pack.version,
        regions: world.pack.regions.length,
        birthStrata: { total: world.pack.birthStrata.length, family: familyCount, care: careCount },
        encounters: world.pack.encounters.length,
        koreanKeys: Object.keys(world.catalog).length
      },
      null,
      2
    )
  );
}

main();
