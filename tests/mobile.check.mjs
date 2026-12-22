// Checks the layout on phone-sized screens in a real browser: `node tests/mobile.check.mjs`.
//
// Opens every screen and state of the app in headless Chrome as a touch phone (device pixel ratio 3)
// at 360x780, 390x844 and 430x932 upright and 844x390 on its side, and fails when
//   - the page is wider than the screen (document.scrollWidth or innerWidth above the phone's width:
//     a phone zooms out to fit a page that is too wide, so innerWidth alone would hide the fault),
//   - an element, or its text, runs outside its parent's box or is cut off by it,
//   - an element lies outside the screen,
//   - two controls, or two neighbouring boxes, overlap,
//   - a search field's hint does not fit in the field, or
//   - a control is smaller than 44 by 44 CSS pixels (links inside a sentence excepted).
// Text that is shortened on purpose (an ellipsis, a line clamp) and boxes marked with
// `data-scrolls-sideways` are left alone.
//
// Needs Chrome or Chromium (set CHROME to its path if it is not found) and the data from `npm run data`.
// States that ask RCSB or UniProt are checked with whatever those answer, and the three that open a
// structure the site does not ship are skipped, with a message, when RCSB does not answer. Most
// states, including those with made-up long names and failures, need no network.
//
//   node tests/mobile.check.mjs --shots <folder>   also save a picture of every state
//   node tests/mobile.check.mjs --url <address>    check a site that is already being served, such as `vite preview`
//   node tests/mobile.check.mjs --only <text>      only the states whose name contains <text>
//   node tests/mobile.check.mjs --screen 360x780   only that screen
//   node tests/mobile.check.mjs --timing           say how long each state took
//   node tests/mobile.check.mjs --click            press controls from script rather than with a touch
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const option = name => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? null : process.argv[at + 1]; };
const shots = option('shots'), only = option('only'), timing = process.argv.includes('--timing');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const SCREENS = [
    { name: '360x780', width: 360, height: 780 },
    { name: '390x844', width: 390, height: 844 },
    { name: '430x932', width: 430, height: 932 },
    { name: '844x390', width: 844, height: 390 },
].filter(screen => !option('screen') || screen.name === option('screen'));
const MIN_TAP = 44;

// ---- what counts as broken: runs inside the page -------------------------------------

function audit(MIN_TAP, W, H) {
    const SLACK = 1;
    const found = [], keys = new Set();
    const name = el => {
        const parts = [];
        for (let e = el; e && e !== document.body && parts.length < 3; e = e.parentElement) parts.unshift(e.tagName.toLowerCase() + (e.id ? `#${e.id}` : [...e.classList].map(c => `.${c}`).join('')));
        return parts.join(' > ');
    };
    const words = el => (el.innerText || el.getAttribute?.('aria-label') || el.getAttribute?.('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    const px = v => Math.round(v * 10) / 10;
    const report = (problem, el, detail) => {
        const key = `${problem}|${name(el)}|${words(el)}`;
        if (keys.has(key)) return;
        keys.add(key);
        found.push({ problem, element: name(el), text: words(el), detail });
    };

    const page = document.documentElement;
    if (page.scrollWidth > W || innerWidth > W) report('the page is wider than the screen', page, `document.scrollWidth ${page.scrollWidth}, innerWidth ${innerWidth}, screen ${W}`);

    const styles = new Map();
    const css = el => { let s = styles.get(el); if (!s) styles.set(el, s = getComputedStyle(el)); return s; };
    const visible = el => el.checkVisibility({ visibilityProperty: true }) && css(el).clip !== 'rect(0px, 0px, 0px, 0px)';
    const scrollsSideways = el => el.closest('[data-scrolls-sideways]') !== null;
    const scrollsDown = el => /auto|scroll/.test(css(el).overflowY);
    /** The padding box: where an element's content is meant to stay. */
    const inner = el => {
        const r = el.getBoundingClientRect(), left = r.left + el.clientLeft, top = r.top + el.clientTop;
        return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight };
    };
    const pull = (s, side) => Math.min(0, parseFloat(s[`margin${side}`]) || 0); // a negative margin is a deliberate overhang

    const all = [...document.body.querySelectorAll('*')].filter(el => (el.tagName === 'svg' || !el.closest('svg')) && !/^(SCRIPT|STYLE|OPTION|BR|WBR)$/.test(el.tagName) && visible(el));
    const flowing = el => !/absolute|fixed/.test(css(el).position);

    for (const el of all) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const s = css(el), sideways = scrollsSideways(el), field = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName);

        if (!sideways && (r.left < -SLACK || r.right > W + SLACK)) report('lies outside the screen', el, `spans ${px(r.left)} to ${px(r.right)} across a screen ${W} wide`);
        if (s.position === 'fixed' && (r.top < -SLACK || r.bottom > H + SLACK)) report('lies outside the screen', el, `spans ${px(r.top)} to ${px(r.bottom)} down a screen ${H} tall`);

        // Wider than its own box: a long word, a row that cannot shrink, a table.
        if (s.display !== 'inline' && !field && !sideways && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + SLACK && !(s.overflowX !== 'visible' && s.textOverflow === 'ellipsis')) {
            report(s.overflowX === 'visible' ? 'has content running outside its box' : /auto|scroll/.test(s.overflowX) ? 'scrolls sideways' : 'has content cut off at the side', el, `content ${el.scrollWidth} wide in a box ${el.clientWidth} wide`);
        }
        // Text taller than a box that can neither grow nor scroll.
        const ownText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
        if (ownText && s.display !== 'inline' && !field && !scrollsDown(el) && s.webkitLineClamp === 'none' && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + Math.max(4, parseFloat(s.fontSize) * 0.4)) {
            report(s.overflowY === 'visible' ? 'has text running out of its box' : 'has text cut off at the bottom', el, `text ${el.scrollHeight} tall in a box ${el.clientHeight} tall`);
        }
        // A search hint longer than the field shows only its first words.
        if (el.tagName === 'INPUT' && el.placeholder && !el.value) {
            const pen = document.createElement('canvas').getContext('2d');
            pen.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
            const need = pen.measureText(el.placeholder).width, room = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
            if (need > room + SLACK) report('has a hint that does not fit', el, `the hint needs ${px(need)}, the field has ${px(room)}`);
        }

        if (!flowing(el)) continue;
        let parent = el.parentElement;
        while (parent && parent !== document.body && /^(inline|contents)$/.test(css(parent).display)) parent = parent.parentElement;
        if (!parent || parent === document.body) continue;
        const box = inner(parent), ps = css(parent);
        if (!sideways && (r.left < box.left - SLACK + pull(s, 'Left') || r.right > box.right + SLACK - pull(s, 'Right')) && !(ps.overflowX !== 'visible' && ps.textOverflow === 'ellipsis')) {
            report(ps.overflowX === 'hidden' || ps.overflowX === 'clip' ? 'is cut off at the side by its parent' : 'runs outside its parent', el, `spans ${px(r.left)} to ${px(r.right)}, parent ${name(parent)} spans ${px(box.left)} to ${px(box.right)}`);
        }
        if (s.display !== 'inline' && !scrollsDown(parent) && ps.webkitLineClamp === 'none' && (r.top < box.top - SLACK + pull(s, 'Top') || r.bottom > box.bottom + SLACK - pull(s, 'Bottom'))) {
            report(ps.overflowY === 'hidden' || ps.overflowY === 'clip' ? 'is cut off by its parent' : 'runs out of its parent', el, `spans ${px(r.top)} to ${px(r.bottom)} down the page, parent ${name(parent)} spans ${px(box.top)} to ${px(box.bottom)}`);
        }
    }

    // Neighbouring boxes laid out by the same parent must not overlap.
    const boxed = el => { const s = css(el); return flowing(el) && s.position !== 'sticky' && s.float === 'none' && !/^inline$|contents/.test(s.display) && !['Left', 'Right', 'Top', 'Bottom'].some(side => pull(s, side) < 0); };
    for (const parent of all) {
        const children = [...parent.children].filter(c => all.includes(c) && boxed(c));
        if (children.length < 2 || children.length > 40) continue;
        const rects = children.map(c => c.getBoundingClientRect());
        for (let i = 0; i < children.length; i++) for (let j = i + 1; j < children.length; j++) {
            const w = Math.min(rects[i].right, rects[j].right) - Math.max(rects[i].left, rects[j].left), h = Math.min(rects[i].bottom, rects[j].bottom) - Math.max(rects[i].top, rects[j].top);
            if (w > 2 && h > 2) report('overlaps its neighbour', children[i], `by ${px(w)} by ${px(h)} with ${name(children[j])} “${words(children[j])}”`);
        }
    }

    // Controls: big enough for a finger, and not on top of each other.
    const inSentence = el => {
        let block = el.parentElement;
        while (block && css(block).display === 'inline') block = block.parentElement;
        return (block?.innerText ?? '').replace(el.innerText, '').replace(/[\s.,;:()]/g, '').length > 0;
    };
    const controls = all.filter(el => el.matches('a[href], button, input, select, textarea, summary, [role=option], [role=tab], label') && !el.disabled).filter(el => {
        if (el.tagName === 'LABEL') return el.querySelector('input, select, textarea') !== null;
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && el.closest('label')) return false; // its label is the target
        return true;
    });
    const layer = el => { for (let e = el; e && e !== document.body; e = e.parentElement) if (/sticky|fixed|absolute/.test(css(e).position)) return e; return document.body; };
    const target = el => {
        const rects = [el, ...(el.tagName === 'LABEL' ? el.querySelectorAll('input, select, textarea') : [])].map(e => e.getBoundingClientRect()).filter(r => r.width && r.height);
        return { left: Math.min(...rects.map(r => r.left)), top: Math.min(...rects.map(r => r.top)), right: Math.max(...rects.map(r => r.right)), bottom: Math.max(...rects.map(r => r.bottom)) };
    };
    for (const el of controls) {
        if (el.tagName === 'A' && css(el).display === 'inline' && inSentence(el)) continue;
        const t = target(el), w = t.right - t.left, h = t.bottom - t.top;
        if (w < MIN_TAP - 0.5 || h < MIN_TAP - 0.5) report('is a small target for a finger', el, `${px(w)} by ${px(h)}, under ${MIN_TAP} by ${MIN_TAP}`);
    }
    const placed = controls.map(el => ({ el, layer: layer(el), rects: [...el.getClientRects()] }));
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i], b = placed[j];
        if (a.layer !== b.layer || a.el.contains(b.el) || b.el.contains(a.el)) continue;
        for (const ra of a.rects) for (const rb of b.rects) {
            const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
            if (w > 4 && h > 4) report('overlaps another control', a.el, `by ${px(w)} by ${px(h)} with ${name(b.el)} “${words(b.el)}”`);
        }
    }
    return found;
}

// ---- the states --------------------------------------------------------------------------

const HOME = "document.querySelector('.app')?.dataset.page === 'home' && !!document.querySelector('.home-index') && !!document.querySelector('.backdrop-note')";
const VIEW = "!!document.querySelector('.identity h1') && !document.querySelector('.status')";
const SEARCHED = "!!document.querySelector('.search-results') && !document.querySelector('.search-results [role=status]')";
const WORD = 'Pneumonoultramicroscopicsilicovolcanoconiosisassociatedtransmembraneproteinkinase';
const NAME = 'Methylenetetrahydrofolate-dehydrogenase/cyclohydrolase/formyltetrahydrofolate-synthetase, mitochondrial';
const LINK = `https://www.example.org/${'structure-and-dynamics/'.repeat(5)}entry`;
const LONG_QUERY = 'longnamecheck';

/** Search answers with long names, served in place of UniProt's; the Protein Data Bank is made to fail. */
const LONG_HITS = JSON.stringify({
    results: [WORD, NAME, `${WORD} ${NAME}`].map((value, i) => ({
        primaryAccession: `Q9LNG${i}`, uniProtkbId: `LONG${i}_HUMAN`, entryType: 'UniProtKB reviewed (Swiss-Prot)', annotationScore: 5,
        proteinDescription: { recommendedName: { fullName: { value } } },
        genes: [{ geneName: { value: i === 0 ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' : 'MTHFD1L' } }],
        organism: { scientificName: 'Severe acute respiratory syndrome coronavirus 2', commonName: 'Severe acute respiratory syndrome coronavirus 2 (2019-nCoV)' },
        sequence: { length: 12345 },
        uniProtKBCrossReferences: [...Array.from({ length: i === 2 ? 1 : 123 }, (_, n) => ({ database: 'PDB', id: `9A${String(n).padStart(2, '0')}`.slice(0, 4), properties: [{ key: 'Method', value: 'X-ray' }, { key: 'Resolution', value: '2.00 A' }, { key: 'Chains', value: 'A=1-900' }] })), { database: 'AlphaFoldDB', id: `Q9LNG${i}` }],
    })),
});

const type = (selector, text) => async t => { await t.type(selector, text); await t.until(SEARCHED, 20000, 'search results'); await sleep(600); /* the field scrolls to the top */ };
const clear = selector => t => t.type(selector, '');
/** Put values straight into the app's state, to show a state that is slow or awkward to reach. Development server only. */
const inject = patch => async t => {
    await t.js(`(() => { const s = pm.store.get(); const patch = (${patch})(s); window.__undo = Object.fromEntries(Object.keys(patch).map(k => [k, s[k]])); pm.store.set(patch); })()`);
};
const restore = t => t.js('(pm.store.set(window.__undo), 1)');

const STATES = [
    { name: 'home', hash: '#/', ready: HOME },
    { name: 'home-search', hash: '#/', ready: HOME, act: type('.home .search input', 'kinase'), shot: 'screen', undo: clear('.home .search input') },
    { name: 'home-search-long-names', hash: '#/', ready: HOME, act: type('.home .search input', LONG_QUERY), shot: 'screen', undo: clear('.home .search input') },
    { name: 'home-search-nothing', hash: '#/', ready: HOME, act: type('.home .search input', `${WORD.toLowerCase()}xyz`), shot: 'screen', undo: clear('.home .search input') },
    { name: 'structure', hash: '#/pdb/6VXX', ready: VIEW },
    { name: 'structure-two-proteins', hash: '#/pdb/1A3N', remote: true, ready: VIEW, soft: '.story .tabs', act: async t => { if (await t.js("!!document.querySelector('.story summary')")) await t.tap('.story summary'); } },
    { name: 'structure-long-title', hash: '#/pdb/4INS', remote: true, ready: VIEW, soft: '.credit a[href*="rcsb.org"]' },
    { name: 'structure-ligand', hash: '#/pdb/2HYY', ready: VIEW, soft: '.credit a[href*="rcsb.org"]', act: async t => { await t.tap('.chip'); await t.until("!!document.querySelector('.ligand-card .props')", 20000, 'the ligand drawing'); } },
    { name: 'structure-ligand-out', hash: '#/pdb/2HYY', ready: VIEW, act: async t => { if (await t.js("!document.querySelector('.ligand-card')")) await t.tap('.chip'); await t.tap('.ligand-card .button'); await sleep(900); } },
    { name: 'structure-search', hash: '#/pdb/1UBQ', ready: VIEW, act: type('.bar .search input', 'haemoglobin'), shot: 'screen', undo: clear('.bar .search input') },
    { name: 'structure-search-long-names', hash: '#/pdb/1UBQ', ready: VIEW, act: type('.bar .search input', LONG_QUERY), shot: 'screen', undo: clear('.bar .search input') },
    { name: 'prediction', hash: '#/af/P04637', ready: VIEW, soft: '.bands' },
    { name: 'replay', hash: '#/replay/mdcath-2croA00-450', ready: `${VIEW} && !!document.querySelector('.dock .timeline')` },
    { name: 'live', hash: '#/live/1l2y', ready: `${VIEW} && /simulated so far/.test(document.querySelector('.dock')?.innerText ?? '')` },
    { name: 'live-pulling', hash: '#/live/1l2y', ready: `${VIEW} && /simulated so far/.test(document.querySelector('.dock')?.innerText ?? '')`, act: t => t.pull(), undo: t => t.release() },
    { name: 'tour-first-step', hash: '#/tour/haemoglobin', ready: `${VIEW} && !!document.querySelector('.tour h3')` },
    { name: 'tour-ligand-step', hash: '#/tour/imatinib/3', ready: `${VIEW} && !!document.querySelector('.tour h3')`, soft: '.ligand-card .props' },
    { name: 'tour-last-step', hash: '#/tour/unfolding/5', ready: `${VIEW} && !!document.querySelector('.tour h3') && !!document.querySelector('.dock .timeline')` },
    { name: 'about', hash: '#/', ready: HOME, act: async t => { await t.tap('.bar .text-button'); await t.until("!!document.querySelector('dialog[open]')", 5000); }, shot: 'screen' },
    { name: 'about-licences', hash: '#/', ready: HOME, act: t => t.js("(document.querySelector('.about-body table').scrollIntoView({ block: 'start' }), 1)"), shot: 'screen' },
    { name: 'about-software', hash: '#/', ready: HOME, act: t => t.js("(document.querySelectorAll('.about-body table')[1].scrollIntoView({ block: 'start' }), 1)"), shot: 'screen' },
    { name: 'about-end', hash: '#/', ready: HOME, act: t => t.js("(document.querySelector('.about-body').scrollTo(0, 1e6), 1)"), shot: 'screen', undo: async t => { await t.js("(document.querySelector('.about-body').scrollTo(0, 0), 1)"); await t.tap('.about-head .button'); await t.until("!document.querySelector('dialog[open]')", 5000); } },
    { name: 'error-not-found', hash: '#/pdb/0ZZZ', ready: "!!document.querySelector('.status[role=alert]')", shot: 'screen' },
    // From here on: states put together by hand, which need the development server's `window.pm`.
    { name: 'loading', hash: '#/pdb/1UBQ', ready: VIEW, dev: true, shot: 'screen', act: inject("() => ({ phase: 'loading', loadingLabel: 'Fetching the AlphaFold prediction for A0A0M3VGF9A0A0M3VGF9' })"), undo: restore },
    { name: 'error-long-message', hash: '#/pdb/1UBQ', ready: VIEW, dev: true, shot: 'screen', act: inject(`() => ({ phase: 'error', error: 'Could not load ${WORD}: the Protein Data Bank answered 404 for ${LINK}' })`), undo: restore },
    { name: 'atom-label', hash: '#/pdb/1UBQ', ready: VIEW, dev: true, shot: 'screen', act: inject("() => ({ hover: { label: 'Residue TRP 1234 of chain AAA, atom CZ3', x: innerWidth - 6, y: 200 } })"), undo: restore },
    { name: 'atom-label-low', hash: '#/pdb/1UBQ', ready: VIEW, dev: true, shot: 'screen', act: inject("() => ({ hover: { label: 'Residue TRP 1234 of chain AAA, atom CZ3', x: 4, y: innerHeight - 4 } })"), undo: restore },
    { name: 'busy', hash: '#/pdb/1UBQ', ready: VIEW, dev: true, shot: 'screen', act: inject("() => ({ busy: 'Computing the molecular surface…' })"), undo: restore },
    { name: 'live-failed', hash: '#/live/1l2y', ready: VIEW, dev: true, act: inject(`s => ({ live: { ...s.live, status: 'failed', message: 'The simulation engine failed to start: ${WORD} is not available in this browser.' } })`), undo: restore },
    { name: 'live-restarted', hash: '#/live/5awl', ready: `${VIEW} && /simulated so far/.test(document.querySelector('.dock')?.innerText ?? '')`, dev: true, act: inject("s => ({ live: { ...s.live, temperature: 500, grabbing: null, message: 'That pulled it apart further than the model can follow, so it was put back where it started.' } })"), undo: restore },
    {
        name: 'long-names', hash: '#/pdb/1A3N', remote: true, ready: VIEW, soft: '.story .tabs', dev: true, undo: restore,
        act: inject(`s => ({
            subject: { ...s.subject, name: '${WORD} ${NAME}', kicker: 'PDB entry AF-A0A0M3VGF9A0A0M3VGF9A0A0M3VGF9A0A0M3VGF9-F1-model_v4', blurb: '${WORD}. ${LINK}', provenance: { kind: 'still', text: 'Measured by ${WORD}. ${LINK}' } },
            related: [{ kind: 'replay', label: '${WORD}', hint: '${LINK}', href: '#/pdb/4HHB?x' }, ...s.related],
            entry: s.entry && { ...s.entry, polymers: s.entry.polymers.map(p => ({ ...p, organism: '${WORD}' })), ligands: s.entry.ligands.map(l => ({ ...l, name: '4-(4-METHYL-PIPERAZIN-1-YLMETHYL)-N-[4-METHYL-3-(4-PYRIDIN-3-YL-PYRIMIDIN-2-YLAMINO)-PHENYL]-BENZAMIDE${WORD}' })), citation: s.entry.citation && { ...s.entry.citation, journal: '${WORD}', authors: ['${WORD}, A.', 'B, C.', 'D, E.'] } },
            stories: s.stories.map(story => ({ ...story, name: '${WORD}', gene: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', organism: '${WORD}', locations: ['${WORD}', '${NAME}'], functions: ['${WORD} ${LINK}'], diseases: [{ name: '${WORD}', acronym: null, description: '${LINK}' }] })),
        })`),
    },
    {
        name: 'long-names-ligand', hash: '#/pdb/2HYY', ready: VIEW, dev: true, undo: restore,
        act: async t => {
            if (await t.js("!document.querySelector('.ligand-card')")) await t.tap('.chip');
            await t.until("!!document.querySelector('.ligand-card')", 5000);
            await inject(`s => ({ ligand: { ...s.ligand, name: '4-(4-METHYL-PIPERAZIN-1-YLMETHYL)-N-[4-METHYL-3-(4-PYRIDIN-3-YL-PYRIMIDIN-2-YLAMINO)-PHENYL]-BENZAMIDE', id: 'STI${WORD}', formula: 'C29 H31 N7 O'.repeat(8).replace(/ /g, ''), chemistryError: 'RDKit could not draw ${WORD}', polar: [{ label: '${WORD} 315 N', distance: 3 }] } })`)(t);
        },
    },
    { name: 'long-names-tour', hash: '#/tour/imatinib/3', ready: `${VIEW} && !!document.querySelector('.tour h3')`, dev: true, undo: restore, act: inject(`s => ({ tour: { step: s.tour.step, tour: { ...s.tour.tour, title: '${WORD}', steps: s.tour.tour.steps.map(step => ({ ...step, title: '${WORD}', text: '${WORD} ${LINK}' })), sources: [{ label: '${LINK}', url: '${LINK}' }, ...s.tour.tour.sources] } } })`) },
    { name: 'long-names-replay', hash: '#/replay/mdcath-1ak2A00-320', ready: `${VIEW} && !!document.querySelector('.dock .timeline')`, dev: true, undo: restore, act: inject(`s => ({ replay: { ...s.replay, playing: false, meta: { ...s.replay.meta, source: '${WORD}', forceField: 'CHARMM22* with ${WORD}', citation: '${WORD} ${LINK}.', license: '${WORD}', url: '${LINK}' } } })`) },
];

// ---- Chrome ----------------------------------------------------------------------------

const chromePath = process.env.CHROME ?? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find(existsSync);
if (!chromePath) { console.error('The phone layout check needs Chrome or Chromium. Set CHROME to its path.'); process.exit(1); }

let server = null, base = option('url');
if (!base) {
    const { createServer } = await import('vite');
    server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 5391 } });
    await server.listen();
    base = server.resolvedUrls.local[0];
}
if (!base.endsWith('/')) base += '/';

const profile = mkdtempSync(join(tmpdir(), 'pm-phone-'));
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const stop = async code => {
    chrome.kill();
    await server?.close();
    await sleep(200);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still be letting go of it */ }
    process.exit(code);
};
const endpoint = await new Promise((resolve, reject) => {
    let text = '';
    chrome.stderr.on('data', chunk => { text += chunk; const m = text.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
    setTimeout(() => reject(new Error('Chrome did not start')), 30000);
});
const socket = new WebSocket(endpoint);
await new Promise(resolve => { socket.onopen = resolve; });
let nextId = 0;
const pending = new Map(), listeners = new Map();
socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    } else if (message.method) listeners.get(message.sessionId)?.(message);
};
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params, sessionId })); });

/** One phone: a tab with its screen size, touch and the helpers the states use. */
async function phone(screen) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (method, params) => send(method, params, sessionId);
    const landscape = screen.width > screen.height;
    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await cdp('Emulation.setDeviceMetricsOverride', { width: screen.width, height: screen.height, deviceScaleFactor: 3, mobile: true, screenOrientation: landscape ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    // Made-up search answers for the long-name states; everything else goes to the real services.
    await cdp('Fetch.enable', { patterns: [{ urlPattern: 'https://rest.uniprot.org/uniprotkb/search*' }, { urlPattern: 'https://search.rcsb.org/*' }] });
    listeners.set(sessionId, message => {
        if (message.method !== 'Fetch.requestPaused') return;
        const { requestId, request } = message.params;
        const made = `${request.url}${request.postData ?? ''}`.includes(LONG_QUERY);
        if (!made) void cdp('Fetch.continueRequest', { requestId }).catch(() => undefined);
        else if (request.url.includes('uniprot')) void cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(LONG_HITS).toString('base64') }).catch(() => undefined);
        else void cdp('Fetch.failRequest', { requestId, errorReason: 'ConnectionRefused' }).catch(() => undefined);
    });

    const js = async expression => {
        const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
    };
    /** Wait for something to be true. With `what`, a timeout is reported and the check carries on. */
    const until = async (expression, ms, what = null) => {
        const end = Date.now() + ms;
        while (Date.now() < end) { if (await js(`!!(${expression})`).catch(() => false)) return true; await sleep(100); }
        if (what === null) throw new Error(`timed out waiting for ${expression}`);
        notes.push(`${what} did not arrive`);
        return false;
    };
    const touch = (kind, x, y) => cdp('Input.dispatchTouchEvent', { type: kind, touchPoints: kind === 'touchEnd' ? [] : [{ x, y }] });
    const tap = async selector => {
        const at = await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        if (!at) throw new Error(`nothing matches ${selector}`);
        await sleep(60);
        // A finger, unless told otherwise: on a page the phone has zoomed out, touch points no longer line up.
        if (process.argv.includes('--click')) await js(`(document.querySelector(${JSON.stringify(selector)}).click(), 1)`);
        else { await touch('touchStart', at.x, at.y); await touch('touchEnd'); }
        await sleep(120);
    };
    const type = async (selector, text) => {
        await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        if (text) await cdp('Input.insertText', { text }); else await js('(document.activeElement.blur(), 1)');
        await sleep(150);
    };
    /** Put a finger on an atom of the live simulation and keep it there. */
    const pull = async () => {
        await js('(scrollTo(0, 0), 1)');
        const box = await js("(() => { const r = document.querySelector('.stage').getBoundingClientRect(); return { x: r.left, y: r.top, w: Math.min(r.width, innerWidth), h: Math.min(r.height, innerHeight) }; })()");
        for (let gy = 0.3; gy <= 0.8; gy += 0.04) for (let gx = 0.2; gx <= 0.8; gx += 0.04) {
            const x = box.x + box.w * gx, y = box.y + box.h * gy;
            await touch('touchStart', x, y);
            await touch('touchMove', x + 18, y - 12);
            await sleep(90);
            if (await js("/Pulling/.test(document.querySelector('.dock')?.innerText ?? '')")) return;
            await touch('touchEnd');
        }
        notes.push('no atom was found to pull');
    };
    const notes = [];
    return { screen, cdp, js, until, tap, type, pull, release: () => touch('touchEnd'), notes, close: () => send('Target.closeTarget', { targetId }) };
}

async function run(screen) {
    const t = await phone(screen);
    const results = [];
    await t.cdp('Page.navigate', { url: base });
    await t.until(HOME, 120000);
    const dev = await t.js('typeof window.pm === "object"');
    let n = 0;
    for (const state of STATES) {
        n++;
        if (only && !state.name.includes(only)) continue;
        if (state.dev && !dev) { results.push({ state: state.name, skipped: 'needs the development server' }); continue; }
        t.notes.length = 0;
        const started = Date.now();
        try {
            await Promise.race([(async () => {
            if (await t.js(`location.hash !== ${JSON.stringify(state.hash)} && location.hash !== ${JSON.stringify(state.hash.replace(/^#\/$/, ''))}`)) {
                await t.js(`(location.hash = ${JSON.stringify(state.hash)}, 1)`);
                await sleep(250);
            }
            const FAILED = "!!document.querySelector('.status[role=alert]')";
            await t.until(state.remote ? `(${state.ready}) || ${FAILED}` : state.ready, 60000);
            // A structure that is not shipped with the site comes from RCSB: without a network there is nothing to check.
            if (state.remote && await t.js(FAILED)) { results.push({ state: state.name, skipped: 'RCSB did not answer' }); return; }
            if (state.soft) await t.until(`!!document.querySelector(${JSON.stringify(state.soft)})`, 10000, `remote data (${state.soft})`);
            await t.js('(scrollTo(0, 0), 1)');
            await state.act?.(t);
            await t.js('new Promise(resolve => { setTimeout(resolve, 600); requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250))); })');
            const problems = await t.js(`(${audit})(${MIN_TAP}, ${screen.width}, ${screen.height})`);
            if (shots) {
                // A page that is too wide is shown zoomed out: photograph all of its width, as the phone would.
                const seen = await t.js('({ width: Math.max(innerWidth, document.documentElement.clientWidth), height: innerHeight, top: scrollY, all: document.documentElement.scrollHeight })');
                const height = state.shot === 'screen' ? seen.height : Math.min(7000, seen.all);
                const picture = await t.cdp('Page.captureScreenshot', { format: 'jpeg', quality: 72, captureBeyondViewport: state.shot !== 'screen' || seen.width > screen.width, clip: { x: 0, y: state.shot === 'screen' ? seen.top : 0, width: seen.width, height, scale: (2 / 3) * (screen.width / seen.width) } });
                mkdirSync(join(shots, screen.name), { recursive: true });
                writeFileSync(join(shots, screen.name, `${String(n).padStart(2, '0')}-${state.name}.jpg`), Buffer.from(picture.data, 'base64'));
            }
            results.push({ state: state.name, problems, notes: [...t.notes] });
            await state.undo?.(t);
            })(), sleep(120000).then(() => { throw new Error('gave up after two minutes'); })]);
        } catch (error) {
            results.push({ state: state.name, problems: [{ problem: 'could not be checked', element: '', text: '', detail: error.message.split('\n')[0] }], notes: [...t.notes] });
            await t.cdp('Page.navigate', { url: 'about:blank' });
            await t.cdp('Page.navigate', { url: base });
            await t.until(HOME, 120000).catch(() => undefined);
        }
        if (timing) console.error(`${screen.name} ${state.name}: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    }
    await t.close();
    return results;
}

let failures = 0;
try {
    // One screen first, so the development server has built everything before the others ask for it.
    const [first, ...rest] = SCREENS;
    const all = [await run(first), ...(await Promise.all(rest.map(run)))];
    SCREENS.forEach((screen, i) => {
        const bad = all[i].filter(r => r.problems?.length);
        const skipped = all[i].filter(r => r.skipped);
        console.log(`\n${screen.name}: ${all[i].length - bad.length - skipped.length} of ${all[i].length - skipped.length} states clean${skipped.length ? `, ${skipped.length} skipped (${[...new Set(skipped.map(r => r.skipped))].join('; ')})` : ''}`);
        for (const r of all[i]) {
            for (const note of r.notes ?? []) console.log(`  ${r.state}: note: ${note}`);
            for (const p of r.problems ?? []) { failures++; console.log(`  ${r.state}: ${p.element} ${p.problem}${p.text ? ` “${p.text}”` : ''} (${p.detail})`); }
        }
    });
    console.log(failures ? `\n${failures} layout problems on phone-sized screens.` : '\nPhone layout: no overflow, no overlap, no small targets.');
} catch (error) {
    console.error(error);
    failures = 1;
}
await stop(failures ? 1 : 0);
