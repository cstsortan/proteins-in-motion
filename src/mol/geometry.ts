/**
 * Ribbons and molecular surfaces come from Mol*'s geometry code (the same code that
 * draws them on rcsb.org). We run it without Mol*'s own renderer, read the triangles
 * back out, and hand them to ours.
 */
import { CartoonRepresentationProvider } from 'molstar/lib/mol-repr/structure/representation/cartoon';
import { GaussianSurfaceRepresentationProvider } from 'molstar/lib/mol-repr/structure/representation/gaussian-surface';
import { MolecularSurfaceRepresentationProvider } from 'molstar/lib/mol-repr/structure/representation/molecular-surface';
import type { StructureRepresentation } from 'molstar/lib/mol-repr/structure/representation';
import { Bond, Structure, StructureElement, Unit } from 'molstar/lib/mol-model/structure';
import { ColorTheme } from 'molstar/lib/mol-theme/color';
import { SizeTheme } from 'molstar/lib/mol-theme/size';
import { Theme } from 'molstar/lib/mol-theme/theme';
import { Color } from 'molstar/lib/mol-util/color';
import { FLAG_EMPHASIS, FLAG_NORMAL, type MeshBuffer } from '../render/types';
import { atomIndexOf, type LoadedStructure } from './structure';

export type MeshKind = 'cartoon' | 'surface';

/** What the colour theme reads while Mol* asks "what colour is this residue?". */
interface ColorSource {
    loaded: Pick<LoadedStructure, 'unitOffset'>;
    rgb: Uint8Array;
    emphasis: Uint8Array | null;
}

const sources = new Map<number, ColorSource>();
let nextSourceId = 1;
const THEME_NAME = 'pm-atom-color';
const FALLBACK = Color(0xaab6be);
/** Emphasis rides in the lowest bit of blue, where nobody will see it. */
const packColor = (s: ColorSource, atom: number): Color => {
    if (atom < 0) return FALLBACK;
    const b = (s.rgb[atom * 3 + 2] & 0xfe) | (s.emphasis && s.emphasis[atom] ? 1 : 0);
    return Color.fromRgb(s.rgb[atom * 3], s.rgb[atom * 3 + 1], b);
};

function AtomColorTheme(_ctx: unknown, props: { source: number; version: number }): any {
    const source = sources.get(props.source);
    return {
        factory: AtomColorTheme,
        granularity: 'groupInstance',
        color: (location: unknown) => {
            if (!source) return FALLBACK;
            if (StructureElement.Location.is(location as any)) {
                const l = location as StructureElement.Location;
                return packColor(source, atomIndexOf(source.loaded, l.unit, l.element));
            }
            if (Bond.isLocation(location as any)) {
                const l = location as Bond.Location;
                return packColor(source, atomIndexOf(source.loaded, l.aUnit, l.aUnit.elements[l.aIndex]));
            }
            return FALLBACK;
        },
        props,
        description: 'Colours supplied by Proteins in motion',
    };
}

const reprContext = (() => {
    const colorThemeRegistry = ColorTheme.createRegistry();
    colorThemeRegistry.add({
        name: THEME_NAME,
        label: 'Atom colour',
        category: 'Misc',
        factory: AtomColorTheme,
        getParams: () => ({}),
        defaultValues: { source: 0, version: 0 },
        isApplicable: () => true,
    } as any);
    return { colorThemeRegistry, sizeThemeRegistry: SizeTheme.createRegistry() };
})();

/** Polymer chains only: what a ribbon or an envelope should be drawn around. */
function polymerPart(structure: Structure): Structure {
    const units = structure.units.filter(unit => {
        if (!Unit.isAtomic(unit) || unit.elements.length === 0) return false;
        const { model } = unit;
        const entity = model.atomicHierarchy.chains.label_entity_id.value(model.atomicHierarchy.chainAtomSegments.index[unit.elements[0]]);
        const eI = model.entities.getEntityIndex(entity);
        return eI < 0 || model.entities.data.type.value(eI) === 'polymer';
    });
    return units.length === structure.units.length ? structure : Structure.create(units, { parent: structure });
}

export class MolMesh {
    private readonly sourceId = nextSourceId++;
    private version = 0;
    private repr: StructureRepresentation<any> | null = null;
    private buffer: MeshBuffer = { vertexCount: 0, indexCount: 0, positions: new Float32Array(0), normals: new Float32Array(0), colors: new Uint8Array(0), indices: new Uint32Array(0) };
    private provider: any;
    private busy: Promise<unknown> = Promise.resolve();

    constructor(private readonly loaded: LoadedStructure, readonly kind: MeshKind) {
        const big = loaded.atoms.count > 60_000;
        this.provider = kind === 'cartoon' ? CartoonRepresentationProvider : big ? GaussianSurfaceRepresentationProvider : MolecularSurfaceRepresentationProvider;
    }

    /**
     * Build or refresh the mesh. Pass a moved structure to follow motion; pass new colours to recolour.
     * Calls are serialized: Mol* representations are not re-entrant.
     */
    update(rgb: Uint8Array, emphasis: Uint8Array | null, structure: Structure = this.loaded.structure): Promise<MeshBuffer> {
        const run = this.busy.then(() => this.updateNow(rgb, emphasis, structure));
        this.busy = run.catch(() => undefined);
        return run;
    }

    private async updateNow(rgb: Uint8Array, emphasis: Uint8Array | null, structure: Structure): Promise<MeshBuffer> {
        sources.set(this.sourceId, { loaded: this.loaded, rgb, emphasis });
        const target = polymerPart(structure);
        const created = !this.repr;
        if (!this.repr) this.repr = this.provider.factory(reprContext, this.provider.getParams);
        const repr = this.repr!;
        const theme = Theme.create(reprContext, { structure: target }, {
            colorTheme: { name: THEME_NAME, params: { source: this.sourceId, version: ++this.version } },
            sizeTheme: { name: this.provider.defaultSizeTheme.name, params: {} },
        });
        repr.setTheme(theme);
        const props = created ? this.initialProps() : {};
        // The second argument makes long computations (surfaces) yield to the browser now and then.
        await repr.createOrUpdate(props, target).run(() => undefined, 60);
        this.extract(repr);
        return this.buffer;
    }

    private initialProps(): Record<string, unknown> {
        const base = { ...this.provider.defaultValues };
        if (this.kind === 'cartoon') return { ...base, quality: 'auto' };
        if (this.provider === MolecularSurfaceRepresentationProvider) {
            return { ...base, visuals: ['structure-molecular-surface-mesh'], quality: 'auto', ignoreHydrogens: true, smoothColors: { name: 'off', params: {} } };
        }
        return { ...base, visuals: ['structure-gaussian-surface-mesh'], quality: 'auto', ignoreHydrogens: true, smoothColors: { name: 'off', params: {} } };
    }

    /** Flatten every Mol* render object (and every symmetry copy of it) into one indexed mesh. */
    private extract(repr: StructureRepresentation<any>): void {
        let vertexTotal = 0, indexTotal = 0;
        const objects = repr.renderObjects.filter(o => o.type === 'mesh');
        for (const o of objects) {
            const v = o.values as any;
            const instances = v.instanceCount.ref.value as number;
            vertexTotal += (v.uVertexCount.ref.value as number) * instances;
            indexTotal += (v.drawCount.ref.value as number) * instances;
        }
        const b = this.buffer;
        if (b.positions.length < vertexTotal * 3) {
            b.positions = new Float32Array(vertexTotal * 3);
            b.normals = new Float32Array(vertexTotal * 3);
            b.colors = new Uint8Array(vertexTotal * 4);
        }
        if (b.indices.length < indexTotal) b.indices = new Uint32Array(indexTotal);

        let vo = 0, io = 0;
        for (const o of objects) {
            const v = o.values as any;
            const vertexCount = v.uVertexCount.ref.value as number;
            const drawCount = v.drawCount.ref.value as number;
            const instances = v.instanceCount.ref.value as number;
            const groupCount = v.uGroupCount.ref.value as number;
            const pos = v.aPosition.ref.value as Float32Array;
            const nrm = v.aNormal.ref.value as Float32Array;
            const grp = v.aGroup.ref.value as Float32Array;
            const idx = v.elements.ref.value as Uint32Array;
            const transforms = v.aTransform.ref.value as Float32Array;
            const colorType = v.dColorType.ref.value as string;
            const tColor = v.tColor.ref.value.array as Uint8Array;
            const uniform = v.uColor.ref.value as ArrayLike<number>;

            for (let inst = 0; inst < instances; inst++) {
                const m = transforms.subarray(inst * 16, inst * 16 + 16);
                const identity = m[0] === 1 && m[5] === 1 && m[10] === 1 && m[12] === 0 && m[13] === 0 && m[14] === 0 && m[1] === 0 && m[2] === 0 && m[4] === 0 && m[6] === 0 && m[8] === 0 && m[9] === 0;
                for (let i = 0; i < vertexCount; i++) {
                    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
                    const nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz = nrm[i * 3 + 2];
                    const t = (vo + i) * 3;
                    if (identity) {
                        b.positions[t] = x; b.positions[t + 1] = y; b.positions[t + 2] = z;
                        b.normals[t] = nx; b.normals[t + 1] = ny; b.normals[t + 2] = nz;
                    } else {
                        b.positions[t] = m[0] * x + m[4] * y + m[8] * z + m[12];
                        b.positions[t + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
                        b.positions[t + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
                        b.normals[t] = m[0] * nx + m[4] * ny + m[8] * nz;
                        b.normals[t + 1] = m[1] * nx + m[5] * ny + m[9] * nz;
                        b.normals[t + 2] = m[2] * nx + m[6] * ny + m[10] * nz;
                    }
                    let r: number, g: number, bl: number;
                    if (colorType === 'uniform') {
                        r = uniform[0] * 255; g = uniform[1] * 255; bl = uniform[2] * 255;
                    } else {
                        const group = grp[i];
                        const c = (colorType === 'groupInstance' ? inst * groupCount + group : colorType === 'instance' ? inst : colorType === 'group' ? group : i) * 3;
                        r = tColor[c]; g = tColor[c + 1]; bl = tColor[c + 2];
                    }
                    const q = (vo + i) * 4;
                    b.colors[q] = r; b.colors[q + 1] = g; b.colors[q + 2] = bl;
                    b.colors[q + 3] = (bl & 1) === 1 ? FLAG_EMPHASIS : FLAG_NORMAL;
                }
                for (let i = 0; i < drawCount; i++) b.indices[io + i] = idx[i] + vo;
                vo += vertexCount;
                io += drawCount;
            }
        }
        b.vertexCount = vertexTotal;
        b.indexCount = indexTotal;
    }

    dispose(): void {
        this.repr?.destroy();
        this.repr = null;
        sources.delete(this.sourceId);
    }
}
