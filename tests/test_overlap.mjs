import assert from 'node:assert/strict';
import test from 'node:test';
import {overlapCells, overlapCellCSV} from '../web/model.mjs';

test('overlap classifies presence and deduplicates occupied days by product', () => {
    const record = (product, longitude, date_utc) => ({product, longitude, date_utc, latitude:-20});
    const m = 'MODIS_SP', v = 'VIIRS_NOAA20_SP';
    const rows = [
        record(m,-56,'2024-09-01'), record(m,-56,'2024-09-01'),
        record(v,-56,'2024-09-02'), record(m,-55,'2024-09-02'),
        record(v,-54,'2024-09-03'), record('MODIS_NRT',-54,'2024-09-04'),
    ];
    const cells = overlapCells(rows, 'sp');
    assert.deepEqual(cells.map(row => row.category), ['both','MODIS-only','VIIRS-only']);
    assert.deepEqual(cells.map(row => [row.modis,row.viirs]), [[1,1],[1,0],[0,1]]);
    const csv = overlapCellCSV(rows,{region:'pantanal',mode:'sp',from:'2024-09-01',to:'2024-09-30'},'example');
    assert.match(csv, /"modis_occupied_days","viirs_occupied_days"/);
    assert.match(csv, /"both","1","1","example"/);
});
