from pathlib import Path
import sys

PIPELINE_DIR = Path(__file__).resolve().parents[1] / "pipelines"
sys.path.insert(0, str(PIPELINE_DIR))

from build_calibration import build_artifact, compute_hhs_fpg_2008_table  # noqa: E402


def test_fpg_2008_thresholds() -> None:
  df = compute_hhs_fpg_2008_table()
  row_3 = df.filter(df["familySize"] == 3).to_dicts()[0]
  assert row_3["fpgThresholdCents"] == 1760000


def test_build_artifact_invariants() -> None:
  art = build_artifact()
  assert art["validationTargets"]["maxIneligibleFamilyStarts"] == 0
  assert 60.0 < art["mortalityBaseline"]["analyticalLifeExpectancyYears"] < 90.0
  assert len(art["regionalBaselines"]) == 6
