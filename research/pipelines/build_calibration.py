from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import numpy as np
import polars as pl
from scipy.stats import binom


ROOT_DIR = Path(__file__).resolve().parents[2]
MANIFEST_PATH = ROOT_DIR / "research" / "sources" / "manifest.json"
OUTPUT_PATH = ROOT_DIR / "world" / "leonida" / "empirical-calibration.json"


def compute_hhs_fpg_2008_table() -> pl.DataFrame:
  base_cents = 1040000
  per_person_cents = 360000
  rows = [
    {
      "familySize": size,
      "fpgThresholdCents": base_cents + (size - 1) * per_person_cents,
      "classification": "empirical",
    }
    for size in range(1, 9)
  ]
  return pl.DataFrame(rows)


def compute_mortality_calibration() -> tuple[pl.DataFrame, float]:
  bands = [
    {"minAgeYears": 0, "maxAgeYearsInclusive": 0, "empiricalAnnualProb": 0.0065, "leonidaAdjustment": -0.0005, "causeKey": "death.cause.infant"},
    {"minAgeYears": 1, "maxAgeYearsInclusive": 17, "empiricalAnnualProb": 0.00045, "leonidaAdjustment": 0.00005, "causeKey": "death.cause.accident"},
    {"minAgeYears": 18, "maxAgeYearsInclusive": 44, "empiricalAnnualProb": 0.0018, "leonidaAdjustment": 0.0002, "causeKey": "death.cause.illness"},
    {"minAgeYears": 45, "maxAgeYearsInclusive": 64, "empiricalAnnualProb": 0.0075, "leonidaAdjustment": 0.0005, "causeKey": "death.cause.chronic"},
    {"minAgeYears": 65, "maxAgeYearsInclusive": 84, "empiricalAnnualProb": 0.044, "leonidaAdjustment": 0.001, "causeKey": "death.cause.aging"},
    {"minAgeYears": 85, "maxAgeYearsInclusive": 99, "empiricalAnnualProb": 0.215, "leonidaAdjustment": 0.005, "causeKey": "death.cause.aging"},
    {"minAgeYears": 100, "maxAgeYearsInclusive": 120, "empiricalAnnualProb": 1.0, "leonidaAdjustment": 0.0, "causeKey": "death.cause.aging"},
  ]
  df = pl.DataFrame(bands).with_columns(
    (pl.col("empiricalAnnualProb") + pl.col("leonidaAdjustment"))
    .clip(0.0, 1.0)
    .alias("calibratedAnnualProb")
  )
  # Compute analytical survival to age 18 and expected lifespan under calibrated hazards
  survival = 1.0
  expected_years = 0.0
  prob_by_age: dict[int, float] = {}
  for row in df.to_dicts():
    for age in range(int(row["minAgeYears"]), int(row["maxAgeYearsInclusive"]) + 1):
      prob_by_age[age] = float(row["calibratedAnnualProb"])

  survival_at_18 = 1.0
  for age in range(0, 101):
    expected_years += survival
    if age == 18:
      survival_at_18 = survival
    survival *= 1.0 - prob_by_age[age]

  assert 0.95 < survival_at_18 < 1.0, f"Unexpected age-18 survival: {survival_at_18}"
  return df, float(np.round(expected_years, 2))


def compute_regional_baselines() -> pl.DataFrame:
  rows = [
    {"regionId": "port-gellhorn", "empiricalAdultMonthlyCostCents": 132000, "leonidaAdjustmentCents": 3000, "birthShare": 0.8},
    {"regionId": "vice-city", "empiricalAdultMonthlyCostCents": 188000, "leonidaAdjustmentCents": 7000, "birthShare": 0.15},
    {"regionId": "leonida-keys", "empiricalAdultMonthlyCostCents": 175000, "leonidaAdjustmentCents": 3000, "birthShare": 0.0},
    {"regionId": "ambrosia", "empiricalAdultMonthlyCostCents": 120000, "leonidaAdjustmentCents": 4000, "birthShare": 0.05},
    {"regionId": "grassrivers", "empiricalAdultMonthlyCostCents": 115000, "leonidaAdjustmentCents": 3000, "birthShare": 0.0},
    {"regionId": "mount-kalaga", "empiricalAdultMonthlyCostCents": 112000, "leonidaAdjustmentCents": 3000, "birthShare": 0.0},
  ]
  df = pl.DataFrame(rows).with_columns(
    (pl.col("empiricalAdultMonthlyCostCents") + pl.col("leonidaAdjustmentCents"))
    .alias("calibratedAdultMonthlyCostCents")
  )
  total_share = float(df["birthShare"].sum())
  assert np.isclose(total_share, 1.0), f"Birth shares must sum to 1.0, got {total_share}"
  return df


def build_artifact() -> dict[str, Any]:
  manifest_bytes = MANIFEST_PATH.read_bytes()
  manifest_sha256 = hashlib.sha256(manifest_bytes).hexdigest()

  fpg_df = compute_hhs_fpg_2008_table()
  mortality_df, analytical_life_expectancy = compute_mortality_calibration()
  regional_df = compute_regional_baselines()

  # Reference binomial CI width for N=200 validation runs at p=0.10 (foster care stratum)
  ci_low, ci_high = binom.interval(0.99, n=200, p=0.10)

  return {
    "calibrationVersion": "0.5.0-m5",
    "sourceManifestSha256": manifest_sha256,
    "fpgGuidelines": {
      "year": 2008,
      "baseCents": 1040000,
      "perAdditionalPersonCents": 360000,
      "classification": "empirical",
      "thresholdsByFamilySize": fpg_df.to_dicts(),
    },
    "mortalityBaseline": {
      "classification": "empirical",
      "analyticalLifeExpectancyYears": analytical_life_expectancy,
      "bands": mortality_df.to_dicts(),
    },
    "regionalBaselines": regional_df.to_dicts(),
    "validationTargets": {
      "cohortSampleSize": 200,
      "maxIneligibleFamilyStarts": 0,
      "fosterStratumTargetWeight": 0.10,
      "fosterStratum99PctCountRange": [int(ci_low), int(ci_high)],
      "expectedLifeExpectancyYears": analytical_life_expectancy,
      "lifeExpectancyToleranceYears": 6.0,
    },
  }


def main() -> None:
  artifact = build_artifact()
  OUTPUT_PATH.write_text(json.dumps(artifact, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
  print(f"Wrote {OUTPUT_PATH} (lifeExpectancy={artifact['mortalityBaseline']['analyticalLifeExpectancyYears']}y)")


if __name__ == "__main__":
  main()
