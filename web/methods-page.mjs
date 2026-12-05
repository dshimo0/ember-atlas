export function scientificMethods(site,number) {
    return `<nav class="methods-nav" aria-label="Methods sections"><a href="#sources">Inputs</a><a href="#measurements">Measurements</a><a href="#calibration">Calibration</a><a href="#evaluation">Evaluation</a><a href="#limitations">Limits</a><a href="#exports">Reproduce</a></nav>
    <section id="sources" class="method-card"><h2>Sources and sampling unit</h2>
      <p>The monthly analysis uses ${site.files} regional Parquet files with ${number(site.rows)} grouped rows from the Portolan mirror of NASA FIRMS. A group is identified by study region, year and month, sensor, platform, day/night flag, product class and a half-hour local solar time bin.</p>
      <p>The coverage manifest lists the annual source revisions and output checksums for the added Africa and Americas study rectangles. It also records which invalid FRP readings were excluded from the sum while retaining their detections. Missing years remain unavailable in the calendar.</p>
      <p>The recovered extraction uses a strict WGS84 bounding-box filter, retains detection type zero or null, and applies no confidence threshold. SP and near-real-time (NRT) stay separate. The original monthly files lack day-level retrieval manifests. A missing group remains unavailable and a partial calendar month is excluded from model evaluation.</p>
      <p><a href="https://www.earthdata.nasa.gov/data/tools/firms">NASA FIRMS</a> · <a href="https://source.coop/portolan-mirrors/firms-catalog">Portolan mirror</a> · <a href="/data/monthly/regions.json">Study rectangles (WGS84)</a></p>
    </section>
    <section id="measurements" class="method-card"><h2>Three distinct measurements</h2>
      <dl class="measurement-list"><div><dt>Reported detections</dt><dd>Count of hotspot records inside the selected study area and time window. Several passes can report the same event.</dd></div>
      <div><dt>Summed reported FRP (MW)</dt><dd>Sum of the instantaneous fire radiative power values reported for detections in the window. Interpreting this sum as energy would require integration over time.</dd></div>
      <div><dt>Occupied cell-days</dt><dd>Count each occupied cell once per UTC day for the selected source. Individual point extracts use a 0.05° grid and support polygon clipping before gridding. Larger rectangles use 0.25° monthly grids derived from FIRMS coordinates. Those grids reconcile total detections and summed FRP by platform and product.</dd></div></dl>
    </section>
    <section id="calibration" class="method-card"><h2>Cross-sensor calibration</h2>
      <p>For each region, compare combined Terra + Aqua MODIS SP with Suomi-NPP VIIRS SP on months that contain all three platforms. Fit both metrics separately. Candidate models are identity, a through-origin least-squares scalar and a log–log regression on positive pairs. The scalar and log–log candidates are fit locally and pooled.</p>
      <p>Hold one calendar year out at a time across every region in the relevant acquisition cohort. Pooled fits keep the original delivery and the Africa and Americas expansion separate. Fit using the other years and score only the excluded months. Within each metric the selection rule favors the simplest candidate within 5% of the best MAE, provided the absolute signed peak bias is no worse than the local scalar baseline.</p>
      <p>A conversion may fill a missing MODIS month only within the evaluated domain. Where MODIS is present, the calendar retains the observation and identifies the active MODIS platforms.</p>
    </section>
    <section id="evaluation" class="method-card"><h2>Evaluation, uncertainty and anomalies</h2>
      <p>MAE is the mean absolute difference in the metric's units. WAPE is total absolute error divided by the summed MODIS reference. Signed peak bias uses the highest 10% of observed reference months. The validation file includes candidates that performed worse than the raw estimate, sample sizes and monthly residuals.</p>
      <p>The ${site.intervalPercent}% empirical range is formed from the 10th and 90th percentiles of the held-year log ratios of observed to estimated values. These factors multiply the converted estimate. The same residual sample describes range inclusion. No independent prospective coverage is implied.</p>
      <p>Monthly anomalies use earlier comparable same-month values and require at least ${site.minBaselineYears} prior years. The seasonal chart uses historical quantiles. Future forecasting is a separate check with a fixed SP platform and chronological evaluation. Display requires verified daily retrieval and improvement over the seasonal baseline.</p>
    </section>
    <section id="limitations" class="method-card"><h2>Interpretation limits</h2>
      <p>Cloud, swath, overpass times, footprint and detection sensitivity affect what each platform observes. Matching a Parquet to its spatial extract verifies the grouped records for that snapshot. It cannot verify usable observation opportunity or ground accuracy. The browser labels each extract’s provenance and keeps unavailable bins separate.</p>
      <p>Calibration results apply to the evaluated study rectangle, metric and product. Custom polygons use clipped raw detected points. The earlier observation workspace uses different study boundaries and its own evaluation.</p>
      <a href="/methods?detail=observations">Earlier observation methodology</a>
    </section>
    <section id="exports" class="method-card"><h2>Reproduce and download</h2>
      <p>Use the recorded Parquet snapshot, rebuild the monthly series, then extract a reconciled region-month for the map.</p>
      <pre><code>python scripts/build_monthly_backfill.py --as-of ${site.snapshotUtc}
python scripts/build_spatial_month.py pantanal ${site.guide.pantanal}
python scripts/build_forecasts.py</code></pre>
      <div class="actions"><a href="/data/monthly/coverage-manifest.json" download>Coverage and provenance</a><a href="/data/monthly/validation.json" download>Validation and diagnostics</a><a href="/data/spatial/index.json" download>Spatial inventory</a><a href="https://github.com/dshimo0/ember-atlas/blob/work/docs/selection_rule.md">Protocol and selection rule</a></div>
    </section>`;
}

