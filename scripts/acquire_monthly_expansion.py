"""Acquire monthly totals for the additional Ember Atlas study rectangles."""

import argparse
from datetime import date, datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import time
from urllib.request import Request, urlopen

import duckdb

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / "backfill/data/monthly-expansion"
SOURCE = "https://data.source.coop/portolan-mirrors/firms-catalog/detections/year={year}/detections.parquet"
FILTERS = "Strict rectangle interior; type = 0 OR type IS NULL; no confidence threshold"
GENERATOR_SHA256 = sha256(Path(__file__).read_bytes()).hexdigest()


def source_revision(url):
    with urlopen(Request(url, method="HEAD"), timeout=30) as response:
        etag = response.headers.get("ETag")
        if not etag:
            raise RuntimeError(f"Source has no revision identifier: {url}")
        return {"etag": etag, "lastModified": response.headers.get("Last-Modified")}


def acquire(db, areas, year, snapshot):
    until = min(snapshot, date(year, 12, 31))
    ledger = DIRECTORY / f"{year}.json"
    if ledger.exists():
        known = json.loads(ledger.read_text(encoding="utf-8"))
        if known["bounds"] == areas and known["throughUtc"] == until.isoformat() and all(
            (DIRECTORY / filename).is_file()
            and sha256((DIRECTORY / filename).read_bytes()).hexdigest() == digest
            for filename, digest in known["files"].items()
        ):
            print(f"{year}: already acquired", flush=True)
            return
        raise RuntimeError(f"Existing acquisition ledger differs from the request: {ledger}")

    start = time.monotonic()
    url = SOURCE.format(year=year)
    revision = source_revision(url)
    print(f"{year}: reading {revision['etag']}", flush=True)
    boxes = ",".join("(?,?,?,?,?)" for _ in areas)
    values = [value for region, bounds in areas.items() for value in (region, *bounds)]
    envelopes = " OR ".join("geometry && ST_MakeEnvelope(?,?,?,?)" for _ in areas)
    envelope_bounds = [value for bounds in areas.values() for value in bounds]
    db.execute(f"""
        CREATE OR REPLACE TEMP TABLE totals AS
        WITH boxes(region,w,s,e,north) AS (VALUES {boxes}), points AS (
            SELECT acq_datetime, acq_date, geometry, sensor, satellite, daynight, quality, frp
            FROM read_parquet(?)
            WHERE acq_date <= ? AND ("type" = 0 OR "type" IS NULL) AND ({envelopes})
        )
        SELECT region, ?::INTEGER AS yr, month(acq_date) AS mo,
            sensor, satellite, daynight, quality,
            floor(((epoch(acq_datetime)/3600.0 + ST_X(geometry)/15.0 + 24) % 24)*2)/2 AS lst_bin,
            count(*) AS n, sum(frp) FILTER (WHERE isfinite(frp) AND frp >= 0) AS frp_sum,
            count(*) FILTER (WHERE frp IS NOT NULL AND (NOT isfinite(frp) OR frp < 0)) AS invalid_frp
        FROM points JOIN boxes ON ST_Within(geometry, ST_MakeEnvelope(w,s,e,north))
        GROUP BY ALL
    """, [*values, url, until, *envelope_bounds, year])
    if source_revision(url) != revision:
        raise RuntimeError(f"Source revision changed during acquisition of {year}")
    keys = ",".join("?" for _ in areas)
    invalid = db.execute(f"""
        SELECT region, mo, sensor, satellite, daynight, quality, lst_bin, n, frp_sum FROM totals
        WHERE region NOT IN ({keys}) OR mo NOT BETWEEN 1 AND 12
           OR sensor IS NULL OR satellite IS NULL OR daynight IS NULL OR quality IS NULL
           OR lst_bin IS NULL OR frp_sum IS NULL OR NOT isfinite(frp_sum) OR frp_sum < 0
        LIMIT 10
    """, list(areas)).fetchall()
    if invalid:
        raise RuntimeError(f"{year}: invalid groups in source result: {invalid}")

    files = {}
    for region in areas:
        target = DIRECTORY / f"{region}_{year}.parquet"
        temporary = target.with_suffix(".tmp")
        db.execute("COPY (SELECT * EXCLUDE (invalid_frp) FROM totals WHERE region=? ORDER BY ALL) TO ? (FORMAT PARQUET)", [region, str(temporary)])
        files[target.name] = sha256(temporary.read_bytes()).hexdigest()
        temporary.replace(target)
    excluded_frp = db.execute("""
        SELECT region, mo, satellite, quality, sum(invalid_frp)
        FROM totals WHERE invalid_frp > 0 GROUP BY ALL ORDER BY ALL
    """).fetchall()
    manifest = {
        "source": url, "revision": revision, "acquiredUtc": datetime.now(timezone.utc).isoformat(),
        "throughUtc": until.isoformat(), "bounds": areas, "filters": FILTERS,
        "generatorSha256": GENERATOR_SHA256, "files": files,
        "frpRule": "Sum only finite, nonnegative FRP; count all eligible detections.",
        "excludedFrpReadings": [
            {"region": region, "month": f"{year}-{month:02d}", "satellite": satellite,
             "product": product, "records": count}
            for region, month, satellite, product, count in excluded_frp
        ],
    }
    temporary_ledger = ledger.with_suffix(".tmp")
    temporary_ledger.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    temporary_ledger.replace(ledger)
    groups, count = db.execute("SELECT count(*),sum(n) FROM totals").fetchone()
    print(f"{year}: {groups} groups, {count or 0} detection records in {time.monotonic()-start:.1f}s", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("years", type=int, nargs="+")
    parser.add_argument("--as-of", type=date.fromisoformat, required=True)
    args = parser.parse_args()
    if any(not 2000 <= year <= args.as_of.year for year in args.years):
        parser.error("Years must be between 2000 and the UTC snapshot year.")
    labels = json.loads((ROOT / "data/monthly-expansion-regions.json").read_text(encoding="utf-8"))
    bounds = json.loads((ROOT / "regions.json").read_text(encoding="utf-8"))
    areas = {region: bounds[region] for region in labels}
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    failures = []
    with duckdb.connect() as db:
        db.execute("LOAD httpfs; LOAD spatial; SET threads=6; SET memory_limit='2GB'; SET TimeZone='UTC'; SET http_timeout=45; SET http_retries=2")
        for year in args.years:
            try:
                acquire(db, areas, year, args.as_of)
            except (OSError, RuntimeError, duckdb.Error) as error:
                failures.append(year)
                print(f"{year}: {error}", flush=True)
    if failures:
        raise SystemExit(f"Incomplete acquisition: {failures}")


if __name__ == "__main__":
    main()
