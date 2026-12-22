/**
 * Clients for the public databases the app draws on. Featured entries are read from
 * local copies made by the data pipeline (public/data/featured); everything else is
 * fetched from the source at the moment you ask for it.
 *
 * Licences: RCSB PDB data CC0 1.0 · AlphaFold DB CC BY 4.0 · UniProt CC BY 4.0.
 */
import featuredList from './featured.json';
import type { ColorScheme } from '../mol/colors';
import type { DrawStyle } from '../viewer/viewer';
import type { MdIndexEntry, MdSystem } from '../md/protocol';
import type { TrajectoryIndexEntry } from '../motion/player';

export type Target =
    | { kind: 'pdb'; id: string }
    | { kind: 'alphafold'; id: string }
    | { kind: 'replay'; id: string }
    | { kind: 'live'; id: string };

export const targetKey = (t: Target): string => `${t.kind}/${t.id}`;
export const targetHash = (t: Target): string => `#/${t.kind === 'alphafold' ? 'af' : t.kind}/${t.id}`;

export interface Featured {
    id: string;
    name: string;
    blurb: string;
    pdb?: string;
    alphafold?: string;
    assembly?: string;
    uniprot?: string;
    tour?: string;
    replay?: string[];
    live?: string;
    style?: DrawStyle;
    scheme?: ColorScheme;
    tags: string[];
    /** A PDB-101 Molecule of the Month article on this protein: title and "year_month". */
    reading?: { title: string; motm: string };
}

export const FEATURED = featuredList as Featured[];
export const featuredTarget = (f: Featured): Target => (f.pdb ? { kind: 'pdb', id: f.pdb } : { kind: 'alphafold', id: f.alphafold! });
export const featuredFor = (t: Target): Featured | undefined =>
    FEATURED.find(f => (t.kind === 'pdb' && f.pdb === t.id.toUpperCase()) || (t.kind === 'alphafold' && f.alphafold === t.id.toUpperCase()) || (t.kind === 'replay' && f.replay?.includes(t.id)) || (t.kind === 'live' && f.live === t.id));

export const motmUrl = (motm: string): string => `https://doi.org/10.2210/rcsb_pdb/mom_${motm}`;

// ---- local copies ------------------------------------------------------------------

const DATA = `${import.meta.env.BASE_URL}data`;
let localIndex: Promise<Set<string>> | null = null;

/** Names of the files the pipeline has put in public/data/featured. */
function localFiles(): Promise<Set<string>> {
    localIndex ??= fetchJson<string[]>(`${DATA}/featured/index.json`).then(list => new Set(list), () => new Set<string>());
    return localIndex;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    // A dev server answers unknown paths with the app's HTML page; that is not data.
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw new Error(`${response.status} from ${new URL(url, location.href).host}`);
    return response.json() as Promise<T>;
}

async function fetchBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`${response.status} from ${new URL(url, location.href).host}`);
    return new Uint8Array(await response.arrayBuffer());
}

const cache = new Map<string, Promise<unknown>>();
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    let hit = cache.get(key) as Promise<T> | undefined;
    if (!hit) {
        hit = load();
        cache.set(key, hit);
        hit.catch(() => cache.delete(key));
    }
    return hit;
}

async function localOr<T>(file: string, local: (url: string) => Promise<T>, remote: () => Promise<T>): Promise<T> {
    if ((await localFiles()).has(file)) {
        try { return await local(`${DATA}/featured/${file}`); } catch { /* fall through to the source */ }
    }
    return remote();
}

// ---- RCSB Protein Data Bank ----------------------------------------------------------

export function fetchPdbStructure(id: string, signal?: AbortSignal): Promise<Uint8Array> {
    const lower = id.toLowerCase();
    return localOr(`${lower}.bcif`, url => fetchBytes(url, signal), async () => {
        try {
            return await fetchBytes(`https://models.rcsb.org/${lower}.bcif`, signal);
        } catch (error) {
            if ((error as Error).name === 'AbortError') throw error;
            throw new Error(`Could not load ${id.toUpperCase()} from the Protein Data Bank. Check the ID and your connection.`);
        }
    });
}

export interface EntryInfo {
    id: string;
    title: string;
    method: string;
    resolution: number | null;
    released: string | null;
    atomCount: number;
    citation: { title: string; journal: string; year: number | null; doi: string | null; authors: string[] } | null;
    polymers: { description: string; type: string; organism: string | null; chains: string[]; uniprot: string[] }[];
    ligands: { id: string; name: string; formula: string | null; weight: number | null; smiles: string | null; chains: string[] }[];
}

export const ENTRY_QUERY = `query($ids:[String!]!){entries(entry_ids:$ids){rcsb_id struct{title} exptl{method} rcsb_entry_info{resolution_combined deposited_atom_count} rcsb_accession_info{initial_release_date} rcsb_primary_citation{title journal_abbrev year pdbx_database_id_DOI rcsb_authors} polymer_entities{rcsb_polymer_entity{pdbx_description} entity_poly{rcsb_entity_polymer_type} rcsb_entity_source_organism{ncbi_scientific_name} rcsb_polymer_entity_container_identifiers{auth_asym_ids uniprot_ids}} nonpolymer_entities{nonpolymer_comp{chem_comp{id name formula formula_weight} rcsb_chem_comp_descriptor{SMILES_stereo} rcsb_chem_comp_synonyms{name provenance_source}} rcsb_nonpolymer_entity_container_identifiers{auth_asym_ids}}}}`;

const METHODS: Record<string, string> = { 'X-RAY DIFFRACTION': 'X-ray crystallography', 'ELECTRON MICROSCOPY': 'Cryo-electron microscopy', 'SOLUTION NMR': 'NMR in solution', 'SOLID-STATE NMR': 'Solid-state NMR', 'NEUTRON DIFFRACTION': 'Neutron diffraction', 'ELECTRON CRYSTALLOGRAPHY': 'Electron crystallography' };

/** Entry titles in the PDB are often upper case; make them readable without mangling acronyms. */
export function tidyTitle(title: string): string {
    if (title !== title.toUpperCase()) return title;
    const lower = title.toLowerCase();
    return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * A name a person would use: "Imatinib" rather than the systematic name. Only names the PDB
 * itself curates are considered (its chemical component dictionary is CC0).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ligandName(comp: any): string {
    const id: string = comp?.chem_comp?.id ?? '';
    const names: string[] = [comp?.chem_comp?.name, ...(comp?.rcsb_chem_comp_synonyms ?? []).filter((s: { provenance_source: string }) => s.provenance_source === 'PDB Reference Data').map((s: { name: string }) => s.name)].filter(Boolean);
    const plain = names.filter(n => /^[A-Za-z][A-Za-z ]+$/.test(n) && n.length <= 32).sort((a, b) => a.length - b.length)[0];
    const chosen = plain ?? (names[0] && names[0].length <= 36 ? names[0] : id);
    return chosen === id ? id : tidyTitle(chosen.toUpperCase());
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeEntry(e: any): EntryInfo {
    const c = e.rcsb_primary_citation;
    return {
        id: e.rcsb_id,
        title: tidyTitle(e.struct?.title ?? e.rcsb_id),
        method: METHODS[e.exptl?.[0]?.method] ?? e.exptl?.[0]?.method ?? 'Experimental structure',
        resolution: e.rcsb_entry_info?.resolution_combined?.[0] ?? null,
        released: e.rcsb_accession_info?.initial_release_date?.slice(0, 10) ?? null,
        atomCount: e.rcsb_entry_info?.deposited_atom_count ?? 0,
        citation: c ? { title: c.title ?? '', journal: c.journal_abbrev ?? '', year: c.year ?? null, doi: c.pdbx_database_id_DOI ?? null, authors: c.rcsb_authors ?? [] } : null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        polymers: (e.polymer_entities ?? []).map((p: any) => ({
            description: tidyTitle(p.rcsb_polymer_entity?.pdbx_description ?? 'Chain'),
            type: p.entity_poly?.rcsb_entity_polymer_type ?? 'Protein',
            organism: p.rcsb_entity_source_organism?.[0]?.ncbi_scientific_name ?? null,
            chains: p.rcsb_polymer_entity_container_identifiers?.auth_asym_ids ?? [],
            uniprot: p.rcsb_polymer_entity_container_identifiers?.uniprot_ids ?? [],
        })),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ligands: (e.nonpolymer_entities ?? []).map((n: any) => ({
            id: n.nonpolymer_comp?.chem_comp?.id,
            name: ligandName(n.nonpolymer_comp),
            formula: n.nonpolymer_comp?.chem_comp?.formula ?? null,
            weight: n.nonpolymer_comp?.chem_comp?.formula_weight ?? null,
            smiles: n.nonpolymer_comp?.rcsb_chem_comp_descriptor?.SMILES_stereo ?? null,
            chains: n.rcsb_nonpolymer_entity_container_identifiers?.auth_asym_ids ?? [],
        })),
    };
}

async function queryEntries(ids: string[], signal?: AbortSignal): Promise<EntryInfo[]> {
    const body = JSON.stringify({ query: ENTRY_QUERY, variables: { ids } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await fetchJson<any>('https://data.rcsb.org/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal });
    return (result.data?.entries ?? []).filter(Boolean).map(normalizeEntry);
}

export function fetchEntryInfo(id: string): Promise<EntryInfo | null> {
    const upper = id.toUpperCase();
    return cached(`entry/${upper}`, () => localOr(`${upper.toLowerCase()}.entry.json`, async url => normalizeEntry(await fetchJson(url)), async () => (await queryEntries([upper]))[0] ?? null));
}

/** Titles and methods for a batch of entries (search results). */
export function fetchEntrySummaries(ids: string[], signal?: AbortSignal): Promise<EntryInfo[]> {
    return queryEntries(ids, signal);
}

// ---- AlphaFold Protein Structure Database ---------------------------------------------

export interface Prediction {
    accession: string;
    description: string;
    gene: string | null;
    organism: string;
    modelVersion: number;
    modelDate: string | null;
    /** Mean pLDDT over the whole chain, 0 to 100. */
    meanConfidence: number;
    /** Share of residues in each confidence band, 0 to 1: very high, high, low, very low. */
    bands: [number, number, number, number];
    bcifUrl: string;
    length: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizePrediction(p: any): Prediction {
    return {
        accession: p.uniprotAccession,
        description: p.uniprotDescription ?? p.uniprotId ?? p.uniprotAccession,
        gene: p.gene ?? null,
        organism: p.organismScientificName ?? '',
        modelVersion: p.latestVersion ?? 0,
        modelDate: p.modelCreatedDate?.slice(0, 10) ?? null,
        meanConfidence: p.globalMetricValue ?? 0,
        bands: [p.fractionPlddtVeryHigh ?? 0, p.fractionPlddtConfident ?? 0, p.fractionPlddtLow ?? 0, p.fractionPlddtVeryLow ?? 0],
        bcifUrl: p.bcifUrl,
        length: (p.uniprotEnd ?? 0) - (p.uniprotStart ?? 1) + 1,
    };
}

export function fetchPrediction(accession: string): Promise<Prediction> {
    const acc = accession.toUpperCase();
    return cached(`af/${acc}`, () => localOr(`AF-${acc}.json`, async url => normalizePrediction(await fetchJson(url)), async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let list: any[];
        try {
            list = await fetchJson(`https://alphafold.ebi.ac.uk/api/prediction/${acc}`);
        } catch {
            throw new Error(`The AlphaFold Database has no prediction for ${acc}.`);
        }
        if (!list.length) throw new Error(`The AlphaFold Database has no prediction for ${acc}.`);
        return normalizePrediction(list[0]);
    }));
}

export async function fetchPredictionStructure(prediction: Prediction, signal?: AbortSignal): Promise<Uint8Array> {
    return localOr(`AF-${prediction.accession}.bcif`, url => fetchBytes(url, signal), () => fetchBytes(prediction.bcifUrl, signal));
}

// ---- UniProt ---------------------------------------------------------------------------

export interface Story {
    accession: string;
    name: string;
    gene: string | null;
    organism: string;
    length: number;
    functions: string[];
    locations: string[];
    subunit: string | null;
    diseases: { name: string; acronym: string | null; description: string }[];
}

export const STORY_FIELDS = 'accession,id,protein_name,gene_primary,organism_name,length,cc_function,cc_subcellular_location,cc_disease,cc_subunit';
export const storyUrl = (accession: string): string => `https://rest.uniprot.org/uniprotkb/search?query=accession:${accession}&fields=${STORY_FIELDS}&format=json&size=1`;

/** UniProt prose carries inline evidence tags; they are noise for a general reader. */
const cleanProse = (text: string): string => text.replace(/\s*\((?:PubMed:\d+(?:,\s*)?)+\)/g, '').replace(/\s*\(By similarity\)/g, '').replace(/\s*\(Probable\)/g, '').replace(/\s+([.,;])/g, '$1').trim();
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeStory(r: any): Story {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const comments: any[] = r.comments ?? [];
    const d = r.proteinDescription ?? {};
    const locations = new Set<string>();
    for (const c of comments) if (c.commentType === 'SUBCELLULAR LOCATION') for (const l of c.subcellularLocations ?? []) if (l.location?.value) locations.add(l.location.value);
    return {
        accession: r.primaryAccession,
        name: d.recommendedName?.fullName?.value ?? d.submissionNames?.[0]?.fullName?.value ?? r.uniProtkbId ?? r.primaryAccession,
        gene: r.genes?.[0]?.geneName?.value ?? null,
        organism: r.organism?.commonName ? `${r.organism.commonName} (${r.organism.scientificName})` : (r.organism?.scientificName ?? ''),
        length: r.sequence?.length ?? 0,
        // A FUNCTION comment tied to a named fragment describes that fragment, not the protein as a whole:
        // those are used, labelled, only when there is no note for the whole protein (ubiquitin is one such).
        functions: ((all: any[]) => { // eslint-disable-line @typescript-eslint/no-explicit-any
            const whole = all.filter(c => !c.molecule);
            return (whole.length ? whole : all).flatMap(c => (c.texts ?? []).map((t: { value: string }) => (c.molecule ? `${c.molecule}: ` : '') + sentence(cleanProse(t.value))));
        })(comments.filter(c => c.commentType === 'FUNCTION')),
        locations: [...locations],
        subunit: comments.filter(c => c.commentType === 'SUBUNIT').flatMap(c => (c.texts ?? []).map((t: { value: string }) => sentence(cleanProse(t.value))))[0] ?? null,
        diseases: comments.filter(c => c.commentType === 'DISEASE' && c.disease?.diseaseId).map(c => ({ name: c.disease.diseaseId, acronym: c.disease.acronym ?? null, description: sentence(cleanProse(c.disease.description ?? '')) })),
    };
}

export function fetchStory(accession: string): Promise<Story | null> {
    const acc = accession.toUpperCase();
    return cached(`story/${acc}`, () => localOr(`${acc}.uniprot.json`, async url => normalizeStory(await fetchJson(url)), async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await fetchJson<any>(storyUrl(acc));
        return result.results?.[0] ? normalizeStory(result.results[0]) : null;
    }));
}

// ---- motion data built by the pipeline ---------------------------------------------------

export const trajectoryBase = (key: string): string => `${DATA}/traj/${key}`;
export const fetchTrajectoryIndex = (): Promise<TrajectoryIndexEntry[]> => cached('traj-index', () => fetchJson<TrajectoryIndexEntry[]>(`${DATA}/traj/index.json`).catch(() => []));
export const fetchMdIndex = (): Promise<MdIndexEntry[]> => cached('md-index', () => fetchJson<MdIndexEntry[]>(`${DATA}/md/index.json`).catch(() => []));

export async function fetchMdSystem(key: string): Promise<MdSystem> {
    try {
        return await fetchJson<MdSystem>(`${DATA}/md/${key}.json`);
    } catch {
        throw new Error('This live simulation is not on this machine. Run "npm run data" to prepare it.');
    }
}
