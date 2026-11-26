# Agent instructions

## Orientation

Leonida Life is an offline text-based life simulator. Read [README.md](README.md), [game specification](docs/SPECIFICATION.md), and the relevant parts of [technical design](docs/TECHNICAL_DESIGN.md) before changing rules or interfaces. [Proposal](docs/PROPOSAL.md) defines product intent; [benchmarks](docs/BENCHMARKS.md) records sources and research limitations. The repository is initially design-only; do not assume a runnable app or invent test commands.

## Workflow

- Prioritize actionable open maintainer issues, then the next unfinished vertical slice toward the proposal. If blocked by a genuine product decision, report the blocker; otherwise make reasonable, documented, reversible assumptions and proceed.
- Use GitHub issues for maintainer requests and feedback. Keep changes in small coherent slices. Open a WIP/draft PR early with scope, rationale, approach and verification checklist; push incremental coherent commits and record material decisions in the PR. Mark ready when validated; merge only when authorized by repository policy and maintainer instructions. Never bypass protection or overwrite unrelated work.
- Inspect existing code, tests and docs; reuse appropriate contracts rather than building parallel implementations. Keep behavior, specification, and documentation aligned. If a rule changes intentionally, update its contract tests and relevant specification in the same slice.
- Do not expand scope just to improve unrelated code. Avoid speculative framework work, mass formatting churn, and duplicative documents. Record assumptions, unresolved issues, verification results and known limitations.

## Engineering principles

Prefer the simplest correct implementation with domain/typing/FP techniques serving clarity, correctness and low cognitive load. No paradigm is an end in itself.

- Model domain concepts and contracts before implementing behavior. Use consistent domain vocabulary in code, tests, content and docs. Organize by cohesive domain responsibility, not generic technical buckets; keep module APIs small and dependencies acyclic.
- Use strict TypeScript; prefer discriminated unions for mutually exclusive states, meaningful units and branded IDs when useful, exhaustive branching, readonly input types and validated boundary constructors. Avoid `any`, unchecked assertions, and excessive type-level abstractions. Runtime data remains untrusted until validated.
- Pure functions and explicit state transitions are the default for domain/simulation logic. Keep external effects (storage, clock, networking, UI) at the boundary. No hidden mutable global state or direct `Math.random()` in simulation. Same versions, seed and commands must reproduce logical results. Local mutation of owned temporaries, loops, and imperative syntax are acceptable when clear and observationally pure.
- Keep code in understandable units. Split files/functions when cohesion or cognitive load warrants it, not to satisfy arbitrary line counts. Avoid needless wrappers, point-free cleverness, ubiquitous currying, generic `utils` dumping grounds, premature DRY, and unnecessary dependencies. Topologically order functions (dependencies before callers) where practical. Use 2-space indentation and ordinary ASCII spaces rather than non-breaking whitespace.
- Prefer meaningful names and comments explaining non-obvious intent, assumptions, and reasoning, not comments narrating every line. Explicitly annotate public contracts where helpful; use inference locally. Separate expected domain failures from invalid commands and programming errors.

## Simulation and content

- Preserve the default age-zero disadvantaged start, age-appropriate agency, conditional family/care origins, and the adult transition. Poverty is not a personality or ability score. Never invent deterministic demographic penalties or stereotype-based criminality.
- Separate empirical parameters, probability calculations, random draws, and consequence application. Distinguish occurrence rates, pool weights, and action success probabilities. Record units, periods, source and assumptions for model coefficients. Never treat a cross-sectional distribution as a longitudinal transition without justification.
- Keep world packs distinct from rules. Canon, inferred, empirical and designed facts must be identifiable. Do not present speculation as official lore or design values as measured statistics. Verify dated chronology, keep persistent NPC identities, and apply shared world shocks once.
- No runtime LLM, external services, telemetry, or network dependence for play. Do not extract or redistribute copyrighted game assets; author original text and defer public world-pack licensing/distribution decisions to the maintainer.

## Tests as executable contracts

- For each meaningful rule or public function, cover observable behavior, boundary cases, failure modes and relevant invariants. Tests should remain valid across refactors preserving the contract. Do not enforce incidental call counts, internal helper shapes or entire narrative snapshots. Avoid redundant tests for trivial implementation details.
- Use deterministic unit examples and property tests when input combinations matter. Include seed/state replay, invalid commands, references, financial conservation and terminal-state semantics where relevant. Use integration tests for cross-domain interactions and E2E for real user flows.
- For probabilistic model changes, distinguish a correct sampler from a well-calibrated model; use fixed seed sets and documented tolerances, suitable denominators, and explicit empirical or designed targets. Large Monte Carlo checks are separate from normal PR checks. Never claim validation that was not run.
- Run the actual repository-defined lint/typecheck/test/build and appropriate model/content validation commands before PR completion. Report commands and outcomes, including skipped checks and why. Add commands to README when implementation establishes them. No blanket coverage target or test-count metric.

## Documentation

Keep README concise and honest about implementation status. Specification is the normative game behavior; technical design is architecture and contracts; proposal is product intent; benchmarks is evidence and research. Avoid copying the same rule into multiple docs. Use relative links and plain Markdown. English is the initial documentation language, with localization-ready player content. Do not change licensing, release/version policy, visibility, or distribution terms without maintainer direction.
