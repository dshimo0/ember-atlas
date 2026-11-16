
import {drawAnalytics,forecastTable,summarizeYears} from './temporal-analysis.mjs';

const byId = id => document.getElementById(id);
const base = '/data/monthly/';
const platformNames = ['Terra', 'Aqua', 'Suomi-NPP', 'NOAA-20', 'NOAA-21'];
const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fmt = new Intl.NumberFormat('en', {maximumFractionDigits: 1});
const pct = new Intl.NumberFormat('en', {style: 'percent', maximumFractionDigits: 1});
const metricLabels = {n: 'reported detections', frp_sum: 'sum of reported FRP (MW)'};
const cache = new Map();
let site, detail, series, periods, geography, filters;
let overviewVersion = 0;
let spatial, regionBounds, panel = 'map', scoped = null, spatialDay = null;
let scopeVersion = 0, forecastVersion = 0;
const aoiResults = new Map();
const panels = ['map','calendar','trends'];

function json(path) {
    if (!cache.has(path)) cache.set(path, fetch(path).then(response => {
        if (!response.ok) throw new Error(`Data unavailable (HTTP ${response.status})`);
        return response.json();
    }).catch(error => {
        cache.delete(path);
        throw error;
    }));
    return cache.get(path);
}

function number(value) { return value == null ? 'n/a' : fmt.format(value); }
function percent(value) { return value == null ? 'n/a' : pct.format(value); }
function esc(value) {
    return String(value).replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[char]);
}
function table(headers, rows) {
    return `<table><thead><tr>${headers.map(h => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(value => `<td>${esc(value)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function getFilters() {
    const params = new URLSearchParams(location.search);
    const region = params.get('region');
    const date = params.get('month');
    return {
        region: Object.hasOwn(site.regions, region) ? region : 'pantanal',
        month: validMonth(date) ? date : site.defaultMonth,
        product: params.get('product') === 'nrt' ? 'nrt' : 'sp',
        metric: params.get('metric') === 'frp_sum' ? 'frp_sum' : 'n',
        series: platformNames.includes(params.get('series')) ? params.get('series') : 'reference',
        encoding: ['coverage','anomaly'].includes(params.get('encoding')) ? params.get('encoding') : 'activity',
    };
}

function validMonth(value) {
    return /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value) && value >= site.start && value <= site.end;
}
function readPeriods() {
    const params = new URLSearchParams(location.search);
    return Object.fromEntries(Object.entries({a0:'2020-09',a1:'2020-09',b0:'2024-09',b1:'2024-09'}).map(
        ([key, fallback]) => [key, validMonth(params.get(key)) ? params.get(key) : fallback]
    ));
}
function setAddress() {
    history.replaceState(null, '', `/?${new URLSearchParams({...filters, ...periods, panel, ...(spatialDay ? {day:spatialDay} : {})})}`);
}
function labelFor(regionDetail) {
    return filters.series === 'reference' ? metricLabels[regionDetail.selection?.metric ?? 'n'] : metricLabels[filters.metric];
}

function viewMonths(regionDetail, selection = filters) {
    const prior = Array.from({length: 12}, () => []);
    const index = selection.metric === 'frp_sum' ? 1 : 0;
    return regionDetail.months.map(item => {
        const raw = item[selection.product][selection.series]?.[index];
        const reference = selection.series === 'reference';
        const value = reference ? item.harmonized : raw;
        const source = reference ? item.basis : raw == null ? '' : `${selection.series} ${selection.product.toUpperCase()}`;
        const composition = reference ? item.composition : selection.series;
        const band = reference ? item.band : null;
        const product = reference ? 'sp' : selection.product;
        const baseline = prior[Number(item.month.slice(5)) - 1];
        let anomaly = reference ? item.anomaly?.ratio : null;
        let baselineN = reference ? item.anomaly?.n : null;
        if (!reference && value != null && item.coverage !== 'partial') {
            if (baseline.length >= site.minBaselineYears) {
                const ordered = [...baseline].sort((a,b) => a - b);
                const middle = Math.floor(ordered.length / 2);
                const median = ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
                if (median > 0) { anomaly = value / median; baselineN = ordered.length; }
            }
            baseline.push(value);
        }
        return {item, value, product, source, composition, band, anomaly, baselineN};
    });
}

function coverageLabel(row) {
    if (row.item.coverage === 'partial') return 'Partial calendar month';
    if (row.value == null) return 'n/a for selected series';
    return row.product === 'nrt' ? 'Preliminary · retrieval completeness unknown' : 'Rows supplied · retrieval completeness unknown';
}

function describe(row) {
    const anomaly = row.anomaly == null ? '' : `; ${percent(row.anomaly - 1)} vs earlier median`;
    const band = row.band ? `; ${site.intervalPercent}% empirical range ${row.band.map(number).join('–')}` : '';
    return `${row.item.month} · ${number(row.value)} · ${row.source || 'n/a'} · ${coverageLabel(row)}${band}${anomaly}`;
}

function heatColor(hue, saturation, lightness) {
    const l = lightness / 100, s = saturation / 100;
    const a = s * Math.min(l, 1 - l);
    const linear = offset => {
        const k = (offset + hue / 30) % 12;
        const component = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return component <= .04045 ? component / 12.92 : ((component + .055) / 1.055) ** 2.4;
    };
    const luminance = .2126 * linear(0) + .7152 * linear(8) + .0722 * linear(4);
    return {background: `hsl(${hue} ${saturation}% ${lightness}%)`, foreground: luminance > .179 ? '#000' : '#fff'};
}

function color(row, max) {
    if (row.value == null) return {background: 'var(--miss)', foreground: 'var(--text)'};
    if (filters.encoding === 'coverage') return {background: '#e9af70', foreground: '#21160e'};
    if (filters.encoding === 'anomaly') {
        if (row.anomaly == null) return {background: 'var(--miss)', foreground: 'var(--text)'};
        const weight = Math.min(1, Math.abs(Math.log2(Math.max(row.anomaly, .125))));
        const hue = row.anomaly < 1 ? 204 : 23;
        return heatColor(hue, 70, 94 - weight * 62);
    }
    const weight = max > 0 ? Math.sqrt(row.value / max) : 0;
    return heatColor(34 - weight * 22, 57, 93 - weight * 62);
}
function drawCalendar() {
    const max = Math.max(0, ...series.map(row => row.value ?? 0));
    const groups = Map.groupBy(series, row => row.item.month.slice(0,4));
    const scale = filters.encoding === 'coverage' ? 'Rows supplied' : filters.encoding === 'anomaly' ? 'Lower · same-month median · higher' : '0 to ' + number(max) + ' ' + labelFor(detail);
    byId('legend').innerHTML = `<span class="legend-ramp" data-encoding="${filters.encoding}" aria-hidden="true"></span><strong>${esc(scale)}</strong><span>Estimated values are dashed. Hatched = partial; gray = unavailable.</span>`;
    const years = [...groups].reverse();
    byId('calendar').innerHTML = '<thead><tr><th scope="col">Year</th>' + monthNames.map(month => `<th scope="col">${month}</th>`).join('') + '</tr></thead><tbody>' +
        years.map(([year, months]) => `<tr><th scope="row">${year}</th>${months.map(row => {
            const date = row.item.month;
            const selected = date === filters.month;
            const hint = esc(describe(row));
            const paint = color(row, max);
            const cls = row.item.coverage === 'partial' ? 'partial' : row.value == null ? 'missing' : row.band ? 'heat estimated-cell' : 'heat';
            return `<td><button type="button" class="${cls}" data-date="${date}" tabindex="${selected ? 0 : -1}" aria-pressed="${selected}" aria-label="${hint}" title="${hint}" style="--heat:${paint.background};--cell-text:${paint.foreground}">${row.value == null ? '—' : row.value === 0 ? '0' : row.band ? '≈' : filters.encoding === 'coverage' ? '•' : ''}</button></td>`;
        }).join('')}${'<td></td>'.repeat(12 - months.length)}</tr>`).join('') + '</tbody>';
}

function drawReadout(row) {
    const result = row.band ? `<p>${site.intervalPercent}% empirical range ${row.band.map(number).join('–')} · n=${row.item.bandN} held-year residuals</p>` :
        '<p>No conversion interval applies to this displayed value.</p>';
    const baselineBand = filters.series === 'reference' ? row.item.anomaly?.band : null;
    const bandText = baselineBand ? ` Empirical range ${baselineBand.map(value => percent(value - 1)).join(' to ')}.` : '';
    const anomaly = row.anomaly == null ? 'Same-month baseline unavailable.' :
        `${percent(row.anomaly - 1)} vs earlier same-month median · ${row.baselineN} baseline years.${bandText}`;
    const applicability = filters.series !== 'reference' ? 'Raw platform series' : detail.selection ?
        'Exploratory regional evaluation · ' + detail.selection.model : 'No supported conversion model';
    const scope = scoped ? '<p><strong>Custom polygon</strong> · totals use the retrieved extracts clipped to the drawn area.</p>' : '';
    byId('readout').innerHTML = `<h2>${esc(site.regions[filters.region][0])} · ${row.item.month}</h2><p><strong>${number(row.value)}</strong> ${esc(labelFor(detail))}</p><p>${esc(row.source || 'Selected series unavailable')} · ${esc(row.composition || 'n/a')} · ${coverageLabel(row)}</p><p>${applicability}</p>${scope}${result}<p>${anomaly}</p>`;
    const coverage = [];
    for (const platform of platformNames) {
        for (const product of ['sp', 'nrt']) {
            const pair = row.item[product][platform];
            coverage.push([platform, product.toUpperCase(), number(pair?.[0]), number(pair?.[1]), pair ? 'Present' : 'n/a']);
        }
    }
    byId('coverage').innerHTML = table(['Platform','Product','Detections','Summed FRP','Rows'], coverage);
}

function drawTrend() {
    const max = Math.max(1, ...series.map(row => row.band?.[1] ?? row.value ?? 0));
    const x = i => (64 + i * 815 / Math.max(1, series.length - 1)).toFixed(2);
    const y = value => (200 - value * 175 / max).toFixed(2);
    let path = '', previous = null;
    const dots = [];
    const selected = series.findIndex(row => row.item.month === filters.month);
    for (const [i, row] of series.entries()) {
        if (row.value == null) { previous = null; continue; }
        const current = x(i) + ' ' + y(row.value);
        const continuous = previous && previous.source === row.source && previous.composition === row.composition;
        path += (continuous ? 'L' : 'M') + current;
        previous = row.band ? null : row;
        if (row.band) dots.push(`<path class="estimated" d="M${x(i)} ${y(row.band[0])}V${y(row.band[1])}"/><rect class="estimated" x="${Number(x(i))-1.8}" y="${Number(y(row.value))-1.8}" width="3.6" height="3.6"><title>${esc(describe(row))}</title></rect>`);
        else dots.push(`<circle class="${selected === i ? 'selected-point' : 'observed'}" cx="${x(i)}" cy="${y(row.value)}" r="${selected === i ? 3.8 : 1.6}"><title>${esc(describe(row))}</title></circle>`);
    }
    const ticks = [0,.25,.5,.75,1].map(fraction => `<line class="baseline" x1="64" x2="879" y1="${y(max*fraction)}" y2="${y(max*fraction)}"/><text x="60" y="${Number(y(max*fraction))+4}" text-anchor="end">${number(max*fraction)}</text>`).join('');
    byId('trend').innerHTML = `<svg class="chart" viewBox="0 0 900 234" role="img" aria-label="Monthly trend of ${esc(labelFor(detail))}">${ticks}<path class="trend-line" d="${path}"/><line class="selected" x1="${x(selected)}" x2="${x(selected)}" y1="25" y2="200"/>${dots.join('')}<text x="64" y="223">${site.start}</text><text x="879" y="223" text-anchor="end">${site.end}</text></svg>`;
    if (byId('trend-table').parentElement.open) renderTrendTable();
}

function renderTrendTable() {
    byId('trend-table').innerHTML = table(['UTC month','Value','Empirical low','Empirical high','Source','Coverage'],
        [...series].reverse().map(row => [row.item.month, number(row.value), number(row.band?.[0]), number(row.band?.[1]), row.source || 'n/a', coverageLabel(row)]));
}

function compare() {
    function subset(start, end) { return series.filter(row => row.item.month >= start && row.item.month <= end); }
    const a = subset(periods.a0, periods.a1);
    const b = subset(periods.b0, periods.b1);
    const rows = [...a,...b];
    const sameRegime = new Set(rows.map(row => `${row.source}:${row.composition}`)).size === 1;
    const season = rows => rows.map(row => row.item.month.slice(5)).sort().join();
    const valid = a.length > 0 && b.length > 0 && rows.every(row => row.value != null && row.item.coverage !== 'partial') && sameRegime && season(a) === season(b);
    const output = byId('comparison');
    if (!valid) {
        output.textContent = 'Choose periods with the same calendar months and platform composition, with no missing or partial values. A mixed-series delta is withheld.';
        return;
    }
    const sum = rows => rows.reduce((total,row) => total + row.value, 0);
    const va = sum(a), vb = sum(b), delta = vb - va;
    output.textContent = `A ${number(va)} · B ${number(vb)} · Δ ${number(delta)} (${va === 0 ? 'percentage n/a' : percent(delta/va)}). ${labelFor(detail)}. Retrieval completeness unverified.`;
    if (rows.some(row => row.band)) output.textContent += ' No interval for the period delta was estimated.';
}

function urlFor(region) {
    return '/?' + new URLSearchParams({...filters,...periods,region,panel});
}
function ringPath(ring) {
    return ring.map(([lon,lat], i) => `${i ? 'L' : 'M'}${(lon + 180).toFixed(2)} ${(85 - lat).toFixed(2)}`).join('') + 'Z';
}
function renderMap() {
    const revision = ++overviewVersion;
    byId('region-list').innerHTML = Object.entries(site.regions).map(([id,[name]]) =>
        `<li><button data-region="${id}" aria-pressed="${filters.region === id}">${esc(name)}</button></li>`).join('');
    const selection = {...filters};
    geography ??= json('/assets/local-geography.json').then(data => data.countries.features.map(({geometry}) => {
        const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
        return polys.map(poly => poly.map(ringPath).join('')).join('');
    })).catch(() => { geography = null; return []; });
    geography.then(paths => {
        if (revision !== overviewVersion) return;
        const outlines = Object.keys(site.regions).map(id => {
            const [w,s,e,n] = regionBounds[id];
            const name = site.regions[id][0];
            const outline = `<rect x="${w+180}" y="${85-n}" width="${e-w}" height="${n-s}"/>`;
            return `<a href="${esc(urlFor(id))}" data-region="${id}" aria-label="${esc(name)}" ${id === selection.region ? 'aria-current="true"' : ''}>${outline}<title>${esc(name)}</title></a>`;
        }).join('');
        byId('overview').innerHTML = `<div class="map"><svg viewBox="0 0 360 170" aria-label="Map of study areas" role="group">${paths.map(path => `<path class="land" fill-rule="evenodd" d="${path}"/>`).join('')}${outlines}</svg><small>Natural Earth · Backfill study rectangles</small></div>`;
    }).catch(() => {
        if (revision === overviewVersion) byId('overview').textContent = 'Map unavailable. Use the region list.';
    });
}

function activePanel() {
    byId('encoding').closest('label').hidden = panel !== 'calendar';
    for (const node of document.querySelectorAll('[data-view]')) node.hidden = node.dataset.view !== panel;
    for (const node of document.querySelectorAll('[data-panel]')) node.setAttribute('aria-pressed', String(node.dataset.panel === panel));
}

function renderSpatialSelection() {
    if (panel !== 'map' || !detail) return;
    const scopeMonth = byId('spatial-layer').value === 'difference' ? periods.b1 : filters.month;
    const row = series.find(item => item.item.month === scopeMonth);
    const platforms = filters.series !== 'reference' ? [filters.series] :
        row?.band ? ['Suomi-NPP'] : row?.composition ? row.composition.split('+') : [];
    const [w,s,e,n] = regionBounds[filters.region];
    const custom = Boolean(spatial.geometryFor(filters.region));
    byId('map-note').textContent = site.regions[filters.region][0] + ' · ' + (custom ? 'user polygon within ' : '') +
        'backfill study bounds ('+[w,s,e,n].join(', ')+')';
    spatial.renderSpatial({
        region:filters.region,month:filters.month,bounds:regionBounds[filters.region],
        day:spatialDay,periods,platforms,product:filters.series === 'reference' ? 'sp' : filters.product,
        comparison:byId('spatial-viirs').value,partialMonth:site.end,
        metric:filters.series === 'reference' ? detail.selection?.metric ?? 'n' : filters.metric,
    }, updateScope);
}

async function renderRegComparison() {
    const target = byId('regional-comparison'), revision = ++forecastVersion;
    const selection = {...filters};
    const chosenMetric = filters.series === 'reference' ? detail.selection?.metric ?? 'n' : filters.metric;
    target.textContent = 'Loading study areas.';
    try {
        const result = await Promise.all(Object.keys(site.regions).map(async id => [id, await json(base+id+'.json')]));
        if (revision !== forecastVersion) return;
        const density = byId('regional-unit').value === 'density';
        const yearly = byId('regional-period').value === 'year';
        const selectedYear = selection.month.slice(0,4);
        const densityFmt = new Intl.NumberFormat('en',{maximumSignificantDigits:4});
        const rows = result.map(([id,data]) => {
            const comparable = selection.series !== 'reference' || (data.selection?.metric ?? 'n') === chosenMetric;
            const [w,s,e,n] = regionBounds[id], radians = Math.PI/180;
            const area = 6371**2*(e-w)*radians*(Math.sin(n*radians)-Math.sin(s*radians));
            const seriesByRegion = viewMonths(data,selection);
            const raw = seriesByRegion.find(item => item.item.month === selection.month);
            const year = yearly ? summarizeYears(seriesByRegion).find(item => item.year === selectedYear) : null;
            const value = yearly ? year?.total : raw?.value;
            const label = yearly ? (year?.present ?? 0)+' months supplied' : raw?.source || 'Unavailable';
            return {name:site.regions[id][0], value:comparable && value != null ? value/(density ? area : 1) : null,
                label:comparable ? label : 'Different evaluation metric'};
        }).sort((a,b) => (b.value ?? -1)-(a.value ?? -1));
        const max = Math.max(1e-9,...rows.map(row => row.value ?? 0));
        const units = metricLabels[chosenMetric] + (density ? ' per km² of study rectangle' : '');
        target.innerHTML = '<p>'+esc((yearly ? selectedYear : selection.month)+' · '+units)+'. Reference regions with different metrics are excluded.</p>'+
            table(['Region','Relative magnitude','Value','Coverage or source'], rows.map(row => [row.name,'', density && row.value != null ? densityFmt.format(row.value) : number(row.value),row.label]));
        target.querySelectorAll('tbody tr').forEach((node,i) => {
            const row = rows[i];
            if (row.value == null) return;
            const meter = document.createElement('meter');
            meter.min = 0; meter.max = max; meter.value = row.value;
            meter.setAttribute('aria-label',row.name+' '+number(row.value));
            node.cells[1].append(meter);
        });
    } catch (error) { if (revision === forecastVersion) target.textContent = error.message; }
}

function renderTemporal() {
    if (panel !== 'trends') return;
    const year = filters.month.slice(0,4), region = filters.region;
    byId('temporal-analysis').innerHTML = drawAnalytics(series,year,table);
    if (scoped) {
        byId('forecast-view').textContent = 'Forecast evaluation applies to full study regions only.';
        byId('regional-comparison').textContent = 'Clear the user polygon to compare entire study regions.';
        ++forecastVersion;
        return;
    }
    renderRegComparison();
    json(base+'forecasts.json').then(data => {
        if (region === filters.region && !scoped) byId('forecast-view').innerHTML = forecastTable(data.regions[region],table);
    }).catch(error => {if (region === filters.region) byId('forecast-view').textContent = error.message;});
}

async function updateScope() {
    const version = ++scopeVersion;
    const region = filters.region;
    const polygon = spatial.geometryFor(region);
    scoped = polygon ? {polygon, months:{}} : null;
    if (polygon) {
        byId('export').disabled = true;
        byId('export-month').disabled = true;
        if (filters.series === 'reference') filters.series = 'Terra';
        const key = JSON.stringify([region,polygon,filters.series,filters.product]);
        byId('load-status').textContent = 'Recomputing the series inside the user polygon.';
        if (!aoiResults.has(key)) {
            if (aoiResults.size >= 8) aoiResults.delete(aoiResults.keys().next().value);
            aoiResults.set(key,spatial.clippedMonths(region,polygon,filters.product,filters.series).catch(error => {
                aoiResults.delete(key);
                throw error;
            }));
        }
        try {
            const months = await aoiResults.get(key);
            if (version !== scopeVersion || region !== filters.region) return;
            scoped.months = months;
        } catch (error) {
            if (version !== scopeVersion) return;
            scoped.error = error.message;
        }
    }
    syncControls();
    setAddress();
    showRows();
    byId('export').disabled = Boolean(scoped?.error);
    byId('export-month').disabled = Boolean(scoped?.error);
    byId('load-status').textContent = scoped?.error ?? '';
}

function csvValue(value) { return '"' + String(value ?? '').replaceAll('"','""') + '"'; }
function exportCSV(selectedOnly = false) {
    const header = ['month_utc','region','selected_series','metric','value','lo80','hi80','source','modis_composition','coverage','baseline_ratio','baseline_n','sp_platform_counts_and_frp_sum','nrt_platform_counts_and_frp_sum','area_geojson','spatial_source_sha256'];
    const rows = series.filter(row => !selectedOnly || row.item.month === filters.month).map(row => [
        row.item.month, filters.region, filters.series, filters.series === 'reference' ? (detail.selection?.metric ?? 'n') : filters.metric,
        row.value,row.band?.[0],row.band?.[1],row.source,row.composition,coverageLabel(row),row.anomaly,row.baselineN,
        JSON.stringify(row.item.sp),JSON.stringify(row.item.nrt), scoped ? JSON.stringify(scoped.polygon) : null, row.item.spatialHash
    ]);
    const blob = new Blob([[header,...rows].map(line => line.map(csvValue).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = ['ember-atlas',filters.region,selectedOnly ? filters.month : 'monthly'].join('-') + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
}

async function validation() {
    const target = byId('validation');
    const region = filters.region;
    target.textContent = 'Loading validation.';
    try {
        const data = (await json(base + 'validation.json'))[region];
        if (filters.region !== region) return;
        const lines = [];
        for (const [metric, models] of Object.entries(data.metrics)) {
            for (const [name, model] of Object.entries(models)) {
                const chosen = data.selection?.metric === metric && data.selection?.model === name;
                lines.push([metric, name + (chosen ? ' · selected' : ''), model.status, model.n, number(model.mae),
                    percent(model.wape),percent(model.bias),percent(model.mape),number(model.peakMae),percent(model.peakBias),
                    model.interval ? `×${number(model.interval.lo)} to ×${number(model.interval.hi)} · n=${model.interval.n}` : 'n/a']);
            }
        }
        const diagnostics = [];
        for (const [kind, rows] of Object.entries(data.diagnostics)) {
            for (const [group, values] of Object.entries(rows)) {
                if (kind === 'firstRecords') diagnostics.push(['Platform onset', group + ' · ' + values.month, `before ${values.before[0]}; after ${values.after[0]}`, `${percent(values.before[1])} → ${percent(values.after[1])}`]);
                else diagnostics.push([kind, group, values[0], number(values[1])]);
            }
        }
        const selected = data.selection;
        let residuals = '';
        if (selected) {
            residuals = table(['Month','Reference','Estimate','Residual'], data.metrics[selected.metric][selected.model].residuals.map(
                ([date, a, b, c]) => [date,number(a),number(b),number(c)]));
        }
        target.innerHTML = `<p>Leave-one-year-out on paired Terra + Aqua and Suomi-NPP standard processing. Interval factors come from held-year residuals. MODIS is a reference of comparison. Peak bias is signed.</p><div class="scroll">${table(['Metric','Candidate','Status','n','MAE','WAPE','Bias','MAPE₊','Peak MAE','Peak bias','Empirical range'],lines)}</div><details><summary>Diagnostic ratios and platform onset checks</summary><p>Ratios use paired month labels. The paired labels do not establish day-matched coverage. Onsets compare median year-over-year Terra changes around the first recorded platform month.</p><div class="scroll">${table(['Diagnostic','Group','n','Median'],diagnostics)}</div></details><details><summary>Residuals for selected model</summary><div class="scroll">${residuals || 'n/a'}</div></details><p><a href="${base}validation.json" download>Download full validation JSON</a></p>`;
    } catch (error) {
        target.textContent = 'Unable to load validation. Close and reopen this section to retry.';
    }
}

function showRows(restoreFocus = false) {
    const displayedDetail = !scoped ? detail : {...detail,months:detail.months.map(item => {
        const extract = scoped.months[item.month];
        const product = filters.product;
        return {month:item.month,coverage:item.coverage,sp:{},nrt:{},spatialHash:extract?.sha256,
            [product]:extract?.count != null ? {[filters.series]:[extract.count,extract.frp]} : {}};
    })};
    series = viewMonths(displayedDetail);
    const row = series.find(record => record.item.month === filters.month);
    drawReadout(row);
    drawCalendar();
    drawTrend();
    compare();
    activePanel();
    if (panel === 'map') {renderMap(); renderSpatialSelection();}
    renderTemporal();
    const observation = site.regions[filters.region][3];
    const link = byId('observations');
    link.textContent = observation ? 'Legacy observations · different study boundary' : 'Legacy Pantanal observations · different region';
    link.href = '/explore?' + new URLSearchParams({region: observation || 'pantanal', ...(observation && filters.month >= '2020-01' && filters.month <= '2026-07' ? {month:filters.month} : {})});
    if (restoreFocus) byId('calendar').querySelector('[aria-pressed="true"]')?.focus();
}

function syncControls() {
    for (const [key,value] of Object.entries(filters)) byId(key).value = value;
    for (const [key,value] of Object.entries(periods)) byId('periods').elements.namedItem(key).value = value;
    byId('product').disabled = filters.series === 'reference';
    byId('metric').disabled = filters.series === 'reference';
    if (filters.series === 'reference') {
        byId('product').value = 'sp';
        byId('metric').value = detail.selection?.metric ?? 'n';
    }
}
let renderId = 0;
async function loadRegion() {
    const revision = ++renderId;
    ++scopeVersion;
    byId('load-status').textContent = 'Loading the regional calendar.';
    byId('retry').hidden = true;
    try {
        const data = await json(base + filters.region + '.json');
        if (revision !== renderId) return;
        detail = data;
        spatial.initializeArea(filters.region,regionBounds[filters.region]);
        byId('calendar-view').hidden = false; byId('preview').hidden = true;
        await updateScope();
        if (revision !== renderId) return;
        byId('load-status').textContent = '';
        if (byId('validation-toggle').open) validation();
        setAddress();
    } catch (error) {
        if (revision !== renderId) return;
        byId('calendar-view').hidden = true;
        byId('load-status').textContent = 'The regional calendar could not load. ' + error.message;
        byId('retry').hidden = false;
    }
}

function selectDate(date) {
    filters.month = date;
    spatialDay = null;
    syncControls();
    setAddress();
    showRows(true);
}

function bindCalendar() {
    byId('region').innerHTML = Object.entries(site.regions).map(([id,[name]]) => `<option value="${id}">${esc(name)}</option>`).join('');
    for (const name of ['month','periods']) {
        const inputs = name === 'month' ? [byId(name)] : byId(name).querySelectorAll('input');
        for (const input of inputs) { input.min = site.start; input.max = site.end; }
    }
    byId('filters').onsubmit = event => event.preventDefault();
    byId('filters').onchange = event => {
        const {name,value} = event.target;
        if (name === 'month' && !validMonth(value)) { event.target.value = filters.month; return; }
        filters[name] = value;
        if (name === 'region' || name === 'month') spatialDay = null;
        if (name === 'region') loadRegion();
        else updateScope();
    };
    byId('reset').onclick = () => {
        history.replaceState(null, '', '/');
        filters = getFilters();
        periods = readPeriods();
        panel = 'map';
        spatialDay = null;
        spatial.resetArea(filters.region);
        loadRegion();
    };
    const changeRegion = event => {
        const target = event.target.closest('[data-region]');
        if (!target || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        filters.region = target.dataset.region;
        spatialDay = null;
        loadRegion();
    };
    byId('region-list').onclick = changeRegion;
    byId('overview').onclick = changeRegion;
    byId('calendar').onclick = event => {
        const date = event.target.closest('[data-date]')?.dataset.date;
        if (date) selectDate(date);
    };
    byId('calendar').onkeydown = event => {
        if (!event.target.dataset.date) return;
        const offsets = {ArrowLeft:-1, ArrowRight:1, ArrowUp:12, ArrowDown:-12};
        if (!Object.hasOwn(offsets,event.key)) return;
        event.preventDefault();
        const index = series.findIndex(row => row.item.month === filters.month);
        const next = series[index + offsets[event.key]];
        if (next) selectDate(next.item.month);
    };
    byId('periods').onsubmit = event => event.preventDefault();
    byId('periods').onchange = event => {
        if (!validMonth(event.target.value)) { event.target.value = periods[event.target.name]; return; }
        periods[event.target.name] = event.target.value;
        setAddress();
        compare();
        renderSpatialSelection();
    };
    byId('validation-toggle').ontoggle = () => { if (byId('validation-toggle').open) validation(); };
    byId('trend-table').parentElement.ontoggle = () => {
        if (byId('trend-table').parentElement.open) renderTrendTable();
    };
    byId('export').onclick = () => exportCSV();
    byId('export-month').onclick = () => exportCSV(true);
    byId('regional-unit').onchange = renderRegComparison;
    byId('regional-period').onchange = renderRegComparison;
    for (const button of document.querySelectorAll('[data-panel]')) button.onclick = () => {
        panel = button.dataset.panel;
        setAddress();
        showRows();
    };
    spatial.bindSpatial(renderSpatialSelection, entry => {
        filters.region = entry.region;
        filters.month = entry.month;
        spatialDay = null;
        const source = entry.region === 'chilecito' && entry.products.includes('NOAA-20:nrt') ? 'NOAA-20:nrt' :
            entry.products.find(product => product === 'Terra:sp') ?? entry.products[0];
        if (source) [filters.series,filters.product] = source.split(':');
        loadRegion();
    }, date => {
        spatialDay = date;
        if (date) filters.month = date.slice(0,7);
        syncControls();
        setAddress();
        showRows();
    });
}

function pageHeading(title, description) {
    document.title = 'Ember Atlas · ' + title;
    document.querySelector('h1').textContent = title;
    document.querySelector('.lead').textContent = description;
    document.querySelector('meta[property="og:title"]').content = document.title;
    document.querySelector('meta[name="description"]').content = description;
}
function calendarLink(params) { return '/?' + esc(new URLSearchParams(params)); }

function renderEditorial(page) {
    const label = {pitch:'The Ember Atlas pitch', demo:'Guided case', methods:'Monthly methods'}[page];
    const target = byId('editorial');
    target.hidden = false;
    if (page === 'pitch') {
        pageHeading(label, 'Follow the hotspot archive across the transition from MODIS to VIIRS.');
        const rows = Object.entries(site.pitch).map(([id,result]) => [
            site.regions[id][0], metricLabels[result.metric], result.model, result.n,
            percent(result.wape),percent(result.improvement),percent(result.peakBias)
        ]);
        target.innerHTML = `<section class="editorial-callout"><h2>One calendar, with the source visible</h2>
            <p>Explore ${site.regions ? Object.keys(site.regions).length : ''} study regions. The delivered input spans ${site.start} to ${site.end}; coverage varies.</p>
            <p>Choose a region and month to inspect the satellite mix, coverage and raw values.</p><a href="${calendarLink({region:'pantanal',month:site.guide.pantanal})}">Open the Pantanal calendar</a></section>
            <section class="results"><h2>What held-year validation found</h2>
            <p>WAPE is absolute error divided by the summed MODIS reference. Positive MAE reduction means the model improved on unadjusted VIIRS.</p>
            <div class="scroll">${table(['Region','Metric','Conversion','Paired months','WAPE','MAE reduction','Peak bias'], rows)}</div>
            <p>Convert only within the evaluated platform and product domain. The ${site.intervalPercent}% empirical range describes held-year residuals.</p>
            <details id="pitch-chart"><summary>View Pantanal held-year estimates and empirical ranges</summary><div id="pitch-plot"></div></details></section>
            <section><h2>What comes next</h2><p>Acquire linked retrieval manifests and verify observation opportunity. Expand the observation-derived grid where coordinates and daily records exist.</p>
            <p>MODIS serves as a comparison reference. Summed FRP and detection counts cannot establish burned area. This is not an operational warning system.</p>
            <p class="actions"><a href="/methods">Methods and evidence</a><a href="/pitch?slide=1">Observation-level presentation</a></p></section>`;
        byId('pitch-chart').ontoggle = () => { if (byId('pitch-chart').open) renderPitchChart(); };
    } else if (page === 'demo') {
        pageHeading(label, 'Start with preliminary Chilecito records, then examine the Pantanal overlap and sensor transition.');
        target.innerHTML = `<ol class="editorial-steps">
            <li><strong>Chilecito · ${site.guide.chilecito}</strong><br><a href="${calendarLink({region:'chilecito',month:site.guide.chilecito,series:'NOAA-20',product:'nrt'})}">Open preliminary NRT records</a><p><strong>${number(site.guide.chilecitoNoaa20Count)}</strong> reported NOAA-20 detections in the supplied NRT records. Coverage is unverified.</p><p>The challenge video attribution remains unverified.</p></li>
            <li><strong>Pantanal · A month of high activity</strong><br><a href="${calendarLink({region:'pantanal',month:site.guide.pantanal})}">Inspect the calendar and platform coverage</a> · <a href="/explore?region=pantanal&amp;month=2024-09">Open occupied cell-days and the observation map</a></li>
            <li><strong>Follow the transition</strong><br><a href="/demo?region=pantanal&amp;view=replay&amp;benchmark=1&amp;month=2024-09">Compare observed MODIS with the existing observation replay</a></li>
            </ol>`;
    } else {
        pageHeading(label, 'Explore the inputs, validation scope, and downloadable evidence of the monthly calendar.');
        target.innerHTML = `<nav aria-label="Methods sections"><a href="#sources">Sources</a><a href="#calibration">Calibration</a><a href="#limitations">Limits</a><a href="#exports">Downloads</a></nav>
            <section id="sources"><h2>Sources and coverage</h2><p>${site.files} delivered Parquets contain ${number(site.rows)} grouped region-month rows. Columns distinguish platform, processing class, day/night and local solar time bin. The supplied snapshot does not identify upstream confidence thresholds, static-source filters, month-boundary timezone or complete retrieval windows.</p><p>Presence means an aggregate was supplied. Missing records remain n/a. SP and NRT remain separate. A partial calendar month is excluded from calibration.</p></section>
            <section id="calibration"><h2>Calibration and uncertainty</h2><p>The leave-one-year-out comparison evaluates counts and summed FRP separately, with Terra + Aqua SP as reference and Suomi-NPP SP as predictor. Every held year is removed across regions. Identity, local and pooled scalar, and local and pooled log-log models are compared.</p><p>The empirical ${site.intervalPercent}% range uses quantiles of the positive matched held-year log ratios. The nominal range is conditional on the evaluated domain. The build reports the sample size and residual-range inclusion. Earlier same-month anomalies require ${site.minBaselineYears} baseline years with matching source composition.</p></section>
            <section id="limitations"><h2>Limits</h2><p>Cloud and swath affect usable observation opportunity. The Parquets cannot resolve point locations or daily occupancy. In the separate observation workspace, the grid measures occupied cell-days from the source observations. FRP in this calendar is a sum of reported instantaneous power values, not integrated energy.</p><p>Future validation needs source-linked retrieval records, matched products, and independent evidence. No causal change is attributed to platform onset.</p><a href="/methods?detail=observations">Observation methodology and data</a></section>
            <section id="exports"><h2>Download data</h2><p>The CSV supplies each UTC month, selected source and metric, optional conversion limits and baseline ratio, with platform counts and FRP grouped by processing class. Blank numerics represent unavailable values.</p><p class="actions"><a href="${base}coverage-manifest.json" download>Coverage and provenance</a><a href="${base}validation.json" download>Full validation and diagnostics</a><a href="/">Choose a region and download CSV</a></p></section>`;
    }
}

async function renderPitchChart() {
    const target = byId('pitch-plot');
    if (target.dataset.ready) return;
    target.textContent = 'Loading held-year predictions.';
    try {
        const {selection,metrics} = (await json(base + 'validation.json')).pantanal;
        const data = selection && metrics[selection.metric][selection.model];
        if (!data?.interval) { target.textContent = 'The empirical range is unavailable.'; return; }
        const {lo,hi} = data.interval;
        const rows = data.residuals;
        const max = Math.max(...rows.map(([,observed,predicted]) => Math.max(observed,predicted * hi)));
        const x = i => 16 + i * 868 / (rows.length - 1);
        const y = value => 195 - value * 180 / max;
        const bands = rows.map(([, ,predicted],i) => `<path class="estimated" opacity=".6" d="M${x(i)} ${y(predicted*lo)}V${y(predicted*hi)}"/>`);
        const values = rows.map(([date,observed],i) => `<circle class="observed" cx="${x(i)}" cy="${y(observed)}" r="2"><title>${esc(date)} · ${number(observed)}</title></circle>`);
        target.innerHTML = `<p>Dots show the MODIS reference. Vertical bars show the empirical range around each held-year VIIRS estimate. The same residuals define these ranges.</p><svg class="chart" viewBox="0 0 900 225" role="img" aria-label="Pantanal held-year reference and prediction ranges">${bands.join('')}${values.join('')}<text x="12" y="217">${esc(rows[0][0])}</text><text x="888" y="217" text-anchor="end">${esc(rows.at(-1)[0][0])}</text></svg><details><summary>View as table</summary><div class="scroll">${table(['Month','MODIS reference','VIIRS estimate','Empirical low','Empirical high'],rows.map(([date,observed,predicted]) => [date,number(observed),number(predicted),number(predicted*lo),number(predicted*hi)]))}</div></details>`;
        target.dataset.ready = 'true';
    } catch (error) {
        target.textContent = 'Unable to load the predictions. Close and reopen this section to retry.';
    }
}

async function start() {
    byId('retry').hidden = true;
    for (const link of document.querySelectorAll('.mast nav a')) {
        if (link.pathname === location.pathname) link.setAttribute('aria-current','page');
    }
    try {
        site = await json(base + 'site_data.json');
        const route = location.pathname.replace(/\/+$/, '');
        const page = {'/pitch':'pitch','/demo':'demo','/methods':'methods'}[route];
        if (page) { byId('preview').hidden = true; renderEditorial(page); return; }
        [regionBounds,spatial] = await Promise.all([json(base+'regions.json'),import('./spatial-explorer.mjs')]);
        const chosen = new URLSearchParams(location.search).get('panel');
        panel = panels.includes(chosen) ? chosen : 'map';
        filters = getFilters();
        const day = new URLSearchParams(location.search).get('day');
        if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day.startsWith(filters.month)) spatialDay = day;
        periods = readPeriods();
        bindCalendar();
        byId('retry').onclick = loadRegion;
        await loadRegion();
    } catch (error) {
        byId('load-status').textContent = 'The monthly data could not load. ' + error.message;
        byId('retry').onclick = start;
        byId('retry').hidden = false;
    }
}

start();
