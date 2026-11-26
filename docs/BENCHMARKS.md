# Benchmark research and empirical sources

Initial desk research, 2026-11-26. This is a qualitative design and data-source survey, not an instrumented gameplay study or completed data analysis. Source links were selected as starting points; exact versions, licensing, coverage, and measured values must be verified before production use. No benchmark scores or empirical calibration results are claimed.

## 1. Reference games

| Reference | Observed or documented feature | Adopt | Avoid / investigate |
| --- | --- | --- | --- |
| [80억 분의 1 / 1in8b](https://1in8b.life/ko/) | Public-statistics-based random births, life progression and life history; site describes pause/speed controls | Circumstance lottery, readable log, statistically anchored events, compressed time | Broad global averaging for a regional game; choices without meaningful consequences; confirm exact inspiration/version with maintainer if needed |
| [Heaven's Feel Simulator](https://github.com/minhyungk/Heaven-s-Feel-Simulator) | Fate fan simulator with randomized summons and round-based simulation | Recognizable cast, dice and state-driven encounters, procedural story | Copying its rules/assets; overcentering canonical cast |
| [Holy Grail War Dice](https://github.com/minhyungk/holygrail-war-dice/blob/main/docs/00-overview.md) | Related but separate TRPG-style project with daily actions, encounters, and autonomous opposing groups | Explicit phase structure, compact actions, decisions with chance | Reusing a combat/time loop unsuitable for a life simulation |
| [버튜버로 살아가기](https://vtuber-game.bigburryong-portfolio.workers.dev/) | Random birth and VTuber life/career premise; [secondary directory](https://glyphub.com/w/vtuber-life) describes broadcasting and tournaments | Career ecosystems and domain-specific social opportunities | Treating one specialized career as the entire game; detailed interface behavior still requires hands-on review |
| [BitLife](https://bitlifeapp.com/) | Text-based life simulation | Accessible life progression and readable choices | Excessive random novelty, micromanagement, mandatory numerical optimization (design risks, not measured defects) |
| [GTA VI official site](https://www.rockstargames.com/VI) | Leonida and the story of Jason and Lucia | Recognizable social geography, characters, satirical tone, ordinary and criminal lives | Campaign duplication, action simulation, using protagonist encounters as population-level rates |

The title 80억 분의 1 is used by several similar sites; the linked 1in8b is a plausible reference, not a confirmed exact edition chosen by the maintainer. No source code, proprietary text, assets, or game logic is copied. The benchmark conclusions are design interpretations, not proof that a reference uses any particular implementation. Related references for later hands-on study: RimWorld (emergent narrative), Crusader Kings III (character networks), and traditional dice-based gamebooks (explicit outcome rules).

## 2. Planned hands-on benchmark protocol

Use a consistent recording sheet for each accessible reference. Record URL, game version/date, platform, available modes, and session context. Play at least several distinct starts where feasible, including one ordinary or low-risk life rather than only dramatic outcomes. Report small-sample limitations. Capture only permitted original notes; do not import copyrighted content.

| Dimension | Metric or question | Leonida Life target |
| --- | --- | --- |
| Onboarding | Time/actions to first understandable decision | Explain origin quickly, no required manual |
| Pacing | Meaningful choices per minute, idle/repetitive actions, time to adulthood/end | Childhood short but consequential; compress routine time |
| Choice quality | Feasible alternatives, visible tradeoffs, delayed consequences | Multiple useful paths, no universal winning choice |
| Continuity | Earlier decisions referenced later, NPC identity retention | Persistent people and causal history |
| Variation | Distinct starts, event recurrence, path repetition | Contextually varied life histories; not random disconnected anecdotes |
| Information design | Visible core state, drilldown cost, keyboard navigation | Life log first, details on demand |
| Failure | Ability to interpret and continue after setbacks | Meaningful failure without guaranteed rescue |
| Offline/replay | Save/export, refresh behavior, seed support | Reproducibility and local-only runtime |

Target numbers (30–60 minute life, 10–20 childhood choices) are preliminary design hypotheses, not benchmark measurements. Revisit with prototype tests.

## 3. Canon and regional mapping

Use [Rockstar's official GTA VI site](https://www.rockstargames.com/VI) and dated in-game observations (maintainer-owned copy, original concise notes) as primary evidence. Verify story time separately from release time. Track claims by character/region, source, timestamp or mission context, and whether observed, inferred, or designed. Do not claim exhaustive campaign research yet.

| Fictional region | Candidate statistical proxy (not canonical equivalence) | Modeling focus |
| --- | --- | --- |
| Vice City | Miami-Dade and possibly Broward | Urban labor, housing, transport, tourism, business |
| Leonida Keys | Monroe | Island geography, tourism, marine industry, housing constraints |
| Port Gellhorn | Bay and selected Gulf Coast communities | Regional labor and housing; verify fit before choosing weights |
| Ambrosia | Hendry, Glades and nearby agricultural/industrial areas | Agriculture, manufacturing, seasonal work |
| Grassrivers | Everglades-adjacent areas; use appropriate inhabited population | Sparse settlements, access and tourism |
| Mount Kalaga | Rural northern Florida; adjacent-state proxies if justified | Rural access, recreation; Florida topography is not a direct match |

Use region-specific mixtures instead of pretending a fictional region equals a county. Map PUMAs to counties only with documented crosswalks, population weights and vintage; avoid false precision for sparse cells. A playable map is a compressed depiction of a society. Add plausible institutions without declaring them canonical.

## 4. Empirical source inventory

Priority A establishes origin and economic core; B supports longitudinal and sector models; C supports later enrichment. Links are entry points, not claims that all needed variable combinations are available.

| Priority / source | Potential use | Important limitations |
| --- | --- | --- |
| A [Census ACS PUMS](https://www.census.gov/programs-surveys/acs/microdata.html) and [documentation](https://www.census.gov/programs-surveys/acs/microdata/documentation.html) | Weighted joint family/person distributions, income, education, occupation, housing | PUMA geography, survey vs birth population, annual/5-year vintage, replicate weights, income adjustments, no direct lifetime transitions |
| A [HHS poverty guidelines](https://aspe.hhs.gov/poverty-guidelines/) and [historical references](https://aspe.hhs.gov/topics/poverty-economic-mobility/poverty-guidelines/prior-hhs-poverty-guidelines-federal-register-references) | Strict birth-family FPG filter, historical values, program-rule reference | FPG is not the Census poverty threshold; benefit rules vary; define income/unit explicitly |
| A [Florida DCF Independent Living](https://www.myflfamilies.com/services/child-family/independent-living) and [ACF child welfare data](https://www.acf.hhs.gov/cb/data-research) | Care settings, transition support, administrative counts | Care status is not orphanhood; children may enter/leave care; eligibility and program years differ; source coverage for infant starts needs investigation |
| A [BLS QCEW](https://www.bls.gov/cew/data.htm) and [OEWS](https://www.bls.gov/oes/) | Industry employment, occupational pay and employment | Jobs not people, exclusions/suppression, wages not personal income, changing classifications; not job-transition probabilities |
| A [HUD Fair Market Rents](https://www.huduser.gov/portal/datasets/fmr.html) | Regional benchmark gross rent by bedroom size | FMR is not a full rent distribution; distinguish gross rent and utilities, avoid double counting |
| B [Florida Health CHARTS](https://www.flhealthcharts.gov/) and [CDC WONDER](https://wonder.cdc.gov/) | Births, age-specific deaths, selected health rates | Denominators, suppression, residence vs occurrence, calendar years; no direct individual prognosis |
| B [Opportunity Atlas](https://opportunityinsights.org/paper/the-opportunity-atlas/) | Childhood-origin and adult economic outcomes; calibration reference | Historical cohorts and geographic boundaries, association vs causation, cohort/price-year mismatch |
| B [BLS CPS](https://www.bls.gov/cps/) and [Census SIPP](https://www.census.gov/programs-surveys/sipp.html) | Labor transitions, household resources, program participation | National sample limitations for fine Florida geography; longitudinal weights/attrition; validate access and variable coverage |
| B [Federal Reserve SCF](https://www.federalreserve.gov/econres/scfindex.htm) | Wealth, liquid assets, debt distribution | National rather than regional sample, survey design and top wealth, household definition; not a direct infant wealth model |
| B [Florida EDR](https://edr.state.fl.us/) and [Census ACS data](https://data.census.gov/) | County/region aggregates, small-area context and demographics | Cross-sectional distributions, geographic changes and sampling uncertainty |
| C [BLS CPI](https://www.bls.gov/cpi/) | Historical price levels, real/nominal comparison | Not a direct local cost-of-living index; consistent base year needed |
| C [Florida FDLE criminal justice data](https://www.fdle.state.fl.us/CJAB) | Reported incidents and broad contextual risk | Reporting and enforcement biases, coverage and definition changes; not demographic criminal propensity or a direct personal victimization rate |
| C [NOAA NHC data](https://www.nhc.noaa.gov/data/) | Shared regional weather events and seasonality | Storm tracks not direct damage probabilities; model exposure and shared impact separately |

Additional candidates (verify before use): Florida education data, NCES, FloridaCommerce labor market data, national health expenditure surveys, public victimization data, and historical state program rules. Prefer official machine-readable public datasets and documentation. Respect terms of use and redistribution; retain only derived aggregates or synthetic models in game data unless redistribution is explicitly permitted.

## 5. From empirical data to parameters

1. Specify estimand, population, unit, geography, vintage, and intended use before downloading. Examples: birth-weighted distribution of family circumstances conditional on FPG; regional rent benchmark by housing size; monthly hazard of job loss among employed adults.
2. Pin raw source and transformations with a manifest. Harmonize nominal dollars, definitions, missingness, weights, and codes. Use survey weights appropriate to the unit; report uncertainty and small-cell limitations. PUMS does not directly provide birth sampling or full family asset histories; combine public births/other data with documented assumptions and validate the resulting distributions.
3. Estimate parsimonious conditional distributions or rates; preserve important joint dependencies. Do not use independent marginal sampling if it creates implausible combinations. Avoid conditioning on sensitive identity as a substitute for actual mechanisms. Where data are absent, label design assumptions and run sensitivity checks.
4. Map into fictional regional parameters; store empirical baseline separately from Leonida adjustments. Do not infer actual crime or death risks from action gameplay frequency. Use satirical narrative where possible rather than arbitrarily multiplying harm rates.
5. Export validated compact artifacts and a report. Historical years may use actual data snapshots; post-anchor futures use scenarios, not known future observations. Separate validation on observed population from calibration of game choices.

Example provenance record fields: `sourceUrl`, `sourceTable`, `referenceYear`, `retrievedAt`, `geographicProxy`, `weightVariable`, `estimand`, `units`, `transformationVersion`, `classification`, `adjustment`, `limitations`, `licenseOrTerms`. Keep citations at model/parameter level rather than merely listing websites in a README.

## 6. Simulation laboratory: validation targets

Use the same production engine with a headless driver and a versioned seed set. Separate initial distribution validation, stochastic primitive checks, longitudinal calibration, and fun/choice evaluation. A small deterministic smoke suite belongs in CI; larger simulations run separately. Report counts, denominators, uncertainty, and failed seeds, not just averages. Validate outputs by origin cohort; compare to whole-population data only for compatible estimands. Do not interpret simulations as predictions of an individual's life or causal estimates of interventions.

| Target | Measurement | Reference/criterion |
| --- | --- | --- |
| Origin eligibility | Fraction of invalid family starts, care-origin consistency | Exactly zero invalid starts; compare weighted distribution against eligible population |
| Joint realism | Conditional family composition, age, income, housing/education | Weighted source estimates and uncertainty; held-out compatible aggregates where available |
| Samplers | Empirical frequency under fixed inputs and seeds | Mathematical expectation, predeclared tolerance based on Monte Carlo error |
| Mortality and health | Age-specific risk and survival; account for early deaths | Appropriate historical cohorts and data, explicit fictional adjustments |
| Employment | Employment status, earnings, job transitions and duration | OEWS/QCEW for levels, appropriate longitudinal source for transitions |
| Mobility | Income/wealth/poverty by age and parental-origin cohort; time to stability | Cohort-compatible Opportunity Atlas/SIPP or labeled designed targets |
| Inequality mechanism | Same shock, different cash/support; outcomes and recovery | Accounting/eligibility invariants and matched-start policy comparisons |
| NPC continuity | Repeated identity, chronology, plausible canon access | No invariant violations, inspect traces; occurrence thresholds set after playtest |
| Encounter quality | Repetition, coverage, decision density, unresolved queue/deadlocks | Design targets and human review, not population statistics |
| Policy comparison | Outcomes under random, cautious, education, income, family-focused policies | Same seeds/starts and player-visible inputs; look for dominated or exploitative policies |
| Runtime | Per-life duration, UI latency, memory, throughput | Measure baseline before setting budget |

For statistical gates choose tolerance and sample size before running; report uncertainty and multiple-comparison considerations where relevant. Fixed seeds improve reproducibility but are not an independent holdout. Use additional seed sets for evaluation; avoid repeatedly tuning to one sample. A statistically plausible model can still be boring; human playtests remain necessary.

## 7. Immediate research backlog

- Resolve exact reference game/version, review interfaces hands-on, and record findings without reproducing proprietary assets.
- Verify in-universe GTA VI chronology, named character relationships and region evidence; create a minimal dated source register.
- Obtain historical Florida birth and family data, define eligible family units and conditional sampling with HHS guideline vintage; quantify data gaps in care-origin representation.
- Build a minimal reproducible real-data slice for one region's birth conditions and wages/rents. Test its schema and compare with synthetic fixtures.
- Choose baseline time window, future scenario rules, validation targets and plausible fictional adjustments before claiming realism.
- Verify public-data terms and separate engine license from third-party setting rights before any public release.
