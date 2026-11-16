"""Extract one region-month from the FIRMS Portolan mirror and reconcile the backfill."""
import argparse
from collections import defaultdict
from datetime import date, datetime, timezone
import gzip
from hashlib import sha256
import json
import math
from pathlib import Path
import urllib.request

import duckdb
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "https://data.source.coop/portolan-mirrors/firms-catalog/detections/year={year}/detections.parquet"
OUTPUT = ROOT / "web/data/spatial"
MAX_ROWS = 500_000


def month_edges(month):
    start = date.fromisoformat(month + "-01")
    end = date(start.year + (start.month == 12), start.month % 12 + 1, 1)
    return start, end


def group(points):
    result = defaultdict(lambda: [0, 0.0])
    for _, _, _, sensor, satellite, product, daynight, solar, frp, _ in points:
        item = result[sensor, satellite, product, daynight, solar]
        item[0] += 1
        item[1] += frp if frp is not None else 0
    return result


def reconcile(points, path, month):
    if not path.exists():
        return {"status": "no-baseline"}
    rows = pq.ParquetFile(path).read().to_pylist()
    expected = {
        (r["sensor"], r["satellite"], r["quality"], r["daynight"], r["lst_bin"]): (r["n"], r["frp_sum"])
        for r in rows if r["mo"] == month
    }
    actual = group(points)
    missing, added = expected.keys() - actual.keys(), actual.keys() - expected.keys()
    shared = expected.keys() & actual.keys()
    mismatches = sum(
        expected[key][0] != actual[key][0] or not math.isclose(expected[key][1], actual[key][1], abs_tol=.05, rel_tol=1e-9)
        for key in shared
    )
    return {
        "status": "matched" if expected and not (missing or added or mismatches) else "separate-snapshot",
        "backfillSha256": sha256(path.read_bytes()).hexdigest(),
        "expectedGroups": len(expected), "actualGroups": len(actual),
        "missingGroups": len(missing), "newGroups": len(added), "changedGroups": mismatches,
        "expectedDetections": sum(r[0] for r in expected.values()),
        "actualDetections": len(points),
    }


def write_atomic(path, data):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_bytes(data)
    temporary.replace(path)


def main():
    areas = json.loads((ROOT / "regions.json").read_text(encoding="utf-8"))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("region", choices=[*areas, "all"])
    parser.add_argument("month", metavar="YYYY-MM")
    parser.add_argument("--output-directory", type=Path, default=OUTPUT, help="Separate output directory for an independent build.")
    parser.add_argument("--weekly", action="store_true", help="Split high-volume months into UTC weekly shards.")
    args = parser.parse_args()
    start, end = month_edges(args.month)
    output = args.output_directory
    output.mkdir(parents=True, exist_ok=True)
    index_file = output / "index.json"
    index = json.loads(index_file.read_text(encoding="utf-8")) if index_file.exists() else {}
    selected = [args.region] if args.region != "all" else [
        region for region in areas if f"{region}:{args.month}" not in index
    ]
    if not selected:
        return
    url = SOURCE.format(year=start.year)
    with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=15) as response:
        version = response.headers.get("x-amz-version-id") or response.headers.get("ETag")
        etag = response.headers.get("ETag")
    source_ref = url + "?versionId=" + version if version and version != etag else url
    bounds = [coordinate for region in selected for coordinate in [region, *areas[region]]]
    placeholders = ",".join("(?, ?, ?, ?, ?)" for _ in selected)
    bounding_filter = ' OR '.join('geometry && ST_MakeEnvelope(?, ?, ?, ?)' for _ in selected)
    envelope_arguments = [coordinate for region in selected for coordinate in areas[region]]
    point_budget = MAX_ROWS * 5 if args.weekly else MAX_ROWS
    print(f"Reading {args.month} for {len(selected)} study area(s) from revision {version}", flush=True)
    with duckdb.connect() as db:
        db.execute("LOAD httpfs; LOAD spatial; SET threads=4; SET memory_limit='1GB'; SET http_timeout=30; SET http_retries=2")
        sql = f"""
            WITH boxes(region,west,south,east,north) AS (VALUES {placeholders}),
            month_points AS (
                SELECT acq_datetime, sensor, satellite, quality, daynight, frp, "type", geometry
                FROM read_parquet(?)
                WHERE acq_date >= ? AND acq_date < ? AND ("type" = 0 OR "type" IS NULL)
                  AND ({bounding_filter})
            )
            SELECT region, CAST(acq_datetime AS VARCHAR), ST_X(geometry), ST_Y(geometry),
                 sensor, satellite, quality, daynight,
                 floor((((epoch(acq_datetime)/3600.0 + ST_X(geometry)/15.0 + 24) % 24))*2)/2,
                 frp, "type"
            FROM month_points JOIN boxes ON ST_Within(geometry, ST_MakeEnvelope(west,south,east,north))
            QUALIFY row_number() OVER (PARTITION BY region) <= ?
            ORDER BY ALL
        """
        grouped = defaultdict(list)
        cursor = db.execute(sql, [*bounds, source_ref, start, end, *envelope_arguments, point_budget + 1])
        while batch := cursor.fetchmany(40_000):
            for region, *point in batch:
                grouped[region].append(point)
    if source_ref == url:
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=15) as response:
            if not etag or response.headers.get("ETag") != etag:
                raise RuntimeError("Source revision could not be verified before and after acquisition.")
    for region in selected:
        points = grouped.pop(region, [])
        if len(points) > point_budget:
            print(region, args.month, "exceeds point budget; use a smaller temporal partition", flush=True)
            continue
        results = reconcile(points, ROOT / f"backfill/data/monthly/{region}_{start.year}.parquet", start.month)
        manifest = {
            "region": region, "month": args.month, "bounds": areas[region],
            "source": url, "sourceRevision": version, "acquiredUtc": datetime.now(timezone.utc).isoformat(),
            "fromUtc": start.isoformat(), "untilUtcExclusive": end.isoformat(),
            "filters": "Strict bbox; type = 0 OR type IS NULL; no confidence filter",
            "retrieval": "Query succeeded; observation opportunity and day-level zero remain unverified.",
            "products": sorted({f"{point[4]}:{point[5]}" for point in points}),
            "reconciliation": results,
            "columns": ["acquired_utc", "longitude", "latitude", "sensor", "satellite", "quality",
                        "daynight", "local_solar_bin", "frp_mw", "type"],
        }
        partitions = defaultdict(list)
        for point in points:
            week = (int(point[0][8:10]) - 1) // 7 + 1 if args.weekly else 0
            partitions[week].append(point)
        if not partitions:
            partitions[0] = []
        if any(len(rows) > MAX_ROWS for rows in partitions.values()):
            print(region, args.month, "a partition exceeds the point budget", flush=True)
            continue
        total_bytes, shards = 0, []
        for week, rows in sorted(partitions.items()):
            data = gzip.compress(json.dumps({"manifest": manifest, "points": rows}, separators=(",", ":"), allow_nan=False).encode(), mtime=0)
            suffix = f"-w{week:02d}" if week else ""
            filename = f"{region}-{args.month}{suffix}.json.gz"
            write_atomic(output / filename, data)
            shards.append({"file":filename,"sha256":sha256(data).hexdigest(),"count":len(rows)})
            total_bytes += len(data)
        if args.weekly:
            manifest["shards"] = shards
        else:
            manifest.update(shards[0])
        index[f"{region}:{args.month}"] = manifest
        write_atomic(index_file, (json.dumps(index, indent=2) + "\n").encode())
        print(region, args.month, json.dumps(results), total_bytes, "compressed bytes", flush=True)


if __name__ == "__main__":
    main()
