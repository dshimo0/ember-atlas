"""Build compact, reconciled FIRMS hotspot grids for the large added rectangles."""

import argparse
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
import gzip
from hashlib import sha256
import json
import math

import duckdb
import pyarrow.parquet as pq

from build_spatial_month import OUTPUT, ROOT, month_edges, write_atomic
from acquire_monthly_expansion import DIRECTORY as MONTHLY, FILTERS, SOURCE, source_revision

CELLS_PER_DEGREE = 4


def build(month):
    start, end = month_edges(month)
    path = MONTHLY / f"{start.year}.json"
    ledger = json.loads(path.read_bytes())
    if end - timedelta(days=1) > date.fromisoformat(ledger["throughUtc"]):
        raise ValueError("This grid requires a full UTC month in the annual query.")
    areas = ledger["bounds"]
    registered = json.loads((ROOT / "regions.json").read_bytes())
    if any(bounds != registered[region] for region, bounds in areas.items()):
        raise ValueError("The annual query and registered rectangle bounds differ.")
    url = SOURCE.format(year=start.year)
    revision = source_revision(url)
    if revision != ledger["revision"]:
        raise ValueError("Current FIRMS revision differs from the monthly Parquets.")

    boxes = ",".join("(?,?,?,?,?)" for _ in areas)
    envelopes = " OR ".join("geometry && ST_MakeEnvelope(?,?,?,?)" for _ in areas)
    bounds = [coord for region, rectangle in areas.items() for coord in (region, *rectangle)]
    extents = [coord for rectangle in areas.values() for coord in rectangle]
    frp = "frp" if "frpRule" not in ledger else "CASE WHEN isfinite(frp) AND frp >= 0 THEN frp END"
    print(f"{month}: reading {len(areas)} regions, revision {revision['etag']}", flush=True)
    with duckdb.connect() as db:
        db.execute("LOAD httpfs; LOAD spatial; SET threads=8; SET memory_limit='3GB'; SET TimeZone='UTC'; SET http_timeout=45; SET http_retries=2")
        records = db.execute(f"""
            WITH boxes(region,w,s,e,north) AS (VALUES {boxes}),
            points AS (
                SELECT acq_date, geometry, satellite, quality, {frp} AS valid_frp
                FROM read_parquet(?)
                WHERE acq_date >= ? AND acq_date < ? AND ("type" = 0 OR "type" IS NULL)
                  AND ({envelopes})
            )
            SELECT region, satellite, quality,
                floor(ST_X(geometry) * {CELLS_PER_DEGREE})::INTEGER AS x,
                floor(ST_Y(geometry) * {CELLS_PER_DEGREE})::INTEGER AS y,
                count(*) AS n, sum(valid_frp) AS frp_sum,
                bit_or(1::BIGINT << (day(acq_date) - 1)) AS occupied_days
            FROM points JOIN boxes ON ST_Within(geometry, ST_MakeEnvelope(w,s,e,north))
            GROUP BY ALL ORDER BY ALL
        """, [*bounds, url, start, end, *extents]).fetchall()
    if source_revision(url) != revision:
        raise RuntimeError("Source revision changed during the query.")

    grouped = defaultdict(lambda: defaultdict(list))
    for region, satellite, quality, x, y, count, power, days in records:
        grouped[region][f"{satellite}:{quality}"].append([x, y, count, power, days])
    inventory_path = OUTPUT / "index.json"
    inventory = json.loads(inventory_path.read_bytes())
    additions = {}
    artifacts = {}
    for region, box in areas.items():
        filename = f"{region}_{start.year}.parquet"
        parquet = MONTHLY / filename
        digest = sha256(parquet.read_bytes()).hexdigest()
        if digest != ledger["files"][filename]:
            raise ValueError(f"Invalid checksum for {filename}")
        expected = defaultdict(lambda: [0, 0.0])
        for row in pq.ParquetFile(parquet).read().to_pylist():
            if row["mo"] == start.month:
                total = expected[f'{row["satellite"]}:{row["quality"]}']
                total[0] += row["n"]
                total[1] += row["frp_sum"]
        by_platform = grouped[region]
        actual = {
            key: (sum(row[2] for row in cells), math.fsum(row[3] for row in cells if row[3] is not None))
            for key, cells in by_platform.items()
        }
        if not expected or expected.keys() != actual.keys() or any(
            n != actual[key][0] or not math.isclose(frp, actual[key][1], rel_tol=1e-9, abs_tol=.05)
            for key, (n, frp) in expected.items()
        ):
            raise ValueError(f"Grid totals do not reconcile for {region} {month}")
        data = {"cells": by_platform}
        raw = gzip.compress(json.dumps(data, separators=(",", ":"), allow_nan=False).encode(), mtime=0)
        name = f"{region}-{month}-grid.json.gz"
        entry = {
            "kind": "grid", "cellDegrees": 1 / CELLS_PER_DEGREE, "region": region, "month": month,
            "bounds": box, "products": sorted(by_platform), "source": url, "sourceRevision": revision["etag"],
            "acquiredUtc": datetime.now(timezone.utc).isoformat(), "fromUtc": start.isoformat(),
            "untilUtcExclusive": end.isoformat(), "filters": FILTERS,
            "reconciliation": {
                "status": "matched", "scope": "platform and product totals (count and summed FRP)",
                "backfillSha256": digest,
                "expectedDetections": sum(value[0] for value in expected.values()),
                "actualDetections": sum(value[0] for value in actual.values()),
            },
            "columns": ["cell_x", "cell_y", "detections", "frp_mw", "occupied_utc_days_bitmask"],
            "file": name, "sha256": sha256(raw).hexdigest(),
        }
        key = f"{region}:{month}"
        if key in inventory and inventory[key].get("kind") != "grid":
            raise ValueError(f"A point extract already exists for {key}")
        additions[key] = entry
        artifacts[name] = raw
    for name, raw in artifacts.items():
        write_atomic(OUTPUT / name, raw)
    inventory.update(additions)
    write_atomic(inventory_path, (json.dumps(inventory, indent=2) + "\n").encode())
    for entry in additions.values():
        print(entry["region"], entry["reconciliation"]["actualDetections"], len(artifacts[entry["file"]]), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("month", metavar="YYYY-MM")
    build(parser.parse_args().month)

