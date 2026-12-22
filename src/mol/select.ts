/** A small vocabulary for picking atoms, used by tours and the ligand view. */
import { AtomFlag, type AtomTable } from './structure';

export type Sel =
    | 'all'
    | 'polymer'
    | 'ligands'
    | {
        /** Chain letter(s) as the authors named them. */
        chain?: string | string[];
        /** Residue numbers as the authors numbered them: a list, or an inclusive range. */
        residues?: number[] | { from: number; to: number };
        /** Residue (or ligand) names, e.g. HEM. */
        names?: string[];
    }
    /** Whole residues with any atom within `within` angstroms of another selection. */
    | { within: number; of: Sel }
    | { any: Sel[] };

export function select(atoms: AtomTable, sel: Sel, xyz: Float32Array = atoms.xyz): Uint8Array {
    const out = new Uint8Array(atoms.count);
    if (sel === 'all') return out.fill(1);
    if (sel === 'polymer' || sel === 'ligands') {
        for (let i = 0; i < atoms.count; i++) {
            const polymer = (atoms.flags[i] & AtomFlag.Polymer) !== 0, water = (atoms.flags[i] & AtomFlag.Water) !== 0;
            out[i] = sel === 'polymer' ? +polymer : +(!polymer && !water);
        }
        return out;
    }
    if ('any' in sel) {
        for (const part of sel.any) {
            const m = select(atoms, part, xyz);
            for (let i = 0; i < out.length; i++) out[i] |= m[i];
        }
        return out;
    }
    if ('within' in sel) return residuesNear(atoms, select(atoms, sel.of, xyz), sel.within, xyz);

    const chains = sel.chain === undefined ? null : new Set(Array.isArray(sel.chain) ? sel.chain : [sel.chain]);
    const names = sel.names ? new Set(sel.names) : null;
    const list = Array.isArray(sel.residues) ? new Set(sel.residues) : null;
    const range = sel.residues && !Array.isArray(sel.residues) ? sel.residues : null;
    for (let r = 0; r < atoms.residueCount; r++) {
        if (chains && !chains.has(atoms.chainId[atoms.residueChain[r]])) continue;
        if (names && !names.has(atoms.residueName[r])) continue;
        const n = atoms.residueSeq[r];
        if (list && !list.has(n)) continue;
        if (range && (n < range.from || n > range.to)) continue;
        out.fill(1, atoms.residueFirstAtom[r], atoms.residueFirstAtom[r] + atoms.residueAtomCount[r]);
    }
    return out;
}

/** Whole residues (never water) with an atom within `radius` of any atom in `mask`, excluding `mask` itself. */
export function residuesNear(atoms: AtomTable, mask: Uint8Array, radius: number, xyz: Float32Array = atoms.xyz): Uint8Array {
    const out = new Uint8Array(atoms.count);
    const seeds: number[] = [];
    for (let i = 0; i < atoms.count; i++) if (mask[i]) seeds.push(i);
    if (!seeds.length) return out;
    // Bounding box first: a ligand sits in one corner of a big complex.
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const s of seeds) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], xyz[s * 3 + k] - radius); hi[k] = Math.max(hi[k], xyz[s * 3 + k] + radius); }
    const r2 = radius * radius;
    for (let r = 0; r < atoms.residueCount; r++) {
        const first = atoms.residueFirstAtom[r], end = first + atoms.residueAtomCount[r];
        if (mask[first] || atoms.flags[first] & AtomFlag.Water) continue;
        let near = false;
        for (let i = first; i < end && !near; i++) {
            const x = xyz[i * 3], y = xyz[i * 3 + 1], z = xyz[i * 3 + 2];
            if (x < lo[0] || x > hi[0] || y < lo[1] || y > hi[1] || z < lo[2] || z > hi[2]) continue;
            for (const s of seeds) {
                const dx = x - xyz[s * 3], dy = y - xyz[s * 3 + 1], dz = z - xyz[s * 3 + 2];
                if (dx * dx + dy * dy + dz * dz <= r2) { near = true; break; }
            }
        }
        if (near) out.fill(1, first, end);
    }
    return out;
}

/** "Thr 315, chain A" for the atom's residue; "Fe in HEM 142" style for ligand atoms. */
export function describeAtom(atoms: AtomTable, i: number): string {
    const r = atoms.residueOf[i];
    const residue = `${titleCase(atoms.residueName[r])} ${atoms.residueSeq[r]}`;
    const chain = atoms.chainId[atoms.chainOf[i]];
    return `${residue}, chain ${chain}`;
}

const titleCase = (s: string): string => (s.length === 3 && /^[A-Z]+$/.test(s) ? s.charAt(0) + s.slice(1).toLowerCase() : s);

/**
 * The direction from which a buried group of atoms is least hidden: of 96 directions spread over the
 * sphere, the one with the fewest other atoms in the tube between the group and the viewer.
 * `hint` breaks ties (usually "outward from the middle of the molecule").
 */
export function clearestSide(xyz: Float32Array, mask: Uint8Array, center: [number, number, number], radius: number, hint: [number, number, number]): [number, number, number] {
    const tube = Math.max(4, radius * 0.7), tube2 = tube * tube;
    const hl = Math.hypot(hint[0], hint[1], hint[2]) || 1;
    let best: [number, number, number] = [hint[0] / hl, hint[1] / hl, hint[2] / hl], bestScore = Infinity;
    const count = 96, golden = Math.PI * (3 - Math.sqrt(5));
    for (let k = 0; k < count; k++) {
        const y = 1 - (2 * (k + 0.5)) / count, r = Math.sqrt(1 - y * y);
        const dx = Math.cos(k * golden) * r, dz = Math.sin(k * golden) * r;
        let blocked = 0;
        for (let i = 0; i < mask.length; i++) {
            if (mask[i]) continue;
            const px = xyz[i * 3] - center[0], py = xyz[i * 3 + 1] - center[1], pz = xyz[i * 3 + 2] - center[2];
            const along = px * dx + py * y + pz * dz;
            if (along > 0 && px * px + py * py + pz * pz - along * along < tube2) blocked++;
        }
        const score = blocked - 3 * (dx * hint[0] + y * hint[1] + dz * hint[2]) / hl;
        if (score < bestScore) { bestScore = score; best = [dx, y, dz]; }
    }
    return best;
}
