import assert from 'node:assert/strict';
import test from 'node:test';
import {parseAOI, isInside, analyzeGrid, analyzePoints, mergeSpatialResults} from '../web/spatial-analysis.mjs';

const bounds = [-10,-10,10,10];
const square = (w,s,e,n) => [[w,s],[e,s],[e,n],[w,n],[w,s]];

test('polygons enforce WGS84 study-area bounds, preserve holes and exclude edges', () => {
    const geo = parseAOI({
        type:'MultiPolygon', coordinates:[[square(-9,-9,-1,-1),square(-7,-7,-4,-4)],[square(1,1,4,4)]]
    },bounds);
    assert.equal(isInside(geo,[-8,-8]),true);
    assert.equal(isInside(geo,[-5,-5]),false);
    assert.equal(isInside(geo,[-7,-7]),false);
    assert.equal(isInside(geo,[1,2]),false);
    assert.equal(isInside(geo,[2,2]),true);
    assert.throws(() => parseAOI({type:'Polygon',coordinates:[square(-11,-9,-1,-1)]},bounds),/study area/);
    assert.throws(() => parseAOI({type:'Polygon',coordinates:[[[0,0],[2,2],[0,2],[2,0],[0,0]]]},bounds),/crosses/);
    assert.throws(() => parseAOI({type:'MultiPolygon',coordinates:[[square(1,1,3,3)],[square(2,2,4,4)]]},bounds),/overlap/);
});

test('grid uses distinct occupied days, raw platforms, product class and exact polygon filtering', () => {
    const point = (date,longitude,platform,product='sp',frp=4) =>
        [date,longitude,1,'FIRMS',platform,product,'D',12,frp,null];
    const rows = [
        point('2024-09-01',1.009,'Terra'),point('2024-09-01',1.010,'Terra'),
        point('2024-09-02',1.011,'Terra'),point('2024-09-02',1.012,'NOAA-20'),
        point('2024-09-02',1.012,'Terra','nrt'),point('2024-09-01',3.011,'Terra'),
    ];
    const shape=parseAOI({type:'Polygon',coordinates:[square(0,0,2,2)]},bounds);
    const options={platforms:['Terra'],otherPlatforms:['NOAA-20'],product:'sp',metric:'cell_days'};
    const output=analyzePoints(rows,shape,options);
    assert.equal(output.count,3);
    assert.equal(output.frp,12);
    assert.deepEqual(output.grid,[{x:20,y:20,value:2,category:'both'}]);
    assert.deepEqual(output.days,[['2024-09-01',2],['2024-09-02',1]]);
    assert.equal(analyzePoints(rows,shape,{...options,day:'2024-09-02'}).grid[0].value,1);
});

test('compact monthly grid merges distinct days and preserves source product and sensor presence', () => {
    const cells = {
        'Terra:sp': [[-4,5,7,12,0b011],[-3,5,1,null,0b001]],
        'Aqua:sp': [[-4,5,6,3,0b110]],
        'NOAA-20:sp': [[-4,5,8,19,0b111],[2,5,11,4,0b010]],
        'NOAA-20:nrt': [[-3,5,10,6,0b011]],
    };
    const options = {platforms:['Terra','Aqua'],otherPlatforms:['NOAA-20'],product:'sp'};
    const days = analyzeGrid(cells,{...options,metric:'cell_days'}).grid;
    assert.deepEqual(days,[
        {x:-4,y:5,value:3,category:'both'},
        {x:-3,y:5,value:1,category:'MODIS only'},
        {x:2,y:5,value:0,category:'VIIRS only'},
    ]);
    assert.deepEqual(analyzeGrid(cells,{...options,metric:'frp_sum'}).grid.map(cell => cell.value),[15,null,null]);
    assert.deepEqual(analyzeGrid(cells,{...options,metric:'n'}).grid.map(cell => cell.value),[13,1,0]);
});

test('disjoint weekly shards preserve monthly distinct days and cross-week overlap', () => {
    const row = (day,platform) => [day,1,1,'FIRMS',platform,'sp','D',12,4,null];
    const early = [row('2024-09-01','Terra'),row('2024-09-01','Terra')];
    const late = [row('2024-09-19','Terra'),row('2024-09-20','NOAA-20')];
    const options = {platforms:['Terra'],otherPlatforms:['NOAA-20'],product:'sp',metric:'cell_days'};
    const parts = [early,late].map(points => analyzePoints(points,null,options));
    assert.deepEqual(mergeSpatialResults(parts),analyzePoints([...early,...late],null,options));
});
