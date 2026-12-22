import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

const root = dirname(fileURLToPath(import.meta.url));

// OpenMM runs on real threads (SharedArrayBuffer), which browsers only allow on
// cross-origin isolated pages. Every remote source we call sends CORS headers.
// A static host must send the same two headers: see public/_headers.
const isolation = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
};

/** Every npm package that any module of the build (page or worker) came from. */
const bundled = new Set<string>();
const collectPackages: Plugin = {
    name: 'collect-bundled-packages',
    apply: 'build',
    transform(_code, id) {
        const at = id.lastIndexOf('/node_modules/');
        if (at < 0) return null;
        const parts = id.slice(at + '/node_modules/'.length).split('?')[0].split('/');
        bundled.add(join(id.slice(0, at), 'node_modules', parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]));
        return null;
    },
};

/**
 * Writes LICENSE.txt and THIRD_PARTY_LICENSES.txt into the build, so the published site carries the
 * notices its bundled software and data require: THIRD_PARTY_NOTICES.md, the texts in licenses/
 * (components that are not npm packages, or whose package omits the text), and the licence file of
 * every npm package that ended up in the bundle.
 */
const emitLicences: Plugin = {
    name: 'emit-licences',
    apply: 'build',
    generateBundle() {
        const rule = (char: string) => char.repeat(78);
        const section = (title: string, text: string) => `${rule('-')}\n${title}\n${rule('-')}\n\n${text.trim()}\n`;
        const kept = readdirSync(join(root, 'licenses')).sort().map(file => section(file.replace(/\.txt$/, ''), readFileSync(join(root, 'licenses', file), 'utf8')));
        const packages = [...bundled].sort().map(dir => {
            const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
            const file = readdirSync(dir).find(name => /^(licen[cs]e|copying)/i.test(name));
            return section(`${meta.name} ${meta.version} (${meta.license})`, file ? readFileSync(join(dir, file), 'utf8') : 'This package does not include its licence text. It is in the first part of this file.');
        });
        this.emitFile({
            type: 'asset',
            fileName: 'THIRD_PARTY_LICENSES.txt',
            source: [readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8'), `${rule('=')}\nLicence texts kept in this project's licenses/ folder\n${rule('=')}\n`, ...kept, `${rule('=')}\nLicence texts of the npm packages bundled into this site\n${rule('=')}\n`, ...packages].join('\n'),
        });
        this.emitFile({ type: 'asset', fileName: 'LICENSE.txt', source: readFileSync(join(root, 'LICENSE'), 'utf8') });
    },
};

/**
 * The published site counts visits with Umami on the author's own server: no cookies, and the page
 * address it reports is cut down to the site itself (no "#/..." part, so not which protein). Four
 * actions are counted by name in src/app/visits.ts.
 *
 * The tag goes into the built page only, so running the project on your own machine contacts
 * nobody, and `data-domains` keeps a copy served from any other address from reporting. Remove this
 * plugin, or change the three values, if you publish your own copy.
 *
 * The page is cross-origin isolated (see `isolation` above), so a script from another origin loads
 * only when it is requested with CORS: hence `crossorigin`. The server answers with
 * Access-Control-Allow-Origin: *.
 */
const visitCounter: Plugin = {
    name: 'visit-counter',
    apply: 'build',
    transformIndexHtml: () => [{
        tag: 'script',
        injectTo: 'head',
        attrs: {
            defer: true,
            crossorigin: 'anonymous',
            src: 'https://umami-837106632898.us-central1.run.app/app.js',
            'data-website-id': '697cfe13-a0eb-469f-81ce-1918f2d5017e',
            'data-domains': 'proteins.tsortanidis.app',
            'data-exclude-search': 'true',
            'data-exclude-hash': 'true',
        },
    }],
};

export default defineConfig({
    plugins: [react(), collectPackages, emitLicences, visitCounter],
    server: { headers: isolation, port: 5173 },
    preview: { headers: isolation, port: 5173 },
    worker: { format: 'es', plugins: () => [collectPackages] },
    build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
    test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
