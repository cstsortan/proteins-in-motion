/**
 * One search box over three databases. Featured proteins answer instantly from memory;
 * UniProt (names, genes, diseases) and the PDB (experimental structures) answer over the
 * network and are merged in as they arrive.
 */
import { FEATURED, featuredTarget, fetchEntrySummaries, tidyTitle, type Featured, type Target } from './sources';

export interface SearchHit {
    key: string;
    group: 'featured' | 'protein' | 'structure';
    title: string;
    detail: string;
    target: Target;
    /** Other ways to open the same protein, e.g. its AlphaFold prediction. */
    alternatives: { label: string; target: Target }[];
    badges: string[];
    score: number;
}

export interface SearchResults {
    query: string;
    hits: SearchHit[];
    /** True while network sources are still answering. */
    pending: boolean;
    /** Sources that failed, by name, so the UI can say what is missing. */
    failed: string[];
}

const PDB_ID = /^[1-9][a-z0-9]{3}$/i;
const UNIPROT_ACCESSION = /^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})$/i;
const PREFERRED_ORGANISMS = ['Homo sapiens', 'Mus musculus', 'Escherichia coli', 'Saccharomyces cerevisiae', 'Severe acute respiratory syndrome coronavirus 2'];

const fold = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** How well free text matches a label: exact > prefix > word prefix > substring. */
export function textScore(query: string, text: string): number {
    const q = fold(query), t = fold(text);
    if (!q) return 0;
    if (t === q) return 10;
    if (t.startsWith(q)) return 7;
    if (new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t)) return 5;
    return t.includes(q) ? 3 : 0;
}

function featuredBadges(f: Featured): string[] {
    return [f.tour && 'Tour', f.replay && 'Replay', f.live && 'Live', f.alphafold && 'Predicted'].filter(Boolean) as string[];
}

export function searchFeatured(query: string): SearchHit[] {
    const hits: SearchHit[] = [];
    for (const f of FEATURED) {
        const id = f.pdb ?? f.alphafold ?? '';
        const score = Math.max(textScore(query, f.name), fold(id) === fold(query) ? 10 : 0, ...f.tags.map(t => textScore(query, t) * 0.8), textScore(query, f.blurb) * 0.4);
        if (score <= 0) continue;
        hits.push({ key: `featured/${f.id}`, group: 'featured', title: f.name, detail: f.blurb, target: featuredTarget(f), alternatives: [], badges: featuredBadges(f), score: score + 20 });
    }
    return hits.sort((a, b) => b.score - a.score);
}

interface PdbXref { id: string; method: string; resolution: number; coverage: number }

/** Pick the experimental structure that shows most of the protein, then the sharpest one. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bestStructure(xrefs: any[], length: number): PdbXref | null {
    let best: PdbXref | null = null;
    for (const x of xrefs) {
        if (x.database !== 'PDB') continue;
        const props = Object.fromEntries((x.properties ?? []).map((p: { key: string; value: string }) => [p.key, p.value]));
        const resolution = parseFloat(props.Resolution) || 9;
        let coverage = 0;
        for (const m of String(props.Chains ?? '').matchAll(/=(\d+)-(\d+)/g)) coverage = Math.max(coverage, (+m[2] - +m[1] + 1) / Math.max(1, length));
        const candidate = { id: x.id as string, method: props.Method ?? '', resolution, coverage: Math.min(1, coverage) };
        const better = !best || candidate.coverage > best.coverage + 0.15 || (candidate.coverage > best.coverage - 0.15 && candidate.resolution < best.resolution);
        if (better) best = candidate;
    }
    return best;
}

async function searchUniProt(query: string, signal: AbortSignal): Promise<SearchHit[]> {
    const fields = 'accession,id,protein_name,gene_primary,organism_name,reviewed,annotation_score,length,xref_pdb,xref_alphafolddb';
    const run = async (q: string): Promise<unknown[]> => {
        const url = `https://rest.uniprot.org/uniprotkb/search?query=${encodeURIComponent(q)}&size=25&fields=${fields}&format=json`;
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error(`UniProt answered ${response.status}`);
        return (await response.json()).results ?? [];
    };
    // Curated (Swiss-Prot) entries first; fall back to everything when they do not cover the query.
    let results = await run(`(${query}) AND (reviewed:true)`);
    if (results.length < 3) results = [...results, ...(await run(query))];

    const seen = new Set<string>();
    const hits: SearchHit[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const r of results as any[]) {
        const accession: string = r.primaryAccession;
        if (seen.has(accession)) continue;
        seen.add(accession);
        const name: string = r.proteinDescription?.recommendedName?.fullName?.value ?? r.proteinDescription?.submissionNames?.[0]?.fullName?.value ?? r.uniProtkbId;
        const gene: string | null = r.genes?.[0]?.geneName?.value ?? null;
        const organism: string = r.organism?.scientificName ?? '';
        const xrefs = r.uniProtKBCrossReferences ?? [];
        const structure = bestStructure(xrefs, r.sequence?.length ?? 1);
        const structureCount = xrefs.filter((x: { database: string }) => x.database === 'PDB').length;
        const predicted = xrefs.some((x: { database: string }) => x.database === 'AlphaFoldDB');
        if (!structure && !predicted) continue; // nothing to show in 3D

        const organismRank = PREFERRED_ORGANISMS.findIndex(o => organism.startsWith(o));
        const score = Math.max(textScore(query, name), gene ? textScore(query, gene) + 1 : 0) + (r.annotationScore ?? 0) * 0.6
            + (organismRank === 0 ? 4 : organismRank > 0 ? 1.5 : 0) + (structure ? 1.5 : 0) + (r.entryType?.includes('Swiss-Prot') ? 2 : 0) + Math.min(2, structureCount / 20);
        const af: Target = { kind: 'alphafold', id: accession };
        hits.push({
            key: `protein/${accession}`,
            group: 'protein',
            title: name,
            detail: [gene, r.organism?.commonName ?? organism, `${r.sequence?.length ?? '?'} residues`].filter(Boolean).join(', '),
            target: structure ? { kind: 'pdb', id: structure.id } : af,
            alternatives: structure && predicted ? [{ label: 'AlphaFold prediction', target: af }] : [],
            badges: [structure ? `${structureCount} experimental ${structureCount === 1 ? 'structure' : 'structures'}` : 'Predicted only'],
            score,
        });
    }
    // The same protein from many species would otherwise fill the list: keep the best two of each name.
    const perName = new Map<string, number>();
    return hits.sort((a, b) => b.score - a.score).filter(h => {
        const n = (perName.get(h.title) ?? 0) + 1;
        perName.set(h.title, n);
        return n <= 2;
    }).slice(0, 8);
}

async function searchPdb(query: string, signal: AbortSignal): Promise<SearchHit[]> {
    const body = {
        query: { type: 'terminal', service: 'full_text', parameters: { value: query } },
        return_type: 'entry',
        request_options: { paginate: { start: 0, rows: 8 }, results_content_type: ['experimental'], sort: [{ sort_by: 'score', direction: 'desc' }] },
    };
    const response = await fetch('https://search.rcsb.org/rcsbsearch/v2/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    if (response.status === 204) return []; // the PDB's way of saying "no matches"
    if (!response.ok) throw new Error(`RCSB PDB answered ${response.status}`);
    const found: { identifier: string; score: number }[] = (await response.json()).result_set ?? [];
    if (!found.length) return [];
    const summaries = await fetchEntrySummaries(found.map(f => f.identifier), signal);
    const byId = new Map(summaries.map(s => [s.id, s]));
    return found.flatMap((f, rank) => {
        const s = byId.get(f.identifier);
        if (!s) return [];
        const detail = [s.method, s.resolution ? `${s.resolution.toFixed(1)} Å` : null, s.polymers[0]?.organism].filter(Boolean).join(', ');
        return [{ key: `pdb/${s.id}`, group: 'structure' as const, title: tidyTitle(s.title), detail, target: { kind: 'pdb' as const, id: s.id }, alternatives: [], badges: [`PDB ${s.id}`], score: f.score * 6 - rank * 0.1 }];
    });
}

const resultCache = new Map<string, SearchResults>();

/**
 * Search everything. `onUpdate` is called first with instant local results, then again
 * as each database answers. Abort the signal when the query changes.
 */
export async function search(query: string, onUpdate: (results: SearchResults) => void, signal: AbortSignal): Promise<void> {
    const q = query.trim();
    if (q.length < 2) return onUpdate({ query: q, hits: [], pending: false, failed: [] });
    const cachedResult = resultCache.get(fold(q));
    if (cachedResult) return onUpdate(cachedResult);

    const featured = searchFeatured(q);
    const direct: SearchHit[] = [];
    if (PDB_ID.test(q) && !featured.some(f => f.target.id === q.toUpperCase())) {
        direct.push({ key: `pdb/${q.toUpperCase()}`, group: 'structure', title: `PDB entry ${q.toUpperCase()}`, detail: 'Open this experimental structure', target: { kind: 'pdb', id: q.toUpperCase() }, alternatives: [], badges: [`PDB ${q.toUpperCase()}`], score: 100 });
    }
    if (UNIPROT_ACCESSION.test(q)) {
        direct.push({ key: `af/${q.toUpperCase()}`, group: 'protein', title: `AlphaFold prediction for ${q.toUpperCase()}`, detail: 'Open the predicted structure for this UniProt accession', target: { kind: 'alphafold', id: q.toUpperCase() }, alternatives: [], badges: ['Predicted'], score: 100 });
    }

    let proteins: SearchHit[] = [], structures: SearchHit[] = [];
    const failed: string[] = [];
    let outstanding = 2;
    const emit = (): void => {
        if (signal.aborted) return;
        const keys = new Set<string>();
        // Featured entries already cover their own PDB or UniProt entry; do not list those twice.
        const taken = new Set(featured.map(f => `${f.target.kind}/${f.target.id}`));
        const hits = [...direct, ...featured, ...proteins, ...structures].filter(h => {
            const id = `${h.target.kind}/${h.target.id}`;
            if (keys.has(h.key) || (h.group !== 'featured' && taken.has(id))) return false;
            keys.add(h.key);
            return true;
        });
        const results = { query: q, hits, pending: outstanding > 0, failed: [...failed] };
        if (outstanding === 0 && failed.length === 0) resultCache.set(fold(q), results);
        onUpdate(results);
    };
    emit();

    const settle = (name: string) => (error: unknown): void => {
        if ((error as Error).name !== 'AbortError') failed.push(name);
    };
    await Promise.all([
        searchUniProt(q, signal).then(h => { proteins = h; }, settle('UniProt')).finally(() => { outstanding--; emit(); }),
        searchPdb(q, signal).then(h => { structures = h; }, settle('the Protein Data Bank')).finally(() => { outstanding--; emit(); }),
    ]);
}
