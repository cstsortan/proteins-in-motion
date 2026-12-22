/** Finds the small molecules in a structure and describes how they sit in their pockets. */
import { residuesNear } from '../mol/select';
import { AtomFlag, type AtomTable } from '../mol/structure';

export interface Ligand {
    /** Chemical component ID, e.g. STI. */
    id: string;
    chain: string;
    seq: number;
    /** Atom indices in AtomTable order (hydrogens excluded). */
    atoms: number[];
}

/** Buffer components, ions and crystallisation leftovers are not worth a card. */
const UNINTERESTING = new Set(['SO4', 'PO4', 'GOL', 'EDO', 'ACT', 'PEG', 'PGE', 'DMS', 'MPD', 'TRS', 'FMT', 'ACY', 'CIT', 'BME', 'EPE', 'MES', 'IPA', 'NO3', 'SCN', 'NAG', 'MAN', 'BMA', 'FUC', 'GAL']);

export function findLigands(atoms: AtomTable): Ligand[] {
    const found: Ligand[] = [];
    for (let r = 0; r < atoms.residueCount; r++) {
        const first = atoms.residueFirstAtom[r];
        const kind = atoms.chainKind[atoms.residueChain[r]];
        if (kind !== 'ligand' || UNINTERESTING.has(atoms.residueName[r])) continue;
        const members: number[] = [];
        for (let i = first; i < first + atoms.residueAtomCount[r]; i++) if (!(atoms.flags[i] & AtomFlag.Hydrogen)) members.push(i);
        if (members.length >= 7) found.push({ id: atoms.residueName[r], chain: atoms.chainId[atoms.residueChain[r]], seq: atoms.residueSeq[r], atoms: members });
    }
    return found;
}

export interface PocketContact {
    ligandAtom: number;
    proteinAtom: number;
    distance: number;
    /** e.g. "Met 318 N" */
    label: string;
}

export interface Pocket {
    /** Mask of every atom in a residue that touches the ligand. */
    residues: Uint8Array;
    residueLabels: string[];
    /** Nitrogen/oxygen pairs close enough to be hydrogen bonds. Geometry only: no angles, no hydrogens. */
    polar: PocketContact[];
    /** Direction from the pocket out to open solvent (unit vector), used to animate the ligand leaving. */
    exit: [number, number, number];
}

const POLAR = new Set([7, 8]);
export const POLAR_CUTOFF = 3.5;
export const POCKET_CUTOFF = 4.0;

export function describePocket(atoms: AtomTable, ligand: Ligand, xyz: Float32Array = atoms.xyz): Pocket {
    const mask = new Uint8Array(atoms.count);
    for (const i of ligand.atoms) mask[i] = 1;
    const residues = residuesNear(atoms, mask, POCKET_CUTOFF, xyz);
    // Only the polymer forms the pocket; other ligands nearby are not "the protein".
    for (let i = 0; i < atoms.count; i++) if (residues[i] && !(atoms.flags[i] & AtomFlag.Polymer)) residues[i] = 0;

    const labels: string[] = [];
    for (let r = 0; r < atoms.residueCount; r++) if (residues[atoms.residueFirstAtom[r]]) labels.push(`${short(atoms.residueName[r])} ${atoms.residueSeq[r]}`);

    const polar: PocketContact[] = [];
    for (const l of ligand.atoms) {
        if (!POLAR.has(atoms.atomicNumber[l])) continue;
        for (let p = 0; p < atoms.count; p++) {
            if (!residues[p] || !POLAR.has(atoms.atomicNumber[p])) continue;
            const d = Math.hypot(xyz[l * 3] - xyz[p * 3], xyz[l * 3 + 1] - xyz[p * 3 + 1], xyz[l * 3 + 2] - xyz[p * 3 + 2]);
            if (d <= POLAR_CUTOFF) {
                const r = atoms.residueOf[p];
                polar.push({ ligandAtom: l, proteinAtom: p, distance: d, label: `${short(atoms.residueName[r])} ${atoms.residueSeq[r]} ${atoms.name[p]}` });
            }
        }
    }
    polar.sort((a, b) => a.distance - b.distance);

    // Exit direction: away from the centre of the protein atoms within 14 angstroms of the ligand.
    const c = centroid(xyz, ligand.atoms);
    let nx = 0, ny = 0, nz = 0, n = 0;
    for (let i = 0; i < atoms.count; i++) {
        if (!(atoms.flags[i] & AtomFlag.Polymer)) continue;
        const dx = xyz[i * 3] - c[0], dy = xyz[i * 3 + 1] - c[1], dz = xyz[i * 3 + 2] - c[2];
        if (dx * dx + dy * dy + dz * dz < 196) { nx += dx; ny += dy; nz += dz; n++; }
    }
    const length = Math.hypot(nx, ny, nz) || 1;
    return { residues, residueLabels: labels, polar, exit: n ? [-nx / length, -ny / length, -nz / length] : [0, 1, 0] };
}

export function centroid(xyz: Float32Array, indices: number[]): [number, number, number] {
    let x = 0, y = 0, z = 0;
    for (const i of indices) { x += xyz[i * 3]; y += xyz[i * 3 + 1]; z += xyz[i * 3 + 2]; }
    const n = Math.max(1, indices.length);
    return [x / n, y / n, z / n];
}

const short = (name: string): string => (name.length === 3 ? name.charAt(0) + name.slice(1).toLowerCase() : name);

/**
 * The ligand's heavy atoms and bonds as a query: elements fixed, every bond "any".
 * Matching this against the properly typed molecule (from its SMILES) tells us which drawn
 * atom is which atom in the crystal structure, without trusting bond orders from coordinates.
 */
export function ligandQueryBlock(atoms: AtomTable, ligand: Ligand): string {
    const local = new Map(ligand.atoms.map((a, i) => [a, i + 1]));
    const bonds: [number, number][] = [];
    for (let b = 0; b < atoms.bonds.length; b += 2) {
        const i = local.get(atoms.bonds[b]), j = local.get(atoms.bonds[b + 1]);
        if (i && j) bonds.push([i, j]);
    }
    const pad = (v: number | string, w: number): string => String(v).padStart(w);
    const lines = ['', '  proteins-in-motion', '', `${pad(ligand.atoms.length, 3)}${pad(bonds.length, 3)}  0  0  0  0  0  0  0  0999 V2000`];
    for (const a of ligand.atoms) {
        const symbol = elementSymbol(atoms.atomicNumber[a]);
        lines.push(`${atoms.xyz[a * 3].toFixed(4).padStart(10)}${atoms.xyz[a * 3 + 1].toFixed(4).padStart(10)}${atoms.xyz[a * 3 + 2].toFixed(4).padStart(10)} ${symbol.padEnd(3)} 0  0`);
    }
    for (const [i, j] of bonds) lines.push(`${pad(i, 3)}${pad(j, 3)}  8  0`);
    lines.push('M  END');
    return lines.join('\n');
}

const SYMBOL: Record<number, string> = { 1: 'H', 5: 'B', 6: 'C', 7: 'N', 8: 'O', 9: 'F', 12: 'Mg', 14: 'Si', 15: 'P', 16: 'S', 17: 'Cl', 26: 'Fe', 27: 'Co', 29: 'Cu', 30: 'Zn', 34: 'Se', 35: 'Br', 53: 'I' };
const elementSymbol = (z: number): string => SYMBOL[z] ?? 'C';
