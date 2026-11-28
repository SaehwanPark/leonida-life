const MASK_64 = (1n << 64n) - 1n;
const MASK_32 = (1n << 32n) - 1n;
const PCG_MULTIPLIER = 6364136223846793005n;
const FNV_OFFSET_64 = 14695981039346656037n;
const FNV_PRIME_64 = 1099511628211n;

export const RNG_ALGORITHM_VERSION = "pcg32-v1" as const;

export const RNG_STREAM_NAMES = [
  "population",
  "economy",
  "health",
  "encounter",
  "npc"
] as const;

export type RngStreamName = (typeof RNG_STREAM_NAMES)[number];

export type Pcg32State = Readonly<{
  state: bigint;
  inc: bigint;
}>;

export type SerializedPcg32State = Readonly<{
  state: string;
  inc: string;
}>;

export type RngStreams = Readonly<Record<RngStreamName, Pcg32State>>;
export type SerializedRngStreams = Readonly<Record<RngStreamName, SerializedPcg32State>>;

function hashString64(input: string): bigint {
  let hash = FNV_OFFSET_64;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash;
}

export function stepPcg32(rng: Pcg32State): Readonly<{ value: number; next: Pcg32State }> {
  const oldState = rng.state & MASK_64;
  const nextState = (oldState * PCG_MULTIPLIER + rng.inc) & MASK_64;
  const xorshifted = Number((((oldState >> 18n) ^ oldState) >> 27n) & MASK_32);
  const rot = Number(oldState >> 59n);
  const value = ((xorshifted >>> rot) | (xorshifted << ((-rot) & 31))) >>> 0;
  return {
    value,
    next: { state: nextState, inc: rng.inc }
  };
}

/**
 * Standard PCG32 seeding (`pcg32_srandom_r(rng, initstate, initseq)`).
 * Matches Melissa O'Neill's reference C implementation bit-for-bit.
 */
export function createPcg32(initState: bigint, initSeq: bigint): Pcg32State {
  const inc = ((initSeq << 1n) | 1n) & MASK_64;
  let state: Pcg32State = { state: 0n, inc };
  state = stepPcg32(state).next;
  state = { state: (state.state + (initState & MASK_64)) & MASK_64, inc };
  state = stepPcg32(state).next;
  return state;
}

function hashString64Fast(input: string): bigint {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  return (BigInt(h1 >>> 0) << 32n) | BigInt(h2 >>> 0);
}

/**
 * Derives an observation-independent PCG32 stream scoped by master seed, entity/transition
 * identifier, and month index so unrelated activation or movement never shifts RNG draws.
 */
export function deriveScopedRng(
  masterSeed: string,
  scope: string,
  month: number
): Pcg32State {
  const key = `${masterSeed}:${scope}:${String(month)}`;
  const seed = hashString64Fast(key);
  const seq = hashString64Fast(`${key}:seq`);
  return createPcg32(seed, seq);
}

export function createRngStreams(masterSeed: string): RngStreams {
  const baseSeed = hashString64(masterSeed);
  const makeStream = (streamName: RngStreamName): Pcg32State => {
    const seq = hashString64(`${masterSeed}:${streamName}`);
    return createPcg32(baseSeed ^ seq, seq);
  };
  return {
    population: makeStream("population"),
    economy: makeStream("economy"),
    health: makeStream("health"),
    encounter: makeStream("encounter"),
    npc: makeStream("npc")
  };
}

export function serializePcg32(rng: Pcg32State): SerializedPcg32State {
  return {
    state: rng.state.toString(16),
    inc: rng.inc.toString(16)
  };
}

export function deserializePcg32(serialized: SerializedPcg32State): Pcg32State {
  const state = BigInt(`0x${serialized.state}`);
  const inc = BigInt(`0x${serialized.inc}`);
  if ((inc & 1n) === 0n) {
    throw new Error("Invalid PCG32 increment: must be odd");
  }
  return { state: state & MASK_64, inc: inc & MASK_64 };
}

export function serializeRngStreams(streams: RngStreams): SerializedRngStreams {
  return {
    population: serializePcg32(streams.population),
    economy: serializePcg32(streams.economy),
    health: serializePcg32(streams.health),
    encounter: serializePcg32(streams.encounter),
    npc: serializePcg32(streams.npc)
  };
}

export function deserializeRngStreams(serialized: SerializedRngStreams): RngStreams {
  return {
    population: deserializePcg32(serialized.population),
    economy: deserializePcg32(serialized.economy),
    health: deserializePcg32(serialized.health),
    encounter: deserializePcg32(serialized.encounter),
    npc: deserializePcg32(serialized.npc)
  };
}

export function nextFloat(rng: Pcg32State): Readonly<{ value: number; next: Pcg32State }> {
  const { value, next } = stepPcg32(rng);
  return {
    value: value / 4294967296,
    next
  };
}

export function sampleIntRange(
  rng: Pcg32State,
  minInclusive: number,
  maxInclusive: number
): Readonly<{ value: number; next: Pcg32State }> {
  if (!Number.isSafeInteger(minInclusive) || !Number.isSafeInteger(maxInclusive)) {
    throw new RangeError("sampleIntRange bounds must be safe integers");
  }
  if (minInclusive > maxInclusive) {
    throw new RangeError(`Invalid range: ${String(minInclusive)} > ${String(maxInclusive)}`);
  }
  const span = maxInclusive - minInclusive + 1;
  const { value, next } = nextFloat(rng);
  return {
    value: minInclusive + Math.floor(value * span),
    next
  };
}

export function sampleBernoulli(
  rng: Pcg32State,
  probability: number
): Readonly<{ value: boolean; next: Pcg32State }> {
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
    throw new RangeError(`Probability must be in [0, 1], received: ${String(probability)}`);
  }
  if (probability === 0) {
    return { value: false, next: rng };
  }
  if (probability === 1) {
    return { value: true, next: rng };
  }
  const { value, next } = nextFloat(rng);
  return { value: value < probability, next };
}

export function sampleWeighted<T>(
  rng: Pcg32State,
  items: readonly Readonly<{ item: T; weight: number }>[]
): Readonly<{ value: T; next: Pcg32State }> {
  if (items.length === 0) {
    throw new Error("sampleWeighted requires at least one item");
  }
  let totalWeight = 0;
  for (const entry of items) {
    if (!Number.isFinite(entry.weight) || entry.weight < 0) {
      throw new RangeError(`Invalid weight: ${String(entry.weight)}`);
    }
    totalWeight += entry.weight;
  }
  if (totalWeight <= 0) {
    throw new Error("sampleWeighted requires positive total weight");
  }
  const { value: u, next } = nextFloat(rng);
  const target = u * totalWeight;
  let cumulative = 0;
  for (const entry of items) {
    cumulative += entry.weight;
    if (target < cumulative) {
      return { value: entry.item, next };
    }
  }
  const last = items[items.length - 1];
  if (last === undefined) {
    throw new Error("Unreachable empty weighted list");
  }
  return { value: last.item, next };
}

/**
 * Converts a constant annual hazard probability to a monthly probability.
 * Do not apply to cross-sectional prevalence or non-constant hazards.
 */
export function annualToMonthlyProbability(annualProbability: number): number {
  if (!Number.isFinite(annualProbability) || annualProbability < 0 || annualProbability > 1) {
    throw new RangeError(`Annual probability must be in [0, 1], received: ${String(annualProbability)}`);
  }
  if (annualProbability === 0) {
    return 0;
  }
  if (annualProbability === 1) {
    return 1;
  }
  return 1 - (1 - annualProbability) ** (1 / 12);
}
