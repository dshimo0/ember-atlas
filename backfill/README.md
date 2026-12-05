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

## Africa and Americas expansion

The ten additional rectangles are registered in the root `regions.json`. Reproduce annual aggregates with `python scripts/acquire_monthly_expansion.py --as-of 2026-11-15 2000 2024`. Pass any desired available years explicitly. The expansion acquired 270 Parquets and 27 annual ledgers for the 2000–2026 partitions. The acquisition writes regional Parquets and a per-year source ledger under `data/monthly-expansion` relative to this README. The monthly builder includes only ledger-backed files with matching bounds and SHA-256 values. Missing years stay unavailable. Check the published coverage manifest for the exact downloaded years. The original nine-region delivery remains a separate validation cohort.

## Spatial and temporal explorer

The canonical study rectangles are in the root `regions.json`, extracted from the supplied acquisition source. The separate observation workbench retains its own extents. From the repository root:

    python scripts/build_spatial_month.py pantanal 2024-09
    python scripts/build_spatial_month.py chilecito 2026-07
    python scripts/build_spatial_month.py all 2024-09 --weekly
    python scripts/build_spatial_grid.py 2024-09
    python scripts/build_world_overview.py
    python scripts/build_forecasts.py

Spatial extraction requires DuckDB with its matching httpfs and spatial extensions already available. The script reads a selected month from the Portolan annual object, reconciles counts and summed FRP against the Parquet groups, and writes SHA-256-addressed spatial artifacts with a coverage inventory. The all-region mode skips cases already indexed. Use weekly shards for large region-months. Partitions above the shard budget require a shorter extraction window.

The large rectangles use compact 0.25° monthly grids derived from real coordinates, with separate platform/product values and occupied UTC days. The grid builder verifies the annual source revision against the ledger and reconciles counts and summed FRP against the monthly Parquets. Download the grid CSV for cell boundaries, resolution and source evidence. Custom polygon clipping and daily counts require point files.

For future forecast publication, pass `--coverage-ledger` with JSON entries containing region, month, satellite, product, inputSha256, manifest and manifestSha256. Each source manifest is a project data file containing matching scope fields and days with date and status. Every UTC calendar day must have a retrieved record for the verified SP platform. A successful annual object query or presence of records alone does not establish that coverage.
