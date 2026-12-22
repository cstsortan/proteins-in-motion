/**
 * Mol* does the reading: file formats, the structure model, assemblies, bonds and
 * secondary structure. This module flattens what Mol* knows into plain typed arrays
 * (AtomTable) that the renderer, the trajectory player and the simulation all share.
 */
import { CIF } from 'molstar/lib/mol-io/reader/cif';
import { parsePDB } from 'molstar/lib/mol-io/reader/pdb/parser';
import { trajectoryFromMmCIF } from 'molstar/lib/mol-model-formats/structure/mmcif';
import { trajectoryFromPDB } from 'molstar/lib/mol-model-formats/structure/pdb';
import { ModelSymmetry } from 'molstar/lib/mol-model-formats/structure/property/symmetry';
import { Model, Structure, StructureSymmetry, Unit } from 'molstar/lib/mol-model/structure';
import { SecondaryStructureProvider } from 'molstar/lib/mol-model-props/computed/secondary-structure';
import { Task } from 'molstar/lib/mol-task';
import { AssetManager } from 'molstar/lib/mol-util/assets';
import { UUID } from 'molstar/lib/mol-util/uuid';
import { Column } from 'molstar/lib/mol-data/db';
import { SortedArray } from 'molstar/lib/mol-data/int';

export type StructureFormat = 'bcif' | 'cif' | 'pdb';

export const enum AtomFlag {
    Polymer = 1,
    Ligand = 2,
    Water = 4,
    Ion = 8,
    Trace = 16, // CA of an amino acid or P of a nucleotide
    Hydrogen = 32,
    Nucleic = 64,
    Backbone = 128,
}

export const enum SS {
    Coil = 0,
    Helix = 1,
    Sheet = 2,
}

/** Every atom of a structure (after assembly expansion), in a stable order. */
export interface AtomTable {
    count: number;
    /** x, y, z in angstroms. The reference conformation; motion writes elsewhere. */
    xyz: Float32Array;
    atomicNumber: Uint8Array;
    radius: Float32Array;
    flags: Uint8Array;
    /** B-factor for experimental structures, pLDDT for AlphaFold models. */
    bfactor: Float32Array;
    name: string[];
    residueOf: Int32Array;
    chainOf: Int32Array;
    /** Position of the atom's row in the source file (what trajectories and OpenMM index by). */
    sourceIndex: Int32Array;

    residueCount: number;
    residueName: string[];
    residueSeq: Int32Array;
    /** 1-based position in the entity's sequence (matches UniProt numbering for AlphaFold models). */
    residueLabelSeq: Int32Array;
    residueChain: Int32Array;
    residueSS: Uint8Array;
    residueFirstAtom: Int32Array;
    residueAtomCount: Int32Array;
    /** CA or P atom of the residue, -1 if none. */
    residueTrace: Int32Array;

    chainCount: number;
    chainId: string[];
    chainEntity: string[];
    chainDescription: string[];
    chainKind: ('polymer' | 'ligand' | 'water' | 'branched')[];
    chainResidueCount: Int32Array;

    /** Pairs of atom indices. */
    bonds: Uint32Array;
    bondOrder: Uint8Array;

    center: [number, number, number];
    /** Radius of the sphere around `center` that contains every non-water atom. */
    extent: number;
}

export interface LoadedStructure {
    model: Model;
    /** What is displayed (the biological assembly when requested, else the model). */
    structure: Structure;
    atoms: AtomTable;
    /** True when `structure` holds exactly the model's atoms, so coordinates can be swapped per frame. */
    isPlainModel: boolean;
    assemblyIds: string[];
    /** For each atom: owning unit id and its element index, used to map Mol* locations back to atoms. */
    unitOffset: Map<number, number>;
}

// Mol*'s SecondaryStructureType.Flag bits (an ambient const enum, so the values are repeated here).
const SS_HELIX = 0x2, SS_BETA = 0x4;

const propertyContext = { runtime: { shouldUpdate: false, update() {} } as any, assetManager: new AssetManager() };

const SYMBOLS = ['X', 'H', 'HE', 'LI', 'BE', 'B', 'C', 'N', 'O', 'F', 'NE', 'NA', 'MG', 'AL', 'SI', 'P', 'S', 'CL', 'AR', 'K', 'CA', 'SC', 'TI', 'V', 'CR', 'MN', 'FE', 'CO', 'NI', 'CU', 'ZN', 'GA', 'GE', 'AS', 'SE', 'BR', 'KR', 'RB', 'SR', 'Y', 'ZR', 'NB', 'MO', 'TC', 'RU', 'RH', 'PD', 'AG', 'CD', 'IN', 'SN', 'SB', 'TE', 'I', 'XE', 'CS', 'BA'];
const ATOMIC_NUMBER = new Map(SYMBOLS.map((s, i) => [s, i]));
ATOMIC_NUMBER.set('D', 1);
ATOMIC_NUMBER.set('PT', 78).set('AU', 79).set('HG', 80).set('PB', 82).set('W', 74).set('U', 92).set('GD', 64);

/** Van der Waals radii in angstroms (Bondi, with common metals). */
const VDW: Record<number, number> = { 1: 1.1, 6: 1.7, 7: 1.55, 8: 1.52, 9: 1.47, 11: 2.27, 12: 1.73, 15: 1.8, 16: 1.8, 17: 1.75, 19: 2.75, 20: 2.31, 25: 2.0, 26: 2.0, 27: 2.0, 28: 1.63, 29: 1.4, 30: 1.39, 34: 1.9, 35: 1.85, 53: 1.98 };

export async function parseStructure(data: Uint8Array | string, format: StructureFormat): Promise<Model> {
    let trajectory;
    if (format === 'pdb') {
        const parsed = await parsePDB(typeof data === 'string' ? data : new TextDecoder().decode(data)).run();
        if (parsed.isError) throw new Error(`Could not read the PDB file: ${parsed.message}`);
        trajectory = await trajectoryFromPDB(parsed.result).run();
    } else {
        const task = format === 'bcif' ? CIF.parseBinary(data as Uint8Array) : CIF.parseText(typeof data === 'string' ? data : new TextDecoder().decode(data));
        const parsed = await task.run();
        if (parsed.isError) throw new Error(`Could not read the structure file: ${parsed.message}`);
        trajectory = await trajectoryFromMmCIF(parsed.result.blocks[0]).run();
    }
    return Task.resolveInContext(trajectory.getFrameAtIndex(0));
}

export interface StructureOptions {
    /** Biological assembly to build ('1', '2', …). Omit to show the atoms exactly as deposited. */
    assembly?: string;
}

export async function loadStructure(data: Uint8Array | string, format: StructureFormat, options: StructureOptions = {}): Promise<LoadedStructure> {
    const model = await parseStructure(data, format);
    return structureFromModel(model, options);
}

export async function structureFromModel(model: Model, options: StructureOptions = {}): Promise<LoadedStructure> {
    const base = Structure.ofModel(model);
    const assemblyIds = (ModelSymmetry.Provider.get(model)?.assemblies ?? []).map(a => a.id);
    let structure = base;
    let isPlainModel = true;
    if (options.assembly && assemblyIds.includes(options.assembly)) {
        structure = await StructureSymmetry.buildAssembly(base, options.assembly).run();
        isPlainModel = false;
    }
    await SecondaryStructureProvider.attach(propertyContext, structure, void 0, true);
    const { atoms, unitOffset } = buildAtomTable(structure);
    return { model, structure, atoms, isPlainModel, assemblyIds, unitOffset };
}

/** Index of the atom that a Mol* (unit, element) pair refers to. */
export function atomIndexOf(loaded: Pick<LoadedStructure, 'unitOffset'>, unit: Unit, element: number): number {
    const offset = loaded.unitOffset.get(unit.id);
    if (offset === undefined) return -1;
    const i = SortedArray.indexOf(unit.elements, element);
    return i < 0 ? -1 : offset + i;
}

function buildAtomTable(structure: Structure): { atoms: AtomTable; unitOffset: Map<number, number> } {
    const count = structure.elementCount;
    const xyz = new Float32Array(count * 3);
    const atomicNumber = new Uint8Array(count);
    const radius = new Float32Array(count);
    const flags = new Uint8Array(count);
    const bfactor = new Float32Array(count);
    const name: string[] = new Array(count);
    const residueOf = new Int32Array(count);
    const chainOf = new Int32Array(count);
    const sourceIndex = new Int32Array(count);

    const residueName: string[] = [];
    const residueSeq: number[] = [];
    const residueLabelSeq: number[] = [];
    const residueChain: number[] = [];
    const residueSS: number[] = [];
    const residueFirstAtom: number[] = [];
    const residueAtomCount: number[] = [];
    const residueTrace: number[] = [];

    const chainId: string[] = [];
    const chainEntity: string[] = [];
    const chainDescription: string[] = [];
    const chainKind: AtomTable['chainKind'] = [];
    const chainResidueCount: number[] = [];

    const bonds: number[] = [];
    const bondOrder: number[] = [];
    const unitOffset = new Map<number, number>();
    const secondary = SecondaryStructureProvider.get(structure).value;

    let a = 0;
    for (const unit of structure.units) {
        if (!Unit.isAtomic(unit)) continue;
        unitOffset.set(unit.id, a);
        const unitStart = a;
        const { elements, model } = unit;
        const h = model.atomicHierarchy;
        const typeSymbol = h.atoms.type_symbol, atomName = h.atoms.label_atom_id, compId = h.atoms.label_comp_id;
        const resIndex = h.residueAtomSegments.index, chainIndex = h.chainAtomSegments.index;
        const authSeq = h.residues.auth_seq_id, labelSeq = h.residues.label_seq_id;
        const authAsym = h.chains.auth_asym_id, entityId = h.chains.label_entity_id;
        const bIso = model.atomicConformation.B_iso_or_equiv;
        const srcIndex = h.atomSourceIndex;
        const ss = secondary?.get(unit.invariantId);
        const pos = unit.conformation;

        let lastResidue = -1, lastChain = -1, res = -1, chain = -1, kind: AtomTable['chainKind'][number] = 'polymer';
        for (let i = 0; i < elements.length; i++, a++) {
            const e = elements[i];
            const cI = chainIndex[e];
            if (cI !== lastChain) {
                lastChain = cI;
                lastResidue = -1;
                chain = chainId.length;
                const entity = entityId.value(cI);
                const eI = model.entities.getEntityIndex(entity);
                const type = eI >= 0 ? model.entities.data.type.value(eI) : 'polymer';
                kind = type === 'water' ? 'water' : type === 'polymer' ? 'polymer' : type === 'branched' ? 'branched' : 'ligand';
                chainId.push(authAsym.value(cI));
                chainEntity.push(entity);
                chainDescription.push(eI >= 0 ? (model.entities.data.pdbx_description.value(eI) ?? []).join(', ') : '');
                chainKind.push(kind);
                chainResidueCount.push(0);
            }
            const rI = resIndex[e];
            if (rI !== lastResidue) {
                lastResidue = rI;
                res = residueName.length;
                residueName.push(compId.value(e));
                residueSeq.push(authSeq.value(rI));
                residueLabelSeq.push(labelSeq.value(rI));
                residueChain.push(chain);
                let s = SS.Coil;
                if (ss && kind === 'polymer') {
                    const t = ss.type[ss.getIndex(rI)];
                    if (t & SS_HELIX) s = SS.Helix;
                    else if (t & SS_BETA) s = SS.Sheet;
                }
                residueSS.push(s);
                residueFirstAtom.push(a);
                residueAtomCount.push(0);
                residueTrace.push(-1);
                chainResidueCount[chain]++;
            }
            residueAtomCount[res]++;

            xyz[a * 3] = pos.x(e);
            xyz[a * 3 + 1] = pos.y(e);
            xyz[a * 3 + 2] = pos.z(e);
            const symbol = typeSymbol.value(e) as string;
            const z = ATOMIC_NUMBER.get(symbol) ?? 0;
            atomicNumber[a] = z;
            radius[a] = VDW[z] ?? 1.8;
            bfactor[a] = bIso.value(e);
            const n = atomName.value(e);
            name[a] = n;
            residueOf[a] = res;
            chainOf[a] = chain;
            sourceIndex[a] = srcIndex.value(e);

            let f = 0;
            if (kind === 'water') f |= AtomFlag.Water;
            else if (kind === 'polymer') {
                f |= AtomFlag.Polymer;
                if (n === 'CA' && z === 6) { f |= AtomFlag.Trace; residueTrace[res] = a; }
                else if (n === 'P' && z === 15) { f |= AtomFlag.Trace | AtomFlag.Nucleic; residueTrace[res] = a; }
                if (n === 'N' || n === 'C' || n === 'O' || n === 'CA' || n === 'OXT') f |= AtomFlag.Backbone;
            } else {
                f |= AtomFlag.Ligand;
                if (unit.elements.length === 1 || (residueAtomCount[res] === 1 && isLikelyIon(z))) f |= AtomFlag.Ion;
            }
            if (z === 1) f |= AtomFlag.Hydrogen;
            flags[a] = f;
        }

        const { a: ba, b: bb, edgeProps } = unit.bonds;
        for (let i = 0; i < ba.length; i++) {
            if (ba[i] < bb[i]) {
                bonds.push(unitStart + ba[i], unitStart + bb[i]);
                bondOrder.push(Math.max(1, Math.min(3, edgeProps.order[i] | 0)));
            }
        }
    }

    for (const edge of structure.interUnitBonds.edges) {
        const oa = unitOffset.get(edge.unitA), ob = unitOffset.get(edge.unitB);
        if (oa === undefined || ob === undefined) continue;
        const i = oa + edge.indexA, j = ob + edge.indexB;
        if (i < j) {
            bonds.push(i, j);
            bondOrder.push(Math.max(1, Math.min(3, edge.props.order | 0)));
        }
    }

    // Bounding sphere of everything except water.
    let cx = 0, cy = 0, cz = 0, n = 0;
    for (let i = 0; i < count; i++) {
        if (flags[i] & AtomFlag.Water) continue;
        cx += xyz[i * 3]; cy += xyz[i * 3 + 1]; cz += xyz[i * 3 + 2]; n++;
    }
    if (n > 0) { cx /= n; cy /= n; cz /= n; }
    let extent = 1;
    for (let i = 0; i < count; i++) {
        if (flags[i] & AtomFlag.Water) continue;
        const dx = xyz[i * 3] - cx, dy = xyz[i * 3 + 1] - cy, dz = xyz[i * 3 + 2] - cz;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + radius[i];
        if (d > extent) extent = d;
    }

    const atoms: AtomTable = {
        count, xyz, atomicNumber, radius, flags, bfactor, name, residueOf, chainOf, sourceIndex,
        residueCount: residueName.length,
        residueName,
        residueSeq: Int32Array.from(residueSeq),
        residueLabelSeq: Int32Array.from(residueLabelSeq),
        residueChain: Int32Array.from(residueChain),
        residueSS: Uint8Array.from(residueSS),
        residueFirstAtom: Int32Array.from(residueFirstAtom),
        residueAtomCount: Int32Array.from(residueAtomCount),
        residueTrace: Int32Array.from(residueTrace),
        chainCount: chainId.length,
        chainId, chainEntity, chainDescription, chainKind,
        chainResidueCount: Int32Array.from(chainResidueCount),
        bonds: Uint32Array.from(bonds),
        bondOrder: Uint8Array.from(bondOrder),
        center: [cx, cy, cz],
        extent,
    };
    return { atoms, unitOffset };
}

function isLikelyIon(z: number): boolean {
    return z === 3 || z === 11 || z === 12 || z === 17 || z === 19 || z === 20 || (z >= 21 && z <= 30) || z === 35 || z === 53 || z > 36;
}

/**
 * The same structure with new coordinates. `xyz` is indexed like AtomTable.xyz.
 * With `keepFold` false the result has no helix/strand assignment yet (see recomputeSecondaryStructure).
 * Only valid for plain models (no assembly), where atoms map one-to-one onto the file.
 */
export function withCoordinates(loaded: LoadedStructure, xyz: Float32Array, keepFold = true): Structure {
    if (!loaded.isPlainModel) throw new Error('Coordinates can only be replaced on a plain model.');
    const { model, atoms, structure } = loaded;
    const n = model.atomicHierarchy.atoms._rowCount;
    const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n);
    // Model rows that are not displayed keep their original position.
    const c = model.atomicConformation;
    for (let i = 0; i < n; i++) { x[i] = c.x[i]; y[i] = c.y[i]; z[i] = c.z[i]; }
    let a = 0;
    for (const unit of structure.units) {
        const { elements } = unit;
        for (let i = 0; i < elements.length; i++, a++) {
            const e = elements[i];
            x[e] = xyz[a * 3]; y[e] = xyz[a * 3 + 1]; z[e] = xyz[a * 3 + 2];
        }
    }
    if (a !== atoms.count) throw new Error('Atom count changed between frames.');
    const next: Model = {
        ...model,
        id: UUID.create22(),
        atomicConformation: {
            id: UUID.create22(),
            atomId: c.atomId,
            occupancy: c.occupancy,
            B_iso_or_equiv: c.B_iso_or_equiv,
            xyzDefined: true,
            x, y, z,
        },
        _dynamicPropertyData: Object.create(null),
    };
    const moved = structure.remapModel(next);
    if (keepFold) {
        // Keep the fold assignment of the reference conformation: cheap, and stable from frame to frame.
        // (The provider's own set() only swaps parameters, so the stored entry is shared directly.)
        const key = SecondaryStructureProvider.descriptor.name;
        const source = (structure.root as unknown as { inheritedPropertyData: Record<string, unknown> }).inheritedPropertyData;
        const destination = (moved.root as unknown as { inheritedPropertyData: Record<string, unknown> }).inheritedPropertyData;
        if (source[key]) destination[key] = source[key];
    }
    return moved;
}

/** Recompute helices and strands for the current coordinates (used when a protein visibly unfolds). */
export async function recomputeSecondaryStructure(structure: Structure): Promise<void> {
    await SecondaryStructureProvider.attach(propertyContext, structure, { type: { name: 'dssp', params: SecondaryStructureProvider.defaultParams.type.map('dssp').defaultValue } } as any, true);
}

/** Per-residue fold (indexed like AtomTable residues) as currently attached to the given structure. */
export function readSecondaryStructure(loaded: LoadedStructure, structure: Structure): Uint8Array {
    const { atoms } = loaded;
    const out = new Uint8Array(atoms.residueCount);
    const secondary = SecondaryStructureProvider.get(structure).value;
    if (!secondary) return out;
    for (const unit of structure.units) {
        const offset = loaded.unitOffset.get(unit.id);
        const ss = secondary.get(unit.invariantId);
        if (offset === undefined || !ss || !Unit.isAtomic(unit)) continue;
        const residueIndex = unit.model.atomicHierarchy.residueAtomSegments.index;
        for (let i = 0; i < unit.elements.length; i++) {
            const t = ss.type[ss.getIndex(residueIndex[unit.elements[i]])];
            out[atoms.residueOf[offset + i]] = t & SS_HELIX ? SS.Helix : t & SS_BETA ? SS.Sheet : SS.Coil;
        }
    }
    return out;
}
