# Calendar-first continuity release

## Acceptance contract

| ID | Requirement | Evidence / gate |
| --- | --- | --- |
| C1 | Explore and demo place selected month/takeaway, then calendar, then map/comparison | Browser DOM order; desktop/mobile screenshots |
| C2 | Activity and prior-median difference are separate colour modes | Shareable `encoding=anomaly`; earlier complete same-month years, n >= 3; unsupported/zero-median percentages explicitly unavailable |
| C3 | Reference/replay values retain existing units and source lineage | Frozen scientific artifacts unchanged; matching exports |
| C4 | Chart/source table uses progressive disclosure | Keyboard-operated details; chart selection keeps existing state |
| C5 | Missing, partial and retrieved zero stay distinct | Existing data tests plus calendar state assertions |
| C6 | Preserve all eight presets, routes, map attribution/fallback and EN/PT themes | Existing public workflow suite |
| C7 | Backfill remains isolated until reproducible | Fail-closed generators; no experimental data in public assets |
| C8 | Inventory source availability separately | Owner-provided CSV retained verbatim; no implied retrieval or usable coverage |

Anomaly colour in a raw multi-sensor cell is the mean of supported per-sensor percentage differences, only when every displayed sensor has support. The underlying values remain cell-days, not an anomaly total. Blue is below, brown above; neutral is equal or unsupported, with distinct tooltip explanation. Same-month seasonal scaling preserves relative differences for adjusted-only values. Replay uses the existing earlier replay baseline. NRT has no historical anomaly.

## Backfill research gates

Require original Parquet inputs, exact bounds, source URLs/snapshot identity, retrieval time, checksums, quality rules and observation opportunity limitations. Zero requires positive retrieval evidence; absence remains missing. Fit all preprocessing on training only. Keep SP and NRT separate. No uncertainty band without a justified, evaluated construction. No causal orbital-loss claim from detection-time regressions alone. Compare new candidates against scalar and frozen seasonal baselines under a new preregistered temporal evaluation; the old holdout cannot select a replacement.

The current uploaded availability table lists product ranges, not region-level retrieval. Published registry coverage remains authoritative. The owner-supplied emblem is approved as a project identity reference; adding it is deferred until an original file is accessible. It is not a scientific map or an official NASA endorsement.

## Monthly Parquet addendum acceptance

- Inventory the delivered files and verify each input checksum. Missing series months stay n/a. A row with a recorded zero remains zero.
- Monthly analysis uses the nine-region Parquet snapshot. Calendar and CSV distinguish platform composition, product, partial calendar months and unknown retrieval completeness. NRT is not joined into the SP reference series.
- Score both metrics and all registered held-year candidates. Report each region's outcomes and release a residual interval only for a supported conversion. The Parquet-backed series is exploratory until source retrieval provenance is recovered.
- Observation-level maps use the separate release. For a retrieved sensor pair, show both, MODIS-only and VIIRS-only cell counts and export the classification with UTC and provenance.
- Direct visits to /, /demo, /pitch and /methods load the monthly calendar, guided cases, evaluation summary and monthly methods respectively. Observation-level deep links remain available.

## Integrated geographic explorer

- Exact backfill rectangles come from the recorded source configuration. Legacy observation study bounds stay individually identifiable.
- Region selectors and the world map list group the study rectangles by continent. Large rectangles may use reconciled 0.25° monthly hotspot grids. Color, export and world overview derive from the recorded coordinates. Polygon clipping and daily counts require point extracts.
- The ten Africa and Americas expansion rectangles use the supplied bounds verbatim. The region selector, world map, monthly charts and exports use the same IDs. Show missing years as unavailable. Each new annual input must match a recorded source revision and file checksums before publication. Monthly counts and summed FRP do not establish spatial coverage.
- Explore keeps region, month, product, platform and active view in one URL. A user polygon is held in the session and exported as local GeoJSON.
- Spatial exports carry source revision and hash. The new extracts use the backfill bounds and strict boundary rule. Publish reconciliation results before using map points as evidence for the monthly snapshot. A separate snapshot can be explored with its own provenance and must not silently replace the Parquet totals.
- Seasonal bands are descriptive same-month quantiles of comparable earlier years. Forecast candidates use a fixed SP platform, chronological training, separate calibration and test windows, and only publish when source completeness and the error gate both pass.
