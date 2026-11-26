# Project proposal

Status: initial design baseline, 2026-11-26. This is a product proposal, not a claim of implemented functionality. Normative game rules live in [SPECIFICATION.md](SPECIFICATION.md); engineering decisions live in [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md).

## Vision

Leonida Life is a local-first, text-based life simulation in the world of GTA VI. Rather than reenact Jason and Lucia's story, players experience the society around them as an ordinary resident born into economic hardship. The game combines the circumstantial lottery of a statistical life simulator, the choices and dice of a gamebook, and the continuity of a persistent social world.

The distinctive experience is **a life shaped by circumstances, choice, and chance**. The game should convey why economic resources, education, family, community, and luck matter without requiring a didactic narrative or reducing people to socioeconomic categories.

## Product pillars

1. **Circumstance before agency.** Begin at age zero, with a constrained socioeconomic starting population. Growing up is a compressed playable prologue, not a point-buy character creator.
2. **Agency without guarantees.** Childhood choices have modest, durable effects on skills, habits, and relationships; adulthood expands the decision space. Neither effort nor luck guarantees a desired outcome.
3. **A living, recognizable world.** Canonical characters and organizations have plausible objectives, histories, and connections; generated NPCs fill gaps. A life with no direct encounter with a named GTA character remains valid.
4. **Grounded fiction.** Florida public statistics provide empirical anchors where canon is silent. Explicitly distinguish observations, inference, and authored game design.
5. **Emergent inequality.** Different outcomes arise from interacting rules: liquidity, risk exposure, access to opportunities, education, credit, housing, and safety nets. No artificial wealth-based difficulty scaling.
6. **Low-friction play.** A readable life log, contextual choices, time compression, keyboard-first interaction, and optional detailed status views. Avoid repetitive chore management.

## Audience and value proposition

Players who enjoy short-form life simulators, emergent storytelling, dice-based fan games, or the social world of GTA VI. The project competes on narrative variability, meaningful choices, and replayability, not audiovisual fidelity. No familiarity with GTA VI should be required to understand ordinary interactions, but knowledgeable players should recognize the setting.

## Scope

The baseline is a single-player, offline, birth-to-death simulation. The player can pursue lawful work, education, family, public support, entrepreneurship, and abstract criminal paths. Model households, health, education, work, personal finances, relationships, relocation, and encounter-driven decisions. The world has six named regional anchors plus justified fictional additions, not a spatial recreation of the game map.

Out of scope initially: action gameplay, 3D graphics, real-time movement, multiplayer, accounts, monetization, runtime generative AI, live data feeds, full population agent simulation, generations of playable heirs, exhaustive legal/medical/tax modeling, and detailed reenactment of the GTA VI campaign. Native desktop packaging is optional after the browser version proves useful.

## Delivery strategy

Develop in independently reviewable vertical slices. Each slice should improve a playable path or establish a necessary contract; avoid a long infrastructure-only phase.

| Milestone | Demonstrable result |
| --- | --- |
| M0: Walking skeleton | Seeded birth, calendar, one choice, one resolved outcome, save/load, and life summary through a minimal UI and headless CLI |
| M1: First full life | One region, plausible household, compressed childhood, adulthood, minimal income/expenses, death and summary; repeatable complete runs |
| M2: Childhood and household | Caregiving, family shocks, school and mentors, skills, schooling/care transitions; 18-year transition produces meaningful options |
| M3: Socioeconomic paths | Work, training, housing, debt, safety nets, wealth accumulation, multiple lawful paths and abstract crime, shocks with differentiated consequences |
| M4: Living Leonida | Region mobility, persistent NPCs, recognizable canonical anchors, authored and reusable encounters, timeline constraints |
| M5: Empirical calibration | Reproducible offline data extraction, calibrated birth distributions and selected longitudinal targets, simulation reports |
| M6: Release readiness | Accessibility, pacing, content breadth, replay, save migration, packaging if justified, rights review |

Start with synthetic fixture data but verify data availability early for poverty filtering, birth households, foster care, wages, and housing. Add a small real-data slice before the domain becomes difficult to change. Milestones are ordering guidance, not deadlines. Integrate continuously rather than waiting for a milestone to finish all its systems.

## Success criteria

- A new player can understand their circumstances and play a complete life without reading external documentation.
- The player sees a plausible relationship between earlier choices and later opportunities; no single childhood activity is always optimal.
- Legal careers and ordinary relationships provide satisfying alternatives to crime.
- The same seed, world/engine versions, and commands reproduce the same logical life.
- Simulation outputs do not violate domain invariants; empirical anchors have explicit validation targets and limitations.
- Distinct starts and decision policies produce materially different, interpretable life trajectories without contrived compensatory buffs.
- A contributor can add an encounter or region without editing unrelated systems.

Initial pacing hypothesis: a complete run in roughly 30–60 minutes, with childhood approximately 10–20% of interaction time and about 10–20 meaningful childhood choices. These are playtest hypotheses, not fixed requirements; early death, long lives, and player pacing will vary.

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Endless content and simulation scope | Complete thin lives early; increase depth only when a playable path needs it |
| Uninteresting poverty grind | Compress routine periods; provide diverse plausible support and opportunity paths without guaranteeing mobility |
| Arbitrary or stereotyped character models | Use weighted joint distributions, avoid demographic ability modifiers and unsupported causal assumptions, document adjustments |
| Rare events overwhelm the ordinary life | Preserve meaningful base rates, compress time rather than indiscriminately inflate events |
| Canon breaks under procedural simulation | Separate fixed past from simulated future; character constraints and dated provenance |
| World state and tests become brittle | Typed state transitions, coherent module boundaries, deterministic PRNG, contract tests |
| Data gaps and historical incompatibility | Mark designed fallback parameters, document uncertainty, validate against appropriate cohorts |
| Third-party IP | Keep engine and world pack separate, use original text, avoid extracted assets, default to private development pending rights review |

## Open decisions

- Exact in-universe anchor date and birth year after verification of the campaign chronology.
- Final attribute set, event density, UI display precision, and balancing tolerances after prototype playtests.
- Which data vintage and regional mappings best support initial modeling.
- Whether and under what terms the world pack can be distributed; license for original code is a separate decision.
- Desktop packaging and supported languages beyond initial English/Korean-ready localization boundaries.
