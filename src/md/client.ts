/** Page-side handle on the molecular-dynamics worker. */
import { decodeBase64Floats, type MdRequest, type MdResponse, type MdState, type MdSystem } from './protocol';

export interface EngineInfo {
    version: string;
    platform: string;
    threads: number;
    numParticles: number;
    /** Potential energy the WebAssembly engine computed for the starting structure. */
    potential: number;
}

/** The engine needs threads, which browsers only allow on cross-origin isolated pages. */
export function liveSimulationSupport(): { ok: true } | { ok: false; reason: string } {
    if (typeof SharedArrayBuffer === 'undefined' || !globalThis.crossOriginIsolated) {
        return { ok: false, reason: 'Live simulation needs a cross-origin isolated page (the bundled dev and preview servers send the required headers).' };
    }
    if (typeof WebAssembly === 'undefined') return { ok: false, reason: 'This browser does not support WebAssembly.' };
    return { ok: true };
}

export class LiveSimulation {
    onFrame: (positions: Float32Array, state: MdState, restarted: boolean) => void = () => undefined;
    onError: (message: string) => void = () => undefined;
    info: EngineInfo | null = null;
    private worker: Worker | null;

    private constructor(worker: Worker, readonly system: MdSystem) {
        this.worker = worker;
    }

    static start(system: MdSystem, temperatureK: number): Promise<LiveSimulation> {
        const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
        const simulation = new LiveSimulation(worker, system);
        // Two threads fewer than the machine has keeps the page itself responsive; the engine's pool allows four.
        const threads = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
        return new Promise((resolve, reject) => {
            worker.onerror = event => reject(new Error(event.message || 'The simulation worker failed to load.'));
            worker.onmessage = (event: MessageEvent<MdResponse>) => {
                const message = event.data;
                if (message.type === 'ready') {
                    simulation.info = { version: message.version, platform: message.platform, threads: message.threads, numParticles: message.numParticles, potential: message.potential };
                    resolve(simulation);
                } else if (message.type === 'frame') {
                    simulation.onFrame(message.positions, message.state, message.restarted);
                } else if (simulation.info) {
                    simulation.onError(message.message);
                } else {
                    reject(new Error(message.message));
                }
            };
            simulation.send({
                type: 'init',
                engineUrl: new URL('/engine/openmm.js', location.href).href,
                systemXml: system.systemXml,
                positions: decodeBase64Floats(system.positions),
                stepFs: system.stepFs,
                temperatureK,
                threads,
            });
        });
    }

    private send(request: MdRequest): void {
        this.worker?.postMessage(request);
    }

    run(running: boolean): void { this.send({ type: 'run', running }); }
    pull(index: number, target: [number, number, number]): void { this.send({ type: 'pull', index, target }); }
    release(): void { this.send({ type: 'release' }); }
    setTemperature(kelvin: number): void { this.send({ type: 'temperature', kelvin }); }
    reset(): void { this.send({ type: 'reset' }); }

    dispose(): void {
        // Terminating the worker also tears down the engine's thread pool.
        this.worker?.terminate();
        this.worker = null;
    }
}
