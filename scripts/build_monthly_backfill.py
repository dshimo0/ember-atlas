"""Build the exploratory monthly calendar from the delivered Parquet snapshot."""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timezone
from hashlib import sha256
import json
import math
from pathlib import Path
import subprocess

import numpy as np
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
INPUT = ROOT / "backfill/data/monthly"
EXPANSION = ROOT / "backfill/data/monthly-expansion"
EXPANSION_LABELS = json.loads((ROOT / "data/monthly-expansion-regions.json").read_text(encoding="utf-8"))
BASE_REGIONS = {
    "amazonia_s": ("Southern Amazon", -56.5, -9, "southern-amazon"),
    "california": ("California", -119.5, 37.25, "california"),
    "cerrado": ("Cerrado", -49.5, -14, "cerrado"),
    "chilecito": ("Chilecito", -67.5, -29.5, None),
    "gran_chaco": ("Gran Chaco", -58.5, -24.5, "gran-chaco"),
    "iberia": ("Iberian Peninsula", -5, 39.25, "iberian-peninsula"),
    "pantanal": ("Pantanal", -56.5, -19, "pantanal"),
    "se_australia": ("Southeastern Australia", 147, -36, "southeastern-australia"),
    "siberia": ("Siberia", 100, 61, "siberia"),
}
BOUNDS = json.loads((ROOT / "regions.json").read_text(encoding="utf-8"))
REGIONS = dict(BASE_REGIONS)
for region, label in EXPANSION_LABELS.items():
    west, south, east, north = BOUNDS[region]
    REGIONS[region] = (label, (west + east) / 2, (south + north) / 2, None)

PLATFORMS = {
    "Terra": "MODIS", "Aqua": "MODIS", "Suomi-NPP": "VIIRS_SNPP",
    "NOAA-20": "VIIRS_NOAA20", "NOAA-21": "VIIRS_NOAA21",
}
PAIRS = ("Terra", "Aqua", "Suomi-NPP")
METRICS = ("n", "frp_sum")
CANDIDATES = ("identity", "local-scalar", "pooled-scalar", "local-log-log", "pooled-log-log")
COLUMNS = ["region", "yr", "mo", "sensor", "satellite", "daynight", "quality", "lst_bin", *METRICS]


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def source_digest(path):
    """Hash canonical UTF-8 source text independently of checkout line endings."""
    return sha256(path.read_text(encoding="utf-8-sig").encode("utf-8")).hexdigest()


def read_inputs(paths):
    """Resolve missing combinations by absence, including in empty files."""
    bins = set()
    rows = defaultdict(lambda: [0, 0.0])
    files = []
    for path in paths:
        region, year = path.stem.rsplit("_", 1)
        source = pq.ParquetFile(path)
        if set(source.schema_arrow.names) != set(COLUMNS):
            raise ValueError(f"Unexpected schema in {path.name}")
        months = set()
        for row in source.read(columns=COLUMNS).to_pylist():
            month = row["mo"]
            date = f"{row['yr']:04d}-{month:02d}"
            satellite, product, daynight = (row[col] for col in ("satellite", "quality", "daynight"))
            values = row["n"], row["frp_sum"]
            key = region, date, satellite, product, daynight, row["lst_bin"]
            if (
                region not in REGIONS or row["region"] != region or row["yr"] != int(year)
                or not 1 <= month <= 12 or PLATFORMS.get(satellite) != row["sensor"]
                or product not in {"sp", "nrt"} or key in bins
                or any(value is None or not math.isfinite(value) or value < 0 for value in values)
            ):
                raise ValueError(f"Invalid or duplicate input row in {path.name}: {key}")
            bins.add(key)
            months.add(date)
            for day in (daynight, "all"):
                group = rows[region, date, satellite, product, day]
                group[0] += values[0]
                group[1] += values[1]
        files.append({
            "path": path.relative_to(ROOT).as_posix(), "region": region, "year": int(year),
            "rows": source.metadata.num_rows, "bytes": path.stat().st_size,
            "minMonth": min(months, default=None), "maxMonth": max(months, default=None),
            "sha256": digest(path),
        })
    return rows, files



def expansion_inputs(bounds, snapshot):
    paths, manifests = [], []
    areas = {region: bounds[region] for region in EXPANSION_LABELS}
    for ledger in sorted(EXPANSION.glob("*.json")):
        year = int(ledger.stem)
        data = json.loads(ledger.read_text(encoding="utf-8"))
        until = min(snapshot.date(), datetime(year, 12, 31).date()).isoformat()
        expected = {f"{region}_{year}.parquet" for region in areas}
        if (
            data["bounds"] != areas or data["throughUtc"] != until
            or not data["revision"].get("etag") or set(data["files"]) != expected
        ):
            raise ValueError(f"Unexpected expansion acquisition scope in {ledger}")
        for filename, checksum in data["files"].items():
            path = EXPANSION / filename
            if not path.is_file() or digest(path) != checksum:
                raise ValueError(f"Expansion acquisition checksum mismatch: {path}")
            paths.append(path)
        manifests.append({"year": year, **data})
    return paths, manifests


def paired_rows(rows, partial):
    dates = sorted({(region, date) for region, date, _, _, _ in rows})
    pairs = {metric: defaultdict(list) for metric in METRICS}
    for region, date in dates:
        keys = [(region, date, satellite, "sp", "all") for satellite in PAIRS]
        if date >= partial or not all(key in rows for key in keys):
            continue
        for index, metric in enumerate(METRICS):
            terra, aqua, viirs = (rows[key][index] for key in keys)
            pairs[metric][region].append((date, viirs, terra + aqua))
    return pairs


def fit(candidate, cohorts, region):
    if candidate == "identity":
        return (1.0, 1.0)
    pooled = candidate.startswith("pooled")
    if not cohorts.get(region):
        raise ValueError("no training pairs in held region")
    groups = cohorts if pooled else {region: cohorts[region]}
    x, y, weights = [], [], []
    scales = {}
    for name, records in groups.items():
        if not records:
            continue
        if candidate.endswith("log-log"):
            records = [record for record in records if min(record[1:]) > 0]
        if not records:
            continue
        scale = float(np.mean([record[2] for record in records])) if pooled else 1.0
        if scale <= 0:
            continue
        scales[name] = scale
        for _, predictor, reference in records:
            x.append(predictor / scale)
            y.append(reference / scale)
            weights.append(1 / len(records))
    if len(x) < 2 or region not in scales:
        raise ValueError("insufficient training support")
    x, y, weights = np.asarray(x), np.asarray(y), np.asarray(weights)
    if candidate.endswith("scalar"):
        denominator = np.sum(weights * x * x)
        if denominator <= 0:
            raise ValueError("zero predictor norm")
        coefficient, slope = np.sum(weights * x * y) / denominator, 1.0
    else:
        x, y = np.log(x), np.log(y)
        x_mean, y_mean = np.average(x, weights=weights), np.average(y, weights=weights)
        variance = np.sum(weights * (x - x_mean) ** 2)
        if variance <= 0:
            raise ValueError("zero log-predictor variance")
        slope = np.sum(weights * (x - x_mean) * (y - y_mean)) / variance
        coefficient = np.exp(y_mean - slope * x_mean) * scales[region] ** (1 - slope)
    if min(coefficient, slope) <= 0 or not np.isfinite([coefficient, slope]).all():
        raise ValueError("nonpositive or nonfinite coefficient or slope")
    return float(coefficient), float(slope)


def predict(parameters, value):
    coefficient, slope = parameters
    return coefficient * float(value) ** slope


def evaluate(candidate, regions, region):
    records = regions.get(region, [])
    years = sorted({date[:4] for date, _, _ in records})
    predictions = []
    failed = []
    for year in years:
        train = {
            name: [record for record in pairs if record[0][:4] != year]
            for name, pairs in regions.items()
        }
        try:
            parameters = fit(candidate, train, region)
            held = [(date, observed, predict(parameters, value)) for date, value, observed in records if date[:4] == year]
            if not all(math.isfinite(row[2]) for row in held):
                raise ValueError("nonfinite prediction")
            predictions.extend(held)
        except (ValueError, OverflowError) as error:
            failed.append({"year": year, "reason": str(error)})
    if len(years) < 3 or len(predictions) < 24 or failed:
        return {"status": "insufficient or failed", "n": len(predictions), "years": years, "failures": failed}
    reference = np.asarray([line[1] for line in predictions])
    estimated = np.asarray([line[2] for line in predictions])
    errors = estimated - reference
    positive = reference > 0
    total = reference.sum()
    if not any(positive):
        return {"status": "zero reference", "n": len(predictions), "years": years}
    threshold = float(np.median(reference[positive]))
    mape_rows = reference > threshold
    peaks = sorted(range(len(reference)), key=lambda i: (-reference[i], predictions[i][0]))[:math.ceil(len(reference) / 10)]
    peak_total = reference[peaks].sum()
    positive_ratios = positive & (estimated > 0)
    log_residuals = np.log(reference[positive_ratios] / estimated[positive_ratios])
    interval = None
    if len(log_residuals) >= 24:
        lo, hi = np.quantile(log_residuals, [.1, .9])
        interval = {
            "lo": float(np.exp(lo)), "hi": float(np.exp(hi)), "n": len(log_residuals),
            "inclusion": float(np.mean((log_residuals >= lo) & (log_residuals <= hi))),
        }
    return {
        "status": "ok", "n": len(predictions), "years": years,
        "mae": float(np.mean(np.abs(errors))), "wape": float(np.sum(np.abs(errors)) / total),
        "bias": float(errors.sum() / total),
        "mapeThreshold": threshold, "mapeN": int(sum(mape_rows)),
        "mape": float(np.mean(np.abs(errors[mape_rows]) / reference[mape_rows])) if any(mape_rows) else None,
        "peakMae": float(np.mean(np.abs(errors[peaks]))),
        "peakBias": float(errors[peaks].sum() / peak_total),
        "interval": interval,
        "residuals": [[date, actual, estimate, estimate - actual] for date, actual, estimate in predictions],
    }


def choose(results):
    winners = {}
    for metric, models in results.items():
        valid = [model for model in models.values() if model["status"] == "ok"]
        baseline = models["local-scalar"]
        if not valid or baseline["status"] != "ok":
            continue
        ceiling = min(model["mae"] for model in valid) * 1.05
        for name in CANDIDATES:
            model = models[name]
            if (
                model["status"] == "ok"
                and model["mae"] <= ceiling
                and abs(model["peakBias"]) <= abs(baseline["peakBias"])
            ):
                winners[metric] = name, model["wape"]
                break
    if not winners:
        return None
    if "n" in winners and winners["n"][1] <= min(row[1] for row in winners.values()) * 1.05:
        return "n", winners["n"][0]
    metric = min(winners, key=lambda name: winners[name][1])
    return metric, winners[metric][0]


def ratio(a, b):
    return a / b if b > 0 else None


def median(values):
    values = [value for value in values if value is not None]
    return [len(values), float(np.median(values)) if values else None]


def diagnostics(rows, region, dates, pairs):
    output = {"yearlyCountRatio": {}, "dayNight": {}, "nrtSp": {}, "satelliteRatios": {}, "firstRecords": {}}
    yearly = defaultdict(list)
    for date, viirs, modis in pairs:
        yearly[date[:4]].append(ratio(viirs, modis))
    output["yearlyCountRatio"] = {year: median(values) for year, values in sorted(yearly.items())}
    terra = {date: rows[region, date, "Terra", "sp", "all"][0]
             for date in dates if (region, date, "Terra", "sp", "all") in rows}
    for satellite in PLATFORMS:
        ratios = {"nrtSp": [], "satelliteRatios": [], "dayNight": []}
        first = next((date for date in dates if any((region, date, satellite, p, "all") in rows for p in ("sp", "nrt"))), None)
        for date in dates:
            sp, nrt = ((region, date, satellite, product, "all") for product in ("sp", "nrt"))
            day, night = ((region, date, satellite, "sp", period) for period in ("D", "N"))
            if sp in rows and nrt in rows:
                ratios["nrtSp"].append(ratio(rows[nrt][0], rows[sp][0]))
            if sp in rows and date in terra:
                ratios["satelliteRatios"].append(ratio(rows[sp][0], terra[date]))
            if day in rows and night in rows:
                ratios["dayNight"].append(ratio(rows[day][0], rows[night][0]))
        for label, values in ratios.items():
            output[label][satellite] = median(values)
        if first:
            first_year, first_month = map(int, first.split("-"))
            first_index = first_year * 12 + first_month
            before, after = [], []
            for date, count in terra.items():
                year, month = map(int, date.split("-"))
                previous = f"{year - 1:04d}-{month:02d}"
                offset = year * 12 + month - first_index
                if previous in terra and -12 <= offset < 12:
                    target = before if offset < 0 else after
                    target.append(ratio(count - terra[previous], terra[previous]))
            output["firstRecords"][satellite] = {"month": first, "before": median(before), "after": median(after)}
    return output


def monthly_series(rows, region, dates, cut, choice, model, domain):
    result = []
    prior = defaultdict(list)
    for date in dates:
        raw = {
            product: {satellite: rows[region, date, satellite, product, "all"] for satellite in PLATFORMS
                      if (region, date, satellite, product, "all") in rows}
            for product in ("sp", "nrt")
        }
        record = {"month": date, **raw}
        has_data = bool(raw["sp"] or raw["nrt"])
        record["coverage"] = "partial" if date >= cut else ("unverified" if has_data else "missing")
        ref = [name for name in PAIRS[:2] if name in raw["sp"]]
        record["modis"] = [sum(raw["sp"][name][i] for name in ref) for i in range(2)] if ref else None
        record["composition"] = "+".join(ref)
        if record["coverage"] == "unverified":
            metric_index = METRICS.index(choice["metric"]) if choice else 0
            if ref:
                record["harmonized"] = record["modis"][metric_index]
                record["basis"] = "observed MODIS SP"
            elif model and model["interval"] and "Suomi-NPP" in raw["sp"] and domain[0] <= date <= domain[1]:
                value = raw["sp"]["Suomi-NPP"][metric_index]
                if domain[2] <= value <= domain[3] and value > 0:
                    estimate = predict(choice["parameters"], value)
                    record["harmonized"] = estimate
                    record["basis"] = "converted Suomi-NPP SP"
                    record["band"] = [estimate * model["interval"][key] for key in ("lo", "hi")]
                    record["bandN"] = model["interval"]["n"]
                    record["composition"] = "Terra+Aqua"
            if "harmonized" in record:
                k = date[5:], record["composition"], record["basis"]
                baseline = prior[k]
                if len(baseline) >= 3:
                    typical = float(np.median(baseline))
                    if typical > 0:
                        record["anomaly"] = {"ratio": record["harmonized"] / typical, "n": len(baseline)}
                        if "band" in record:
                            record["anomaly"]["band"] = [limit / typical for limit in record["band"]]
                baseline.append(record["harmonized"])
        result.append(record)
    return result


def write_json(path, payload):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(payload, allow_nan=False, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    temp.replace(path)


def publish_preview(site, series):
    """Inline a small dataset-derived chart so first paint has usable evidence."""
    import re
    target = ROOT / "web/monthly.html"
    source = target.read_text(encoding="utf-8")
    maximum = max((item.get("harmonized", 0) for item in series), default=0)
    points = []
    for index, month in enumerate(series):
        if "harmonized" in month:
            x = 5 + index * 490 / max(1, len(series) - 1)
            y = 80 - month["harmonized"] * 73 / max(1, maximum)
            points.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="1.5"/>')
    count = "n/a" if site["defaultValue"] is None else f'{site["defaultValue"]:,.1f}'.removesuffix(".0")
    metric = {"n":"reported detections", "frp_sum":"summed reported FRP (MW)"}[site["defaultMetric"]]
    preview = (
        '<div id="preview" class="readout"><h2>Pantanal monthly record</h2>'
        f'<p>{site["defaultMonth"]} · <strong>{count}</strong> {metric}</p>'
        '<p>Source retrieval completeness remains unverified.</p>'
        '<svg class="chart" viewBox="0 0 500 88" role="img" aria-label="Preview of Pantanal monthly activity">'
        '<g class="observed">' + "".join(points) + '</g></svg></div>'
    )
    pattern = r"(?<=<!-- SNAPSHOT PREVIEW -->).*?(?=<!-- END SNAPSHOT PREVIEW -->)"
    updated, found = re.subn(pattern, lambda _: "\n" + preview + "\n", source, flags=re.S)
    if found != 1:
        raise ValueError("Expected a single preview region in monthly.html")
    target.write_text(updated, encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--as-of", required=True, help="UTC snapshot date (YYYY-MM-DD)")
    args = parser.parse_args()
    snapshot = datetime.strptime(args.as_of, "%Y-%m-%d")
    cutoff = snapshot.strftime("%Y-%m")
    paths = sorted(INPUT.glob("*.parquet"))
    if not paths:
        parser.error(f"No Parquets found in {INPUT}")
    source_paths, acquisitions = expansion_inputs(BOUNDS, snapshot)
    rows, files = read_inputs([*paths, *source_paths])
    pairs = paired_rows(rows, cutoff)
    cohorts = {is_original: {
        metric: {region: records for region, records in regions.items()
                 if (region in BASE_REGIONS) == is_original}
        for metric, regions in pairs.items()
    } for is_original in (True, False)}
    dates = [f"{year:04d}-{month:02d}" for year in range(min(file["year"] for file in files), snapshot.year + 1)
             for month in range(1, 13) if f"{year:04d}-{month:02d}" <= cutoff]
    output = ROOT / "web/data/monthly"
    output.mkdir(parents=True, exist_ok=True)
    stats = {}
    pitch = {}
    records = {}
    for region in REGIONS:
        regional_cohort = cohorts[region in BASE_REGIONS]
        metrics = {
            metric: {candidate: evaluate(candidate, regional_cohort[metric], region) for candidate in CANDIDATES}
            for metric in METRICS
        }
        selected = choose(metrics)
        chosen, model, domain = None, None, None
        if selected:
            metric, candidate = selected
            model = metrics[metric][candidate]
            chosen = {"metric": metric, "model": candidate, "parameters": fit(candidate, regional_cohort[metric], region)}
            domain_rows = pairs[metric][region]
            domain = domain_rows[0][0], domain_rows[-1][0], min(r[1] for r in domain_rows), max(r[1] for r in domain_rows)
            chosen["domain"] = domain
            raw = metrics[metric]["identity"]
            if raw["mae"] > 0:
                pitch[region] = {
                    "metric": metric, "model": candidate, "n": model["n"], "wape": model["wape"],
                    "peakBias": model["peakBias"], "improvement": 1 - model["mae"] / raw["mae"],
                }
        stats[region] = {
            "metrics": metrics, "selection": chosen,
            "diagnostics": diagnostics(rows, region, [date for date in dates if date < cutoff], pairs["n"].get(region, [])),
        }
        series = monthly_series(rows, region, dates, cutoff, chosen, model, domain)
        records[region] = series
        write_json(output / f"{region}.json", {"months": series, "selection": chosen})
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    manifest = {
        "kind": "inventory only; original retrieval completeness unverified",
        "snapshotUtc": args.as_of, "generatedUtc": datetime.now(timezone.utc).isoformat(),
        "baseCommit": revision, "generatorSha256": source_digest(Path(__file__)),
        "protocolSha256": source_digest(ROOT / "docs/selection_rule.md"), "files": files,
        "model": "monthly-backfill-v1", "selections": {key: item["selection"] for key, item in stats.items()},
        "filters": "Original delivered input processing unverified. Expansion filters are specified in each acquisition.",
        "expansionAcquisitions": acquisitions,
    }
    write_json(output / "coverage-manifest.json", manifest)
    write_json(output / "validation.json", stats)
    available = [month for month in records["pantanal"] if "harmonized" in month]
    default_month = next((month for month in available if month["month"] == "2024-09"),
                         available[-1] if available else {"month": cutoff})
    site_data = {
        "start": dates[0], "end": cutoff, "snapshotUtc": args.as_of, "files": len(files),
        "rows": sum(file["rows"] for file in files), "regions": REGIONS, "pitch": pitch,
        "expansionRegions": list(EXPANSION_LABELS),
        "expansionYears": [entry["year"] for entry in acquisitions],
        "regionsWithMonthlyData": sum(any(month["sp"] or month["nrt"] for month in series) for series in records.values()),
        "intervalPercent": 80, "minBaselineYears": 3,
        "defaultMonth": default_month["month"],
        "defaultValue": default_month.get("harmonized"),
        "defaultMetric": (stats["pantanal"]["selection"] or {"metric":"n"})["metric"],
        "guide": {
            "chilecito": "2026-07", "pantanal": "2024-09", "officialCaseVerified": False,
            "chilecitoNoaa20Count": rows.get(("chilecito", "2026-07", "NOAA-20", "nrt", "all"), [None])[0],
        },
    }
    if set(BOUNDS) != set(REGIONS):
        raise ValueError("The region registry does not match the monthly input regions")
    write_json(output / "regions.json", BOUNDS)
    write_json(output / "site_data.json", site_data)
    publish_preview(site_data, records["pantanal"])
    print(f"Built {len(records)} regions from {manifest['baseCommit'][:12]}; {len(pitch)} model selections")
    print(f"Observed months with supported conversions: {sum('band' in month for series in records.values() for month in series)}")


if __name__ == "__main__":
    main()
