# Game specification

Status: initial normative baseline. **MUST** denotes a required behavior when its feature is implemented; **SHOULD** denotes a preferred default; **MAY** denotes optional behavior. The full specification is a target, not a requirement to implement every feature in the first slice. Numeric tuning values below are hypotheses unless identified as requirements.

## 1. Player and world initialization

- The default life starts at age zero, from a randomized birth cohort and economically disadvantaged origin. The default cohort is approximately 18 years before the GTA VI campaign anchor; the exact in-universe date MUST be verified before canon timeline content is committed. Release year is not automatically story year. A fixture date is acceptable for early slices and must be labeled.
- A family-origin start MUST have pre-birth/at-birth annualized family-unit cash income strictly below 100% of the applicable HHS federal poverty guideline for the relevant year, geography, and family size (including the newborn). Define income and family-unit membership consistently; this is a game selection rule, not a claim of eligibility for any real benefit. Zero/negative income is allowed when valid. Missing or incompatible data MUST be handled explicitly.
- Out-of-home care starts (e.g., foster placement, kinship care, residential care) MAY enter through a separate eligibility path. Orphanhood, care placement, and poverty are distinct facts. An infant's actual placement must be age-appropriate; future care entry can also happen through the simulation. Do not classify all foster children as orphans.
- Sample the population using appropriate birth/family weights and conditional/joint distributions, not uniformly over households or independent demographic fields. Separate household survey weights from birth event weights; document proxies when birth-linked data are unavailable. Never present a source record as a named fictional person.
- NPCs span the full socioeconomic distribution; only default player initialization is constrained. A family can subsequently become prosperous or poorer without forced reversion to poverty.
- World data MUST distinguish canon, inference, empirical proxies, and designed assumptions. Canonical claims require dated evidence; absent evidence, use inference or design. Never treat Florida as a one-to-one literal map of Leonida.
- Past before the campaign anchor is reconstructed with documented historical assumptions. After the anchor the future branches under simulation. The canonical start history is preserved for named NPCs, while pre-anchor player interactions must not contradict established facts. Campaign events need not occur identically after the anchor.

## 2. Time, lifecycle, and agency

Internal time uses integer months on a simulated calendar. The UI can batch months; batching MUST stop at a decision requiring player input or at death. Age is derived from birth date and current date. No wall clock advances a saved life.

| Age | Experience | Typical UI compression |
| --- | --- | --- |
| 0–2 | Birth, care, family and health; observation, no forced adult-like choice | 6–12 months |
| 3–5 | Play, curiosity, age-appropriate preferences | 6–12 months |
| 6–11 | School, friendships, hobbies, opportunities | 3–12 months |
| 12–14 | Interests, school, family responsibilities, peer relationships | 3–6 months |
| 15–17 | Education, permitted work, training, preparation for independence | 1–3 months |
| 18+ | Autonomous adult life within actual resources and constraints | 1 month or until next significant choice |

Age ranges and UI batch sizes are provisional; internal monthly semantics remain common across ages. Age-gated choices must be appropriate to capacity and fictional setting. Parents/guardians control major household decisions in childhood. Children may express preferences, seek support, or make age-appropriate choices; these need not be accepted by adults. A player can die before adulthood; do not guarantee reaching age 18. On reaching 18, provide a one-time readable recap of formative events, skills, relationships, circumstances, and currently accessible paths. The recap is a view of existing state, not a reset or arbitrary grant of skills. Adult development remains possible.

## 3. Character and household

A Character is a person with a stable ID, birth date, identity, attributes, skills, health, educational history, employment, finances, region, relationships, and life status. The player is a Character controlled by player commands. A Household has independent membership, shared resources and costs, dependents, and a residence. Guardianship is a relationship, not synonymous with household membership. Family moves, reunification, placement, income changes, death, and separation are valid events. Preserve kinship and personal identity when households change.

Distinguish mutable attributes (general abilities), skills (learned capabilities), temperament/preferences, transient health/wellbeing, credentials, and social capital. Candidate attributes are learning/problem solving, practical ability, social skill, self-regulation, physical capacity, and creativity. Final set and range are provisional. Do not infer innate intelligence, morality, or criminal propensity from race, ethnicity, income, disability, family type, or care history. Model specific mechanisms and constraints instead. No global moral score or intelligence destiny.

Childhood development arises from access, activity, support, health, existing skills, time, and chance. Choices typically alter exposure, practice, relationships, and subsequent opportunities, with diminishing returns. No unlimited grind, automatic aptitude from hardship, or irreversible ceilings based solely on childhood. Use the same domain model for adult development where applicable.

## 4. Core player loop

1. Read a life-log entry and optionally inspect current circumstances.
2. Choose an available action or standing policy, or advance time.
3. Resolve deterministic rules and probabilistic outcomes using current state.
4. Apply consequences; record what happened and preserve persistent relationships and pending follow-ups.
5. Advance routine months until a meaningful new choice or requested stop; save at stable boundaries.

Actions include education/training, work, applications, relocation, spending/saving, seeking support, relationship activities, and age-appropriate leisure. Standing policies (e.g., save surplus, seek a job, continue education) reduce repetitive interaction and must be changeable. No choice should be available when required resources or conditions are absent, except intentional attempts whose failure is a valid outcome. Explain inaccessible options when helpful without exposing hidden facts.

## 5. Socioeconomic systems

| Domain | Minimum target behavior |
| --- | --- |
| Household | income, essential costs, changes to membership, support, residence and guardianship |
| Education | enrollment, attendance/progress, credentials, access and cost, adult training |
| Employment | job eligibility, offers and applications, earnings, unemployment, work schedules and advancement |
| Finance | cash, debt, assets, essential and discretionary expenditure, household transfers, taxes/benefits at suitable abstraction |
| Housing/transport | regional rent, availability, moving costs, access to work/school, disruptions |
| Health | age-dependent mortality and selected health events, functional impacts, expenses and recovery |
| Relationships | persistent identity, directional trust/closeness, history, help and conflict |
| Economy | regional employment opportunities, prices, shocks and cost changes; future stochastic scenario |
| Crime/legal | abstract choices with income/risk, consequences, legal records and exit options; not real-world procedural instruction |

Economic rules MUST distinguish household and personal resources, nominal currency and price-level comparisons, income and net wealth. A failed payment must not silently create a loan; missed bills, arrears and explicit borrowing are separate consequences. Debt contracts specify principal, interest, payment schedule and default behavior. Avoid infinite wealth loops or unexplained asset loss. Support systems must respect modeled eligibility and time period, including care transition support where applicable. Do not guarantee assistance or assume that support stops at 18.

Inequality should result from rules: money absorbs shocks, access to education requires time and resources, networks affect opportunity, and debt creates constraints. Same rules apply to wealthy and poor characters. A rich character may face lower financial friction without compensating difficulty buffs. Ensure multiple plausible options to seek stability, including noncriminal paths, without forcing an escape from poverty. Failure may be meaningful and lives can end under hardship.

## 6. Encounters and narrative

Separate (a) eligibility, (b) event occurrence probability or rate, (c) participant selection, (d) player options, (e) action outcome probabilities, and (f) consequences. An encounter definition has a stable ID, scope, age bounds where applicable, prerequisites, cast requirements, narrative keys, occurrence model, choice availability, resolution rules, repeat/cooldown policy and optional follow-up scheduling. An active encounter records the selected participants and context; loading it MUST NOT reroll its occurrence or participants.

Event pools: world, regional, household, personal life, education/work, relationships, and canon-specific. A shared regional shock occurs once at its scope and affects exposed individuals; do not roll independent hurricanes per person. Competing or mutually exclusive outcomes must have an explicit selection rule; no unintentional probability normalization of absolute rates. Unresolved choices cannot be silently overwritten. Priority, expiration, and conflict rules must be deterministic and documented.

The player should see relevant facts, tradeoffs, and qualitative uncertainty, not hidden NPC thoughts or raw simulation omniscience. Exact probabilities are optional debug information. Narrative uses authored templates and structured events, with localization-ready keys. All runtime text is local; no LLM or network needed. Avoid sensationalizing childhood adversity; provide concise non-graphic treatment and content warnings/options where appropriate without changing the hidden simulation unless explicitly selected.

## 7. World and NPC behavior

Regional anchors: Vice City, Leonida Keys, Port Gellhorn, Ambrosia, Grassrivers, Mount Kalaga. Expansion must be coherent with travel, local institutions, economics, and canonical geography; the map's playable scale is not a population census. New NPCs can be authored or procedurally generated; once introduced, preserve stable ID, biography, and meaningful history.

Canonical NPCs should have dated constraints on whereabouts, status, known relationships and behavior; do not invent official past events. Meeting a named character is neither guaranteed nor necessary. Use indirect encounters through businesses, friends, and news where plausible. NPC decisions should reflect feasible actions and their own goals/resources; use simple policies before elaborate utility models. All simulated people age; inactive NPCs must be advanced coherently before reintroduction. No resurrection or age inconsistencies unless explicitly supported by the story (not planned).

## 8. Interface and persistence

Main screen: life log, current date/age/region, brief situation, active choice or advance action. Detail views for person, household, relationships, finances, region and history. Keyboard supports focus navigation, choice activation, advance, pause/stop and detail views without traps or inaccessible shortcuts; mouse is supported. Use restrained responsive layout; avoid unnecessary modal chains. Never rely solely on color to convey status. Allow reading earlier entries; keep focus stable at meaningful transitions.

Save locally at stable decision boundaries and after resolved choices. Allow named slots, export/import, and explicit deletion. Save contains game/PRNG state, engine and world versions, active encounter, relevant history and schema version. Import validates before changing any active session; unsupported saves fail with actionable messages. No online account, telemetry or network dependency in gameplay. Browser refresh resumes the saved decision without rerolling. The same engine/world versions, seed and commands reproduce the same logical outcomes.

## 9. End and replay

A life ends at death, with a summary of lifespan, relationships, notable events, work, education, financial stability, and player-relevant milestones. No universal composite score or mandatory wealth target. Allow returning to menu and starting another life. Optional later modes may share seeds or alter origin sampling, but baseline remains disadvantaged birth. No forced continuation after death; no automatic generational succession in baseline.

## 10. Acceptance scenarios

These are observable contracts; implement them progressively as features land.

| ID | Given / when / then |
| --- | --- |
| LIFE-01 | Valid seed and world / initialize twice / equivalent start and PRNG state; qualifying family-origin birth is strictly below guideline or explicitly care-origin |
| LIFE-02 | Child with guardian / attempt an unavailable adult action / reject without advancing time or consuming gameplay RNG |
| LIFE-03 | Age 17y11m / advance one valid month / age 18 recap once; skills and relationships retained |
| LIFE-04 | A fatal outcome before age 18 / resolve / terminal state and life summary, no adult recap |
| LIFE-05 | Same initial circumstances / different childhood activities / different accessible experience and opportunity distributions, not guaranteed jobs |
| ECO-01 | Cash below payment / attempt payment / explicit insufficient-funds or arrears outcome, no implicit debt |
| ECO-02 | Identical monetary shock with different liquidity / resolve / distinct feasible responses under identical rules |
| NPC-01 | Existing NPC leaves and returns / reintroduce / same ID, coherent age and relevant retained facts |
| EVT-01 | One region-level shock / advance / one occurrence shared by affected households |
| EVT-02 | Pending decision / save then load / same participants, choice availability and RNG state |
| EVT-03 | Advance in a batch / encounter requires choice / halt before advancing past the decision |
| DET-01 | Same versions, seed and legal commands / UI vs CLI / equivalent canonical logical state and domain events |
| SAVE-01 | Invalid or unsupported save / import / reject without corrupting existing slot |
| END-01 | Death / attempt ordinary progression / reject; summary remains viewable |
| UX-01 | Keyboard-only user / play a minimal complete life / no inaccessible required interaction |

## 11. Deferred or undecided

Exact age-related activity availability, benefit formulas, occupation list, attribute scales, regional parameters, time anchor, content volume, and probability targets require source checks and playtests. Do not silently convert illustrative values in proposal or benchmark notes into calibrated requirements. Maintain explicit change rationale in PRs.
