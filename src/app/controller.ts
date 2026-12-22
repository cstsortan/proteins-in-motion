/**
 * The application: what is on stage, how it got there, and what it is doing.
 * React reads `store`; everything that touches the viewer happens here.
 */
import { analyseLigand, type LigandChemistry } from '../chem/rdkit';
import { describePocket, findLigands, ligandQueryBlock, type Ligand, type Pocket } from '../chem/ligand';
import {
    FEATURED, featuredFor, fetchEntryInfo, fetchMdIndex, fetchMdSystem, fetchPdbStructure, fetchPrediction, fetchPredictionStructure, fetchStory,
    fetchTrajectoryIndex, targetHash, targetKey, trajectoryBase, type EntryInfo, type Featured, type Prediction, type Story, type Target,
} from '../data/sources';
import { tourById, type Tour } from '../data/tours';
import { LiveSimulation, liveSimulationSupport, type EngineInfo } from '../md/client';
import type { MdState, MdSystem } from '../md/protocol';
import type { ColorScheme } from '../mol/colors';
import { describeAtom, select, type Sel } from '../mol/select';
import { AtomFlag, loadStructure, type LoadedStructure } from '../mol/structure';
import { ReplayClock, Trajectory, type TrajectoryMeta } from '../motion/player';
import { easeInOut } from '../render/math';
import { createStore } from '../ui/store';
import { Viewer, type DrawStyle } from '../viewer/viewer';
import { count, openedLabel } from './visits';

export type Provenance = 'still' | 'predicted' | 'replay' | 'live';

/** The same condition as the small-screen rules in styles.css. */
const ONE_COLUMN = matchMedia('(max-width: 820px), (max-height: 520px)');

export interface RelatedLink {
    kind: Provenance | 'tour';
    label: string;
    hint: string;
    href: string;
}

export interface Subject {
    target: Target;
    name: string;
    /** Where it comes from, in a few words: "PDB 4HHB". */
    kicker: string;
    blurb: string | null;
    featured: Featured | null;
    pdbId: string | null;
    provenance: { kind: Provenance; text: string };
    atomCount: number;
    residueCount: number;
    chainCount: number;
}

export interface ReplayView {
    meta: TrajectoryMeta;
    /** Fractional frame index. */
    position: number;
    playing: boolean;
    /** Frames per second. */
    rate: number;
    loadedFrames: number;
    refold: boolean;
}

export interface LiveView {
    name: string;
    forcefield: string;
    numAtoms: number;
    stepFs: number;
    status: 'starting' | 'running' | 'paused' | 'failed';
    message: string | null;
    temperature: number;
    state: MdState | null;
    info: EngineInfo | null;
    grabbing: string | null;
    /** How far the WebAssembly engine's starting energy is from native OpenMM's, kJ/mol. */
    energyCheck: number | null;
}

export interface LigandView {
    index: number;
    id: string;
    name: string;
    formula: string | null;
    chain: string;
    pocketResidues: string[];
    polar: { label: string; distance: number }[];
    chemistry: LigandChemistry | null;
    chemistryError: string | null;
    /** True while the ligand is drawn pulled out of its pocket. */
    out: boolean;
}

export interface AppState {
    page: 'home' | 'view';
    phase: 'idle' | 'loading' | 'ready' | 'error';
    loadingLabel: string;
    error: string | null;
    busy: string | null;
    renderer: 'webgpu' | 'webgl2' | null;
    subject: Subject | null;
    entry: EntryInfo | null;
    prediction: Prediction | null;
    stories: Story[];
    related: RelatedLink[];
    style: DrawStyle;
    scheme: ColorScheme;
    hydrogens: boolean;
    hasRibbon: boolean;
    hasHydrogens: boolean;
    assemblies: string[];
    assembly: string | null;
    ligands: Ligand[];
    ligand: LigandView | null;
    replay: ReplayView | null;
    live: LiveView | null;
    tour: { tour: Tour; step: number } | null;
    hover: { label: string; x: number; y: number } | null;
    fps: number;
    about: boolean;
}

const INITIAL: AppState = {
    page: 'home', phase: 'idle', loadingLabel: '', error: null, busy: null, renderer: null, subject: null, entry: null, prediction: null, stories: [], related: [],
    style: 'cartoon', scheme: 'chain', hydrogens: false, hasRibbon: true, hasHydrogens: false, assemblies: [], assembly: null, ligands: [], ligand: null,
    replay: null, live: null, tour: null, hover: null, fps: 0, about: false,
};

interface OpenOptions {
    style?: DrawStyle;
    scheme?: ColorScheme;
    assembly?: string | null;
    /** Opened as the home page's backdrop rather than as a page of its own. */
    ambient?: boolean;
    /** Keep the running tour (the tour itself asked for this structure). */
    keepTour?: boolean;
}

const HOME_BACKDROPS: Target[] = [{ kind: 'replay', id: 'mdcath-1ak2A00-320' }, { kind: 'pdb', id: '4HHB' }];
const UNDOCK_DISTANCE = 17;

export class App {
    readonly store = createStore<AppState>(INITIAL);
    viewer!: Viewer;

    private loadToken = 0;
    private abort: AbortController | null = null;
    private loaded: LoadedStructure | null = null;
    private current: Target | null = null;
    /** For each displayed atom, its index in the source file (trajectory and engine order); null when identical. */
    private order: Int32Array | null = null;
    private display: Float32Array = new Float32Array(0);
    private scratch: Float32Array = new Float32Array(0);
    private trajectory: Trajectory | null = null;
    private clock: ReplayClock | null = null;
    private simulation: LiveSimulation | null = null;
    private pendingLive: Float32Array | null = null;
    private lastLiveReport = 0;
    private pocket: Pocket | null = null;
    private dock: { atoms: number[]; from: number; to: number; started: number; base: Float32Array } | null = null;
    private routing = false;
    /** Engine index of the atom being pulled, or -1. */
    private grabbed = -1;

    /** On the start page the molecule stands to the right of the text, unless the layout is one column (see styles.css). */
    private homeShift(): [number, number] {
        return ONE_COLUMN.matches ? [0, 0] : [0.4, 0.02];
    }

    async attach(canvas: HTMLCanvasElement): Promise<void> {
        const params = new URLSearchParams(location.search);
        this.viewer = await Viewer.create(canvas, params.get('renderer') === 'webgl' ? 'webgl2' : 'webgpu');
        this.store.set({ renderer: this.viewer.renderer.kind });
        this.viewer.onFrame = (_now, dt) => this.tick(dt);
        this.viewer.onBusy = busy => this.store.set({ busy });
        ONE_COLUMN.addEventListener('change', () => { if (this.store.get().page === 'home') this.viewer.camera.shift = this.homeShift(); });
        this.viewer.onStats = fps => this.store.set({ fps: Math.round(fps) });
        this.viewer.onInteract = () => { this.viewer.camera.autoRotate = 0; };
        this.viewer.onHover = hover => {
            const atoms = this.loaded?.atoms;
            if (!hover || !atoms || this.store.get().page === 'home') return this.store.set({ hover: null });
            this.store.set({ hover: { label: `${describeAtom(atoms, hover.atom)}, atom ${atoms.name[hover.atom]}`, x: hover.x, y: hover.y } });
        };
        window.addEventListener('hashchange', () => void this.route());
        await this.route();
    }

    // ---- routing ----------------------------------------------------------------------

    /** Read the address bar and show what it names. */
    async route(): Promise<void> {
        if (this.routing) return;
        const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
        const parts = path.split('/').filter(Boolean);
        const params = new URLSearchParams(query);
        const options: OpenOptions = {
            style: (params.get('style') as DrawStyle | null) ?? undefined,
            scheme: (params.get('scheme') as ColorScheme | null) ?? undefined,
            assembly: params.get('assembly') ?? undefined,
        };
        const kind = parts[0];
        if (kind === 'tour' && tourById(parts[1])) return this.startTour(parts[1], Math.max(0, (parseInt(parts[2]) || 1) - 1));
        if ((kind === 'pdb' || kind === 'af' || kind === 'replay' || kind === 'live') && parts[1]) {
            const target = { kind: kind === 'af' ? 'alphafold' : kind, id: kind === 'pdb' || kind === 'af' ? parts[1].toUpperCase() : parts[1] } as Target;
            count('protein-opened', { id: openedLabel(target), kind: target.kind });
            await this.open(target, options);
            const wanted = params.get('ligand');
            if (wanted) {
                const index = this.store.get().ligands.findIndex(l => l.id === wanted.toUpperCase());
                if (index >= 0) await this.showLigand(index);
            }
            return;
        }
        return this.openHome();
    }

    /** Change the address without re-running the router (the change came from us). */
    private setHash(hash: string): void {
        if (location.hash === hash) return;
        this.routing = true;
        history.pushState(null, '', hash || location.pathname + location.search);
        this.routing = false;
    }

    go(target: Target): void {
        location.hash = targetHash(target);
    }

    async openHome(): Promise<void> {
        this.store.set({ page: 'home', tour: null });
        const index = await fetchTrajectoryIndex();
        const backdrop = HOME_BACKDROPS.find(t => t.kind !== 'replay' || index.some(e => e.key === t.id))!;
        await this.open(backdrop, { ambient: true });
    }

    // ---- loading ----------------------------------------------------------------------

    private stopMotion(): void {
        this.simulation?.dispose();
        this.simulation = null;
        this.pendingLive = null;
        this.trajectory = null;
        this.clock = null;
        this.dock = null;
        this.pocket = null;
        this.viewer.grab = null;
    }

    async open(target: Target, options: OpenOptions = {}): Promise<void> {
        const token = ++this.loadToken;
        this.abort?.abort();
        this.abort = new AbortController();
        const { signal } = this.abort;
        this.stopMotion();
        const featured = featuredFor(target) ?? null;
        const labels: Record<Target['kind'], string> = {
            pdb: `Fetching ${target.id} from the Protein Data Bank`,
            alphafold: `Fetching the AlphaFold prediction for ${target.id}`,
            replay: 'Loading the simulation',
            live: 'Starting the simulation engine',
        };
        this.store.set({
            page: options.ambient ? 'home' : 'view', phase: 'loading', loadingLabel: labels[target.kind], error: null, ligand: null, replay: null, live: null, hover: null,
            tour: options.keepTour ? this.store.get().tour : null,
        });

        try {
            let loaded: LoadedStructure;
            let subject: Omit<Subject, 'atomCount' | 'residueCount' | 'chainCount' | 'target' | 'featured'>;
            let style: DrawStyle = 'cartoon';
            let scheme: ColorScheme | null = null;
            let prediction: Prediction | null = null;
            let trajectory: Trajectory | null = null;
            let system: MdSystem | null = null;
            let uniprot: string[] = featured?.uniprot ? [featured.uniprot] : [];
            const assembly = options.assembly === undefined ? (target.kind === 'pdb' ? featured?.assembly ?? null : null) : options.assembly;

            if (target.kind === 'pdb') {
                loaded = await loadStructure(await fetchPdbStructure(target.id, signal), 'bcif', { assembly: assembly ?? undefined });
                subject = { name: featured?.name ?? `PDB entry ${target.id}`, kicker: `PDB ${target.id}`, blurb: featured?.blurb ?? null, pdbId: target.id, provenance: { kind: 'still', text: 'Experimental structure. A single snapshot: nothing here is moving.' } };
            } else if (target.kind === 'alphafold') {
                prediction = await fetchPrediction(target.id);
                loaded = await loadStructure(await fetchPredictionStructure(prediction, signal), 'bcif');
                subject = {
                    name: featured?.name ?? prediction.description, kicker: `AlphaFold AF-${prediction.accession}`, blurb: featured?.blurb ?? null, pdbId: null,
                    provenance: { kind: 'predicted', text: `Computed by AlphaFold from the sequence, not measured. Mean confidence ${prediction.meanConfidence.toFixed(0)} out of 100.` },
                };
                scheme = 'confidence';
                uniprot = [prediction.accession];
            } else if (target.kind === 'replay') {
                const opened = await Trajectory.open(trajectoryBase(target.id), signal);
                trajectory = opened.trajectory;
                loaded = await loadStructure(opened.topology, 'pdb');
                const { meta } = trajectory;
                subject = {
                    name: featured?.name ?? meta.name, kicker: `${meta.source} simulation of PDB ${meta.pdbId}`, blurb: featured?.blurb ?? null, pdbId: meta.pdbId,
                    provenance: { kind: 'replay', text: `A recording of a research simulation: ${formatDuration(trajectory.durationPs)} at ${meta.temperatureK} K, from ${meta.source}. It was computed on a cluster, not in your browser.` },
                };
                scheme = 'structure';
                if (meta.uniprot && !uniprot.length) uniprot = [meta.uniprot];
            } else {
                const support = liveSimulationSupport();
                if (!support.ok) throw new Error(support.reason);
                system = await fetchMdSystem(target.id);
                loaded = await loadStructure(system.pdb, 'pdb');
                subject = {
                    name: featured?.name ?? system.name, kicker: `Live simulation of PDB ${system.pdbId}`, blurb: featured?.blurb ?? null, pdbId: system.pdbId,
                    provenance: { kind: 'live', text: 'Every frame is computed now, in your browser, by OpenMM compiled to WebAssembly.' },
                };
                style = 'ballAndStick';
                scheme = 'element';
            }
            if (token !== this.loadToken) return;

            const { atoms } = loaded;
            const polymerChains = atoms.chainKind.filter(k => k === 'polymer').length;
            // Count what a biochemist would: residues of the chains, not each water molecule.
            let polymerResidues = 0;
            for (let r = 0; r < atoms.residueCount; r++) if (atoms.chainKind[atoms.residueChain[r]] === 'polymer') polymerResidues++;
            style = options.style ?? featured?.style ?? style;
            scheme = options.scheme ?? (target.kind === 'pdb' ? featured?.scheme : null) ?? scheme ?? (polymerChains > 1 ? 'chain' : 'structure');
            if (scheme === 'confidence' && target.kind !== 'alphafold') scheme = 'chain';

            this.loaded = loaded;
            this.current = target;
            this.order = isIdentity(atoms.sourceIndex) ? null : atoms.sourceIndex;
            this.display = new Float32Array(atoms.count * 3);
            this.scratch = new Float32Array(atoms.count * 3);
            const flexibility = trajectory && trajectory.meta.rmsf.length === atoms.residueCount ? trajectory.meta.rmsf : null;
            const { camera } = this.viewer;
            camera.shift = options.ambient ? this.homeShift() : [0, 0];
            await this.viewer.show(loaded, { style, scheme, residueFlexibility: flexibility });
            if (token !== this.loadToken) return;
            camera.autoRotate = options.ambient ? 0.1 : 0;
            if (options.ambient) camera.setPose({ ...camera.pose, distance: camera.pose.distance * 1.12 });

            let hasHydrogens = false;
            for (let i = 0; i < atoms.count && !hasHydrogens; i++) hasHydrogens = (atoms.flags[i] & AtomFlag.Hydrogen) !== 0;
            this.store.set({
                phase: 'ready', loadingLabel: '',
                subject: { ...subject, target, featured, atomCount: atoms.count, residueCount: polymerResidues, chainCount: polymerChains },
                entry: null, prediction, stories: [], related: [], style, scheme, hydrogens: false, hasRibbon: this.viewer.hasRibbon, hasHydrogens,
                assemblies: target.kind === 'pdb' ? loaded.assemblyIds : [], assembly: loaded.isPlainModel ? null : assembly,
                ligands: findLigands(atoms), ligand: null,
            });

            if (trajectory) this.beginReplay(trajectory, options.ambient ?? false);
            if (trajectory && !options.ambient) count('replay-played', { id: target.id }); // a replay starts playing as it opens
            if (system) void this.beginLive(system, token);
            void this.describe(token, subject.pdbId, uniprot, target);
        } catch (error) {
            if (token !== this.loadToken || (error as Error).name === 'AbortError') return;
            console.error(error);
            this.store.set({ phase: 'error', error: (error as Error).message || 'Something went wrong while loading.' });
        }
    }

    /** Fill in the text around the structure: entry details, UniProt notes, related views. */
    private async describe(token: number, pdbId: string | null, uniprot: string[], target: Target): Promise<void> {
        const current = (): boolean => token === this.loadToken;
        const [entry, trajectories, systems] = await Promise.all([pdbId ? fetchEntryInfo(pdbId).catch(() => null) : null, fetchTrajectoryIndex(), fetchMdIndex()]);
        if (!current()) return;
        const subject = this.store.get().subject!;
        const patch: Partial<AppState> = { entry };
        if (entry && target.kind === 'pdb') {
            const resolution = entry.resolution ? `, ${entry.resolution.toFixed(2)} Å resolution` : '';
            patch.subject = { ...subject, name: subject.featured?.name ?? entry.title, provenance: { kind: 'still', text: `Measured by ${lowerFirst(entry.method)}${resolution}. A single snapshot: nothing here is moving.` } };
        }
        if (!uniprot.length && entry) uniprot = [...new Set(entry.polymers.flatMap(p => p.uniprot))];

        const related: RelatedLink[] = [];
        const featured = subject.featured;
        if (featured?.tour && tourById(featured.tour)) related.push({ kind: 'tour', label: `Take the tour: ${tourById(featured.tour)!.title}`, hint: `${tourById(featured.tour)!.minutes} minutes, ${tourById(featured.tour)!.steps.length} steps`, href: `#/tour/${featured.tour}` });
        for (const t of trajectories) {
            if (t.pdbId !== pdbId || (target.kind === 'replay' && target.id === t.key)) continue;
            related.push({ kind: 'replay', label: `Watch it move at ${t.temperatureK} K`, hint: `Replay ${formatDuration((t.numFrames - 1) * t.frameIntervalPs)} of simulation from ${t.source}`, href: targetHash({ kind: 'replay', id: t.key }) });
        }
        for (const s of systems) {
            if (s.pdbId !== pdbId || target.kind === 'live') continue;
            related.push({ kind: 'live', label: 'Simulate it live', hint: `${s.numAtoms.toLocaleString()} atoms, computed in your browser`, href: targetHash({ kind: 'live', id: s.key }) });
        }
        if (pdbId && target.kind !== 'pdb') related.push({ kind: 'still', label: `See the experimental structure`, hint: `PDB ${pdbId}, with everything the experiment resolved`, href: targetHash({ kind: 'pdb', id: pdbId }) });
        if (uniprot[0] && target.kind === 'pdb') related.push({ kind: 'predicted', label: 'Compare with the AlphaFold prediction', hint: `Predicted structure for UniProt ${uniprot[0]}`, href: targetHash({ kind: 'alphafold', id: uniprot[0] }) });
        this.store.set({ ...patch, related });
        // A ligand card opened before the entry details arrived gets its proper name now.
        const card = this.store.get().ligand;
        const named = card && entry?.ligands.find(l => l.id === card.id);
        if (card && named) this.store.set({ ligand: { ...card, name: named.name, formula: named.formula } });

        const stories = (await Promise.all(uniprot.slice(0, 3).map(a => fetchStory(a).catch(() => null)))).filter((s): s is Story => s !== null);
        if (current()) this.store.set({ stories });
    }

    // ---- appearance -------------------------------------------------------------------

    async setStyle(style: DrawStyle): Promise<void> {
        this.store.set({ style });
        await this.viewer.setOptions({ style });
    }

    async setScheme(scheme: ColorScheme): Promise<void> {
        this.store.set({ scheme });
        await this.viewer.setOptions({ scheme });
    }

    async setHydrogens(hydrogens: boolean): Promise<void> {
        this.store.set({ hydrogens });
        await this.viewer.setOptions({ showHydrogens: hydrogens });
    }

    setAssembly(assembly: string | null): void {
        if (this.current?.kind !== 'pdb') return;
        const { style, scheme } = this.store.get();
        void this.open(this.current, { assembly, style, scheme });
    }

    resetView(): void {
        if (this.loaded) this.viewer.camera.flyTo(this.viewer.defaultPose(), 700);
    }

    // ---- replay -----------------------------------------------------------------------

    private beginReplay(trajectory: Trajectory, ambient: boolean): void {
        this.trajectory = trajectory;
        this.clock = new ReplayClock(trajectory);
        this.clock.rate = ambient ? 20 : 30;
        this.clock.playing = true;
        const publish = (): void => {
            if (this.trajectory !== trajectory) return;
            const replay = this.store.get().replay;
            if (replay) this.store.set({ replay: { ...replay, loadedFrames: trajectory.loadedFrames } });
        };
        trajectory.onProgress = publish;
        this.store.set({ replay: { meta: trajectory.meta, position: 0, playing: true, rate: this.clock.rate, loadedFrames: trajectory.loadedFrames, refold: false } });
    }

    private patchReplay(patch: Partial<ReplayView>): void {
        const replay = this.store.get().replay;
        if (replay) this.store.set({ replay: { ...replay, ...patch } });
    }

    setPlaying(playing: boolean): void {
        if (!this.clock || !this.trajectory) return;
        if (playing && this.clock.position >= this.trajectory.frameCount - 1) this.clock.position = 0;
        this.clock.playing = playing;
        this.patchReplay({ playing });
    }

    setRate(rate: number): void {
        if (!this.clock) return;
        this.clock.rate = rate;
        this.patchReplay({ rate });
    }

    seek(position: number): void {
        if (!this.clock || !this.trajectory) return;
        this.clock.position = Math.max(0, Math.min(this.trajectory.frameCount - 1, position));
        this.showReplayFrame();
    }

    async setRefold(refold: boolean): Promise<void> {
        this.patchReplay({ refold });
        await this.viewer.setOptions({ refold });
        this.showReplayFrame();
    }

    private showReplayFrame(): void {
        const { trajectory, clock } = this;
        if (!trajectory || !clock) return;
        if (trajectory.sample(clock.position, this.scratch)) this.viewer.setCoordinates(this.toDisplay(this.scratch));
        this.patchReplay({ position: clock.position, playing: clock.playing });
    }

    /** Reorder positions from file order into display order. */
    private toDisplay(source: Float32Array): Float32Array {
        const { order, display } = this;
        if (!order) { display.set(source); return display; }
        for (let i = 0; i < order.length; i++) {
            const s = order[i] * 3;
            display[i * 3] = source[s]; display[i * 3 + 1] = source[s + 1]; display[i * 3 + 2] = source[s + 2];
        }
        return display;
    }

    // ---- live simulation --------------------------------------------------------------

    private async beginLive(system: MdSystem, token: number): Promise<void> {
        const temperature = 300;
        const view: LiveView = { name: system.name, forcefield: system.forcefield, numAtoms: system.numAtoms, stepFs: system.stepFs, status: 'starting', message: null, temperature, state: null, info: null, grabbing: null, energyCheck: null };
        this.store.set({ live: view });
        let simulation: LiveSimulation;
        try {
            simulation = await LiveSimulation.start(system, temperature);
        } catch (error) {
            if (token === this.loadToken) this.patchLive({ status: 'failed', message: (error as Error).message });
            return;
        }
        if (token !== this.loadToken) return simulation.dispose();
        this.simulation = simulation;
        simulation.onFrame = (positions, state, restarted) => {
            this.pendingLive = positions;
            const now = performance.now();
            if (restarted) this.patchLive({ message: 'That pulled it apart further than the model can follow, so it was put back to the folded structure.' });
            if (now - this.lastLiveReport > 200) {
                this.lastLiveReport = now;
                this.patchLive({ state });
            }
        };
        simulation.onError = message => this.patchLive({ status: 'failed', message });
        const { atoms } = this.loaded!;
        let pulled = false;
        this.viewer.grab = {
            start: (atom, target) => {
                if (this.store.get().live?.status !== 'running') return false;
                if (!pulled) count('live-pulled', { id: system.key }); // once for each simulation, not for each drag
                pulled = true;
                this.grabbed = this.order ? this.order[atom] : atom;
                simulation.pull(this.grabbed, target);
                this.patchLive({ grabbing: describeAtom(atoms, atom), message: null });
                return true;
            },
            move: target => {
                if (this.grabbed >= 0) simulation.pull(this.grabbed, target);
            },
            end: () => {
                simulation.release();
                this.grabbed = -1;
                this.patchLive({ grabbing: null });
            },
        };
        simulation.run(true);
        this.patchLive({ status: 'running', info: simulation.info, energyCheck: simulation.info ? simulation.info.potential - system.referencePotentialKj : null });
    }

    private patchLive(patch: Partial<LiveView>): void {
        const live = this.store.get().live;
        if (live) this.store.set({ live: { ...live, ...patch } });
    }

    setLiveRunning(running: boolean): void {
        if (!this.simulation) return;
        this.simulation.run(running);
        this.patchLive({ status: running ? 'running' : 'paused' });
    }

    setTemperature(kelvin: number): void {
        this.simulation?.setTemperature(kelvin);
        this.patchLive({ temperature: kelvin });
    }

    resetLive(): void {
        this.simulation?.reset();
        this.patchLive({ message: null });
    }

    // ---- ligands ----------------------------------------------------------------------

    async showLigand(index: number, fly = true): Promise<void> {
        const loaded = this.loaded;
        const ligand = this.store.get().ligands[index];
        if (!loaded || !ligand) return;
        const { atoms } = loaded;
        const pocket = (this.pocket = describePocket(atoms, ligand, this.viewer.xyz));
        const info = this.store.get().entry?.ligands.find(l => l.id === ligand.id) ?? (await fetchEntryInfo(this.store.get().subject?.pdbId ?? '').catch(() => null))?.ligands.find(l => l.id === ligand.id);
        const mask = new Uint8Array(atoms.count);
        for (const a of ligand.atoms) mask[a] = 1;
        const contacts = Uint32Array.from(pocket.polar.flatMap(c => [c.ligandAtom, c.proteinAtom]));
        const view: LigandView = {
            index, id: ligand.id, name: info?.name ?? ligand.id, formula: info?.formula ?? null, chain: ligand.chain, pocketResidues: pocket.residueLabels,
            polar: pocket.polar.map(c => ({ label: c.label, distance: c.distance })), chemistry: null, chemistryError: null, out: false,
        };
        this.store.set({ ligand: view });
        const focus = new Uint8Array(atoms.count);
        for (let i = 0; i < atoms.count; i++) focus[i] = mask[i] | pocket.residues[i];
        await this.viewer.setOptions({ detail: pocket.residues, emphasis: mask, contacts, focus: fly ? focus : this.viewer.options.focus });
        if (fly) {
            // Look in through the mouth of the pocket.
            const pose = this.viewer.poseFor(mask, 1.9, pocket.exit);
            if (pose) this.viewer.camera.flyTo(pose, 900);
        }
        if (!info?.smiles) return this.patchLigand(index, { chemistryError: 'No chemical description is available for this ligand.' });
        const contactAtoms = [...new Set(pocket.polar.map(c => ligand.atoms.indexOf(c.ligandAtom)))].filter(i => i >= 0);
        try {
            const chemistry = await analyseLigand(info.smiles, ligandQueryBlock(atoms, ligand), contactAtoms);
            this.patchLigand(index, { chemistry });
        } catch (error) {
            this.patchLigand(index, { chemistryError: (error as Error).message });
        }
    }

    private patchLigand(index: number, patch: Partial<LigandView>): void {
        const ligand = this.store.get().ligand;
        if (ligand && ligand.index === index) this.store.set({ ligand: { ...ligand, ...patch } });
    }

    async closeLigand(): Promise<void> {
        if (this.store.get().ligand?.out) this.finishDock(0);
        this.dock = null;
        this.pocket = null;
        this.store.set({ ligand: null });
        await this.viewer.setOptions({ detail: null, emphasis: null, contacts: null, focus: null });
    }

    /** Slide the ligand out of its pocket along a straight line, or back in. An illustration, not a simulation. */
    toggleDock(): void {
        const view = this.store.get().ligand;
        const loaded = this.loaded;
        if (!view || !loaded || !this.pocket || this.dock) return;
        const ligand = this.store.get().ligands[view.index];
        const { atoms } = loaded;
        const residue = atoms.residueOf[ligand.atoms[0]];
        const members: number[] = [];
        for (let i = atoms.residueFirstAtom[residue]; i < atoms.residueFirstAtom[residue] + atoms.residueAtomCount[residue]; i++) members.push(i);
        this.dock = { atoms: members, from: view.out ? 1 : 0, to: view.out ? 0 : 1, started: performance.now(), base: atoms.xyz };
        void this.viewer.setOptions({ contacts: null });
    }

    private finishDock(amount: number): void {
        const view = this.store.get().ligand;
        if (!view) return;
        this.store.set({ ligand: { ...view, out: amount > 0.5 } });
        if (amount < 0.5 && this.pocket) void this.viewer.setOptions({ contacts: Uint32Array.from(this.pocket.polar.flatMap(c => [c.ligandAtom, c.proteinAtom])) });
    }

    // ---- tours ------------------------------------------------------------------------

    async startTour(id: string, step = 0): Promise<void> {
        const tour = tourById(id);
        if (!tour) return;
        count('tour-started', { id: tour.id });
        this.store.set({ tour: { tour, step: -1 }, page: 'view' });
        await this.showTourStep(Math.min(step, tour.steps.length - 1));
    }

    async showTourStep(index: number): Promise<void> {
        const running = this.store.get().tour;
        if (!running) return;
        const { tour } = running;
        const step = tour.steps[index];
        if (!step) return;
        this.store.set({ tour: { tour, step: index } });
        this.setHash(`#/tour/${tour.id}/${index + 1}`);

        const target = step.target ?? tour.target;
        const sameStructure = this.current !== null && targetKey(this.current) === targetKey(target) && this.store.get().phase === 'ready';
        if (!sameStructure) {
            await this.open(target, { assembly: tour.assembly ?? null, keepTour: true, style: step.style, scheme: step.scheme });
            if (this.store.get().tour?.step !== index || this.store.get().phase !== 'ready') return;
        }
        const loaded = this.loaded!;
        const { atoms } = loaded;
        const mask = (sel: Sel | undefined): Uint8Array | null => (sel ? select(atoms, sel, this.viewer.xyz) : null);

        let contacts: Uint32Array | null = null;
        let emphasis = mask(step.emphasis);
        this.pocket = null;
        if (step.ligand) {
            const ligandIndex = this.store.get().ligands.findIndex(l => l.id === step.ligand);
            if (ligandIndex >= 0) {
                // The card computes the pocket and the dashed contacts; the step still decides the camera.
                await this.showLigand(ligandIndex, false);
                contacts = this.viewer.options.contacts;
                emphasis ??= this.viewer.options.emphasis;
            }
        } else if (this.store.get().ligand) {
            this.store.set({ ligand: null });
        }

        const style = step.style ?? this.store.get().style, scheme = step.scheme ?? this.store.get().scheme;
        const refold = step.replay?.refold ?? false;
        this.store.set({ style, scheme });
        await this.viewer.setOptions({ style, scheme, focus: mask(step.focus), detail: mask(step.detail), emphasis, contacts, refold });
        if (this.store.get().tour?.step !== index) return;

        const { camera } = this.viewer;
        const looking = mask(step.look);
        const pose = (looking && this.viewer.poseFor(looking, step.room ?? 1.5)) || this.viewer.defaultPose();
        if (!step.look && sameStructure) pose.rotation = camera.pose.rotation; // pull back without spinning the molecule round
        camera.flyTo(pose, sameStructure ? 1300 : 0);
        camera.autoRotate = step.spin ? 0.22 : 0;

        if (this.clock && step.replay) {
            if (step.replay.from !== undefined) this.clock.position = step.replay.from;
            if (step.replay.rate) this.clock.rate = step.replay.rate;
            this.clock.playing = step.replay.play ?? true;
            this.patchReplay({ rate: this.clock.rate, playing: this.clock.playing, refold, position: this.clock.position });
        }
    }

    async endTour(): Promise<void> {
        const running = this.store.get().tour;
        if (!running) return;
        this.store.set({ tour: null, ligand: null });
        this.pocket = null;
        this.viewer.camera.autoRotate = 0;
        await this.viewer.setOptions({ focus: null, detail: null, emphasis: null, contacts: null });
        if (this.current) this.setHash(targetHash(this.current));
        this.resetView();
    }

    // ---- per frame --------------------------------------------------------------------

    private tick(dt: number): void {
        const { clock, trajectory } = this;
        if (clock && trajectory && clock.tick(dt)) {
            if (trajectory.sample(clock.position, this.scratch)) this.viewer.setCoordinates(this.toDisplay(this.scratch));
            this.patchReplay({ position: clock.position, playing: clock.playing });
        }
        if (this.pendingLive) {
            this.viewer.setCoordinates(this.toDisplay(this.pendingLive));
            this.pendingLive = null;
        }
        if (this.dock && this.pocket) {
            const { atoms, from, to, started, base } = this.dock;
            const t = Math.min(1, (performance.now() - started) / 1500);
            const amount = from + (to - from) * easeInOut(t);
            this.display.set(base);
            const [ex, ey, ez] = this.pocket.exit;
            for (const a of atoms) {
                this.display[a * 3] += ex * UNDOCK_DISTANCE * amount;
                this.display[a * 3 + 1] += ey * UNDOCK_DISTANCE * amount;
                this.display[a * 3 + 2] += ez * UNDOCK_DISTANCE * amount;
            }
            this.viewer.setCoordinates(this.display, false);
            if (t >= 1) {
                this.dock = null;
                this.finishDock(to);
            }
        }
    }
}

function isIdentity(order: Int32Array): boolean {
    for (let i = 0; i < order.length; i++) if (order[i] !== i) return false;
    return true;
}

const lowerFirst = (s: string): string => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** Picoseconds as a reader-friendly duration. */
export function formatDuration(ps: number): string {
    if (ps >= 1e6) return `${trim(ps / 1e6)} µs`;
    if (ps >= 1000) return `${trim(ps / 1000)} ns`;
    return `${trim(ps)} ps`;
}
const trim = (v: number): string => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(2).replace(/\.?0+$/, ''));

export const app = new App();
// Handy in the browser console while developing.
if (import.meta.env.DEV) (window as unknown as { pm: App }).pm = app;
export { FEATURED };
