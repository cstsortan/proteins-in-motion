/** Colour schemes: one RGB triple per atom, shared by every drawing style. */
import { AtomFlag, SS, type AtomTable } from './structure';

export type ColorScheme = 'chain' | 'structure' | 'rainbow' | 'element' | 'confidence' | 'flexibility';

export const COLOR_SCHEMES: { id: ColorScheme; label: string; hint: string }[] = [
    { id: 'chain', label: 'Chain', hint: 'One colour per polypeptide or nucleic-acid chain' },
    { id: 'structure', label: 'Fold', hint: 'Helices, strands and loops' },
    { id: 'rainbow', label: 'Sequence', hint: 'Blue at the start of each chain to red at its end' },
    { id: 'element', label: 'Element', hint: 'Carbon grey, nitrogen blue, oxygen red, sulfur yellow' },
    { id: 'confidence', label: 'Confidence', hint: 'AlphaFold pLDDT: how sure the prediction is, residue by residue' },
    { id: 'flexibility', label: 'Flexibility', hint: 'Rigid in blue, mobile in red' },
];

type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/** Soft, clearly separated hues that hold up under ambient occlusion on a light ground. */
export const CHAIN_PALETTE: RGB[] = ['#6f9bd8', '#e8936a', '#7dbb8a', '#d987b0', '#c9b25a', '#74c2c9', '#a690db', '#e0766f', '#9db86a', '#6fb3e0', '#d9a06a', '#b97fc9'].map(hex);

const ELEMENT: Record<number, RGB> = {
    1: hex('#f4f5f6'), 6: hex('#9a9fa6'), 7: hex('#4f6fe0'), 8: hex('#e5534b'), 9: hex('#8fd98f'), 11: hex('#a77de0'), 12: hex('#7bc96f'),
    15: hex('#e08a2e'), 16: hex('#e0b93a'), 17: hex('#4fbf4f'), 19: hex('#8f6fd0'), 20: hex('#5fb85f'), 25: hex('#9c7ac7'), 26: hex('#d9733a'),
    27: hex('#e58aa0'), 28: hex('#58b858'), 29: hex('#c88033'), 30: hex('#7d80b0'), 34: hex('#e0a030'), 35: hex('#a6422e'), 53: hex('#7a3fb0'),
};
const ELEMENT_DEFAULT = hex('#c77dba');
/** Carbon colour for ligands, so a drug stands apart from the protein around it. */
const LIGAND_CARBON = hex('#3fa58c');

const HELIX = hex('#de6e7f'), SHEET = hex('#e7b94c'), COIL = hex('#aab6be'), NUCLEIC = hex('#74c2c9');

/** The AlphaFold Database's own confidence colours; scientists read these at a glance. */
export const PLDDT_BANDS: { min: number; color: RGB; label: string }[] = [
    { min: 90, color: hex('#0053d6'), label: 'Very high (pLDDT > 90)' },
    { min: 70, color: hex('#65cbf3'), label: 'High (70 to 90)' },
    { min: 50, color: hex('#ffdb13'), label: 'Low (50 to 70)' },
    { min: -Infinity, color: hex('#ff7d45'), label: 'Very low (< 50)' },
];

const RIGID = hex('#2a4bd7'), MID = hex('#eef0f2'), MOBILE = hex('#e0484d');
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function rainbow(t: number): RGB {
    // Blue -> cyan -> green -> yellow -> red, kept away from full saturation.
    const stops: RGB[] = [hex('#4a6fe3'), hex('#49b7d6'), hex('#6cc47b'), hex('#e3c84f'), hex('#e0624e')];
    const x = Math.min(0.9999, Math.max(0, t)) * (stops.length - 1);
    const i = Math.floor(x);
    return mix(stops[i], stops[i + 1], x - i);
}

export interface ColorOptions {
    /** Per-residue mobility (e.g. RMSF from a trajectory). Falls back to B-factors. */
    residueFlexibility?: ArrayLike<number> | null;
}

export function schemeAvailable(scheme: ColorScheme, kind: 'experimental' | 'predicted'): boolean {
    return scheme !== 'confidence' || kind === 'predicted';
}

/** RGB per atom (3 bytes each). */
export function colorAtoms(atoms: AtomTable, scheme: ColorScheme, options: ColorOptions = {}): Uint8Array {
    const out = new Uint8Array(atoms.count * 3);
    const { flags, atomicNumber, residueOf, chainOf } = atoms;

    // Polymer chains get palette slots in order of appearance; ligands and water do not use one up.
    const chainSlot = new Int32Array(atoms.chainCount).fill(-1);
    let slot = 0;
    for (let c = 0; c < atoms.chainCount; c++) if (atoms.chainKind[c] === 'polymer') chainSlot[c] = slot++;

    // Position of each residue along its chain, 0..1.
    const along = new Float32Array(atoms.residueCount);
    const seen = new Int32Array(atoms.chainCount);
    for (let r = 0; r < atoms.residueCount; r++) {
        const c = atoms.residueChain[r];
        along[r] = atoms.chainResidueCount[c] > 1 ? seen[c] / (atoms.chainResidueCount[c] - 1) : 0.5;
        seen[c]++;
    }

    let flexLo = 0, flexHi = 1;
    const flex = options.residueFlexibility;
    if (scheme === 'flexibility') {
        // Robust range: 5th to 95th percentile, so one floppy tail does not flatten everything else.
        const values: number[] = [];
        if (flex) for (let r = 0; r < flex.length; r++) values.push(flex[r]);
        else for (let i = 0; i < atoms.count; i++) if (flags[i] & AtomFlag.Trace) values.push(atoms.bfactor[i]);
        values.sort((a, b) => a - b);
        if (values.length > 1) {
            flexLo = values[Math.floor(values.length * 0.05)];
            flexHi = Math.max(flexLo + 1e-3, values[Math.floor(values.length * 0.95)]);
        }
    }

    for (let i = 0; i < atoms.count; i++) {
        const f = flags[i], z = atomicNumber[i], r = residueOf[i];
        let c: RGB;
        if (!(f & AtomFlag.Polymer) || scheme === 'element') {
            c = z === 6 && !(f & AtomFlag.Polymer) ? LIGAND_CARBON : (ELEMENT[z] ?? ELEMENT_DEFAULT);
        } else if (scheme === 'chain') {
            c = CHAIN_PALETTE[chainSlot[chainOf[i]] % CHAIN_PALETTE.length];
        } else if (scheme === 'structure') {
            c = f & AtomFlag.Nucleic || atoms.residueTrace[r] < 0 ? NUCLEIC : atoms.residueSS[r] === SS.Helix ? HELIX : atoms.residueSS[r] === SS.Sheet ? SHEET : COIL;
            if (atoms.residueTrace[r] >= 0 && flags[atoms.residueTrace[r]] & AtomFlag.Nucleic) c = NUCLEIC;
        } else if (scheme === 'rainbow') {
            c = rainbow(along[r]);
        } else if (scheme === 'confidence') {
            const p = atoms.bfactor[i];
            c = (PLDDT_BANDS.find(b => p > b.min) ?? PLDDT_BANDS[PLDDT_BANDS.length - 1]).color;
        } else {
            const v = flex && r < flex.length ? flex[r] : atoms.bfactor[i];
            const t = Math.min(1, Math.max(0, (v - flexLo) / (flexHi - flexLo)));
            c = t < 0.5 ? mix(RIGID, MID, t * 2) : mix(MID, MOBILE, t * 2 - 2 + 1);
        }
        out[i * 3] = c[0]; out[i * 3 + 1] = c[1]; out[i * 3 + 2] = c[2];
    }
    return out;
}

/** Fade every atom outside `keep` towards the page, so the kept ones carry the eye. */
export function dimExcept(rgb: Uint8Array, keep: Uint8Array, toward: RGB = [236, 240, 240], amount = 0.72): Uint8Array {
    const out = new Uint8Array(rgb.length);
    for (let i = 0; i < keep.length; i++) {
        const k = keep[i] ? 0 : amount;
        out[i * 3] = rgb[i * 3] + (toward[0] - rgb[i * 3]) * k;
        out[i * 3 + 1] = rgb[i * 3 + 1] + (toward[1] - rgb[i * 3 + 1]) * k;
        out[i * 3 + 2] = rgb[i * 3 + 2] + (toward[2] - rgb[i * 3 + 2]) * k;
    }
    return out;
}
