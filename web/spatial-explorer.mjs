import './vendor/leaflet/leaflet.js';
import {parseAOI} from './spatial-analysis.mjs';

const element = name => document.getElementById(name);
const L = globalThis.L;
const tones = ['#fce5af','#fdbd54','#fc8830','#ec4b22','#af211f','#6d1021'];
const groups = {'both':'#a188e3','MODIS only':'#e8a357','VIIRS only':'#4bbfc2'};
const number = new Intl.NumberFormat('en',{maximumFractionDigits:2});
let entries, map, fittedRegion, regionKey, selectedDate, displayed, state, savedGeometry, points, callback;
let layer, boundary, drawLayer, draftMarkers, draftGeometry;
let tile, tileTimer, basemapEpoch=0;
let sequence = 0, renderVersion = 0;
const pending = new Map();
let worker;

function messages(text) { element('spatial-status').textContent = text; }
function request(entry, geometry, options) {
    worker ??= new Worker('/spatial-worker.mjs',{type:'module'});
    worker.onmessage = ({data:{id,result,error}}) => {
        const handler = pending.get(id);
        if (!handler) return;
        pending.delete(id);
        if (error) handler.reject(new Error(error)); else handler.resolve(result);
    };
    worker.onerror = () => {
        for (const handler of pending.values()) handler.reject(new Error('Spatial worker failed. Reload to retry.'));
        pending.clear();
        worker.terminate();
        worker = null;
    };
    return new Promise((resolve,reject) => {
        const id = ++sequence;
        pending.set(id,{resolve,reject});
        worker.postMessage({id,entry,geometry,options});
    });
}

const hashes = item => (item.shards ?? [item]).map(shard => shard.sha256);
const gridDegrees = entry => entry?.cellDegrees ?? .05;

async function manifest() {
    entries ??= fetch('/data/spatial/index.json').then(response => {
        if (response.status === 404) return {};
        if (!response.ok) throw new Error('Spatial inventory unavailable.');
        return response.json();
    }).catch(error => {entries=null;throw error;});
    return entries;
}

export function initializeArea(region, bounds) {
    regionKey = region;
    try { savedGeometry = parseAOI(JSON.parse(sessionStorage.getItem('ember-aoi:' + region)),bounds); }
    catch { savedGeometry = null; }
    return savedGeometry;
}

export function resetArea(region) {
    sessionStorage.removeItem('ember-aoi:' + region);
    if (region === regionKey) savedGeometry = null;
}

export function geometryFor(region) {return region === regionKey ? savedGeometry : null;}

export async function clippedMonths(region, geometry, product, platform) {
    const inventory = await manifest(), output = {};
    for (const entry of Object.values(inventory)) {
        if (entry.kind === 'grid' || entry.region !== region || !entry.products.includes(platform+':'+product)) continue;
        const result = await request(entry,geometry,{platforms:[platform],product,metric:'n'});
        output[entry.month] = {count: result.count || null, frp: result.count ? result.frp : null, sha256:hashes(entry).join(';')};
    }
    return output;
}

function updateGeometry(geometry) {
    savedGeometry = geometry;
    if (geometry) sessionStorage.setItem('ember-aoi:' + regionKey,JSON.stringify(geometry));
    else sessionStorage.removeItem('ember-aoi:' + regionKey);
    points = null;
    draftGeometry = null;
    element('aoi-finish').disabled = true;
    element('aoi-undo').disabled = true;
    element('aoi-export').disabled = !geometry;
    element('aoi-clear').disabled = !geometry;
    callback();
}

function drawDraft() {
    drawLayer.clearLayers();
    if (draftGeometry) L.geoJSON(draftGeometry,{style:{color:'#f0ce3e',weight:2,fillOpacity:.12}}).addTo(drawLayer);
    if (savedGeometry && !draftGeometry) L.geoJSON(savedGeometry,{style:{color:'#7bf1e0',weight:2,fillOpacity:0,dashArray:'5 5'}}).addTo(drawLayer);
    draftMarkers.clearLayers();
    if (!points) return;
    const coords = points.map(([lon,lat]) => [lat,lon]);
    if (coords.length > 1) L.polyline(coords,{color:'#f5dc63',weight:2}).addTo(draftMarkers);
    coords.forEach(point => L.circleMarker(point,{radius:4,color:'#f5dc63',fillOpacity:1}).addTo(draftMarkers));
}

function startDrawing() {
    draftGeometry = null;
    points = [];
    element('aoi-finish').disabled = true;
    element('aoi-undo').disabled = true;
    messages('Click the map to place vertices. Finish the polygon when it has at least three.');
    drawDraft();
}

function editGeometry() {
    if (!savedGeometry) return;
    points = null;
    draftGeometry = structuredClone(savedGeometry);
    element('aoi-finish').disabled = false;
    element('aoi-undo').disabled = true;
    drawDraft();
    for (const polygon of draftGeometry.coordinates) for (const ring of polygon) {
        ring.slice(0,-1).forEach(([lon,lat],index) => {
            const marker = L.marker([lat,lon],{draggable:true,keyboard:true,title:'Polygon vertex'}).addTo(draftMarkers);
            marker.on('dragend',() => {
                const {lat,lng} = marker.getLatLng(), coordinate = [lng,lat];
                ring[index] = coordinate;
                if (index === 0) ring[ring.length-1] = coordinate;
                drawLayer.clearLayers();
                L.geoJSON(draftGeometry,{style:{color:'#f0ce3e',weight:2,fillOpacity:.12}}).addTo(drawLayer);
            });
        });
    }
    messages('Move the pins, then choose Use polygon to check and apply the edited area.');
}

export function setBasemap(mode) {
    if (!map) return;
    const request = ++basemapEpoch;
    clearTimeout(tileTimer);
    if (tile) {map.removeLayer(tile);tile=null;}
    const status=element('basemap-status');
    if (mode === 'local') {status.textContent='Natural Earth';return;}
    const street=mode==='street';
    const url=street?'https://tile.openstreetmap.org/{z}/{x}/{y}.png':
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
    const attribution=street?'<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>':
        'Imagery © Esri, Vantor, Earthstar Geographics and the GIS User Community';
    let loaded=false;
    status.textContent='Loading base map…';
    function fallback() {
        if (request!==basemapEpoch || loaded) return;
        if (tile) {map.removeLayer(tile);tile=null;}
        status.textContent='Provider unavailable · showing Natural Earth';
    }
    tile=L.tileLayer(url,{attribution,referrerPolicy:'strict-origin-when-cross-origin'});
    tile.on('tileload',()=>{
        if(request!==basemapEpoch) return;
        loaded=true;
        clearTimeout(tileTimer);
        status.textContent=street?'OpenStreetMap roads':'Esri imagery · contextual dates vary';
    });
    tile.addTo(map);
    if (!loaded) tileTimer=setTimeout(fallback,4500);
}

async function initMap() {
    if (map) return;
    map = L.map('detail-map',{preferCanvas:true,worldCopyJump:false,maxZoom:13,zoomSnap:.25});
    L.control.scale({imperial:false}).addTo(map);
    map.attributionControl.addAttribution('Natural Earth · NASA FIRMS / Portolan');
    element('recenter-map').onclick = fitStudyArea;
    map.createPane('terrain').style.zIndex = 190;
    const basemap = L.geoJSON(null,{pane:'terrain',interactive:false,style:{color:'#98a399',fillColor:'#d9ddd1',fillOpacity:1,weight:.8}}).addTo(map);
    fetch('/assets/local-geography.json').then(response => response.json()).then(data => {
        basemap.addData(data.countries);
        L.geoJSON(data.rivers,{pane:'terrain',interactive:false,style:{color:'#6c9cb6',opacity:.7,weight:.8}}).addTo(map).bringToBack();
        basemap.bringToBack();
    }).catch(() => {});
    boundary = L.layerGroup().addTo(map);
    layer = L.layerGroup().addTo(map);
    drawLayer = L.layerGroup().addTo(map);
    draftMarkers = L.layerGroup().addTo(map);
    map.on('click',({latlng:{lat,lng}}) => {
        if (!points) return;
        points.push([Number(lng.toFixed(6)),Number(lat.toFixed(6))]);
        element('aoi-finish').disabled = points.length < 3;
        element('aoi-undo').disabled = false;
        drawDraft();
    });
    new ResizeObserver(() => map.invalidateSize({pan:false})).observe(element('detail-map'));
}

function fitStudyArea() {
    if (!map || !state) return;
    const [w,s,e,n] = state.bounds;
    const bounds = savedGeometry
        ? L.geoJSON(savedGeometry).getBounds()
        : L.latLngBounds([s,w],[n,e]);
    map.stop();
    map.fitBounds(bounds,{padding:[16,16],maxZoom:11,animate:false});
}

function periodMonths(from,to) {
    if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) return [];
    const toIndex = value => Number(value.slice(0,4))*12+Number(value.slice(5))-1;
    const fromIndex = toIndex(from), endIndex = toIndex(to);
    if (endIndex-fromIndex >= 12) return [];
    return Array.from({length:endIndex-fromIndex+1},(_,i) => {
        const offset = fromIndex+i;
        return Math.floor(offset/12)+'-'+String(offset%12+1).padStart(2,'0');
    });
}

function combineGrids(results) {
    const sums = new Map();
    for (const {grid} of results) for (const cell of grid) {
        if (cell.value == null) continue;
        const key = cell.x+':'+cell.y;
        const old = sums.get(key);
        if (old) old.value += cell.value;
        else sums.set(key,{...cell});
    }
    return sums;
}

function paintGrid(cells, mode, degrees) {
    layer.clearLayers();
    const delta = mode === 'difference';
    const top = cells.reduce((max,cell) => Math.max(max,Math.abs(cell.value ?? 0)),1);
    const totals = Object.fromEntries(Object.keys(groups).map(key => [key,0]));
    for (const cell of cells) {
        if (mode === 'overlap') totals[cell.category]++;
        else if (cell.value == null || cell.value === 0) continue;
        const weight = Math.sqrt(Math.abs(cell.value) / top);
        const color = mode === 'overlap' ? groups[cell.category] : delta && cell.value < 0 ?
            'hsl(206 72% '+(75-weight*34)+'%)' : tones[Math.min(tones.length-1,Math.floor(weight*tones.length))];
        L.rectangle([[cell.y*degrees,cell.x*degrees],[(cell.y+1)*degrees,(cell.x+1)*degrees]],{
            stroke:false,fillColor:color,fillOpacity:.84,
        }).bindTooltip(mode === 'overlap' ? cell.category : number.format(cell.value)).addTo(layer);
    }
    if (mode === 'overlap') {
        element('spatial-legend').innerHTML = Object.entries(totals).map(([label,total]) => '<span class="overlap-swatch"><i style="--swatch:'+groups[label]+'"></i>'+label+' '+number.format(total)+'</span>').join('')+'<small>Presence within the same cell and selected window.</small>';
    } else {
        element('spatial-legend').textContent = (delta ? 'B − A · blue lower, ember higher · ±' : '0 to ') + number.format(top) + ' · ' +
            (element('map-density').checked ? 'value / km² of grid cell' : 'value per cell');
    }
}

const weekdays = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const heatColors = ['#fff2d4','#ffd088','#f19852','#b54b2c','#70243c'];

function heatScale(values, unit) {
    const peak = Math.max(0,...values);
    // More resolution at the lower end, with explicit integer ranges in the legend.
    const limits = [...new Set(heatColors.map((_,index) =>
        Math.ceil(peak*((index+1)/heatColors.length)**2)))].filter(Boolean);
    const bands = limits.map((high,index) => {
        const low = index ? limits[index-1]+1 : 1;
        const color = heatColors[limits.length === 1 ? 2 : Math.round(index*(heatColors.length-1)/(limits.length-1))];
        const ink = color === heatColors[3] || color === heatColors[4] ? '#fff' : '#29201e';
        return {high, color, ink, label: low === high ? number.format(low) : number.format(low)+'–'+number.format(high)};
    });
    const swatch = (label,cls,style='') => '<li><i aria-hidden="true" class="'+cls+'"'+style+'></i>'+label+'</li>';
    const legend = '<div class="fire-scale"><strong>'+unit+'</strong><ul>'+
        bands.map(band => swatch(band.label,'', ' style="--heat-fill:'+band.color+'"')).join('')+
        (values.includes(0) ? swatch('0','heat-zero') : '')+swatch('No value','heat-empty')+'</ul></div>';
    const props = value => {
        if (value == null) return 'class="heat-empty"';
        if (value === 0) return 'class="heat-zero"';
        const band = bands.find(item => value <= item.high);
        return 'style="--heat-fill:'+band.color+';--heat-ink:'+band.ink+'"';
    };
    return {legend,props};
}

function drawSpatialTime(result,month) {
    const dates = new Map(result.days);
    const [year,m] = month.split('-').map(Number);
    const dayCount = new Date(Date.UTC(year,m,0)).getUTCDate();
    const firstDay = (new Date(Date.UTC(year,m-1,1)).getUTCDay()+6)%7;
    const daily = heatScale([...dates.values()],'Reported detections per UTC day');
    const cells = Array.from({length:Math.ceil((dayCount+firstDay)/7)*7},(_,i) => {
        const day = i-firstDay+1;
        if (day < 1 || day > dayCount) return '<span aria-hidden="true"></span>';
        const key = month+'-'+String(day).padStart(2,'0'), value = dates.get(key);
        const label = key+' · '+(value == null ? 'no daily value' : number.format(value)+' reported detections');
        return '<button type="button" data-day="'+key+'" aria-pressed="'+(selectedDate===key)+'" aria-label="'+label+
            '" title="'+label+'" '+daily.props(value)+'><b>'+day+'</b><span>'+ (value == null ? '—' : number.format(value))+'</span></button>';
    });
    const header = selectedDate ? '<a href="#map-title">View '+selectedDate+' on the map</a>' : '<span>UTC days</span>';
    element('spatial-days').innerHTML = '<div class="time-heading"><h3>Daily detections · '+month+'</h3>'+header+'</div>'+
        '<p>Select a date to filter the map. The smaller number is the detection count.</p><div class="daily-grid">'+
        weekdays.map(name => '<span class="day-label">'+name+'</span>').join('')+cells.join('')+'</div>'+daily.legend+
        '<button class="whole-month" type="button" data-day="" aria-pressed="'+(!selectedDate)+'">Whole month</button>';
    const hourly = new Map(result.hourly);
    const hours = heatScale([...hourly.values()],'Reported detections per weekday × hour');
    let rows = '';
    for (let hour=0;hour<24;hour++) {
        rows += '<tr><th scope="row">'+String(hour).padStart(2,'0')+':00</th>';
        for (let day=0;day<7;day++) {
            const value = hourly.get(hour*7+day);
            rows += '<td '+hours.props(value)+'>'+(value == null ? '—' : number.format(value))+'</td>';
        }
        rows += '</tr>';
    }
    element('spatial-hours').innerHTML = '<section><h3>Weekday × local solar time</h3>'+
        '<p>Columns use the UTC acquisition weekday. Rows use the recorded local solar time.</p>'+hours.legend+
        '<div class="scroll"><table class="hour-heatmap"><thead><tr><th scope="col">Hour</th>'+
        weekdays.map(day => '<th scope="col">'+day+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}

const sameBounds = (a,b) => a?.length === 4 && a.every((value,i) => value === b[i]);
const cellArea = (y,degrees) => {
    const radians = degrees * Math.PI / 180;
    return 6371**2 * radians * (Math.sin((y+1)*radians)-Math.sin(y*radians));
};

let yearVersion = 0;
async function drawDailyYear(selection) {
    const revision = ++yearVersion;
    const target = element('daily-year-grid');
    const year = selection.month.slice(0,4);
    target.textContent = 'Loading daily coverage for '+year+'.';
    try {
        const days = new Map(), geometry = savedGeometry;
        const inventory = await manifest();
        const mapped = Object.values(inventory).filter(entry => entry.region === selection.region);
        if (revision !== yearVersion) return;
        if (mapped.length && mapped.every(entry => entry.kind === 'grid')) {
            target.textContent = 'The mapped extract for this region is a monthly grid. Daily counts require individual records.';
            return;
        }
        for (const entry of mapped) {
            if (entry.kind === 'grid' || !entry.month.startsWith(year) ||
                !selection.platforms.length ||
                !selection.platforms.every(platform => entry.products.includes(platform+':'+selection.product))) continue;
            const result = await request(entry,geometry,{platforms:selection.platforms,product:selection.product,metric:'n'});
            for (const [day,value] of result.days) days.set(day,value);
            if (revision !== yearVersion) return;
        }
        const start = Date.UTC(Number(year),0,1), count = (Date.UTC(Number(year)+1,0,1)-start)/86400000;
        const offset = (new Date(start).getUTCDay()+6)%7;
        const scale = heatScale([...days.values()],'Reported detections per UTC day');
        const labels = new Intl.DateTimeFormat('en',{month:'short',timeZone:'UTC'});
        const monthLabels = Array.from({length:12},(_,month) => {
            const date = new Date(Date.UTC(Number(year),month,1));
            const week = 1+Math.floor(((date-start)/86400000+offset)/7);
            return '<span data-month="'+(month+1)+'" style="grid-column:'+week+'">'+labels.format(date)+'</span>';
        }).join('');
        let cells = '';
        const firstRecorded = [...days.keys()].sort()[0];
        const focusDay = selectedDate && days.has(selectedDate) ? selectedDate : firstRecorded;
        for (let index=0;index<count+offset;index++) {
            if (index < offset) {cells += '<span aria-hidden="true"></span>';continue;}
            const day = new Date(start+(index-offset)*86400000).toISOString().slice(0,10);
            const value = days.get(day);
            const label = day+' · '+(value == null ? 'no daily value' : number.format(value)+' reported detections');
            cells += '<button type="button" tabindex="'+(day===focusDay ? '0' : '-1')+'" '+
                (value == null ? 'disabled' : 'data-year-day="'+day+'" aria-pressed="'+(day===selectedDate)+'"')+
                ' title="'+label+'" aria-label="'+label+'" '+scale.props(value)+'></button>';
        }
        const weeks = Math.ceil((count+offset)/7);
        if (revision !== yearVersion) return;
        target.innerHTML = '<div class="scroll"><div class="year-calendar" style="--weeks:'+weeks+'">'+
            '<div class="year-month-labels" aria-hidden="true">'+monthLabels+'</div>'+
            '<div class="year-weekday-labels" aria-hidden="true">'+weekdays.map(day => '<span>'+day+'</span>').join('')+'</div>'+
            '<div class="daily-year-grid" aria-label="'+year+' UTC dates">'+cells+'</div></div></div>'+
            scale.legend+'<p class="coverage-caption">'+year+' · Shaded squares show reported detections. Hatched squares have no daily value in the retrieved extracts.</p>';
        const scroller = target.querySelector('.scroll');
        const monthLabel = target.querySelector('[data-month="'+Number(selection.month.slice(-2))+'"]');
        scroller.scrollLeft = monthLabel.getBoundingClientRect().left-scroller.getBoundingClientRect().left-38;
    } catch (error) {if (revision === yearVersion) target.textContent = error.message;}
}

let dateInventoryRegion = null;
function renderMapDates(inventory,region,month) {
    const select = element('spatial-dates');
    if (dateInventoryRegion !== region) {
        const dates = Object.values(inventory).filter(entry => entry.region === region)
            .sort((a,b) => b.month.localeCompare(a.month));
        const formatter = new Intl.DateTimeFormat('en',{month:'short',year:'numeric',timeZone:'UTC'});
        select.replaceChildren(new Option(dates.length ? 'Choose an available month' : 'No mapped months', ''));
        select.options[0].disabled = true;
        for (const entry of dates) {
            const products = [...new Set(entry.products.map(p => p.split(':')[1].toUpperCase()))].sort().reverse();
            const label = formatter.format(new Date(entry.month+'-01T00:00:00Z'))+' · '+products.join(' + ');
            select.add(new Option(label,entry.month));
        }
        select.disabled = !dates.length;
        dateInventoryRegion = region;
    }
    select.value = [...select.options].some(option => option.value === month) ? month : '';
}

export async function renderSpatial(selection,onChange) {
    callback = onChange;
    const revision = ++renderVersion;
    const {region,month,bounds,periods,platforms,comparison,metric,product,partialMonth} = selection;
    if (state?.region !== region) element('aoi-import-status').hidden = true;
    selectedDate = selection.day?.startsWith(month) ? selection.day : null;
    if (state?.region !== region) {points = null; draftGeometry = null;}
    state = selection;
    await initMap();
    if (revision !== renderVersion) return;
    map.invalidateSize({pan:false});
    const [w,s,e,n] = bounds, corners = [[s,w],[n,e]];
    boundary.clearLayers();
    L.rectangle(corners,{color:'#42798b',weight:2,fill:false,interactive:false}).addTo(boundary);
    if (fittedRegion !== region) {
        fitStudyArea();
        if (!fittedRegion) setBasemap(element('basemap').value);
        fittedRegion = region;
    }
    drawDraft();
    element('aoi-edit').disabled = !savedGeometry;
    element('aoi-export').disabled = !savedGeometry;
    element('aoi-clear').disabled = !savedGeometry;
    element('spatial-days').replaceChildren();
    element('spatial-hours').replaceChildren();
    element('spatial-legend').textContent = '';
    element('spatial-provenance').textContent = '';
    element('spatial-shard').hidden = true;
    element('spatial-grid-export').disabled = true;
    const mappedShortcut = element('mapped-month-shortcut');
    mappedShortcut.hidden = true;
    const showMappedMonth = mappedMonth => {
        mappedShortcut.dataset.month = mappedMonth;
        const dateLabel = mappedShortcut.querySelector('time');
        dateLabel.textContent = mappedMonth;
        dateLabel.dateTime = mappedMonth;
        mappedShortcut.hidden = false;
    };
    displayed = null;
    layer.clearLayers();
    drawDailyYear(selection);
    messages('Checking spatial coverage.');
    try {
        const index = await manifest();
        if (revision !== renderVersion) return;
        renderMapDates(index,region,month);
        const mode = element('spatial-layer').value;
        const focusMonth = mode === 'difference' ? periods.b1 : month;
        const entry = index[region+':'+focusMonth];
        const mapped = Object.values(index).filter(item => item.region === region);
        const gridOnly = entry?.kind === 'grid' || (mapped.length > 0 && mapped.every(item => item.kind === 'grid'));
        element('aoi-grid-note').hidden = !gridOnly;
        element('aoi-draw').disabled = gridOnly;
        element('aoi-import-button').disabled = gridOnly;
        element('aoi-edit').disabled = gridOnly || !savedGeometry;
        const mapMetric = element('map-grid-metric').value === 'cell_days' ? 'cell_days' : metric;
        const opts = {platforms,otherPlatforms:[],product,metric:mapMetric,day:selectedDate};
        const geometry = savedGeometry;
        const expectation = mode === 'overlap' ? [...new Set(['Terra','Aqua',comparison])] : platforms;
        const covers = item => item && sameBounds(item.bounds,bounds) && expectation.length &&
            expectation.every(platform => item.products.includes(platform+':'+product));
        if (!covers(entry)) {
            messages('No mapped data for this selection. Monthly calendar values remain available when reported.');
            const available = mapped.filter(item => sameBounds(item.bounds,bounds)).sort((a,b) => b.month.localeCompare(a.month))[0];
            if (available && available.month !== month && mode !== 'difference') showMappedMonth(available.month);
            return;
        }
        if (gridOnly && geometry) {
            messages('Clear the custom polygon to view the full study rectangle grid.');
            return;
        }
        if (gridOnly && selectedDate && mode !== 'difference') {
            messages('This map has a monthly grid. Choose the whole month to see it.');
            showMappedMonth(month);
            return;
        }
        const degrees = gridDegrees(entry);
        const displayPlatforms = mode === 'overlap' ? expectation : platforms;
        const sourceStatus = entry.reconciliation.status === 'matched' ? 'Reconciled with the monthly Parquet.' :
            'Separate source snapshot. Calendar aggregates and this map may differ.';
        const mapTitle = entry.kind === 'grid' ? degrees+'° hotspot grid' : 'Raw detections';
        element('spatial-provenance').textContent = sourceStatus + ' '+mapTitle+' · '+product.toUpperCase()+' · '+displayPlatforms.join(' + ')+
            ' · '+mapMetric.replace('_',' ')+' · '+(mode === 'difference' ? periods.a0+'…'+periods.a1+' vs '+periods.b0+'…'+periods.b1 : selectedDate ?? month)+' UTC.';
        const link = element('spatial-shard');
        link.href = '/data/spatial/' + (entry.file ?? 'index.json');
        link.textContent = entry.kind === 'grid' ? 'Download gridded extract' : entry.file ? 'Download source extract' : 'Download source shard inventory';
        link.hidden = false;
        let result;
        let sources = [entry];
        if (mode === 'difference') {
            const a = periodMonths(periods.a0,periods.a1), b = periodMonths(periods.b0,periods.b1);
            if (!a.length || a.length !== b.length ||
                a.map(m=>m.slice(5)).sort().join() !== b.map(m=>m.slice(5)).sort().join() ||
                [...a,...b].some(m=>m >= partialMonth || !covers(index[region+':'+m]) || gridDegrees(index[region+':'+m]) !== degrees ||
                    index[region+':'+m].reconciliation.status !== 'matched')) {
                messages('A/B difference requires reconciled maps at the same resolution for every corresponding month in two equally scoped periods.');
                return;
            }
            async function analyzePeriod(months) {
                const results = [];
                for (const m of months) results.push(await request(index[region+':'+m],geometry,{...opts,day:null}));
                return combineGrids(results);
            }
            sources = [...new Set([...a,...b])].map(m => index[region+':'+m]);
            const left = await analyzePeriod(a), right = await analyzePeriod(b);
            result = {grid:[...new Set([...left.keys(),...right.keys()])].map(key => ({
                ...(left.get(key) ?? right.get(key)),value:(right.get(key)?.value ?? 0)-(left.get(key)?.value ?? 0),
            }))};
        } else {
            if (mode === 'overlap') {
                opts.platforms = ['Terra','Aqua'];
                opts.otherPlatforms = [comparison];
            }
            result = await request(entry,geometry,opts);
        }
        if (revision !== renderVersion) return;
        const density = element('map-density').checked && mode !== 'overlap';
        const grid = density ? result.grid.map(cell => ({...cell,value:cell.value == null ? null : cell.value/cellArea(cell.y,degrees)})) : result.grid;
        paintGrid(grid,mode,degrees);
        displayed = {grid,mode,degrees,metric:density ? mapMetric+'_per_km2' : mapMetric,product,platforms:[...opts.platforms,...opts.otherPlatforms],month,region,
            day:selectedDate,geometry,periods:mode === 'difference' ? periods : null,sourceRevision:[...new Set(sources.map(source => source.sourceRevision))].join(';'),sourceFileSha256:sources.flatMap(hashes).join(';')};
        element('spatial-grid-export').disabled = !grid.length;
        if (result.days) drawSpatialTime(result,month);
        messages(grid.length ? number.format(grid.length)+' cells in the retrieved extract.' :
            'No detections in the filtered extract. Observation opportunity remains unverified.');
    } catch (error) {
        if (revision === renderVersion) messages(error.message);
    }
}

function download(content,name,type) {
    const url = URL.createObjectURL(new Blob([content],{type}));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),2000);
}

export function bindSpatial(refresh, openExtract, selectDay) {
    element('aoi-draw').onclick = startDrawing;
    element('aoi-edit').onclick = editGeometry;
    element('aoi-undo').onclick = () => {
        points?.pop();
        element('aoi-finish').disabled = points.length < 3;
        element('aoi-undo').disabled = !points.length;
        drawDraft();
    };
    element('aoi-finish').onclick = () => {
        if (!draftGeometry && (!points || points.length < 3)) return;
        try { updateGeometry(parseAOI(draftGeometry ?? {type:'Polygon',coordinates:[[...points,points[0]]]},state.bounds)); }
        catch (error) {messages(error.message);}
    };
    element('aoi-import-button').onclick = () => element('aoi-import').click();
    element('aoi-import').onchange = async event => {
        const input = event.target, file = input.files[0];
        if (!file) return;
        const status = element('aoi-import-status'), region = regionKey;
        status.hidden = false;
        try {
            if (file.size > 200_000) throw new Error('Choose a GeoJSON file of at most 200 KB.');
            const contents = await file.text();
            if (region !== regionKey || !state) throw new Error('The study area changed. Select the file again.');
            updateGeometry(parseAOI(JSON.parse(contents),state.bounds));
            status.textContent = 'Imported '+file.name;
        } catch (error) {status.textContent = error.message;}
        finally {input.value = '';}
    };
    element('aoi-export').onclick = () => download(JSON.stringify(savedGeometry,null,2),regionKey+'-aoi.geojson','application/geo+json');
    element('aoi-clear').onclick = () => {
        element('aoi-import-status').hidden = true;
        updateGeometry(null);
    };
    element('spatial-layer').onchange = refresh;
    element('spatial-viirs').onchange = refresh;
    element('map-grid-metric').onchange = refresh;
    element('map-density').onchange = refresh;
    element('spatial-days').onclick = event => {
        const target = event.target.closest('[data-day]');
        if (!target) return;
        selectDay(target.dataset.day || null);
    };
    element('daily-year-grid').onclick = event => {
        const date = event.target.closest('[data-year-day]')?.dataset.yearDay;
        if (date) selectDay(date);
    };
    element('daily-year-grid').onkeydown = event => {
        const date = event.target.dataset.yearDay;
        const shift = {ArrowLeft:-7,ArrowRight:7,ArrowUp:-1,ArrowDown:1}[event.key];
        if (!date || !shift) return;
        event.preventDefault();
        const initial = new Date(date+'T00:00:00Z').getTime();
        for (let offset=shift;Math.abs(offset)<=366;offset+=shift) {
            const nextDate = new Date(initial+offset*86400000).toISOString().slice(0,10);
            if (nextDate.slice(0,4) !== date.slice(0,4)) break;
            const next = element('daily-year-grid').querySelector('[data-year-day="'+nextDate+'"]');
            if (!next) continue;
            event.target.tabIndex = -1;
            next.tabIndex = 0;
            next.focus();
            break;
        }
    };
    element('spatial-grid-export').onclick = () => {
        if (!displayed) return;
        const {grid,...metadata} = displayed;
        const header = ['grid_west','grid_south','value','overlap','region','month','product','platforms','metric','day','area_geojson','periods','source_revision','source_sha256','cell_degrees'];
        const encode = value => '"'+String(value ?? '').replaceAll('"','""')+'"';
        const rows = grid.map(cell => [cell.x*metadata.degrees,cell.y*metadata.degrees,metadata.mode === 'overlap' ? null : cell.value,metadata.mode === 'overlap' ? cell.category : null,
            metadata.region,metadata.month,metadata.product,metadata.platforms.join('+'),metadata.metric,metadata.day,
            metadata.geometry ? JSON.stringify(metadata.geometry) : null,metadata.periods ? JSON.stringify(metadata.periods) : null,
            metadata.sourceRevision,metadata.sourceFileSha256,metadata.degrees]);
        download([header,...rows].map(row => row.map(encode).join(',')).join('\r\n'),metadata.region+'-'+metadata.month+'-grid.csv','text/csv');
    };
    const changeMappedMonth = async month => {
        const region = state?.region;
        if (!region || !month) return;
        try {
            const index = await manifest();
            const entry = index[region+':'+month];
            if (entry && state?.region === region) openExtract(entry);
        } catch (error) {messages(error.message);}
    };
    element('spatial-dates').onchange = event => changeMappedMonth(event.target.value);
    element('mapped-month-shortcut').onclick = event => changeMappedMonth(event.currentTarget.dataset.month);
}
