#!/usr/bin/env python
"""FIRMS area API -> agregados célula 0,05° x dia (Parquet) + manifest.csv.
HTTP 200 com 0 linhas = zero recuperado; falha = desconhecido (manifest.csv).
Guarda conf (l/n/h) e type como colunas: o filtro do backfill.py é aplicado depois.
pip install pandas pyarrow requests numpy shapely"""
import argparse, datetime as dt, io, json, os, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np, pandas as pd, requests

BASE = "https://firms.modaps.eosdis.nasa.gov/api"
KEY = os.environ.get("FIRMS_MAP_KEY")
STEP, CHUNK, RATE = 0.05, 5, 6.0   # grade (graus), dias por requisição (confirme), req/s
FAMILIES = {"MODIS": ("MODIS_SP", "MODIS_NRT"),
            "VIIRS_NOAA20": ("VIIRS_NOAA20_SP", "VIIRS_NOAA20_NRT"),
            "VIIRS_SNPP": ("VIIRS_SNPP_SP", "VIIRS_SNPP_NRT")}
COLS = ["acq_date", "daynight", "satellite", "type", "conf", "i", "j", "n", "frp_sum", "family", "product"]
_lock, _next = threading.Lock(), [0.0]

def throttle():
    with _lock:
        t = max(time.monotonic(), _next[0]); _next[0] = t + 1.0 / RATE
    time.sleep(max(0.0, t - time.monotonic()))

def availability():
    r = requests.get(f"{BASE}/data_availability/csv/{KEY}/ALL", timeout=60); r.raise_for_status()
    df = pd.read_csv(io.StringIO(r.text)); df.columns = [c.lower() for c in df.columns]
    return {x.data_id: (pd.Timestamp(x.min_date).date(), pd.Timestamp(x.max_date).date())
            for x in df.itertuples()}

def plan(fam, start, end, av):
    sp, nrt = FAMILIES[fam]; one = dt.timedelta(days=1); segs = []
    if sp in av:
        s, e = max(start, av[sp][0]), min(end, av[sp][1])
        if s <= e: segs.append((sp, s, e))
    if nrt in av:
        s0 = av[sp][1] + one if sp in av else av[nrt][0]
        s, e = max(start, s0, av[nrt][0]), min(end, av[nrt][1])
        if s <= e: segs.append((nrt, s, e))
    return segs

def fetch(product, bbox, d0, days):
    w, s, e, n = bbox
    url = f"{BASE}/area/csv/{KEY}/{product}/{w},{s},{e},{n}/{days}/{d0:%Y-%m-%d}"
    status = "?"
    for k in range(5):
        throttle()
        try:
            r = requests.get(url, timeout=120); lines = r.text.strip().splitlines()
            if r.status_code == 200 and lines and lines[0].startswith("latitude"):
                return pd.read_csv(io.StringIO(r.text)), "ok"
            status = f"http{r.status_code}:{r.text[:60]!r}"
        except requests.RequestException as ex:
            status = f"exc:{type(ex).__name__}"
        time.sleep(2 ** k)
    return None, status

def conf_class(df):
    # VIIRS: l/n/h. MODIS: 0-100 -> l (<30), n (30-79), h (>=80)
    if "confidence" not in df: return pd.Series("?", index=df.index)
    s = df["confidence"].astype(str).str.strip().str.lower()
    num = pd.to_numeric(s, errors="coerce")
    return pd.Series(np.where(num.isna(), s.str[:1], np.where(num < 30, "l", np.where(num < 80, "n", "h"))),
                     index=df.index)

def aggregate(df, fam, product):
    if df.empty: return pd.DataFrame(columns=COLS)
    df = df.assign(i=np.floor((df.longitude + 180) / STEP + 1e-9).astype("int32"),
                   j=np.floor((df.latitude + 90) / STEP + 1e-9).astype("int32"),
                   type=df["type"] if "type" in df else -1,
                   frp=pd.to_numeric(df["frp"], errors="coerce") if "frp" in df else np.nan,
                   conf=conf_class(df))
    g = (df.groupby(["acq_date", "daynight", "satellite", "type", "conf", "i", "j"], as_index=False, dropna=False)
           .agg(n=("frp", "size"), frp_sum=("frp", "sum")))
    g["family"], g["product"] = fam, product
    return g[COLS]

def log(path, row):
    with _lock:
        pd.DataFrame([row]).to_csv(path, mode="a", header=not path.exists(), index=False)

def job(name, bbox, fam, product, s, e, out):
    f = out / f"{name}_{fam}_{product}_{s.year}.parquet"
    if f.exists(): return f"skip {f.name}"
    d, parts, ok = s, [], True
    while d <= e:
        days = min(CHUNK, (e - d).days + 1)
        df, status = fetch(product, bbox, d, days)
        log(out / "manifest.csv", dict(region=name, family=fam, product=product, start=str(d),
                                       days=days, status=status, rows=0 if df is None else len(df)))
        if df is None: ok = False
        else: parts.append(aggregate(df, fam, product))
        d += dt.timedelta(days=days)
    if not ok: return f"FALHOU {f.name} (re-rode: retoma sozinho)"
    (pd.concat(parts, ignore_index=True) if parts else pd.DataFrame(columns=COLS)).to_parquet(f, index=False)
    return f"ok {f.name}"

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--regions", required=True)              # regions.json do backfill.py
    ap.add_argument("--only", default="")                    # ex.: pantanal,chilecito
    ap.add_argument("--start", default="2018-01-01"); ap.add_argument("--end", required=True)
    ap.add_argument("--families", default="MODIS,VIIRS_NOAA20")
    ap.add_argument("--workers", type=int, default=6); ap.add_argument("--out", default="data/cells")
    a = ap.parse_args()
    if not KEY: sys.exit("Defina FIRMS_MAP_KEY")
    regions = json.load(open(a.regions))
    if a.only: regions = {k: v for k, v in regions.items() if k in a.only.split(",")}
    start, end = dt.date.fromisoformat(a.start), dt.date.fromisoformat(a.end)
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True); av = availability(); jobs = []
    for name, bbox in regions.items():
        for fam in a.families.split(","):
            for product, s, e in plan(fam, start, end, av):
                for y in range(s.year, e.year + 1):
                    jobs.append((name, bbox, fam, product, max(s, dt.date(y, 1, 1)), min(e, dt.date(y, 12, 31)), out))
    print(len(jobs), "arquivos", flush=True)
    with ThreadPoolExecutor(a.workers) as ex:
        for fut in [ex.submit(job, *j) for j in jobs]: print(fut.result(), flush=True)

if __name__ == "__main__":
    main()