/** Messages between the page and the molecular-dynamics worker. */
export interface MdSystem {
    key: string;
    pdbId: string;
    name: string;
    forcefield: string;
    openmmVersion: string;
    numAtoms: number;
    numResidues: number;
    numConstraints: number;
    /** Integration step in femtoseconds. */
    stepFs: number;
    /** Potential energy of `positions` computed by native OpenMM, for the engine self-check. */
    referencePotentialKj: number;
    /** base64 float32 xyz in angstroms, particle order. */
    positions: string;
    /** The same atoms as PDB text (with hydrogens), for display. */
    pdb: string;
    /** OpenMM serialized System. */
    systemXml: string;
}

export type MdIndexEntry = Pick<MdSystem, 'key' | 'pdbId' | 'name' | 'forcefield' | 'numAtoms' | 'numResidues' | 'stepFs'>;

export interface MdState {
    /** Potential energy without the pull spring, kJ/mol. */
    potential: number;
    kinetic: number;
    /** Simulated time since the start, picoseconds. */
    timePs: number;
    temperature: number;
    pullEnergy: number;
    /** Integration steps per wall-clock second, smoothed. */
    stepsPerSecond: number;
}

export type MdRequest =
    | { type: 'init'; engineUrl: string; systemXml: string; positions: Float32Array; stepFs: number; temperatureK: number; threads: number }
    | { type: 'run'; running: boolean }
    | { type: 'pull'; index: number; target: [number, number, number] }
    | { type: 'release' }
    | { type: 'temperature'; kelvin: number }
    | { type: 'reset' };

export type MdResponse =
    | { type: 'ready'; version: string; platform: string; numParticles: number; threads: number; potential: number }
    | { type: 'frame'; positions: Float32Array; state: MdState; restarted: boolean }
    | { type: 'error'; message: string };

/** Spring constant of the pull tether, kJ/mol/nm^2. Firm enough to drag a side chain, soft enough to stay stable. */
export const PULL_SPRING = 600;
/** The tether never stretches further than this (angstroms), which keeps forces bounded. */
export const PULL_MAX_STRETCH = 14;

export function decodeBase64Floats(text: string): Float32Array {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Float32Array(bytes.buffer);
}
