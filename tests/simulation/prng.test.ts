import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  annualToMonthlyProbability,
  createPcg32,
  createRngStreams,
  deserializePcg32,
  sampleBernoulli,
  sampleWeighted,
  serializePcg32,
  stepPcg32
} from "../../src/simulation/prng.js";

describe("PCG32 PRNG", () => {
  it("matches O'Neill pcg32_random_r reference vectors for (initstate=42, initseq=54)", () => {
    let rng = createPcg32(42n, 54n);
    const actual: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const step = stepPcg32(rng);
      actual.push(step.value);
      rng = step.next;
    }
    expect(actual).toEqual([
      0xa15c02b7,
      0x7b47f409,
      0xba1d3330,
      0x83d2f293,
      0xbfa4784b,
      0xcbed606e
    ]);
  });

  it("round-trips serialized BigInt state losslessly", () => {
    const streams = createRngStreams("roundtrip-seed");
    const stepped = stepPcg32(streams.encounter).next;
    const restored = deserializePcg32(serializePcg32(stepped));
    expect(restored).toEqual(stepped);
    expect(stepPcg32(restored).value).toBe(stepPcg32(stepped).value);
  });

  it("produces deterministic streams per name and seed", () => {
    const a = createRngStreams("seed-alpha");
    const b = createRngStreams("seed-alpha");
    const c = createRngStreams("seed-beta");
    expect(a).toEqual(b);
    expect(a.population).not.toEqual(a.health);
    expect(a.population).not.toEqual(c.population);
  });

  it("respects probability bounds and weighted sampling invariants", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 32 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (seed, p) => {
          const rng = createRngStreams(seed).health;
          const monthly = annualToMonthlyProbability(p);
          expect(monthly).toBeGreaterThanOrEqual(0);
          expect(monthly).toBeLessThanOrEqual(1);
          const bern = sampleBernoulli(rng, monthly);
          expect(typeof bern.value).toBe("boolean");
        }
      )
    );

    const rng = createRngStreams("weighted-check").encounter;
    const sampled = sampleWeighted(rng, [
      { item: "only", weight: 1 },
      { item: "never", weight: 0 }
    ]);
    expect(sampled.value).toBe("only");
  });
});
