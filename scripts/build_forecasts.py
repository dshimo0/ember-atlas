"""Evaluate seasonal count forecasts with chronological calibration and testing."""
import argparse
from datetime import date,timedelta
from hashlib import sha256
import json
from math import ceil
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / "web/data/monthly"
MIN_YEARS = 5
MIN_SAMPLE = 24


def seasonal(values, target):
    same_month = [value for offset, value in values.items() if offset < target and offset % 12 == target % 12]
    return median(same_month) if len(same_month) >= MIN_YEARS else None


def predict(values, origin, target):
    history = {offset: value for offset, value in values.items() if offset <= origin}
    baseline = seasonal(history, target)
    ratios = []
    for month in range(origin - 11, origin + 1):
        previous = seasonal(history, month)
        if month not in history or previous is None or previous <= 0:
            return baseline, None
        ratios.append(history[month] / previous)
    return baseline, None if baseline is None else baseline * median(ratios)


def evaluate(values, horizon):
    pairs = []
    for target, observed in sorted(values.items()):
        if target - horizon not in values:
            continue
        baseline, prediction = predict(values, target - horizon, target)
        if baseline is not None and prediction is not None:
            pairs.append((observed, baseline, prediction))
    split = max(MIN_SAMPLE, len(pairs) // 2)
    calibration, test = pairs[:split], pairs[split:]
    result = {"calibrationN": len(calibration), "testN": len(test), "eligible": False}
    if len(calibration) < MIN_SAMPLE or len(test) < MIN_SAMPLE:
        return result
    denominator = sum(actual for actual, _, _ in test)
    if not denominator:
        return result
    errors = sorted(actual - prediction for actual, _, prediction in calibration)
    lo = errors[max(0, ceil(.1 * len(errors)) - 1)]
    hi = errors[ceil(.9 * len(errors)) - 1]
    baseline_error = sum(abs(actual - baseline) for actual, baseline, _ in test) / denominator
    model_error = sum(abs(actual - prediction) for actual, _, prediction in test) / denominator
    result.update({
        "baselineWape": baseline_error, "modelWape": model_error, "residualRange": [lo, hi],
        "testIntervalInclusion": sum(lo <= actual - prediction <= hi for actual, _, prediction in test) / len(test),
        "eligible": baseline_error > 0 and model_error <= .95 * baseline_error,
    })
    return result


def offset(date):
    year, month = map(int, date.split("-"))
    return year * 12 + month - 1


def month_label(value):
    return f"{value // 12:04d}-{value % 12 + 1:02d}"


def verified_months(ledger):
    """Accept only evidence tied to the delivered input and every day of the month."""
    certified = {}
    if not ledger:
        return certified
    for row in json.loads(ledger.read_text(encoding="utf-8")):
        region, month = row["region"], row["month"]
        if row["satellite"] != "Suomi-NPP" or row["product"] != "sp":
            continue
        original = ROOT / "backfill/data/monthly" / f"{region}_{month[:4]}.parquet"
        manifest = (ROOT / row["manifest"]).resolve()
        if not manifest.is_relative_to(ROOT / "data") or not original.resolve().is_relative_to(ROOT / "backfill/data/monthly"):
            raise ValueError("Coverage evidence must refer to an input and a local data manifest")
        if sha256(original.read_bytes()).hexdigest() != row["inputSha256"] or sha256(manifest.read_bytes()).hexdigest() != row["manifestSha256"]:
            raise ValueError("Coverage evidence hash mismatch")
        data = json.loads(manifest.read_text(encoding="utf-8"))
        if (data["region"],data["month"],data["satellite"],data["product"]) != (region,month,"Suomi-NPP","sp"):
            raise ValueError("Coverage evidence scope mismatch")
        first = date.fromisoformat(month+"-01")
        next_month = date(first.year + (first.month == 12),first.month % 12 + 1,1)
        required_days = {(first + timedelta(days=offset)).isoformat() for offset in range((next_month-first).days)}
        if {day["date"] for day in data["days"] if day["status"] == "retrieved"} != required_days:
            raise ValueError(f"Incomplete coverage evidence: {region} {month}")
        certified.setdefault(region,set()).add(month)
    return certified


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--coverage-ledger", type=Path)
    proof_ledger = verified_months(parser.parse_args().coverage_ledger)
    site = json.loads((DIRECTORY / "site_data.json").read_text(encoding="utf-8"))
    regions = {}
    for region in site["regions"]:
        data = json.loads((DIRECTORY / f"{region}.json").read_text(encoding="utf-8"))
        values = {
            offset(row["month"]): row["sp"]["Suomi-NPP"][0]
            for row in data["months"]
            if row["coverage"] != "partial" and "Suomi-NPP" in row["sp"]
        }
        # The monthly artifact records input presence, not complete retrieval.
        # An explicitly verified month must come from a source-linked coverage audit.
        verified = {offset(row["month"]): values[offset(row["month"])] for row in data["months"]
                    if row["month"] in proof_ledger.get(region, ()) and offset(row["month"]) in values}
        origin = max(verified, default=None)
        forecasts = []
        for horizon in (1, 2, 3):
            tests = evaluate(values, horizon)
            proof = evaluate(verified, horizon)
            row = {"horizon": horizon, "exploratory": tests, "verified": proof}
            if origin is not None:
                target = origin + horizon
                _, estimated = predict(verified, origin, target)
                if proof["eligible"] and estimated is not None and target > offset(site["end"]):
                    lower, upper = proof["residualRange"]
                    row["prediction"] = {"origin": month_label(origin), "month": month_label(target),
                                         "value": estimated, "lo": max(0, estimated + lower), "hi": max(0, estimated + upper)}
            forecasts.append(row)
        regions[region] = forecasts
    (DIRECTORY / "forecasts.json").write_text(json.dumps({
        "platform": "Suomi-NPP SP", "metric": "reported detections",
        "sourceSnapshot": site["snapshotUtc"], "regions": regions,
    }, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
