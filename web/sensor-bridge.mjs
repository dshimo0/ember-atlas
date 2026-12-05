const platforms = ['Suomi-NPP', 'NOAA-20'];
const colors = {'Suomi-NPP':'#008375', 'NOAA-20':'#9c501d'};
const dateIndex = date => Number(date.slice(0,4))*12+Number(date.slice(5));
const fmt = new Intl.NumberFormat('en',{maximumFractionDigits:1});
const compact = new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1});
const pct = new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:1});
const numeric = value => value == null ? 'n/a' : fmt.format(value);
const percent = value => value == null ? 'n/a' : pct.format(value);
const resultCells = result => [percent(result?.wape), numeric(result?.mae), percent(result?.bias), percent(result?.peakBias)];
const text = (x,y,value,align='start') => '<text x="'+x+'" y="'+y+'" text-anchor="'+align+'">'+value+'</text>';

function coverageChart(coverage) {
    const tracks = [
        ['Observed MODIS SP', coverage.observed, '#185779', 29],
        ['Converted VIIRS SP', coverage.converted, '#008375', 52],
        ['Separate NRT rows', coverage.nrt, '#a65b29', 75]
    ];
    const dates = [...coverage.observed,...coverage.converted,...coverage.missing].sort();
    const x = date => 160 + (dateIndex(date)-dateIndex(dates[0]))*705/dates.length;
    const width = 705/dates.length;
    const bars = tracks.map(([label,months,color,y]) =>
        text(148,y+11,label,'end')+'<rect x="160" y="'+y+'" width="705" height="13" rx="2" fill="#e4eaee"/>'+
        months.map(date => '<rect x="'+x(date)+'" y="'+y+'" width="'+width+'" height="13" fill="'+color+'"><title>'+date+' · '+label+'</title></rect>').join('')
    ).join('');
    const years = dates.filter(date => date.endsWith('-01') && Number(date.slice(0,4))%5===0);
    return '<svg class="chart" viewBox="0 0 885 110" role="img" aria-label="Monthly observed MODIS SP, converted VIIRS SP and separate NRT availability">'+
        bars+years.map(date => text(x(date),104,date.slice(0,4))).join('')+'</svg>';
}

function replayChart(results, unit) {
    const rows = results.find(result => result?.rows?.length)?.rows;
    if (!rows) return '';
    const max = Math.max(1,...results.flatMap(result => result?.rows?.flatMap(row => [row[1],row[3]]) ?? []));
    const first = dateIndex(rows[0][0]), last = dateIndex(rows.at(-1)[0]);
    const x = date => 76 + 780 * (dateIndex(date)-first)/Math.max(1,last-first);
    const y = value => 172 - value*138/max;
    const ticks = [0,.25,.5,.75,1].map(fraction => {
        const v = fraction*max;
        return '<line class="baseline" x1="76" x2="856" y1="'+y(v)+'" y2="'+y(v)+'"/>'+
            text(70,y(v)+4,compact.format(v),'end');
    }).join('');
    const plot = (items, column, color, label) => {
        let path = '';
        let previous = -2;
        const points = items.map(row => {
            const [date] = row;
            const index = dateIndex(date);
            path += (index === previous+1 ? 'L' : 'M')+x(date).toFixed(1)+' '+y(row[column]).toFixed(1);
            previous = index;
            return '<circle fill="'+color+'" cx="'+x(date)+'" cy="'+y(row[column])+'" r="2.6"><title>'+
                date+' · '+label+': '+numeric(row[column])+'</title></circle>';
        }).join('');
        return '<path d="'+path+'" fill="none" stroke="'+color+'" stroke-width="1.4"/>'+points;
    };
    const traces = results.map((result,index) => result?.rows ?
        plot(result.rows,3,colors[platforms[index]],platforms[index]+' converted') : '').join('');
    return '<svg class="chart" viewBox="0 0 885 204" role="img" aria-label="Held-out monthly MODIS observations and both VIIRS estimates on the MODIS scale">'+
        text(76,15,unit)+ticks+plot(rows,1,'#203b59','Observed MODIS')+traces+
        text(76,195,rows[0][0])+text(856,195,rows.at(-1)[0],'end')+'</svg>';
}

export function mountSensorBridge(root, bridge, regions, table, requested) {
    const region = root.querySelector('#bridge-region');
    const metric = root.querySelector('#bridge-metric');
    const result = root.querySelector('#bridge-result');
    const download = root.querySelector('#bridge-download');
    const reference = root.querySelector('#bridge-calendar');
    for (const [id,[label]] of Object.entries(regions)) region.add(new Option(label,id));
    region.value = Object.hasOwn(bridge.regions,requested) ? requested : 'pantanal';
    const selectMetric = () => {
        metric.value = bridge.regions[region.value].referenceMetric ?? 'n';
    };
    const rowsFor = (id,measure) => platforms.map(platform => bridge.regions[id].evaluation[platform][measure]);
    const render = () => {
        const id = region.value, measure = metric.value;
        const {coverage} = bridge.regions[id];
        const evaluations = rowsFor(id,measure);
        const unit = metric.selectedOptions[0].textContent;
        const summaries = evaluations.flatMap((value,index) => {
            const name = platforms[index];
            if (!value.rows) return [[name, value.status, value.trainN, value.testN, 'n/a', 'n/a','n/a','n/a','n/a']];
            return [[name,'Unadjusted',value.trainN,value.testN,'—',...resultCells(value.raw)],
                [name,'Converted',value.trainN,value.testN,value.withinRange,...resultCells(value.converted)]];
        });
        const months = evaluations.flatMap((value,index) => (value.rows ?? []).map(([date,modis,raw,estimate,inRange]) =>
            [date,platforms[index],numeric(modis),numeric(raw),numeric(estimate),inRange ? 'Within' : 'Outside']));
        const fits = evaluations.map((value,index) => value.factor == null ? '' :
            '<li>'+platforms[index]+' · '+value.trainFirst+'–'+value.trainLast+' · factor '+value.factor.toFixed(4)+'</li>').join('');
        reference.href = '/?'+new URLSearchParams({region:id,panel:'calendar',series:'reference',
            ...(coverage.observed.length ? {month:coverage.observed.at(-1)} : {})});
        download.disabled = !months.length;
        result.innerHTML = '<dl class="bridge-counts">'+[
            ['Observed MODIS SP',coverage.observed.length],['Converted VIIRS SP',coverage.converted.length],
            ['Reference months without a value',coverage.missing.length],['Months with separate NRT rows',coverage.nrt.length]
        ].map(([label,count]) => '<div><dt>'+label+'</dt><dd>'+numeric(count)+'</dd></div>').join('')+'</dl>'+
            coverageChart(coverage)+
            '<p>Grey sections show missing rows in each track. The NRT track can overlap SP and is not part of the reference curve.</p>'+
            '<h4>Temporal replay · held-out comparison</h4>'+
            '<p>Each scalar was fixed before the test period and evaluated against the same Terra + Aqua SP months from 2023 onward. WAPE measures absolute error relative to the total MODIS reference. Points outside the training range are diagnostic only.</p>'+
            '<ul>'+fits+'</ul>'+
            '<div class="scroll">'+table(['VIIRS platform','Series','Train months','Test months','Within training range','WAPE','MAE','Signed bias','Peak bias'],summaries)+'</div>'+
            '<p class="pitch-legend"><span>● Observed MODIS</span><span class="bridge-snpp">● Converted Suomi-NPP</span><span class="bridge-noaa">● Converted NOAA-20</span></p>'+
            replayChart(evaluations,unit)+
            '<h4>Matched values and range checks</h4><div class="scroll long-table">'+
            table(['UTC month','VIIRS platform','Observed MODIS','Native VIIRS','Converted VIIRS','VIIRS predictor range'],months)+'</div>';
    };
    region.onchange = () => {
        selectMetric();
        render();
    };
    metric.onchange = render;
    download.onclick = () => {
        const id = region.value, measure = metric.value;
        const rows = [['region','utc_month','metric','viirs_platform','product','modis_terra_aqua','viirs_unadjusted','viirs_on_modis_scale','within_training_range','training_factor','source_monthly_sha256']];
        rowsFor(id,measure).forEach(({rows:values,factor},index) => {
            for (const [date,modis,raw,estimate,inRange] of values ?? []) {
                rows.push([id,date,measure,platforms[index],'SP',modis,raw,estimate,inRange,factor,bridge.regions[id].sourceSha256]);
            }
        });
        const blob = new Blob([rows.map(row => row.join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'ember-atlas-'+id+'-'+measure+'-sensor-bridge.csv';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url),2000);
    };
    selectMetric();
    render();
}
