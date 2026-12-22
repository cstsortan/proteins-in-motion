// Checks that dist/ is complete and fits Cloudflare Pages before `wrangler pages deploy dist`.
// Limits from https://developers.cloudflare.com/pages/platform/limits/ (read December 2026):
// 25 MiB per file, 20,000 files on the Free plan.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const MAX_FILE = 25 * 1024 * 1024, MAX_FILES = 20_000;
const problems = [];
const need = (path, why) => { if (!existsSync(join(dist, path))) problems.push(`missing ${path}: ${why}`); };
const json = path => JSON.parse(readFileSync(join(dist, path), 'utf8'));

if (!existsSync(dist)) { console.error('dist/ does not exist. Run `npm run dist`.'); process.exit(1); }

const files = [];
(function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path); else files.push({ path: relative(dist, path), bytes: statSync(path).size });
    }
})(dist);
files.sort((a, b) => b.bytes - a.bytes);
if (files.length > MAX_FILES) problems.push(`${files.length} files: Cloudflare Pages allows ${MAX_FILES} on the Free plan`);
for (const f of files) if (f.bytes > MAX_FILE) problems.push(`${f.path} is ${(f.bytes / 2 ** 20).toFixed(1)} MiB: Cloudflare Pages allows 25 MiB per file`);

need('index.html', 'the app');
need('_headers', 'cross-origin isolation headers, without which live simulation cannot start');
need('engine/openmm.js', 'the simulation engine');
need('engine/openmm.wasm', 'the simulation engine');
need('engine/OPENMM-LICENSES.txt', "OpenMM's licence, which must travel with the compiled engine");
need('LICENSE.txt', 'the licence of this project');
need('THIRD_PARTY_LICENSES.txt', 'notices required by the bundled software and data');
if (existsSync(join(dist, '_headers')) && !/Cross-Origin-Embedder-Policy:\s*require-corp/.test(readFileSync(join(dist, '_headers'), 'utf8'))) problems.push('_headers does not set Cross-Origin-Embedder-Policy');
// The visit counter comes from another origin. On an isolated page the browser blocks it unless it is requested with CORS.
if (existsSync(join(dist, 'index.html'))) {
    const counter = readFileSync(join(dist, 'index.html'), 'utf8').match(/<script[^>]*data-website-id[^>]*>/)?.[0];
    if (!counter) problems.push('index.html has no visit counter (see visitCounter in vite.config.ts)');
    else if (!/\scrossorigin\b/.test(counter)) problems.push('the visit counter script has no crossorigin attribute, so the isolated page would block it');
}

// Every replay and live system the featured list promises must be in the build.
const featured = JSON.parse(readFileSync(join(root, 'src/data/featured.json'), 'utf8'));
let replays = 0, systems = 0;
for (const key of new Set(featured.flatMap(f => f.replay ?? []))) {
    const meta = `data/traj/${key}/meta.json`;
    need(meta, 'a featured replay. Run `npm run data`.');
    if (!existsSync(join(dist, meta))) continue;
    replays++;
    const { chunks, topology } = json(meta);
    need(`data/traj/${key}/${topology}`, 'replay topology');
    for (const chunk of chunks) need(`data/traj/${key}/${chunk.file}`, 'replay frames');
}
need('data/traj/index.json', 'the list of replays');
need('data/md/index.json', 'the list of live systems');
const live = existsSync(join(dist, 'data/md/index.json')) ? json('data/md/index.json').map(entry => entry.key) : [];
for (const key of new Set([...live, ...featured.map(f => f.live).filter(Boolean)])) {
    need(`data/md/${key}.json`, 'a live system. Run `npm run data`.');
    if (existsSync(join(dist, `data/md/${key}.json`))) systems++;
}
need('data/featured/index.json', 'the featured structures');
// The whole folder is published, listed or not, so every replay in it must be free to republish.
if (existsSync(join(dist, 'data/traj'))) {
    for (const entry of readdirSync(join(dist, 'data/traj'), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const meta = `data/traj/${entry.name}/meta.json`;
        const licence = existsSync(join(dist, meta)) ? json(meta).license : 'unknown';
        if (licence !== 'CC BY 4.0') problems.push(`replay ${entry.name} is licensed "${licence}": only CC BY 4.0 replays belong in the public build. \`npm run data\` removes stale ones.`);
    }
}

const total = files.reduce((sum, f) => sum + f.bytes, 0);
console.log(`dist: ${files.length} files, ${(total / 2 ** 20).toFixed(1)} MiB, ${replays} replays, ${systems} live systems`);
console.log(`largest: ${files.slice(0, 3).map(f => `${f.path} ${(f.bytes / 2 ** 20).toFixed(1)} MiB`).join(', ')}`);
if (problems.length) {
    console.error(`\nNot ready to deploy:\n${problems.map(p => `  - ${p}`).join('\n')}`);
    process.exit(1);
}
console.log('Ready: wrangler pages deploy dist');
