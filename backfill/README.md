# Monthly backfill inputs and legacy research

The local input snapshot in `data/monthly` contains 243 Parquets for nine regions and 27 filename years. See [the audit](../AUDIT.md) for the schema, file inventory and source limitations. The delivered files are local inputs. Their inventory manifest records data hashes, observed months and row counts, while upstream retrieval manifests remain unavailable.

The monthly rows group satellite, day/night and solar time bin by year, month, region and processing class. The measures are detection count (`n`) and the sum of reported FRP (`frp_sum`). Daily dates, coordinates, cell IDs, confidence and detection-type fields are absent. A missing row or empty file establishes no zero. November 2026 is partial. Historical file presence does not establish full retrieval.

Run from the repository root with Python 3.12, NumPy and PyArrow.

```powershell
python scripts/build_monthly_backfill.py --as-of 2026-11-15
python scripts/serve.py --port 8000
```

The builder writes regional series, `site_data.json`, held-year `validation.json`, and the `coverage-manifest.json` under `web/data/monthly/`. See the [registered selection rule](../docs/selection_rule.md). The model and uncertainty are exploratory. The observation pipeline documents its own acquisition and calibration separately.

The older Poisson code in `harmonize.py` and `build_site.py` remains blocked. Files in local `out/` are earlier experimental outputs. Use the registered builder to compute the new results from the delivered inputs.
