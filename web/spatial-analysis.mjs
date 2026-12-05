const EPSILON = 1e-10;
const cross = ([ax,ay],[bx,by],[px,py]) => (bx-ax)*(py-ay)-(by-ay)*(px-ax);
const same = (a,b) => a[0] === b[0] && a[1] === b[1];
const within = (value,a,b) => value >= Math.min(a,b)-EPSILON && value <= Math.max(a,b)+EPSILON;
const onSegment = (p,a,b) => Math.abs(cross(a,b,p)) <= EPSILON && within(p[0],a[0],b[0]) && within(p[1],a[1],b[1]);

function crosses(a,b,c,d) {
    if (onSegment(a,c,d) || onSegment(b,c,d) || onSegment(c,a,b) || onSegment(d,a,b)) return true;
    return cross(a,b,c)*cross(a,b,d) < 0 && cross(c,d,a)*cross(c,d,b) < 0;
}

function ringsCross(a,b) {
    return a.slice(1).some((end,i) => b.slice(1).some((other,j) => crosses(a[i],end,b[j],other)));
}

// Returns 1 inside, 0 outside and -1 on the boundary, matching the strict source filter.
function ringLocation(point,ring) {
    const [x,y] = point;
    let inside = false;
    for (let i=1;i<ring.length;i++) {
        const a = ring[i-1], b = ring[i];
        if (onSegment(point,a,b)) return -1;
        if ((a[1]>y)!==(b[1]>y) && x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]) inside = !inside;
    }
    return inside ? 1 : 0;
}

function polygonContains(polygon,point) {
    return ringLocation(point,polygon[0]) === 1 && polygon.slice(1).every(hole => ringLocation(point,hole) === 0);
}

export function parseAOI(input,bounds) {
    const geo = input?.type === 'Feature' ? input.geometry : input;
    const polygons = geo?.type === 'Polygon' ? [geo.coordinates] : geo?.type === 'MultiPolygon' ? geo.coordinates : null;
    if (!Array.isArray(polygons) || !polygons.length) throw new Error('Provide a WGS84 Polygon or MultiPolygon.');
    const [w,s,e,n] = bounds;
    let vertices = 0;
    for (const [index,polygon] of polygons.entries()) {
        if (!Array.isArray(polygon) || !polygon.length) throw new Error('Polygon has no rings.');
        for (const [r,ring] of polygon.entries()) {
            if (!Array.isArray(ring) || ring.length < 4) throw new Error('A ring needs at least three vertices and a closing point.');
            vertices += ring.length;
            if (vertices > 1200) throw new Error('Simplify the AOI to at most 1,200 vertices.');
            for (const point of ring) {
                if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) ||
                    point[0] < w || point[0] > e || point[1] < s || point[1] > n) {
                    throw new Error('WGS84 coordinates must lie within the displayed study area for this data extract.');
                }
            }
            if (!same(ring[0],ring.at(-1))) throw new Error('The polygon ring must close.');
            let area = 0;
            const sides = ring.length - 1;
            for (let i=0;i<sides;i++) {
                if (same(ring[i],ring[i+1])) throw new Error('The polygon has a zero-length edge.');
                area += cross([0,0],ring[i],ring[i+1]);
                for (let j=i+2;j<sides;j++) {
                    if (i === 0 && j === sides-1) continue;
                    if (crosses(ring[i],ring[i+1],ring[j],ring[j+1])) throw new Error('A polygon ring crosses itself.');
                }
            }
            if (Math.abs(area) <= EPSILON) throw new Error('The polygon ring has no area.');
            if (r && (ringLocation(ring[0],polygon[0]) !== 1 || ringsCross(ring,polygon[0]))) {
                throw new Error('Holes must be strictly inside their polygon.');
            }
            for (let j=1;j<r;j++) {
                if (ringsCross(ring,polygon[j]) || ringLocation(ring[0],polygon[j]) || ringLocation(polygon[j][0],ring)) {
                    throw new Error('Polygon holes overlap or touch.');
                }
            }
        }
        for (let i=0;i<index;i++) {
            const previous = polygons[i];
            if (polygon.some(ring => previous.some(other => ringsCross(ring,other))) ||
                polygonContains(previous,polygon[0][0]) || polygonContains(polygon,previous[0][0])) {
                throw new Error('MultiPolygon parts overlap or touch.');
            }
        }
    }
    return {type:'MultiPolygon',coordinates:polygons};
}

export function isInside(geometry,point) {
    return !geometry || geometry.coordinates.some(polygon => polygonContains(polygon,point));
}

const gridCell = coordinate => Math.floor(Number((coordinate / .05).toFixed(9)));
const terrestrial = new Set(['Aqua','Terra']);

export function analyzePoints(points, geometry, options) {
    const {platforms, otherPlatforms = [], product, metric, day} = options;
    const cells = new Map(), days = new Map(), hourly = new Map();
    let count = 0, sumFRP = 0, frpN = 0;
    for (const point of points) {
        const [time,lon,lat,,platform,quality,,solar,frp] = point;
        if (quality !== product || (!platforms.includes(platform) && !otherPlatforms.includes(platform))) continue;
        const date = time.slice(0,10);
        if (!isInside(geometry,[lon,lat])) continue;
        const primary = platforms.includes(platform);
        if (primary) {
            days.set(date,(days.get(date) ?? 0)+1);
            if (solar != null) {
                const weekday = (new Date(date + 'T12:00:00Z').getUTCDay()+6)%7;
                const key = Math.floor(solar) * 7 + weekday;
                hourly.set(key,(hourly.get(key) ?? 0)+1);
            }
        }
        if (day && date !== day) continue;
        const x = gridCell(lon), y = gridCell(lat), id = x+':'+y;
        if (!cells.has(id)) cells.set(id,{x,y,count:0,frp:0,frpN:0,days:new Set(),modis:false,viirs:false});
        const cell = cells.get(id);
        cell[terrestrial.has(platform) ? 'modis' : 'viirs'] = true;
        if (primary) {
            cell.count++;
            cell.days.add(date);
            count++;
            if (frp != null) { cell.frp += frp; cell.frpN++; sumFRP += frp; frpN++; }
        }
    }
    const grid = [...cells.values()].map(cell => ({x:cell.x,y:cell.y,
        value:metric === 'cell_days' ? cell.days.size : metric === 'frp_sum' ? (cell.frpN ? cell.frp : null) : cell.count,
        category:cell.modis && cell.viirs ? 'both' : cell.modis ? 'MODIS only' : 'VIIRS only'}));
    return {count,frp:frpN ? sumFRP : count ? null : 0,grid,days:[...days].sort(),hourly:[...hourly]};
}

export function analyzeGrid(byPlatform, options) {
    const {platforms,otherPlatforms = [],product,metric} = options;
    const cells = new Map();
    const selected = new Set(platforms);
    for (const platform of new Set([...platforms,...otherPlatforms])) {
        for (const [x,y,count,frp,days] of byPlatform[platform+':'+product] ?? []) {
            const key = x+':'+y;
            if (!cells.has(key)) cells.set(key,{x,y,count:0,frp:null,days:0,modis:false,viirs:false});
            const cell = cells.get(key);
            cell[terrestrial.has(platform) ? 'modis' : 'viirs'] = true;
            if (!selected.has(platform)) continue;
            cell.count += count;
            if (frp != null) cell.frp = (cell.frp ?? 0) + frp;
            cell.days |= days;
        }
    }
    const dayCount = mask => {
        let count = 0;
        for (; mask; mask &= mask-1) count++;
        return count;
    };
    return {grid:[...cells.values()].map(cell => ({x:cell.x,y:cell.y,
        value:metric === 'cell_days' ? dayCount(cell.days) : metric === 'frp_sum' ? cell.frp : cell.count,
        category:cell.modis && cell.viirs ? 'both' : cell.modis ? 'MODIS only' : 'VIIRS only'}))};
}

export function mergeSpatialResults(results) {
    const cells = new Map(), days = new Map(), hours = new Map();
    let count = 0, frp = null;
    const add = (target,source) => {
        for (const [key,value] of source) target.set(key,(target.get(key) ?? 0)+value);
    };
    for (const result of results) {
        count += result.count;
        if (result.frp != null && result.count > 0) frp = (frp ?? 0) + result.frp;
        add(days,result.days);
        add(hours,result.hourly);
        for (const cell of result.grid) {
            const key = cell.x+':'+cell.y;
            if (!cells.has(key)) {cells.set(key,cell); continue;}
            const previous = cells.get(key);
            if (cell.value != null) previous.value = (previous.value ?? 0) + cell.value;
            if (cell.category !== previous.category) previous.category = 'both';
        }
    }
    return {count,frp:count ? frp : 0,grid:[...cells.values()],days:[...days].sort(),hourly:[...hours]};
}
