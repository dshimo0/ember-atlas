import {analyzeGrid,analyzePoints,mergeSpatialResults} from './spatial-analysis.mjs';

const cached = new Map();

async function load(entry) {
    if (!/^[a-z_]+-\d{4}-\d{2}(?:-w\d{2}|-grid)?\.json\.gz$/.test(entry.file) || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
        throw new Error('Invalid observation manifest.');
    }
    if (!cached.has(entry.sha256)) {
        const request = fetch('/data/spatial/' + entry.file).then(async response => {
            if (!response.ok) throw new Error('Observation file unavailable.');
            const bytes = await response.arrayBuffer();
            const digest = await crypto.subtle.digest('SHA-256',bytes);
            const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,'0')).join('');
            if (hash !== entry.sha256) throw new Error('Observation file failed its integrity check.');
            const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
            return JSON.parse(await new Response(stream).text());
        }).catch(error => {cached.delete(entry.sha256); throw error;});
        cached.set(entry.sha256,request);
        if (cached.size > 3) cached.delete(cached.keys().next().value);
    }
    return cached.get(entry.sha256);
}

async function analyze(entry,geometry,options) {
    if (entry.kind === 'grid') {
        if (geometry || options.day) throw new Error('Custom polygons and daily counts require a point extract.');
        return analyzeGrid((await load(entry)).cells,options);
    }
    if (!entry.shards) return analyzePoints((await load(entry)).points,geometry,options);
    const results = [];
    for (const shard of entry.shards) results.push(analyzePoints((await load(shard)).points,geometry,options));
    return mergeSpatialResults(results);
}

self.onmessage = async ({data:{id,entry,geometry,options}}) => {
    try {
        self.postMessage({id,result:await analyze(entry,geometry,options)});
    } catch (error) {
        self.postMessage({id,error:error.message});
    }
};
