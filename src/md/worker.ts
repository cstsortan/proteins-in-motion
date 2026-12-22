/**
 * Runs OpenMM (compiled to WebAssembly, see engine/) off the main thread.
 * The loop integrates in short batches and posts positions after each one.
 */
/// <reference lib="webworker" />
import { PULL_MAX_STRETCH, PULL_SPRING, type MdRequest, type MdResponse, type MdState } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

interface Engine {
    _malloc(bytes: number): number;
    _free(pointer: number): void;
    HEAPF32: Float32Array;
    HEAPF64: Float64Array;
    lengthBytesUTF8(text: string): number;
    stringToUTF8(text: string, pointer: number, max: number): void;
    UTF8ToString(pointer: number): string;
    _pm_last_error(): number;
    _pm_version(): number;
    _pm_platform(): number;
    _pm_destroy(): void;
    _pm_create_from_xml(xml: number, positions: number, integrator: number, platform: number, temperatureK: number, friction: number, stepFs: number, threads: number, seed: number): number;
    _pm_set_pull(index: number, k: number, x: number, y: number, z: number): number;
    _pm_step(steps: number): number;
    _pm_minimize(tolerance: number, maxIterations: number): number;
    _pm_get_positions(out: number): number;
    _pm_set_positions(positions: number): number;
    _pm_get_state(out: number): number;
    _pm_set_temperature(kelvin: number): number;
    _pm_set_velocities_to_temperature(kelvin: number, seed: number): number;
}

/** Wall-clock budget of one integration batch. Short enough that pulling feels immediate. */
const BATCH_MS = 14;
const FRICTION_PER_PS = 2;

let engine: Engine | null = null;
let count = 0;
let positionsPointer = 0;
let statePointer = 0;
let initial: Float32Array = new Float32Array(0);
let temperature = 300;
let running = false;
let looping = false;
let pulled = -1;
let stepsPerBatch = 1;
let stepsPerSecond = 0;
let seed = 1;

const post = (message: MdResponse, transfer: Transferable[] = []): void => self.postMessage(message, transfer);
const check = (code: number): void => {
    if (code < 0) throw new Error(engine!.UTF8ToString(engine!._pm_last_error()));
};

function readState(): MdState {
    const e = engine!;
    check(e._pm_get_state(statePointer));
    const s = e.HEAPF64.subarray(statePointer >> 3, (statePointer >> 3) + 5);
    return { potential: s[0], kinetic: s[1], timePs: s[2], temperature: s[3], pullEnergy: s[4], stepsPerSecond };
}

function readPositions(): Float32Array {
    const e = engine!;
    check(e._pm_get_positions(positionsPointer));
    return e.HEAPF32.slice(positionsPointer >> 2, (positionsPointer >> 2) + count * 3);
}

function restore(): void {
    const e = engine!;
    if (pulled >= 0) check(e._pm_set_pull(pulled, 0, 0, 0, 0));
    pulled = -1;
    e.HEAPF32.set(initial, positionsPointer >> 2);
    check(e._pm_set_positions(positionsPointer));
    check(e._pm_set_velocities_to_temperature(temperature, ++seed));
}

async function init(request: Extract<MdRequest, { type: 'init' }>): Promise<void> {
    const factory = (await import(/* @vite-ignore */ request.engineUrl)).default as () => Promise<Engine>;
    const e = (engine = await factory());
    count = request.positions.length / 3;
    initial = request.positions;
    temperature = request.temperatureK;
    positionsPointer = e._malloc(count * 12);
    statePointer = e._malloc(40);
    const xmlBytes = e.lengthBytesUTF8(request.systemXml) + 1;
    const xmlPointer = e._malloc(xmlBytes);
    e.stringToUTF8(request.systemXml, xmlPointer, xmlBytes);
    e.HEAPF32.set(initial, positionsPointer >> 2);
    // Langevin-middle integrator on OpenMM's CPU platform.
    const created = e._pm_create_from_xml(xmlPointer, positionsPointer, 0, 0, temperature, FRICTION_PER_PS, request.stepFs, request.threads, seed);
    e._free(xmlPointer);
    check(created);
    post({ type: 'ready', version: e.UTF8ToString(e._pm_version()), platform: e.UTF8ToString(e._pm_platform()), numParticles: created, threads: request.threads, potential: readState().potential });
}

function batch(): void {
    const e = engine!;
    const started = performance.now();
    let restarted = false;
    let positions: Float32Array;
    try {
        check(e._pm_step(stepsPerBatch));
        positions = readPositions();
        if (!Number.isFinite(positions[0]) || !Number.isFinite(positions[positions.length - 1])) throw new Error('positions are not finite');
    } catch {
        // Pulled too hard or heated too far: start again from the folded structure rather than freeze.
        restore();
        restarted = true;
        positions = readPositions();
    }
    const elapsed = Math.max(0.2, performance.now() - started);
    const rate = (stepsPerBatch / elapsed) * 1000;
    stepsPerSecond = stepsPerSecond === 0 ? rate : stepsPerSecond * 0.9 + rate * 0.1;
    stepsPerBatch = Math.max(1, Math.min(200, Math.round(stepsPerBatch * (BATCH_MS / elapsed) * 0.5 + stepsPerBatch * 0.5)));
    post({ type: 'frame', positions, state: readState(), restarted }, [positions.buffer]);
}

/** Yield between batches so pull and control messages are handled promptly. */
const channel = new MessageChannel();
channel.port1.onmessage = () => {
    if (!running || !engine) { looping = false; return; }
    try {
        batch();
        channel.port2.postMessage(0);
    } catch (error) {
        looping = false;
        running = false;
        post({ type: 'error', message: String((error as Error).message ?? error) });
    }
};
function ensureLoop(): void {
    if (looping || !running) return;
    looping = true;
    channel.port2.postMessage(0);
}

self.onmessage = (event: MessageEvent<MdRequest>) => {
    const request = event.data;
    try {
        if (request.type === 'init') {
            init(request).catch(error => post({ type: 'error', message: `The simulation engine failed to start: ${error.message ?? error}` }));
            return;
        }
        const e = engine;
        if (!e) return;
        switch (request.type) {
            case 'run':
                running = request.running;
                ensureLoop();
                break;
            case 'pull': {
                if (pulled >= 0 && pulled !== request.index) check(e._pm_set_pull(pulled, 0, 0, 0, 0));
                pulled = request.index;
                // Shorten the tether if the pointer has run far ahead of the atom.
                check(e._pm_get_positions(positionsPointer));
                const o = (positionsPointer >> 2) + request.index * 3;
                const ax = e.HEAPF32[o], ay = e.HEAPF32[o + 1], az = e.HEAPF32[o + 2];
                let [x, y, z] = request.target;
                const d = Math.hypot(x - ax, y - ay, z - az);
                if (d > PULL_MAX_STRETCH) {
                    const s = PULL_MAX_STRETCH / d;
                    x = ax + (x - ax) * s; y = ay + (y - ay) * s; z = az + (z - az) * s;
                }
                check(e._pm_set_pull(request.index, PULL_SPRING, x, y, z));
                break;
            }
            case 'release':
                if (pulled >= 0) check(e._pm_set_pull(pulled, 0, 0, 0, 0));
                pulled = -1;
                break;
            case 'temperature':
                temperature = request.kelvin;
                check(e._pm_set_temperature(temperature));
                break;
            case 'reset': {
                restore();
                const positions = readPositions();
                post({ type: 'frame', positions, state: readState(), restarted: false }, [positions.buffer]);
                break;
            }
        }
    } catch (error) {
        post({ type: 'error', message: String((error as Error).message ?? error) });
    }
};
