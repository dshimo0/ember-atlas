@'
"""
backfill.py - Ember Atlas ingestion pipeline.

Pulls NASA FIRMS active-fire detections (MODIS C6.1 + VIIRS 375 m C2) from the
Portolan cloud-native GeoParquet mirror and writes one monthly aggregate
Parquet per region per year under data/monthly/.

Design decisions (read before "fixing" any of these):

* NO confidence filter. MODIS publishes confidence as 0-100, VIIRS as l/n/h,
  with no official crosswalk. Any threshold would silently drop one instrument
  and bias the sensor ratio this project exists to estimate.
* type = 0 OR type IS NULL. type is NULL for every near-real-time row, so
  "type = 0" alone would delete the most recent months. The OR keeps recent
  data at the cost of including static heat sources (gas flares, volcanoes),
  which the app discloses in its limitations panel.
* lst_bin is a LINEAR 0.5 h bin of local solar time. Night detections straddle
  midnight, so the circular mean is computed later, in harmonize.py, from the
  per-bin counts. Never averaged linearly here.
* Resumable: an existing output file is skipped. To rebuild one region-year,
  delete its Parquet first.

Usage:
    python backfill.py              # download/aggregate missing region-years
    python backfill.py --manifest   # write data/monthly/MANIFEST.csv only
"""
import duckdb, os, time, sys

OUT = "data/monthly"; os.makedirs(OUT, exist_ok=True)
BASE = "https://data.source.coop/portolan-mirrors/firms-catalog/detections/year={y}/detections.parquet"

# ORDER = priority. If the run dies halfway, the two hero regions are done.
REGIONS = [
    ("pantanal",    (-58.5, -22.0, -55.0, -16.0)),
    ("chilecito",   (-68.2, -29.9, -66.7, -28.4)),
    ("amazonia_s",  (-64.0, -13.0, -50.0,  -6.0)),
    ("cerrado",     (-52.0, -16.0, -43.0,  -7.0)),
    ("gran_chaco",  (-64.0, -27.0, -57.0, -19.0)),
    ("california",  (-123.5, 37.5, -119.5, 41.5)),
    ("se_australia",(144.0, -38.5, 150.5, -33.0)),
    ("iberia",      (-9.5,  36.0,   3.3,  43.8)),
    ("siberia",     (90.0,  56.0, 108.0,  66.0)),
# AFRICA
    ("africa_w",   (-18.0,   4.0,  20.0,  18.0)),   # Sahel / Africa Ocidental
    ("africa_c",   (  8.0, -14.0,  32.0,   6.0)),   # bacia do Congo
    ("africa_e",   ( 32.0, -12.0,  52.0,  18.0)),   # Africa Oriental / Chifre
    ("africa_s",   ( 10.0, -35.0,  42.0,  -8.0)),   # Africa Austral
    ("madagascar", ( 43.0, -26.0,  51.0, -12.0)),
# AMERICAS
    ("amazon_n",   (-75.0, -10.0, -50.0,   5.0)),   # Amazonia norte
    ("cenamerica", (-105.0,  7.0, -77.0,  25.0)),   # Mexico + America Central
    ("andes_s",    (-75.0, -55.0, -63.0, -20.0)),   # Andes / Patagonia
    ("usa_conus",  (-125.0, 25.0, -66.0,  50.0)),   # EUA continental - GRANDE
    ("canada",     (-140.0, 49.0, -60.0,  70.0)),   # boreal - GRANDE
]
YEARS = list(range(2000, 2027))

con = duckdb.connect()
con.execute("INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial;")
con.execute("SET threads=4; SET memory_limit='4GB';")

if "--manifest" in sys.argv:
    rows = con.execute("""
        SELECT region, yr, count(*) AS groups, sum(n) AS detections,
               round(sum(frp_sum),1) AS frp_mw
        FROM read_parquet('data/monthly/*.parquet')
        GROUP BY region, yr ORDER BY region, yr
    """).df()
    rows.to_csv("data/monthly/MANIFEST.csv", index=False)
    print(rows.to_string(index=False))
    sys.exit(0)

# smoke test: fails in ~10 s if the endpoint or the duckdb build is wrong
print(con.execute(f"SELECT count(*) FROM (SELECT * FROM read_parquet('{BASE.format(y=2020)}') LIMIT 10)").fetchone())

SQL = """
COPY (
  SELECT '{reg}' AS region, {y} AS yr, month(acq_date) AS mo,
         sensor, satellite, daynight, quality,
         floor((((epoch(acq_datetime)/3600.0 + ST_X(geometry)/15.0 + 24) % 24))*2)/2 AS lst_bin,
         count(*) AS n, sum(frp) AS frp_sum
  FROM read_parquet('{url}')
  WHERE ST_Within(geometry, ST_MakeEnvelope({w},{s},{e},{n}))
    AND (type = 0 OR type IS NULL)
  GROUP BY ALL
) TO '{out}' (FORMAT PARQUET);
"""

for reg,(w,s,e,n) in REGIONS:
    for y in YEARS:
        out = f"{OUT}/{reg}_{y}.parquet"
        if os.path.exists(out): continue
        t = time.time()
        try:
            con.execute(SQL.format(reg=reg, y=y, url=BASE.format(y=y), w=w, s=s, e=e, n=n, out=out))
            print(f"OK {reg} {y} {time.time()-t:.1f}s", flush=True)
        except Exception as ex:
            print(f"FAIL {reg} {y} {repr(ex)[:160]}", flush=True)
'@ | Set-Content -Encoding UTF8 backfill.py
python backfill.py --manifest