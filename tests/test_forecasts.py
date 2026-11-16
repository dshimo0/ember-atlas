from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from build_forecasts import evaluate, predict
sys.path.pop(0)


class ForecastTests(unittest.TestCase):
    def test_future_values_cannot_change_prediction(self):
        prior = {month: 2 * (month % 12) + 10 for month in range(120)}
        first = predict(prior, 119, 120)
        self.assertEqual(first, (10, 10))
        self.assertEqual(first, predict(prior | {120: 120_000}, 119, 120))

    def test_insufficient_dates_and_no_gain_gate(self):
        self.assertFalse(evaluate({month: 1 for month in range(73)}, 1)["eligible"])
        repeat = evaluate({month: 1 for month in range(180)}, 1)
        self.assertFalse(repeat["eligible"])
        self.assertGreaterEqual(repeat["testN"], 24)
        self.assertEqual(repeat["baselineWape"], 0)
