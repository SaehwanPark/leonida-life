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
LIFE_TABLE_PATH = ROOT_DIR / "research" / "sources" / "cdc_us_life_table_2010_table01.csv"
OUTPUT_PATH = ROOT_DIR / "world" / "leonida" / "empirical-calibration.json"

# Designed Leonida baseline hazard constants (fictionalized mortality gap, not empirical estimates)
GAME_BANDS: list[tuple[int, int, str, float]] = [
  (0, 0, "death.cause.infant", 0.006),
  (1, 17, "death.cause.accident", 0.0005),
  (18, 44, "death.cause.illness", 0.002),
  (45, 64, "death.cause.chronic", 0.008),
  (65, 84, "death.cause.aging", 0.045),
  (85, 99, "death.cause.aging", 0.22),
  (100, 120, "death.cause.aging", 1.0),
]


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


def compute_mortality_calibration() -> tuple[pl.DataFrame, float, float, float, float, str]:
  """Transforms the official CDC 2010 Table 1 life table CSV into the 7 game bands.

  Returns (
    dataframe,
    official_published_le,
    single_year_exact_le,
    empirical_banded_le,
    calibrated_le,
    csv_sha256,
  ).
  """
  csv_bytes = LIFE_TABLE_PATH.read_bytes()
  csv_sha256 = hashlib.sha256(csv_bytes).hexdigest()
  raw_df = pl.read_csv(LIFE_TABLE_PATH)

  age0_row = raw_df.filter(pl.col("age_start") == 0).row(0, named=True)
  single_year_exact_le = round(float(age0_row["ex"]), 2)
  official_published_le = round(float(age0_row["ex"]), 1)

  band_rows: list[dict[str, Any]] = []
  for min_age, max_age, cause_key, calibrated_target in GAME_BANDS:
    subset = raw_df.filter(
      (pl.col("age_start") >= min_age) & (pl.col("age_end") <= max_age)
    )
    assert subset.height > 0, f"No source intervals for band {min_age}-{max_age}"

    if max_age >= 100:
      empirical_annual = 1.0
    else:
      # Aggregate survival across official single-year rows in the band: S_band = prod(1 - q_x)
      surv_prod = float(np.prod(1.0 - subset["qx"].to_numpy()))
      total_years = int(subset["interval_years"].sum())
      empirical_annual = 1.0 - (surv_prod ** (1.0 / total_years))

    empirical_annual_rounded = round(float(empirical_annual), 5)
    adjustment = round(calibrated_target - empirical_annual_rounded, 5)
    band_rows.append(
      {
        "minAgeYears": min_age,
        "maxAgeYearsInclusive": max_age,
        "empiricalAnnualProb": empirical_annual_rounded,
        "leonidaAdjustment": adjustment,
        "calibratedAnnualProb": calibrated_target,
        "causeKey": cause_key,
      }
    )

  df = pl.DataFrame(band_rows)

  def analytical_life_expectancy(prob_col: str) -> tuple[float, float]:
    prob_by_age: dict[int, float] = {}
    for row in df.to_dicts():
      for age in range(int(row["minAgeYears"]), int(row["maxAgeYearsInclusive"]) + 1):
        prob_by_age[age] = float(row[prob_col])
    survival = 1.0
    expected_years = 0.0
    survival_18 = 1.0
    for age in range(0, 101):
      expected_years += survival
      if age == 18:
        survival_18 = survival
      survival *= 1.0 - prob_by_age[age]
    return float(np.round(expected_years, 2)), survival_18

  empirical_banded_le, _ = analytical_life_expectancy("empiricalAnnualProb")
  calibrated_le, survival_at_18 = analytical_life_expectancy("calibratedAnnualProb")
  assert 0.95 < survival_at_18 < 1.0, f"Unexpected age-18 survival: {survival_at_18}"
  return df, official_published_le, single_year_exact_le, empirical_banded_le, calibrated_le, csv_sha256


def compute_regional_baselines() -> pl.DataFrame:
  rows = [
    {"regionId": "port-gellhorn", "empiricalAdultMonthlyCostCents": 132000, "leonidaAdjustmentCents": 3000, "birthShare": 0.8, "classification": "designed"},
    {"regionId": "vice-city", "empiricalAdultMonthlyCostCents": 188000, "leonidaAdjustmentCents": 7000, "birthShare": 0.15, "classification": "designed"},
    {"regionId": "leonida-keys", "empiricalAdultMonthlyCostCents": 175000, "leonidaAdjustmentCents": 3000, "birthShare": 0.0, "classification": "designed"},
    {"regionId": "ambrosia", "empiricalAdultMonthlyCostCents": 120000, "leonidaAdjustmentCents": 4000, "birthShare": 0.05, "classification": "designed"},
    {"regionId": "grassrivers", "empiricalAdultMonthlyCostCents": 115000, "leonidaAdjustmentCents": 3000, "birthShare": 0.0, "classification": "designed"},
    {"regionId": "mount-kalaga", "empiricalAdultMonthlyCostCents": 112000, "leonidaAdjustmentCents": 3000, "birthShare": 0.0, "classification": "designed"},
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
  (
    mortality_df,
    official_published_le,
    single_year_exact_le,
    empirical_banded_le,
    calibrated_le,
    life_table_sha256,
  ) = compute_mortality_calibration()
  regional_df = compute_regional_baselines()

  # Reference binomial CI width for N=200 validation runs at p=0.10 (foster care stratum)
  ci_low, ci_high = binom.interval(0.99, n=200, p=0.10)

  return {
    "calibrationVersion": "0.6.5-f1",
    "sourceManifestSha256": manifest_sha256,
    "mortalitySourceSha256": life_table_sha256,
    "fpgGuidelines": {
      "year": 2008,
      "baseCents": 1040000,
      "perAdditionalPersonCents": 360000,
      "classification": "empirical",
      "thresholdsByFamilySize": fpg_df.to_dicts(),
    },
    "mortalityBaseline": {
      "classification": "empirical",
      "gameCalibrationClassification": "designed",
      "officialPublishedLifeExpectancyYears": official_published_le,
      "empiricalSingleYearLifeExpectancyYears": single_year_exact_le,
      "empiricalLifeExpectancyYears": empirical_banded_le,
      "analyticalLifeExpectancyYears": calibrated_le,
      "bands": mortality_df.to_dicts(),
    },
    "regionalBaselines": regional_df.to_dicts(),
    "validationTargets": {
      "cohortSampleSize": 200,
      "maxIneligibleFamilyStarts": 0,
      "fosterStratumTargetWeight": 0.10,
      "fosterStratum99PctCountRange": [int(ci_low), int(ci_high)],
      "expectedLifeExpectancyYears": calibrated_le,
      "lifeExpectancyToleranceYears": 6.0,
    },
  }


def main() -> None:
  artifact = build_artifact()
  OUTPUT_PATH.write_text(json.dumps(artifact, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
  print(
    f"Wrote {OUTPUT_PATH} (empiricalLE={artifact['mortalityBaseline']['empiricalLifeExpectancyYears']}y, "
    f"calibratedLE={artifact['mortalityBaseline']['analyticalLifeExpectancyYears']}y)"
  )


if __name__ == "__main__":
  main()
