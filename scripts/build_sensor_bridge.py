"""Build the fixed-time SP sensor replay from delivered monthly aggregates."""

import hashlib
import json
import math
from pathlib import Path
from statistics import mean

ROOT = Path(__file__).resolve().parents[1]
MONTHLY = ROOT / "web" / "data" / "monthly"
PROTOCOL = ROOT / "docs" / "sensor_bridge_protocol.md"
WINDOWS = {"Suomi-NPP": ("2012-01", "2019-12"), "NOAA-20": ("2020-01", "2022-12")}
METRICS = {"n": 0, "frp_sum": 1}


def enough(rows):
    return len(rows) >= 24 and len({row["month"][:4] for row in rows}) >= 3


def paired(rows, platforms, first, last):
    return [
        row for row in rows
        if first <= row["month"] <= last and row["coverage"] != "partial"
        and all(platform in row["sp"] for platform in ("Terra", "Aqua", *platforms))
    ]


def totals(row, platform, metric):
    sp = row["sp"]
    return sp[platform][metric], sp["Terra"][metric] + sp["Aqua"][metric]


def errors(rows, column):
    error = lambda row: row[column] - row[1]
    denominator = sum(row[1] for row in rows)
    peaks = sorted(rows, key=lambda row: (-row[1], row[0]))[:math.ceil(len(rows) / 10)]
    peak_sum = sum(row[1] for row in peaks)
    absolute = sum(abs(error(row)) for row in rows)
    return {
        "mae": mean(abs(error(row)) for row in rows),
        "wape": absolute / denominator if denominator else None,
        "bias": sum(error(row) for row in rows) / denominator if denominator else None,
        "peakBias": sum(error(row) for row in peaks) / peak_sum if peak_sum else None,
    }


def evaluate(training, test, platform, metric):
    if not enough(training) or not enough(test):
        return {"status": "insufficient matches", "trainN": len(training), "testN": len(test)}
    pairs = [totals(row, platform, metric) for row in training]
    denominator = sum(raw * raw for raw, _ in pairs)
    factor = sum(raw * observed for raw, observed in pairs) / denominator if denominator else 0
    if not math.isfinite(factor) or factor <= 0:
        return {"status": "unusable fit", "trainN": len(training), "testN": len(test)}
    positive = [raw for raw, _ in pairs if raw > 0]
    low, high = min(positive), max(positive)
    rows = []
    for row in test:
        raw, observed = totals(row, platform, metric)
        rows.append([row["month"], observed, raw, raw * factor, low <= raw <= high])
    return {
        "status": "evaluated", "factor": factor, "trainN": len(training),
        "trainFirst": training[0]["month"], "trainLast": training[-1]["month"],
        "testN": len(rows), "predictorRange": [low, high],
        "withinRange": sum(row[4] for row in rows), "raw": errors(rows, 2),
        "converted": errors(rows, 3), "rows": rows,
    }


def coverage(rows):
    observed, converted, missing, recent = [], [], [], []
    for row in rows:
        date = row["month"]
        basis = row.get("basis")
        if basis == "observed MODIS SP":
            observed.append(date)
        elif basis == "converted Suomi-NPP SP":
            converted.append(date)
        else:
            missing.append(date)
        if row["nrt"]:
            recent.append(date)
    return {"observed": observed, "converted": converted, "missing": missing, "nrt": recent}


def load(source):
    content = source.read_bytes()
    return json.loads(content), hashlib.sha256(content).hexdigest()


def build():
    regions, site_hash = load(MONTHLY / "regions.json")
    output = {
        "protocolSha256": hashlib.sha256(PROTOCOL.read_bytes()).hexdigest(),
        "regionRegistrySha256": site_hash,
        "trainingWindows": WINDOWS, "testFrom": "2023-01", "regions": {},
    }
    for region in regions:
        data, source_hash = load(MONTHLY / f"{region}.json")
        months = data["months"]
        test = paired(months, WINDOWS, output["testFrom"], "9999-12")
        evaluation = {}
        for platform, (first, last) in WINDOWS.items():
            training = paired(months, [platform], first, last)
            evaluation[platform] = {
                metric: evaluate(training, test, platform, column)
                for metric, column in METRICS.items()
            }
        output["regions"][region] = {
            "sourceSha256": source_hash, "referenceMetric": (data["selection"] or {}).get("metric"),
            "coverage": coverage(months), "evaluation": evaluation,
        }
    path = MONTHLY / "sensor-bridge.json"
    path.write_text(json.dumps(output, separators=(",", ":"), allow_nan=False)+"\n", encoding="utf-8")
    for key, region in output["regions"].items():
        for sensor, metrics in region["evaluation"].items():
            for metric, result in metrics.items():
                summary = f"{result['testN']} held months"
                raw = result.get("raw", {}).get("wape")
                adjusted = result.get("converted", {}).get("wape")
                change = f"WAPE {raw:.1%} to {adjusted:.1%}" if raw is not None and adjusted is not None else result["status"]
                print(f"{key} | {sensor} | {metric} | {summary} | {change}")



if __name__ == "__main__":
    build()
