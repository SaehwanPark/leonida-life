# Leonida Life

A text-based life simulator set in a fictionalized Leonida, inspired by Grand Theft Auto VI, statistical life simulators, and dice-driven gamebooks.

You are not the protagonist of GTA VI. You are someone born into economic hardship, growing up in the same society. Your family, neighborhood, opportunities, decisions, and chance shape a life from birth to death. Ordinary work, friendship, education, crime, family, and economic mobility are all possible paths, not mandatory quests.

## Design goals

- Start at birth in a household below the applicable federal poverty guideline, or in an eligible out-of-home care setting.
- Let childhood circumstances and age-appropriate choices shape adulthood without determining it completely.
- Ground the fictional world's missing socioeconomic details in public Florida data, with documented assumptions and fictional adjustments.
- Use deterministic rules, seeded probability models, and reusable encounters rather than a runtime LLM.
- Make an ordinary life worth playing; wealth and crime are neither mandatory nor universal victory conditions.
- Keep the game local-first, keyboard-friendly, and reproducible.

## Project status

**Design phase.** This repository currently contains planning documents, not a playable game. Installation commands, screenshots, release badges, and build status will be added when implementation exists.

Planned stack: TypeScript (strict), React, Vite, CSS Modules, Zod, IndexedDB, Vitest, fast-check, and Playwright. Python (uv, Polars, NumPy/SciPy) is for offline research and calibration, not gameplay.

## Documentation

| Document | Purpose |
| --- | --- |
| [Project proposal](docs/PROPOSAL.md) | Vision, scope, priorities, risks, and delivery strategy |
| [Game specification](docs/SPECIFICATION.md) | Player-facing rules, simulation semantics, and acceptance criteria |
| [Technical design](docs/TECHNICAL_DESIGN.md) | Architecture, contracts, modeling, content, persistence, and testing |
| [Benchmark research](docs/BENCHMARKS.md) | Reference games, empirical sources, and research/validation plan |
| [Agent instructions](AGENTS.md) | Engineering and autonomous development conventions |

## Status and rights

This is an independent, unofficial fan-project concept. It is not affiliated with, endorsed by, or an official extension of Rockstar Games or Take-Two Interactive. Third-party names, characters, and settings belong to their respective rights holders. No original game assets are included. Public release and licensing of the fictional world pack require a separate rights review; no license or permission to distribute third-party material is implied. The engine should remain separable from the setting.
