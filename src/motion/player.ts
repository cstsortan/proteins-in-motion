/** Replays a preprocessed research trajectory: streamed chunks, a clock, and frame blending. */
import { decodeChunk, type Chunk } from './format';

export interface TrajectoryMeta {
    key: string;
    source: 'ATLAS' | 'mdCATH';
    name: string;
    title: string;
    pdbId: string;
    chain: string;
    uniprot: string | null;
    organism?: string;
    replicate: number;
    temperatureK: number;
    forceField: string;
    /** Simulated time between stored frames, in picoseconds. */
    frameIntervalPs: number;
    citation: string;
    license: string;
    url: string;
    numAtoms: number;
    numFrames: number;
    topology: string;
    chunks: { file: string; frames: number; bytes: number }[];
    /** Per frame: C-alpha RMSD to the first frame, and radius of gyration (angstroms). */
    rmsd: number[];
    rgyr: number[];
    /** Per residue: C-alpha root-mean-square fluctuation (angstroms). */
    rmsf: number[];
    /** Per frame DSSP string (mdCATH only). */
    dssp?: string[];
}

export type TrajectoryIndexEntry = Pick<TrajectoryMeta, 'key' | 'source' | 'name' | 'title' | 'pdbId' | 'chain' | 'uniprot' | 'temperatureK' | 'numAtoms' | 'numFrames' | 'frameIntervalPs' | 'license'>;

export class Trajectory {
    private readonly chunks: (Chunk | null)[];
    private readonly chunkStart: number[] = [];
    private readonly loading = new Map<number, Promise<void>>();
    /** Fires whenever another chunk has arrived. */
    onProgress: () => void = () => undefined;

    private constructor(readonly meta: TrajectoryMeta, private readonly base: string) {
        this.chunks = meta.chunks.map(() => null);
        let start = 0;
        for (const c of meta.chunks) { this.chunkStart.push(start); start += c.frames; }
    }

    /** Loads the description and the first chunk; the rest streams in behind it. */
    static async open(base: string, signal?: AbortSignal): Promise<{ trajectory: Trajectory; topology: string }> {
        const response = await fetch(`${base}/meta.json`, { signal });
        // A server that answers unknown paths with the app's HTML page has no such replay either.
        if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw new Error('This replay is not on this machine. Run "npm run data" to download and prepare the simulations.');
        const meta = (await response.json()) as TrajectoryMeta;
        const trajectory = new Trajectory(meta, base);
        const [topology] = await Promise.all([
            fetch(`${base}/${meta.topology}`, { signal }).then(r => r.text()),
            trajectory.loadChunk(0),
        ]);
        void trajectory.loadRest();
        return { trajectory, topology };
    }

    private loadChunk(index: number): Promise<void> {
        let pending = this.loading.get(index);
        if (!pending) {
            pending = fetch(`${this.base}/${this.meta.chunks[index].file}`)
                .then(r => { if (!r.ok) throw new Error(`Could not load ${this.meta.chunks[index].file}`); return r.arrayBuffer(); })
                .then(decodeChunk)
                .then(chunk => {
                    if (chunk.atoms !== this.meta.numAtoms) throw new Error('Trajectory chunk does not match its description.');
                    this.chunks[index] = chunk;
                    this.onProgress();
                });
            this.loading.set(index, pending);
        }
        return pending;
    }

    private async loadRest(): Promise<void> {
        for (let i = 1; i < this.chunks.length; i++) await this.loadChunk(i).catch(error => console.error(error));
    }

    get frameCount(): number { return this.meta.numFrames; }
    /** Total simulated time, in picoseconds. */
    get durationPs(): number { return (this.meta.numFrames - 1) * this.meta.frameIntervalPs; }
    /** Frames that can be shown without waiting, counted from the start. */
    get loadedFrames(): number {
        let n = 0;
        for (let i = 0; i < this.chunks.length && this.chunks[i]; i++) n += this.chunks[i]!.frames;
        return n;
    }

    private frame(index: number): Float32Array | null {
        let c = this.chunkStart.length - 1;
        while (c > 0 && this.chunkStart[c] > index) c--;
        const chunk = this.chunks[c];
        if (!chunk) return null;
        const size = chunk.atoms * 3, offset = (index - this.chunkStart[c]) * size;
        return chunk.xyz.subarray(offset, offset + size);
    }

    /**
     * Positions at a fractional frame, blended between its two neighbours, written into `out`.
     * Returns false if that part of the trajectory has not arrived yet.
     */
    sample(position: number, out: Float32Array): boolean {
        const p = Math.min(this.meta.numFrames - 1, Math.max(0, position));
        const i = Math.floor(p), t = p - i;
        const a = this.frame(i), b = t > 0 ? this.frame(Math.min(i + 1, this.meta.numFrames - 1)) : a;
        if (!a || !b) return false;
        if (t === 0) out.set(a);
        else for (let k = 0; k < out.length; k++) out[k] = a[k] + (b[k] - a[k]) * t;
        return true;
    }
}

/** Playback speeds, in stored frames per second of wall-clock time. */
export const REPLAY_RATES = [4, 12, 30, 60, 120] as const;

export class ReplayClock {
    /** Fractional frame index. */
    position = 0;
    playing = false;
    /** Frames per second. */
    rate: number = 30;
    loop = true;

    constructor(private readonly trajectory: Trajectory) {}

    /** Advance by `dt` seconds. Returns true if the position changed. */
    tick(dt: number): boolean {
        if (!this.playing) return false;
        const last = this.trajectory.frameCount - 1;
        let next = this.position + dt * this.rate;
        // Do not run ahead of what has streamed in.
        const limit = Math.max(0, this.trajectory.loadedFrames - 1);
        if (next > limit && limit < last) next = limit;
        if (next >= last) {
            if (this.loop && this.trajectory.loadedFrames === this.trajectory.frameCount) next = 0;
            else { next = last; this.playing = false; }
        }
        const changed = next !== this.position;
        this.position = next;
        return changed;
    }

    /** Simulated picoseconds at the current position. */
    get timePs(): number { return this.position * this.trajectory.meta.frameIntervalPs; }
    /** How much simulated time passes per second of watching, in picoseconds. */
    get psPerSecond(): number { return this.rate * this.trajectory.meta.frameIntervalPs; }
}
