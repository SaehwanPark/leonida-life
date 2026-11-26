# Technical design

Status: initial architecture baseline. Game behavior is defined in [SPECIFICATION.md](SPECIFICATION.md). This document explains how to implement it. Prefer the simplest correct solution; introduce complexity in response to demonstrated need.

## 1. Stack and decisions

| Concern | Baseline |
| --- | --- |
| Language/runtime | TypeScript strict, browser and Node.js LTS |
| UI/build | React, Vite, CSS Modules, CSS variables |
| Session management | React reducer/context or simpler local state; one authoritative engine state |
| Boundary validation | Zod for serialized content, saves and external inputs |
| Persistence | IndexedDB adapter, JSON import/export |
| Randomness | Explicit seeded PRNG, stable named streams; PCG32 candidate, subject to reference-vector tests |
| Research | Python, uv, Polars, NumPy/SciPy; offline only |
| Tests | Vitest, fast-check, Playwright; headless simulation CLI |
| Quality | ESLint, TypeScript typechecking, dependency-cycle checks as warranted, GitHub Actions |
| Distribution | Static browser build; optional Tauri desktop wrapper later |

Use one package and lockfile initially. Pin supported toolchain and library versions at scaffolding time; do not fabricate dependency files or CI badges in the design-only repository. No backend server, runtime LLM, web API dependency, global state framework, complex FP library, ECS, or generic event language initially. Evaluate worker threads/Web Workers or Rust/WASM only after profiling identifies a meaningful bottleneck.

## 2. Architecture and repository layout

Functional Core, Imperative Shell; domain-oriented modular monolith. The simulation core accepts explicit data and returns values, without React, browser storage, file/network access, system clock, or hidden randomness. Browser UI and headless Node CLI use the same core. Python generates versioned data artifacts; it is not a runtime dependency.

```mermaid
flowchart TD
  R[Public data and documented source assumptions] --> P[Offline Python pipeline]
  P --> W[Versioned world pack]
  C[Authored characters, encounters, localization] --> W
  UI[React UI] --> A[Application/session]
  CLI[Headless CLI] --> A
  A --> S[Simulation orchestration]
  S --> D[Domain rules and random primitives]
  W --> S
  A --> I[Persistence adapter]
  S --> E[Structured domain events]
  E --> V[Presentation and reports]
```

Indicative structure; create directories as their features are implemented, not as empty ceremony.

```text
src/
  domain/                # cohesive modules: household, character, finance, ...
  simulation/            # lifecycle, orchestration, encounters, RNG
  content/               # schemas, loaders, cross-reference validation
  application/           # session commands, effect coordination
  persistence/           # storage adapters and migrations
  presentation/          # event projections, localization
  ui/                    # React and styles
world/leonida/           # source definitions + generated compact artifacts
research/                # Python pipelines, provenance, calibration
  sources/               # manifests, not huge raw downloads
  pipelines/
  calibration/
tools/                   # simulate, inspect, validate-world
```

Dependencies flow from UI/CLI to application to simulation to domain/primitives. Content schemas and adapters are boundary modules. Avoid cycles and domain modules importing aggregate WorldState merely for convenience. Pass narrow state slices and parameters. Compose cross-domain behavior at simulation level via explicit state updates and typed events; do not introduce a generic event bus or repository/service classes without need. Keep module-local tests adjacent to source, separate integration/E2E suites when needed. Export small meaningful module APIs, avoid barrel cycles.

## 3. Domain model and invariants

Use strict TS, readonly inputs, discriminated unions for mutually exclusive states, brands for meaningful ID and units when justified, checked constructors at boundaries, exhaustive switch. `Readonly` is shallow; nested values and arrays must be readonly by design. Do not assume a brand alone validates runtime data. Avoid type-level programming that obscures a rule.

| Model | Responsibility |
| --- | --- |
| Character | Stable identity, birth date, life status, attributes, skills, health, education, personal finance |
| Household | Members, shared cash/obligations, dwelling, dependent support |
| Guardianship / Relationship | Explicit participants; relationship type, directional trust/closeness, history |
| Employment / Occupation | Actual arrangement vs definition; job seeking separate from student/retired statuses |
| Region / Organization | Locations, institutions, economic conditions, opportunities |
| ActiveEncounter | Stable instance ID, definition ID, cast, context, offered choices, expiration |
| WorldDefinition | Readonly definitions, provenance, parameters, registries, versions |
| WorldState | Mutable-over-time state, keyed by IDs, dynamic conditions |
| LifeHistory | Structured chronological significant events and decisions |

Model people once and reference by ID. Canonical facts in definitions and simulated state are separate. Represent age, money, and time consistently; store money as safe integer cents (check overflow, signs, rounding), with separate positive amounts and signed balances where needed. Derive age from dates. Represent death and pending decision as explicit states. No dangling references, contradictory household memberships, or impossible alive/dead transitions. Do not hide duplicate state in UI or derived caches.

A family-origin is a variant with explicit eligibility evidence; care-origin is distinct. For birth sampling, ensure the eligible population is nonempty and sample from a precomputed conditional distribution instead of unbounded rejection. Keep source year, family unit definition and poverty ratio inspectable. Validate person/household/birth weighting and geography mappings. Calibration may refine distribution but cannot silently alter origin criteria.

## 4. Engine contract

Indicative interface (names may evolve, preserve semantics):

```ts
type Command =
  | { readonly kind: "advance"; readonly maxMonths: number }
  | { readonly kind: "choose"; readonly encounterId: EncounterId; readonly choiceId: ChoiceId }
  | { readonly kind: "set-policy"; readonly policy: PlayerPolicy };

type Transition = Readonly<{
  state: GameState;
  events: readonly DomainEvent[];
}>;

type StepResult =
  | { readonly kind: "accepted"; readonly transition: Transition }
  | { readonly kind: "rejected"; readonly reason: CommandError };

function step(
  state: GameState,
  command: Command,
  world: WorldDefinition
): StepResult {
  // Implementation belongs to the simulation layer.
  return resolveCommand(state, command, world);
}
```

`initialize(seed, world, options)` constructs initial state. `step` is pure and deterministic given versions and inputs. Rejected commands do not change state or RNG. A failed in-game action is an accepted outcome, not a programming error. Save/load, presentation, and debug queries do not consume gameplay randomness. Use `advancing | awaiting-choice | ended` phases and explicit terminal state. Any transition affecting a player decision must record it and halt as appropriate.

### Monthly lifecycle

Keep the internal calendar at month precision, including birthdays and effective dates. Batch advancement is repeated single-month advancement (same logical result for equivalent commands, no pending decision skipped). Initial candidate phase order:

1. Establish interval and calendar context; update world/region conditions and due scheduled changes.
2. Evaluate household, education, employment and NPC transitions from relevant state.
3. Settle income, obligations, transfers, arrears and explicit borrowing with a defined effective-period convention.
4. Resolve health, development, relationships, mortality and consequences in a documented order.
5. Evaluate encounter candidates, schedule/activate decisions, update chronology and produce summary events.

Before implementing, explicitly define the period convention for birth, death, work start/end, birthdays, and school enrollment; use it consistently. A terminal result short-circuits further player actions. Resolve multiple events with stable priorities/tie-breakers. Cross-character shocks apply once, not independently. Avoid hidden order effects: take a phase-start snapshot when simultaneous decisions require it; apply changes in deterministic order. Use scheduled follow-up events with explicit dates, IDs, expiry and deduplication, not real-world timers.

### Randomness and replay

Central random primitives: uniform integer/float, Bernoulli, categorical, weighted sampling, bounded draws, empirical distribution, hazard-to-interval conversion. Use checked probabilities, stable ordering before weighted selection and known PRNG test vectors. For a constant hazard over a year, monthly probability is `1 - (1 - annualProbability) ** (1 / 12)`; do not apply that to prevalence or nonconstant hazards without justification. Define competing risks and absolute vs relative encounter weights explicitly.

Derive domain RNG streams from a master seed using a stable documented derivation and versioned algorithm. Start with a few streams (population, economy, health, encounters, NPC); split further only as needed. Persist stream state/counters; no `Math.random()` in the core. UI cosmetic randomness, if any, is isolated. Reproducibility is within a fixed engine/world/PRNG version and documented numeric semantics, not arbitrary future code versions. Use stable ordering, stable IDs, and canonical logical comparison; do not depend on locale sorting or browser clock. Serialize any bigint state explicitly if selected by the PRNG implementation.

## 5. Rules and encounters

Separate empirical parameters, pure probability calculation, draw, state transition, and presentation. A typical function sequence is `calculateJobLossProbability`, `sampleBernoulli`, `terminateEmployment`. Unit-test each independent contract. Use explicit feasible actions; no reliance on unrestricted scripts or reflection to modify state.

Start with typed TypeScript definitions for encounter rules and JSON for static data and localized templates. An encounter is not an arbitrary expression language. Define shared helpers only after repeated meaningful patterns emerge.

```ts
const apprenticeshipOffer = defineEncounter({
  id: "career.apprenticeship-offer",
  scope: "personal",
  eligibility: canReceiveApprenticeshipOffer,
  occurrence: apprenticeshipOfferProbability,
  cast: selectKnownMentor,
  narrativeKey: "encounter.apprenticeship-offer",
  choices: [acceptApprenticeship, negotiateSchedule, declineOffer],
  repeat: "once-per-character"
});
```

This is an interface sketch, not compiled code. Definitions refer to typed functions for conditions, cast selection and effects; serialized IDs reference validated registries. Capture all relevant active instance context; revalidate command feasibility at resolution only according to explicit time semantics. Render structured events with localization templates and safe plain text; never interpret narrative as logic. Content validation must catch duplicate IDs, missing translations, broken references, unreachable age conditions when detectable, invalid probability parameters and missing handlers.

## 6. NPC and world simulation

Use persistent detailed state for player, household and close NPCs; simplified transitions for peripheral NPCs; regional population distributions for unseen people. First version can simulate a small explicit cast rather than implement dynamic tier management. Generate additional characters on demand from conditional distributions; bind them permanently to identity. Store last-updated simulation month; catch up inactive characters with defined aggregate transitions before reactivation. Preserve already known facts and chronology. Avoid maintaining millions of agents or creating people solely for a forced plot.

NPC choices use feasible action sets with simple policy rules first. If needed, add bounded utility scores from character preferences, constraints, and relationships; probabilistic tie-breaking uses the NPC stream. Canon NPCs have documented hard constraints and versioned timeline facts; personality weights are design assumptions, not psychometric measurements. Never infer demographic group membership as a criminality or ability modifier. Track organization membership and shared events centrally.

## 7. Empirical pipeline and data contracts

See [BENCHMARKS.md](BENCHMARKS.md) for source candidates. Workflow: retrieve and pin public source vintage/checksum -> harmonize geographies/units/codes -> weighted estimation or documented proxy -> fictional mapping and adjustment -> validate -> export compact JSON. Keep original source data outside the runtime bundle and avoid large binary files in Git. A manifest includes source URL, source table/file, release/reference year, retrieval date, license/terms, geography, transformation version, weight definition, variable/units, missingness, caveats and provenance category. Document whether a value is canon, inferred, empirical, or designed. Separate measured baseline from gameplay adjustment; never overwrite the baseline without trace.

Conditional joint distributions matter for family size, income, parent age, education, employment and housing. Use calibrated weighted/synthetic samples, not raw source records as NPCs. ACS PUMS geography is PUMA-level and household data are not a birth cohort; use public birth data and explicit assumptions to reconcile. Distinguish FPG from OPM/SPM. Use historical nominal guidelines and dollars for the respective years. Cross-sectional prevalence is not a transition probability; calibrate hazards/flows using longitudinal or administrative data where available, label assumptions otherwise. Future years use modeled trends/scenarios, never unobserved future actuals.

Keep a small synthetic fixture World Pack for unit tests and first vertical slice. Include at least one empirical end-to-end birth or wage/housing artifact early to validate the pipeline contract. Runtime loader validates schema and references at startup/build; offline extraction need not run for ordinary app builds when generated artifacts are committed. Version schemas independently of code and data releases.

## 8. Persistence and application boundary

Save envelope: schemaVersion, engineVersion, worldPackVersion, RNG algorithm/version and stream states, seed, authoritative game state, active encounters, decision history and relevant narrative events. Do not store duplicated RNG/state copies that can diverge. Snapshot plus useful history, not full event sourcing. Validate imported content before replacing active state. Migrations are pure and explicitly versioned; unsupported versions fail without destructive writes. Save atomically per slot; only commit stable boundaries. Surface failures and offer export. Keep UI local and offline; a production browser build must be usable without gameplay network calls (initial asset loading or optional offline packaging is separate). No personal telemetry, accounts, or external inference.

## 9. Validation and tooling

- Unit tests express function contracts and boundary cases, not incidental implementation. Use explicit examples, deterministic inputs, no unnecessary mocks or trivial getter tests.
- Property tests: reproducibility, valid references, cash/asset conservation under relevant transfers, finite probabilities, nonnegative stocks where required, terminal states, rejected commands not consuming RNG, batching equivalence.
- Integration: family financial shock, age-18 recap, scope-wide shock, choice queue, save/load with pending choice, death mid-life, content references.
- E2E: start, keyboard-only life, advance/choice, inspection, save/restore, death and replay. Avoid brittle narrative text snapshots; assert meaning or keys where practical.
- Statistical validation: fixed seed sets and predeclared tolerances, compare suitable conditional distributions/cohorts; report Monte Carlo uncertainty separately from survey uncertainty. Compare plausible decision policies under shared initial circumstances; no claim of causal real-world estimates from model output.
- Headless CLI: run seeds and policies, export structured metrics (JSON/CSV), inspect a single trace, validate world pack. CLI must observe the same player-visible information unless explicitly running an oracle/debug policy. Avoid selection bias from excluding early deaths or failed simulations. Capture engine/data/seed/policy versions.

CI initially runs lint, typecheck, unit/integration tests, content validation and build. Add a small deterministic simulation smoke suite and E2E as soon as meaningful. Large statistical runs belong in an explicit or scheduled job, not every PR. Keep fixed-seed regression tests focused on contracts, not every historical RNG outcome. Define performance budgets after measuring the first full life (latency, memory, headless throughput); do not promise a scale before measuring it.

## 10. Development approach and tradeoffs

Prefer native TS functions and unions to a heavy FP framework; local mutation of owned temporaries is acceptable if observable behavior is pure. Structural sharing beats full deep copies; avoid performance abstractions until profiling. Document non-obvious assumptions, especially probabilities and timing. Follow [AGENTS.md](../AGENTS.md). The proposal defines delivery slices; this architecture should evolve with the actual game, not become a second independent product.
