/** Turns atoms into the sphere and stick buffers the renderer draws. */
import { FLAG_EMPHASIS, FLAG_NORMAL, type CylinderBuffer, type SphereBuffer } from '../render/types';
import { AtomFlag, type AtomTable } from './structure';

export type AtomStyle = 'spacefill' | 'ballAndStick';

export interface AtomSelection {
    /** 1 for atoms that are drawn. */
    visible: Uint8Array;
    /** 1 for atoms that get the accent rim. */
    emphasis?: Uint8Array | null;
}

const BALL_SCALE = 0.24;
const STICK_RADIUS = 0.17;
const ION_RADIUS = 0.9;

/** Which atoms each drawing style shows as atoms (the rest is ribbon or surface). */
export function visibleAtoms(atoms: AtomTable, mode: 'all' | 'ligands', showHydrogens: boolean): Uint8Array {
    const out = new Uint8Array(atoms.count);
    for (let i = 0; i < atoms.count; i++) {
        const f = atoms.flags[i];
        if (f & AtomFlag.Water) continue;
        if (f & AtomFlag.Hydrogen && !showHydrogens) continue;
        if (mode === 'ligands' && f & AtomFlag.Polymer) continue;
        out[i] = 1;
    }
    return out;
}

export function buildSpheres(atoms: AtomTable, xyz: Float32Array, rgb: Uint8Array, style: AtomStyle, selection: AtomSelection, reuse?: SphereBuffer): SphereBuffer {
    const { visible, emphasis } = selection;
    let count = 0;
    for (let i = 0; i < atoms.count; i++) count += visible[i];
    const data = reuse && reuse.data.length >= count * 4 ? reuse.data : new Float32Array(count * 4);
    const colors = reuse && reuse.colors.length >= count * 4 ? reuse.colors : new Uint8Array(count * 4);
    let k = 0;
    for (let i = 0; i < atoms.count; i++) {
        if (!visible[i]) continue;
        data[k * 4] = xyz[i * 3];
        data[k * 4 + 1] = xyz[i * 3 + 1];
        data[k * 4 + 2] = xyz[i * 3 + 2];
        const ion = atoms.flags[i] & AtomFlag.Ion;
        data[k * 4 + 3] = style === 'spacefill' ? atoms.radius[i] : ion ? ION_RADIUS : Math.max(STICK_RADIUS, atoms.radius[i] * BALL_SCALE);
        colors[k * 4] = rgb[i * 3];
        colors[k * 4 + 1] = rgb[i * 3 + 1];
        colors[k * 4 + 2] = rgb[i * 3 + 2];
        colors[k * 4 + 3] = emphasis && emphasis[i] ? FLAG_EMPHASIS : FLAG_NORMAL;
        k++;
    }
    return { count, data, colors };
}

/** Each bond becomes two half-sticks, one in each atom's colour. */
export function buildSticks(atoms: AtomTable, xyz: Float32Array, rgb: Uint8Array, selection: AtomSelection, reuse?: CylinderBuffer): CylinderBuffer {
    const { visible, emphasis } = selection;
    const { bonds } = atoms;
    let count = 0;
    for (let b = 0; b < bonds.length; b += 2) if (visible[bonds[b]] && visible[bonds[b + 1]]) count += 2;
    const data = reuse && reuse.data.length >= count * 8 ? reuse.data : new Float32Array(count * 8);
    const colors = reuse && reuse.colors.length >= count * 4 ? reuse.colors : new Uint8Array(count * 4);
    let k = 0;
    for (let b = 0; b < bonds.length; b += 2) {
        const i = bonds[b], j = bonds[b + 1];
        if (!visible[i] || !visible[j]) continue;
        const ax = xyz[i * 3], ay = xyz[i * 3 + 1], az = xyz[i * 3 + 2];
        const bx = xyz[j * 3], by = xyz[j * 3 + 1], bz = xyz[j * 3 + 2];
        const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
        for (let half = 0; half < 2; half++, k++) {
            const atom = half === 0 ? i : j;
            const o = k * 8;
            data[o] = half === 0 ? ax : bx;
            data[o + 1] = half === 0 ? ay : by;
            data[o + 2] = half === 0 ? az : bz;
            data[o + 3] = STICK_RADIUS;
            data[o + 4] = mx; data[o + 5] = my; data[o + 6] = mz; data[o + 7] = 0;
            colors[k * 4] = rgb[atom * 3];
            colors[k * 4 + 1] = rgb[atom * 3 + 1];
            colors[k * 4 + 2] = rgb[atom * 3 + 2];
            colors[k * 4 + 3] = emphasis && emphasis[atom] ? FLAG_EMPHASIS : FLAG_NORMAL;
        }
    }
    return { count, data, colors };
}
