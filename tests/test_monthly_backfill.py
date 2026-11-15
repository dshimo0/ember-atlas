import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
BACKFILL_AVAILABLE = all(importlib.util.find_spec(name) for name in ("numpy", "pyarrow"))


@unittest.skipUnless(BACKFILL_AVAILABLE, "install backfill/requirements.txt to run monthly pipeline tests")
class MonthlyBackfillTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(SCRIPTS))
        import build_monthly_backfill
        cls.backfill = build_monthly_backfill
        sys.path.remove(str(SCRIPTS))

    def test_pairing_preserves_a_recorded_zero_and_excludes_missing_nrt_and_partial(self):
        b = self.backfill
        rows = {
            ("pantanal", "2020-01", "Terra", "sp", "all"): [0, 0],
            ("pantanal", "2020-01", "Aqua", "sp", "all"): [3, 7],
            ("pantanal", "2020-01", "Suomi-NPP", "sp", "all"): [10, 14],
            ("pantanal", "2020-02", "Terra", "nrt", "all"): [12, 5],
        }
        self.assertEqual(b.paired_rows(rows, "2020-02")["n"]["pantanal"], [("2020-01", 10, 3)])
        self.assertEqual(b.paired_rows(rows, "2020-01")["n"].get("pantanal"), None)
        series = b.monthly_series(rows, "pantanal", ["2020-01", "2020-02", "2020-03"], "2020-03", None, None, None)
        self.assertEqual(series[0]["sp"]["Terra"], [0, 0])
        self.assertEqual(series[0]["harmonized"], 3)
        self.assertNotIn("harmonized", series[1])
        self.assertEqual(series[1]["sp"], {})
        self.assertEqual(series[1]["nrt"]["Terra"], [12, 5])
        self.assertEqual(series[2]["coverage"], "partial")

    def test_global_year_exclusion_and_empirical_interval(self):
        b = self.backfill
        dates = [(f"{year}-{month:02d}", month, month * 2) for year in (2020, 2021, 2022) for month in range(1, 13)]
        cohorts = {"pantanal": dates, "chilecito": dates}
        with patch.object(b, "fit", wraps=b.fit) as fit:
            result = b.evaluate("pooled-scalar", cohorts, "pantanal")
        self.assertAlmostEqual(result["mae"], 0)
        self.assertEqual(result["n"], 36)
        self.assertAlmostEqual(result["interval"]["lo"], 1)
        for held_year, call in zip((2020, 2021, 2022), fit.call_args_list):
            for train in call.args[1].values():
                self.assertEqual(len(train), 24)
                self.assertTrue(all(date[:4] != str(held_year) for date, _, _ in train))

    def test_log_log_positive_slope_converts_and_preserves_zero(self):
        b = self.backfill
        pairs = {"pantanal": [("2020-01", 1, 3), ("2021-01", 2, 12), ("2022-01", 4, 48)]}
        fitted = b.fit("local-log-log", pairs, "pantanal")
        self.assertAlmostEqual(b.predict(fitted, 3), 27)
        self.assertEqual(b.predict(fitted, 0), 0)
