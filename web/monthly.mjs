import {mountSensorBridge} from './sensor-bridge.mjs';
import {scientificMethods} from './methods-page.mjs';

import {drawAnalytics,forecastTable,summarizeYears} from './temporal-analysis.mjs';

const byId = id => document.getElementById(id);
const base = '/data/monthly/';
const platformNames = ['Terra', 'Aqua', 'Suomi-NPP', 'NOAA-20', 'NOAA-21'];
const continents = {
    Africa: ['africa_w','africa_c','africa_e','africa_s','madagascar'],
    Asia: ['siberia'],
    Europe: ['iberia'],
    'North America': ['canada','usa_conus','california','cenamerica'],
    Oceania: ['se_australia'],
    'South America': ['amazon_n','amazonia_s','cerrado','pantanal','gran_chaco','chilecito','andes_s'],
};
const overviewOffsets = {amazonia_s:[-7,-6],cerrado:[9,-4],pantanal:[-10,2],gran_chaco:[10,6],chilecito:[-9,11],amazon_n:[-8,-4]};
const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fmt = new Intl.NumberFormat('en', {maximumFractionDigits: 1});
const pct = new Intl.NumberFormat('en', {style: 'percent', maximumFractionDigits: 1});
const metricLabels = {n: 'reported detections', frp_sum: 'sum of reported FRP (MW)'};
const cache = new Map();
let site, detail, series, periods, geography, filters;
let overviewVersion = 0;
let calendarPeriod, basemap = 'local';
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
function displayPreferences() {
    const search = new URLSearchParams(location.search);
    return Object.fromEntries(['lang','theme'].filter(key => search.has(key)).map(key => [key,search.get(key)]));
}
function setAddress() {
    history.replaceState(null, '', `/?${new URLSearchParams({...displayPreferences(), ...filters, ...periods, ...calendarPeriod, panel, basemap, ...(spatialDay ? {day:spatialDay} : {})})}`);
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
function readCalendarPeriod(params) {
    const start = params.get('c0'), end = params.get('c1');
    return validMonth(start) && validMonth(end) && start <= end ? {c0:start,c1:end} : {c0:site.start,c1:site.end};
}

function calendarRows() {
    return series.filter(row => row.item.month >= calendarPeriod.c0 && row.item.month <= calendarPeriod.c1);
}

function syncCalendarPeriod() {
    const {c0,c1} = calendarPeriod, year = c0.slice(0,4);
    byId('calendar-from').value = c0;
    byId('calendar-to').value = c1;
    byId('calendar-year').value = c0 === year+'-01' && (c1 === year+'-12' || (c1 === site.end && c1.startsWith(year))) ? year : '';
}

function drawCalendar() {
    const rows = calendarRows();
    const max = Math.max(0, ...rows.map(row => row.value ?? 0));
    const groups = Map.groupBy(rows, row => row.item.month.slice(0,4));
    const scale = filters.encoding === 'coverage' ? 'Rows supplied' : filters.encoding === 'anomaly' ? 'Lower · same-month median · higher' : '0 to ' + number(max) + ' ' + labelFor(detail);
    byId('legend').innerHTML = `<span class="legend-ramp" data-encoding="${filters.encoding}" aria-hidden="true"></span><strong>${esc(scale)}</strong><span>Estimated values are dashed. Hatched = partial; gray = unavailable.</span>`;
    const years = [...groups].reverse();
    byId('calendar').innerHTML = '<thead><tr><th scope="col">Year</th>' + monthNames.map(month => `<th scope="col">${month}</th>`).join('') + '</tr></thead><tbody>' +
        years.map(([year, months]) => `<tr><th scope="row">${year}</th>${'<td></td>'.repeat(Number(months[0].item.month.slice(5))-1)}${months.map(row => {
            const date = row.item.month;
            const selected = date === filters.month;
            const tabStop = selected || (date === rows[0]?.item.month && !rows.some(row => row.item.month === filters.month));
            const hint = esc(describe(row));
            const paint = color(row, max);
            const cls = row.item.coverage === 'partial' ? 'partial' : row.value == null ? 'missing' : row.band ? 'heat estimated-cell' : 'heat';
            return `<td><button type="button" class="${cls}" data-date="${date}" tabindex="${tabStop ? 0 : -1}" aria-pressed="${selected}" aria-label="${hint}" title="${hint}" style="--heat:${paint.background};--cell-text:${paint.foreground}">${row.value == null ? '—' : row.value === 0 ? '0' : row.band ? '≈' : filters.encoding === 'coverage' ? '•' : ''}</button></td>`;
        }).join('')}${'<td></td>'.repeat(12-Number(months.at(-1).item.month.slice(5)))}</tr>`).join('') + '</tbody>';
}

function drawReadout(row) {
    const range = row.band ? `<span>${site.intervalPercent}% empirical range <b>${row.band.map(number).join('–')}</b> · ${row.item.bandN} residuals</span>` : '';
    const anomaly = row.anomaly == null ? 'Same-month baseline unavailable' :
        `<b>${percent(row.anomaly - 1)}</b> vs same-month median · ${row.baselineN} earlier years`;
    const metric = labelFor(detail);
    const area = scoped ? 'Custom polygon' : 'Study rectangle';
    const repeatedDetections = row.value != null && !row.band && metric === metricLabels.n
        ? '<small>Satellites can report multiple detections of the same fire.</small>' : '';
    byId('readout').innerHTML = `<div class="summary-leading"><h2>${esc(site.regions[filters.region][0])} <span>${row.item.month} UTC</span></h2>
        <p><strong>${number(row.value)}</strong> <span>${esc(metric)}</span></p>
        <p class="summary-tags"><span>${esc(row.source || 'Selected series unavailable')}</span><span>${area}</span></p></div>
        <div class="summary-context"><p>${anomaly}</p><small>${coverageLabel(row)}</small>${repeatedDetections}${range}</div>`;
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
    if (panel === 'trends') renderTrendTable();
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
    return '/?' + new URLSearchParams({...displayPreferences(),...filters,...periods,...calendarPeriod,region,panel,basemap});
}
function setupChoices() {
    const sync = [...document.querySelectorAll('select[data-chips]')].map(select => {
        const wrapper = select.closest('label');
        const label = wrapper.firstChild.textContent.trim();
        const group = document.createElement('span');
        group.className = 'choice-chips';
        group.setAttribute('role','group');
        group.setAttribute('aria-label',label);
        const buttons = [...select.options].map(option => {
            const button = document.createElement('button');
            button.type = 'button';
            button.value = option.value;
            button.textContent = option.text;
            button.onclick = () => {
                if (select.value === button.value) return;
                select.value = button.value;
                select.dispatchEvent(new Event('change',{bubbles:true}));
            };
            group.append(button);
            return button;
        });
        // Keep the select as the single value read by the map and ranking.
        const container = document.createElement('div');
        container.className = 'map-choice';
        const title = document.createElement('span');
        title.className = 'choice-title';
        title.textContent = label;
        wrapper.replaceWith(container);
        container.append(title,select,group);
        select.hidden = true;
        const update = () => buttons.forEach(button =>
            button.setAttribute('aria-pressed',String(button.value === select.value)));
        select.addEventListener('change',update);
        return update;
    });
    return () => sync.forEach(update => update());
}
function ringPath(ring) {
    return ring.map(([lon,lat], i) => `${i ? 'L' : 'M'}${(lon + 180).toFixed(2)} ${(85 - lat).toFixed(2)}`).join('') + 'Z';
}
function syncOverviewLayers() {
    byId('overview').classList.toggle('hide-hotspots', !byId('overview-hotspots').checked);
    byId('overview').classList.toggle('hide-boundaries', !byId('overview-bounds').checked);
}

function groupedRegions() {
    const remaining = new Set(Object.keys(site.regions));
    const groups = Object.entries(continents).map(([name,ids]) => [name,ids.filter(id => remaining.delete(id))]);
    if (remaining.size) groups.push(['Other study areas',[...remaining]]);
    return groups.filter(([,ids]) => ids.length);
}

function renderMap() {
    const revision = ++overviewVersion;
    const groups = groupedRegions();
    const ordered = groups.flatMap(([,ids]) => ids);
    const numbers = new Map(ordered.map((id,i) => [id,i+1]));
    byId('region-list').innerHTML = groups.map(([continent,ids]) =>
        `<li class="region-continent">${esc(continent)}</li>` + ids.map(id =>
            `<li><button type="button" data-region="${id}" aria-pressed="${filters.region === id}"><span aria-hidden="true">${numbers.get(id)}</span>${esc(site.regions[id][0])}</button></li>`).join('')).join('');
    const selection = {...filters};
    geography ??= json('/assets/local-geography.json').then(data => data.countries.features.map(({geometry}) => {
        const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
        return polys.map(poly => poly.map(ringPath).join('')).join('');
    })).catch(() => { geography = null; return []; });
    const data = json('/data/spatial/world-overview.json').catch(() => null);
    const product = selection.series === 'reference' ? 'sp' : selection.product;
    byId('overview-coverage').textContent = 'Checking hotspot coverage.';
    Promise.all([geography,data]).then(([paths,heat]) => {
        if (revision !== overviewVersion) return;
        const scope = heat?.months[selection.month]?.[product];
        const degree = heat?.cellDegrees;
        const dots = scope?.cells.map(([x,y]) =>
            `M${(180+(x+.5)*degree).toFixed(3)} ${(85-(y+.5)*degree).toFixed(3)}h.06`).join('') ?? '';
        const coverage = byId('overview-coverage');
        if (scope) {
            coverage.textContent = selection.month+' UTC · '+product.toUpperCase()+' · '+scope.regions.length+' of '+
                Object.keys(site.regions).length+' study areas. Red marks show occupied '+degree+'° cells across available satellite platforms.';
        } else {
            coverage.textContent = heat ? 'No geolocated '+product.toUpperCase()+' extract for '+selection.month+'.' : 'Hotspot overview unavailable.';
        }
        const outlines = ordered.map((id,i) => {
            const [w,s,e,n] = regionBounds[id];
            const name = site.regions[id][0];
            const cx = 180+(w+e)/2, cy = 85-(s+n)/2;
            const offset = overviewOffsets[id] ?? [0,0];
            const [mx,my] = [cx+offset[0],cy+offset[1]];
            const mark = `<line x1="${cx}" y1="${cy}" x2="${mx}" y2="${my}"/><circle cx="${mx}" cy="${my}" r="3.9"/><text x="${mx}" y="${my+1.4}" text-anchor="middle">${i+1}</text>`;
            const outline = `<rect x="${w+180}" y="${85-n}" width="${e-w}" height="${n-s}"/>`;
            return `<a href="${esc(urlFor(id))}" data-region="${id}" aria-label="${esc(name)}" ${id === selection.region ? 'aria-current="true"' : ''}>${outline}${mark}<title>${esc(name)}</title></a>`;
        }).join('');
        byId('overview').innerHTML = `<svg viewBox="0 0 360 170" aria-label="Satellite basemap with numbered study areas" role="group">
            <image href="/assets/blue-marble-world.jpg" x="0" y="-5" width="360" height="180"/>
            <g class="world-countries">${paths.map(path => `<path fill-rule="evenodd" d="${path}"/>`).join('')}</g>
            <path class="world-hotspots" d="${dots}"/>
            <g class="world-extents">${outlines}</g>
        </svg>`;
        syncOverviewLayers();
    });
}

function activePanel() {
    const dock = byId(panel === 'map' ? 'map-filter-dock' : 'explore-filter-dock');
    const form = byId('filters');
    if (form.parentElement !== dock) dock.append(form);
    byId('map-date-options').hidden = panel !== 'map';
    const toggle = byId('map-filter-toggle');
    toggle.hidden = panel !== 'map';
    toggleMapFilters(!toggle.hidden && toggle.getAttribute('aria-expanded') === 'true');
    byId('encoding').closest('label').hidden = panel !== 'calendar';
    byId('calendar-options').hidden = panel !== 'calendar';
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
    byId('temporal-analysis').innerHTML = drawAnalytics(series,year,table,labelFor(detail));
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
        target.innerHTML = `<p>Leave-one-year-out on paired Terra + Aqua and Suomi-NPP standard processing. Interval factors come from held-year residuals. MODIS is a reference of comparison. Peak bias is signed.</p><div class="scroll">${table(['Metric','Candidate','Status','n','MAE','WAPE','Bias','MAPE₊','Peak MAE','Peak bias','Empirical range'],lines)}</div><section class="evidence-section"><h4>Diagnostic ratios and platform onset checks</h4><p>Ratios use paired month labels. The paired labels do not establish day-matched coverage. Onsets compare median year-over-year Terra changes around the first recorded platform month.</p><div class="scroll">${table(['Diagnostic','Group','n','Median'],diagnostics)}</div></section><section class="evidence-section"><h4>Residuals for selected model</h4><div class="scroll long-table">${residuals || 'n/a'}</div></section><p><a href="${base}validation.json" download>Download full validation JSON</a></p>`;
    } catch (error) {
        target.textContent = 'Unable to load validation. Reload the page to retry.';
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
        validation();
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

function toggleMapFilters(open, focus = false) {
    const trigger = byId('map-filter-toggle');
    byId('map-filter-options').hidden = panel === 'map' && !open;
    trigger.setAttribute('aria-expanded',String(open));
    if (focus) (open ? byId('series') : trigger).focus({preventScroll:true});
}

function bindCalendar() {
    const toggle = byId('map-filter-toggle');
    const dock = byId('map-filter-dock');
    const extras = byId('map-filter-options');
    toggle.onclick = () => toggleMapFilters(extras.hidden,true);
    dock.onkeydown = event => {
        if (event.key !== 'Escape' || extras.hidden) return;
        event.preventDefault();
        toggleMapFilters(false,true);
    };
    document.addEventListener('pointerdown',event => {
        if (panel === 'map' && !extras.hidden && !dock.contains(event.target)) toggleMapFilters(false);
    });
    const group = (label, ids) => `<optgroup label="${esc(label)}">${ids.map(id =>
        `<option value="${id}">${esc(site.regions[id][0])}</option>`).join('')}</optgroup>`;
    byId('region').innerHTML = groupedRegions().map(([continent,ids]) => group(continent,ids)).join('');
    for (const name of ['month','periods']) {
        const inputs = name === 'month' ? [byId(name)] : byId(name).querySelectorAll('input');
        for (const input of inputs) { input.min = site.start; input.max = site.end; }
    }
    byId('calendar-year').innerHTML = '<option value="">All years / custom</option>'+Array.from(
        {length:Number(site.end.slice(0,4))-Number(site.start.slice(0,4))+1},(_,i)=>Number(site.end.slice(0,4))-i
    ).map(year=>`<option>${year}</option>`).join('');
    for (const id of ['calendar-from','calendar-to']) {byId(id).min=site.start;byId(id).max=site.end;}
    syncCalendarPeriod();
    byId('calendar-year').onchange = event => {
        const year = event.target.value;
        calendarPeriod = year ? {c0:year+'-01',c1:year+'-12' > site.end ? site.end : year+'-12'} : {c0:site.start,c1:site.end};
        syncCalendarPeriod();
        if (filters.month < calendarPeriod.c0 || filters.month > calendarPeriod.c1) selectDate(calendarPeriod.c0);
        else {setAddress();drawCalendar();}
    };
    for (const [id,key] of [['calendar-from','c0'],['calendar-to','c1']]) byId(id).onchange = event => {
        const proposed = {...calendarPeriod,[key]:event.target.value};
        if (validMonth(proposed.c0) && validMonth(proposed.c1) && proposed.c0 <= proposed.c1) calendarPeriod = proposed;
        syncCalendarPeriod();
        setAddress();drawCalendar();
    };
    byId('choose-region').onclick = () => {
        panel = 'map';toggleMapFilters(false);setAddress();showRows();
        byId('region-picker-title').focus({preventScroll:true});
        byId('region-picker').scrollIntoView({block:'start'});
    };
    const updateChoices = setupChoices();
    const updateLayerControls = () => {
        const overlap = byId('spatial-layer').value === 'overlap';
        byId('viirs-option').hidden = !overlap;
        byId('density-option').hidden = overlap;
        byId('map-grid-metric').closest('.map-choice').hidden = overlap;
    };
    byId('spatial-layer').addEventListener('change', updateLayerControls);
    updateLayerControls();
    byId('basemap').value = basemap;
    updateChoices();
    byId('basemap').onchange = event => {basemap=event.target.value;spatial.setBasemap(basemap);setAddress();};
    byId('filters').onsubmit = event => event.preventDefault();
    byId('filters').onchange = event => {
        const {name,value} = event.target;
        if (name === 'month' && !validMonth(value)) { event.target.value = filters.month; return; }
        if (!Object.hasOwn(filters,name)) return;
        filters[name] = value;
        if (name === 'region' || name === 'month') spatialDay = null;
        if (name === 'region') loadRegion();
        else updateScope();
    };
    byId('reset').onclick = () => {
        history.replaceState(null, '', '/');
        filters = getFilters();
        periods = readPeriods();
        calendarPeriod = readCalendarPeriod(new URLSearchParams());syncCalendarPeriod();
        basemap='local';byId('basemap').value=basemap;spatial.setBasemap(basemap);updateChoices();
        panel = 'map';
        spatialDay = null;
        spatial.resetArea(filters.region);
        loadRegion();
    };
    const changeRegion = async event => {
        const target = event.target.closest('[data-region]');
        if (!target || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        filters.region = target.dataset.region;
        spatialDay = null;
        const region = filters.region;
        const controls = target.closest('svg') ? 'overview' : 'region-list';
        await loadRegion();
        if (filters.region === region && !byId('calendar-view').hidden) {
            byId(controls).querySelector('[data-region="'+region+'"]')?.focus({preventScroll:true});
        }
    };
    byId('region-list').onclick = changeRegion;
    byId('overview').onclick = changeRegion;
    for (const id of ['overview-hotspots','overview-bounds']) byId(id).onchange = syncOverviewLayers;
    byId('calendar').onclick = event => {
        const date = event.target.closest('[data-date]')?.dataset.date;
        if (date) selectDate(date);
    };
    byId('calendar').onkeydown = event => {
        if (!event.target.dataset.date) return;
        const offsets = {ArrowLeft:-1, ArrowRight:1, ArrowUp:12, ArrowDown:-12};
        if (!Object.hasOwn(offsets,event.key)) return;
        event.preventDefault();
        const rows=calendarRows();
        const index=rows.findIndex(row=>row.item.month===event.target.dataset.date);
        const next=rows[index+offsets[event.key]];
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
    byId('export').onclick = () => exportCSV();
    byId('export-month').onclick = () => exportCSV(true);
    byId('regional-unit').onchange = renderRegComparison;
    byId('regional-period').onchange = renderRegComparison;
    for (const button of document.querySelectorAll('[data-panel]')) button.onclick = () => {
        panel = button.dataset.panel;
        setAddress();
        showRows();
    };
    spatial.bindSpatial(renderSpatialSelection, async entry => {
        filters.region = entry.region;
        filters.month = entry.month;
        spatialDay = null;
        const activeSource = filters.series === 'reference' ? 'Terra:sp' : filters.series+':'+filters.product;
        if (!entry.products.includes(activeSource)) {
            const source = entry.products.find(product => product === 'NOAA-20:nrt') ?? entry.products[0];
            if (source) [filters.series,filters.product] = source.split(':');
        }
        await updateScope();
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
            <p>Explore ${Object.keys(site.regions).length} study rectangles, with monthly records in ${site.regionsWithMonthlyData ?? Object.keys(site.regions).length}. The archive spans ${site.start} to ${site.end}; coverage varies by region and platform.</p>
            <p>Choose a region and month to inspect the satellite mix, coverage and raw values.</p><a href="${calendarLink({region:'pantanal',month:site.guide.pantanal})}">Open the Pantanal calendar</a></section>
            <section class="bridge-panel" id="sensor-bridge" aria-labelledby="bridge-title">
            <h2 id="bridge-title">MODIS to VIIRS sensor bridge</h2>
            <p>Trace the historical record and check held-out results for two VIIRS instruments where enough comparable months are available.</p>
            <div class="bridge-actions"><label>Study area<select id="bridge-region"></select></label>
            <label>Metric<select id="bridge-metric"><option value="n">Reported detections</option><option value="frp_sum">Summed FRP (MW)</option></select></label>
            <button id="bridge-download" type="button" disabled>Download matched CSV</button></div>
            <div id="bridge-result">Loading the sensor bridge.</div>
            <p class="actions"><a id="bridge-calendar" href="/?panel=calendar">Open the full reference calendar</a><a href="/data/monthly/sensor-bridge.json" download>Download all regions and provenance</a></p></section>
            <section class="results"><h2>What held-year validation found</h2>
            <p>WAPE is absolute error divided by the summed MODIS reference. Positive MAE reduction means the model improved on unadjusted VIIRS.</p>
            <div class="scroll">${table(['Region','Metric','Conversion','Paired months','WAPE','MAE reduction','Peak bias'], rows)}</div>
            <p>Convert only within the evaluated platform and product domain. The ${site.intervalPercent}% empirical range describes held-year residuals.</p>
            <section class="evidence-section"><h3>Pantanal held-year estimates and empirical ranges</h3><div id="pitch-plot"></div></section></section>
            <section><h2>What comes next</h2><p>Acquire linked retrieval manifests and verify observation opportunity. Expand the observation-derived grid where coordinates and daily records exist.</p>
            <p>MODIS serves as a comparison reference. Summed FRP and detection counts cannot establish burned area. This is not an operational warning system.</p>
            <p class="actions"><a href="/methods">Methods and evidence</a><a href="/pitch?slide=1">Observation-level presentation</a></p></section>`;
        renderPitchChart();
        json(base+'sensor-bridge.json').then(data => {
            mountSensorBridge(byId('sensor-bridge'),data,site.regions,table,new URLSearchParams(location.search).get('study'));
            if (location.hash === '#sensor-bridge') byId('sensor-bridge').scrollIntoView();
        }).catch(() => {
            byId('bridge-result').textContent = 'The sensor bridge could not load. Reload the page to retry.';
        });
    } else if (page === 'demo') {
        pageHeading(label, 'Start with preliminary Chilecito records, then examine the Pantanal overlap and sensor transition.');
        target.innerHTML = `<section class="editorial-callout"><h2>30-second project demo</h2>
            <p>See the mapped detections, calendar and sensor comparison in 30 seconds. The video includes English narration and captions.</p>
            <video class="project-demo" controls preload="metadata" playsinline aria-label="Ember Atlas 30-second demo" src="/demo.mp4"></video>
            <a href="/demo.mp4">Open the MP4</a></section>
            <ol class="editorial-steps">
            <li><strong>Chilecito · ${site.guide.chilecito}</strong><br><a href="${calendarLink({region:'chilecito',month:site.guide.chilecito,series:'NOAA-20',product:'nrt'})}">Open preliminary NRT records</a><p><strong>${number(site.guide.chilecitoNoaa20Count)}</strong> reported NOAA-20 detections in the supplied NRT records. Coverage is unverified.</p></li>
            <li><strong>Pantanal · A month of high activity</strong><br><a href="${calendarLink({region:'pantanal',month:site.guide.pantanal})}">Inspect the calendar and platform coverage</a> · <a href="/explore?region=pantanal&amp;month=2024-09">Open occupied cell-days and the observation map</a></li>
            <li><strong>Follow the transition</strong><br><a href="/demo?region=pantanal&amp;view=replay&amp;benchmark=1&amp;month=2024-09">Compare observed MODIS with the existing observation replay</a></li>
            </ol>`;
    } else {
        pageHeading(label, 'Explore the inputs, validation scope, and downloadable evidence of the monthly calendar.');
        target.innerHTML = scientificMethods(site,number);
        if (location.hash) byId(location.hash.slice(1))?.scrollIntoView();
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
        const unit = metricLabels[selection.metric];
        const monthIndex = date => Number(date.slice(0,4))*12+Number(date.slice(5));
        const first=monthIndex(rows[0][0]), last=monthIndex(rows.at(-1)[0]);
        const x = date => 96 + (monthIndex(date)-first)*777/Math.max(last-first,1);
        const y = value => 215 - value*160/max;
        const ticks = [0,.25,.5,.75,1].map(fraction=>`<line x1="96" y1="${y(max*fraction)}" x2="873" y2="${y(max*fraction)}" class="baseline"/><text x="88" y="${y(max*fraction)+4}" text-anchor="end">${number(max*fraction)}</text>`);
        const bands = rows.map(([date,,predicted])=>`<path class="estimated" opacity=".58" d="M${x(date)} ${y(predicted*lo)}V${y(predicted*hi)}"/>`);
        const values = rows.map(([date,observed,predicted])=>`<circle class="observed" cx="${x(date)}" cy="${y(observed)}" r="2.4"><title>${date} · MODIS ${number(observed)} · VIIRS estimate ${number(predicted)}</title></circle><circle class="estimated" cx="${x(date)}" cy="${y(predicted)}" r="1.5"/>`);
        target.innerHTML = `<h3>Pantanal · ${esc(unit)} by UTC month</h3><p>Each month compares MODIS Terra + Aqua SP observations with a Suomi-NPP VIIRS SP estimate converted to the MODIS scale. The model excluded that month’s entire year during training.</p>
        <p class="pitch-legend"><span>● Observed MODIS</span><span>◆ Converted VIIRS and ${site.intervalPercent}% empirical range</span></p>
        <svg class="chart" viewBox="0 0 900 264" role="img" aria-label="Pantanal monthly ${esc(unit)}: observed MODIS, held-year VIIRS estimates and empirical ranges">
        <text x="96" y="30">${esc(unit)}</text>${ticks.join('')}${bands.join('')}${values.join('')}<text x="96" y="238">${rows[0][0]}</text><text x="873" y="238" text-anchor="end">${rows.at(-1)[0]}</text><text x="485" y="257" text-anchor="middle">UTC acquisition month</text></svg>
        <p>The range uses historical held-year errors for this metric. It describes uncertainty in conversion.</p><section class="evidence-section"><h4>Monthly observations and estimates</h4><div class="scroll long-table">${table(['UTC month','MODIS observed','VIIRS converted','Empirical low','Empirical high'],rows.map(([date,observed,predicted])=>[date,number(observed),number(predicted),number(predicted*lo),number(predicted*hi)]))}</div></section>`;
        target.dataset.ready = 'true';
    } catch (error) {
        target.textContent = 'Unable to load the predictions. Reload the page to retry.';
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
        const state = new URLSearchParams(location.search);
        calendarPeriod = readCalendarPeriod(state);
        basemap = ['street','satellite'].includes(state.get('basemap')) ? state.get('basemap') : 'local';
        const openStudyAreas = panel === 'map' && location.hash === '#region-picker';
        bindCalendar();
        byId('retry').onclick = loadRegion;
        await loadRegion();
        if (openStudyAreas && !byId('calendar-view').hidden) byId('region-picker').scrollIntoView({block:'start'});
    } catch (error) {
        byId('load-status').textContent = 'The monthly data could not load. ' + error.message;
        byId('retry').onclick = start;
        byId('retry').hidden = false;
    }
}

start();
