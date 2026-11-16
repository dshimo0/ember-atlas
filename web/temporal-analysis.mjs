const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fmt = new Intl.NumberFormat('en', {maximumFractionDigits:1});
const show = value => value == null ? 'n/a' : fmt.format(value);
const percentage = value => value == null ? 'n/a' : (value * 100).toFixed(1) + '%';

export function quantile(values, fraction) {
    if (!values.length) return null;
    const sorted = [...values].sort((a,b) => a-b);
    const position = fraction * (sorted.length - 1);
    const floor = Math.floor(position);
    return sorted[floor] + (sorted[Math.ceil(position)] - sorted[floor]) * (position-floor);
}

export function seasonality(series, year) {
    return months.map((label,index) => {
        const suffix = String(index + 1).padStart(2,'0');
        const current = series.find(row => row.item.month === year + '-' + suffix);
        const regime = current?.value != null ? current : [...series].reverse().find(row =>
            row.item.month < year + '-01' && row.item.month.endsWith('-' + suffix) &&
            row.value != null && row.item.coverage !== 'partial');
        const baseline = series.filter(row => row.item.month < year + '-01' && row.item.month.endsWith('-' + suffix) &&
            row.value != null && row.item.coverage !== 'partial' && row.source === regime?.source && row.composition === regime?.composition);
        const values = baseline.map(row => row.value);
        return {label, current:current?.value, n:values.length,
            median:values.length >= 5 ? quantile(values,.5) : null,
            low:values.length >= 5 ? quantile(values,.1) : null,
            high:values.length >= 5 ? quantile(values,.9) : null};
    });
}

export function summarizeYears(series) {
    return [...Map.groupBy(series, row => row.item.month.slice(0,4))].map(([year,rows]) => {
        const comparable = rows.filter(row => row.value != null && row.item.coverage !== 'partial');
        const sources = new Set(comparable.map(row => row.source + ':' + row.composition));
        return {year, present:comparable.length,
            total:comparable.length === 12 && sources.size === 1 ? comparable.reduce((sum,row) => sum+row.value,0) : null};
    });
}

const chart = (title, body, height=225) =>
    '<svg class="chart" viewBox="0 0 720 '+height+'" role="img" aria-label="'+title+'">'+body+'</svg>';
const axis = (x,y,label,anchor='middle') =>
    '<text x="'+x+'" y="'+y+'" text-anchor="'+anchor+'">'+label+'</text>';
const bar = (x,y,width,height,cls,label) =>
    '<rect class="'+cls+'" x="'+x+'" y="'+y+'" width="'+width+'" height="'+Math.max(0,height)+'"><title>'+label+'</title></rect>';

export function drawAnalytics(series, year, table) {
    const seasonal = seasonality(series, year);
    const seriesTop = Math.max(1,...seasonal.flatMap(m => [m.current ?? 0,m.high ?? 0]));
    const scale = value => 168 - value * 145 / seriesTop;
    const seasonalSvg = seasonal.map((month,i) => {
        const x = 42 + i*57;
        let marks = axis(x,195,month.label);
        if (month.median != null) {
            marks += bar(x-16,scale(month.high),32,scale(month.low)-scale(month.high),'season-band',
                month.label+' · historical 80% range '+show(month.low)+'–'+show(month.high));
            marks += bar(x-16,scale(month.median),32,2,'observed','Median '+show(month.median));
        }
        if (month.current != null) {
            marks += '<circle class="selected-point" cx="'+x+'" cy="'+scale(month.current)+'" r="4"><title>Selected year '+show(month.current)+'</title></circle>';
        }
        return marks;
    }).join('');
    const years = summarizeYears(series);
    const maxAnnual = Math.max(1,...years.map(row => row.total ?? 0));
    const annualSvg = years.map((row,i) => {
        const x = 17+i*686/years.length;
        const h = row.total == null ? 0 : 145*row.total/maxAnnual;
        return bar(x,165-h,Math.max(4,650/years.length),h,'observed',row.year+' · '+show(row.total)) +
            (i % Math.ceil(years.length/7) === 0 ? axis(x,190,row.year,'start') : '');
    }).join('');
    const data = series.filter(row => row.value != null && row.item.coverage !== 'partial').map(row => row.value);
    const maxDistribution = Math.max(1,...data), binCount = 10;
    const bins = Array(binCount).fill(0);
    data.forEach(value => { bins[Math.min(binCount-1, Math.floor(value / maxDistribution * binCount))]++; });
    const maxBin = Math.max(1,...bins);
    const distributionSvg = bins.map((count,index) => {
        const x = 12 + index*70, h = 145*count/maxBin;
        return bar(x,165-h,62,h,'observed',show(index*maxDistribution/binCount)+'–'+show((index+1)*maxDistribution/binCount)+': '+count+' months');
    }).join('') + axis(12,190,'0','start') + axis(709,190,show(maxDistribution),'end');
    return '<h3>Selected year and historical seasonal range</h3><p>Circles show the selected year. The shaded range and median use earlier years with the same source and platform composition.</p>' +
        chart('Selected year and historical seasonal range', seasonalSvg, 206) +
        '<details><summary>View seasonal values</summary>'+table(['Month','Selected year','Historical median','Low','High','Earlier years'],seasonal.map(row => [row.label,show(row.current),show(row.median),show(row.low),show(row.high),row.n]))+'</details>' +
        '<h3>Annual totals</h3><p>Totals require all calendar months in the same source regime. Retrieval completeness is shown separately.</p>' +
        chart('Annual totals for the selected study area', annualSvg, 204) +
        '<details><summary>View annual coverage</summary>'+table(['Year','Total','Months supplied'],years.map(row => [row.year,show(row.total),row.present]))+'</details>' +
        '<h3>Distribution of monthly activity</h3><p>Bars count months in each value range for the selected series.</p>' +
        chart('Histogram of nonpartial monthly values', distributionSvg, 202) +
        '<details><summary>View histogram bins</summary>'+table(['Lower bound','Upper bound','Months'],bins.map((count,i) => [show(i*maxDistribution/binCount),show((i+1)*maxDistribution/binCount),count]))+'</details>';
}

export function forecastTable(data, table) {
    if (!data) return '<p>Forecast evaluation is unavailable.</p>';
    const rows = data.map(({horizon,exploratory,verified,prediction}) => [
        horizon, exploratory.testN, percentage(exploratory.baselineWape),percentage(exploratory.modelWape),
        verified.testN, prediction ? prediction.month : 'Withheld', prediction ? show(prediction.value) : 'n/a',
        prediction ? show(prediction.lo)+' to '+show(prediction.hi) : 'n/a'
    ]);
    const points = data.flatMap(row => row.prediction ? [row.prediction] : []);
    const maximum = Math.max(1,...points.map(point => point.hi));
    const y = value => 168-145*value/maximum;
    const plot = points.length ? chart('Test-qualified predictions and empirical ranges',points.map((point,index) => {
        const x = 80+index*216;
        return bar(x-16,y(point.hi),32,y(point.lo)-y(point.hi),'season-band',show(point.lo)+'–'+show(point.hi))+
            bar(x-16,y(point.value),32,2,'observed','Forecast '+show(point.value))+
            axis(x,192,point.month+' (origin '+point.origin+')','start');
    }).join(''),208) : '<p>No forecast is eligible for display. The historical seasonal range remains available above.</p>';
    return plot + '<p>Suomi-NPP SP counts. The exploratory test uses supplied rows. Publishing a forecast requires verified retrieval and performance above the seasonal baseline.</p>' +
        table(['Horizon (months)','Exploratory test months','Seasonal WAPE','Candidate WAPE','Verified test months','Forecast month','Estimate','Empirical range'],rows);
}
