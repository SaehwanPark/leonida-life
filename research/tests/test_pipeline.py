import hashlib
import json
from pathlib import Path
import sys

PIPELINE_DIR = Path(__file__).resolve().parents[1] / "pipelines"
sys.path.insert(0, str(PIPELINE_DIR))

from build_calibration import (  # noqa: E402
  LIFE_TABLE_PATH,
  MANIFEST_PATH,
  OUTPUT_PATH,
  build_artifact,
  compute_hhs_fpg_2008_table,
)


def test_fpg_2008_thresholds() -> None:
  df = compute_hhs_fpg_2008_table()
  row_3 = df.filter(df["familySize"] == 3).to_dicts()[0]
  assert row_3["fpgThresholdCents"] == 1760000


def test_build_artifact_invariants_and_sync() -> None:
  art = build_artifact()
  assert art["calibrationVersion"] == "0.6.5-f1"
  assert art["validationTargets"]["maxIneligibleFamilyStarts"] == 0
  assert art["mortalityBaseline"]["classification"] == "empirical"
  assert art["mortalityBaseline"]["gameCalibrationClassification"] == "designed"
  assert art["mortalityBaseline"]["officialPublishedLifeExpectancyYears"] == 78.7
  assert abs(art["mortalityBaseline"]["empiricalSingleYearLifeExpectancyYears"] - 78.66) <= 0.02
  assert 75.0 < art["mortalityBaseline"]["empiricalLifeExpectancyYears"] < 80.0
  assert 70.0 < art["mortalityBaseline"]["analyticalLifeExpectancyYears"] < 76.0
  assert len(art["regionalBaselines"]) == 6
  assert art["sourceManifestSha256"] == hashlib.sha256(MANIFEST_PATH.read_bytes()).hexdigest()
  assert art["mortalitySourceSha256"] == hashlib.sha256(LIFE_TABLE_PATH.read_bytes()).hexdigest()

  committed = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
  assert committed == art
