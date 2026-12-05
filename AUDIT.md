# Ember Atlas data audit

## Monthly backfill

Inspection on 2026-11-15 read all 243 Parquets in `backfill/data/monthly` successfully. The files total 1,238,978 bytes and contain 63,479 rows. They are local inputs outside the tracked checkout. Each of nine region IDs has a file for each year from 2000 through 2026.

| Region ID | Earliest month with rows | Latest month with rows |
| --- | --- | --- |
| amazonia_s | 2000-11 | 2026-11 |
| california | 2000-11 | 2026-11 |
| cerrado | 2000-11 | 2026-11 |
| chilecito | 2001-07 | 2026-11 |
| gran_chaco | 2000-11 | 2026-11 |
| iberia | 2000-11 | 2026-11 |
| pantanal | 2000-11 | 2026-11 |
| se_australia | 2000-11 | 2026-11 |
| siberia | 2001-04 | 2026-11 |

The earliest Chilecito row is from 2001-07 in the Terra series. The monthly labels are used as UTC calendar labels for display. The Parquets cannot independently verify month-boundary timezone or the UTC window of each contributing row. The two empty files are `chilecito_2000.parquet` and `siberia_2000.parquet`. No line has `n=0`. November 2026 is in progress at the snapshot date. For past months, the month label establishes a calendar position only. Completeness of the underlying retrieval remains unknown.

All files share this Arrow schema.

| Columns | Types | Meaning |
| --- | --- | --- |
| region, sensor, satellite, daynight, quality | string | Region, sensor family/product label, platform, day/night group and processing class |
| yr, mo | int32, int64 | Year and month as supplied |
| lst_bin | double | Local solar time bin as labeled by the legacy code |
| n | int64 | Detection count in the group |
| frp_sum | double | Sum of reported fire radiative power values in the group; not an energy total |

`sensor` contains MODIS, VIIRS_SNPP, VIIRS_NOAA20 and VIIRS_NOAA21. Platforms are Terra, Aqua, Suomi-NPP, NOAA-20 and NOAA-21. `quality` is `sp` or `nrt`, a processing class. NOAA-21 has NRT rows only. Confidence, detection type, source version, UTC date, coordinates, cell IDs, and records of successful zero-detection retrievals are absent. Day/night is available as an existing grouping. Upstream confidence, static-source, day/night selection and FRP missing-value rules are unverified. No extra filtering is justified by these inputs. No custom file metadata or source retrieval manifest was found for the Parquet snapshot. Region labels alone do not establish matching boundaries between these files and the published source archives.

The legacy scripts in `backfill` exit immediately. Their retained research code drops nonpositive counts and can pool processing classes. Their existing local outputs have not been reproduced and cannot establish coverage or accuracy. An inventory manifest hashes the delivered files and records row/month support. It cannot prove completeness of the underlying retrieval. A missing region/platform/product/month combination stays unavailable.

## Africa and Americas expansion

Ten requested WGS84 rectangles have been enrolled using the exact bounds in `regions.json`. They were present in the acquisition source but absent from the initial nine-region inventory. The expansion produced 270 Parquets with 85,856 grouped rows. Each rectangle has rows in 313 UTC months from 2000-11 to 2026-11, with November 2026 partial. The expansion keeps the Portolan object ETag, acquisition UTC timestamp, query date cutoff, filter, bounds and output SHA-256 for each retrieved year. Some rectangles overlap, so totals by region cannot be added to estimate a unique count. Availability is computed from those ledger-backed Parquets. This establishes acquisition of posted hotspot records within the specified rectangles and year. Satellite observation opportunity and day-level zeros remain unknown. The initial 2026 extraction was withheld after identifying nonphysical negative FRP in the July NOAA-21 NRT groups for the Congo Basin and Southern Africa. The revised extraction retains the eligible detection counts and excludes invalid FRP readings from the sum. The acquisition ledger reports the excluded records and the aggregation rule.

## Observation-level release

The existing observation workspace loads versioned `web/data/dashboard.json`, `regions.json`, `replay-evaluation.json` and per-region summaries, cell tables and observation shards. It uses the separately acquired MODIS and NOAA-20 products on a common 0.05° UTC grid. The archived source files and their own manifest are under `data/source-archives`. On disk there are 161 compressed archives totaling 550,382,510 bytes. The published registry covers Pantanal plus seven other regions, with paired SP coverage from January 2020 through July 2026 and separate NRT snapshots. Archive properties apply to that pipeline only. The acquisition plan for the local Chilecito pilot explicitly withholds publication approval. The July plan lists SP products, while the monthly backfill's July 2026 rows are NRT. These are distinct inputs.

## Capability matrix

| Resource | Support | Scope |
| --- | --- | --- |
| Monthly counts and summed FRP, coverage grid, calendar, trends and exports | Yes | 19 Parquet regions, processing classes separate, missing combinations are n/a |
| Monthly anomalies and period comparison | Yes | Matched metric, platform composition and processing class; minimum baseline support; provisional where source completeness is unknown |
| Experimental conversion, held-year validation and empirical residual interval | Yes | Paired monthly observations within fixed platform/product cohorts; transfer beyond those cohorts requires evidence |
| Satellite and day/night comparisons | Yes | Available grouped rows; observation opportunity unknown |
| NRT/SP ratio | Yes, where paired | A month with both product labels does not demonstrate coextensive retrieval. Without matched pairs, withhold the estimate |
| Complete retrieval or confirmed zero inferred from no row | No | Requires input-linked retrieval manifests |
| Independent active-event counts, burned area, or causal orbital-loss estimates | No | Requires additional independent evidence |
| Daily map, arbitrary box, occupied cell-days and sensor overlap | Requires raw observations | Existing observation workspace and separately scoped archive. Cannot be derived from the Parquets |
| Operational alerting or sensor-independent accuracy | No | No operational validation or ground truth |

The official [NASA Space Apps challenge](https://www.spaceappschallenge.org/2026/challenges/modis-and-viirs-hot-spots/) supplies the harmonized-calendar objective. The [briefing video](https://www.youtube.com/watch?v=tEPHsiZtuvk) could not be retrieved for audiovisual verification. Chilecito in July 2026 remains a project-selected case. The NASA [FIRMS processing notes](https://forum.earthdata.nasa.gov/viewtopic.php?sid=f9029bc5fc633930f543d7af2b3765b6&t=5134) explain differences between rapid and standard products.

## Acquisition source recovered

The supplied backfill source describes the Portolan FIRMS annual GeoParquet mirror. Its nine study rectangles differ from the separately published observation regions. The source applies strict bounding-box containment, retains thermal type zero and null, uses no confidence threshold, and groups the acquisition date by month. Recovering the script establishes the intended extraction. The file alone does not prove which object versions supplied each local monthly file. The spatial inventory therefore reports result-level reconciliation and hashes for every newer extract.
