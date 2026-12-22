import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { describePocket, findLigands } from '../src/chem/ligand';
import { colorAtoms } from '../src/mol/colors';
import { MolMesh } from '../src/mol/geometry';
import { buildSpheres, buildSticks, visibleAtoms } from '../src/mol/scene';
import { clearestSide, select } from '../src/mol/select';
import { AtomFlag, SS, loadStructure, withCoordinates, type LoadedStructure } from '../src/mol/structure';

// Trp-cage (PDB 1L2Y, first NMR model, CC0): 20 residues, 304 atoms with hydrogens.
let loaded: LoadedStructure;
beforeAll(async () => {
    loaded = await loadStructure(readFileSync(new URL('./fixtures/1l2y-model1.pdb', import.meta.url), 'utf8'), 'pdb');
});

const finite = (a: Float32Array, n: number) => { for (let i = 0; i < n; i++) if (!Number.isFinite(a[i])) return false; return true; };

describe('structure to atom table', () => {
    it('reads atoms, residues, chains and bonds', () => {
        const { atoms } = loaded;
        expect(atoms.count).toBe(304);
        expect(atoms.residueCount).toBe(20);
        expect(atoms.chainKind).toEqual(['polymer']);
        expect(atoms.residueName[0]).toBe('ASN');
        expect(atoms.residueName[5]).toBe('TRP');
        let hydrogens = 0;
        for (let i = 0; i < atoms.count; i++) {
            expect(atoms.flags[i] & AtomFlag.Polymer).toBeTruthy();
            if (atoms.flags[i] & AtomFlag.Hydrogen) hydrogens++;
        }
        expect(hydrogens).toBe(150);
        // A peptide is one connected molecule: at least atoms - 1 bonds, and every bond is a sane length.
        const bondCount = atoms.bonds.length / 2;
        expect(bondCount).toBeGreaterThanOrEqual(atoms.count - 1);
        for (let b = 0; b < bondCount; b++) {
            const i = atoms.bonds[b * 2], j = atoms.bonds[b * 2 + 1];
            expect(i).toBeLessThan(atoms.count);
            expect(j).toBeLessThan(atoms.count);
            const d = Math.hypot(atoms.xyz[i * 3] - atoms.xyz[j * 3], atoms.xyz[i * 3 + 1] - atoms.xyz[j * 3 + 1], atoms.xyz[i * 3 + 2] - atoms.xyz[j * 3 + 2]);
            expect(d).toBeGreaterThan(0.8);
            expect(d).toBeLessThan(2.0);
        }
    });

    it('finds the helix', () => {
        const helix = Array.from(loaded.atoms.residueSS).filter(s => s === SS.Helix).length;
        expect(helix).toBeGreaterThanOrEqual(5);
    });
});

describe('atom table to render buffers', () => {
    it('builds one sphere per visible atom and two half-sticks per visible bond', () => {
        const { atoms } = loaded;
        const rgb = colorAtoms(atoms, 'element');
        expect(rgb.length).toBe(atoms.count * 3);

        const heavy = visibleAtoms(atoms, 'all', false);
        const spheres = buildSpheres(atoms, atoms.xyz, rgb, 'ballAndStick', { visible: heavy });
        expect(spheres.count).toBe(154);
        expect(finite(spheres.data, spheres.count * 4)).toBe(true);
        for (let i = 0; i < spheres.count; i++) expect(spheres.data[i * 4 + 3]).toBeGreaterThan(0.1);

        let heavyBonds = 0;
        for (let b = 0; b < atoms.bonds.length / 2; b++) if (heavy[atoms.bonds[b * 2]] && heavy[atoms.bonds[b * 2 + 1]]) heavyBonds++;
        const sticks = buildSticks(atoms, atoms.xyz, rgb, { visible: heavy });
        expect(sticks.count).toBe(heavyBonds * 2);
        expect(finite(sticks.data, sticks.count * 8)).toBe(true);

        const all = buildSpheres(atoms, atoms.xyz, rgb, 'spacefill', { visible: visibleAtoms(atoms, 'all', true) });
        expect(all.count).toBe(304);
    });

    it('marks emphasised atoms in the flag byte', () => {
        const { atoms } = loaded;
        const trp = select(atoms, { residues: [6] });
        const spheres = buildSpheres(atoms, atoms.xyz, colorAtoms(atoms, 'element'), 'spacefill', { visible: visibleAtoms(atoms, 'all', true), emphasis: trp });
        let flagged = 0;
        for (let i = 0; i < spheres.count; i++) if (spheres.colors[i * 4 + 3] === 0) flagged++;
        expect(flagged).toBe(24); // tryptophan: 14 heavy atoms and 10 hydrogens
    });

    it('builds a ribbon mesh and moves it with new coordinates', async () => {
        const { atoms } = loaded;
        const mesh = new MolMesh(loaded, 'cartoon');
        const rgb = colorAtoms(atoms, 'structure');
        const still = await mesh.update(rgb, null);
        expect(still.vertexCount).toBeGreaterThan(500);
        expect(still.indexCount % 3).toBe(0);
        expect(finite(still.positions, still.vertexCount * 3)).toBe(true);
        expect(finite(still.normals, still.vertexCount * 3)).toBe(true);
        let maxIndex = 0;
        for (let i = 0; i < still.indexCount; i++) maxIndex = Math.max(maxIndex, still.indices[i]);
        expect(maxIndex).toBeLessThan(still.vertexCount);
        const firstX = still.positions[0];

        const shifted = new Float32Array(atoms.xyz);
        for (let i = 0; i < atoms.count; i++) shifted[i * 3] += 10;
        const moved = await mesh.update(rgb, null, withCoordinates(loaded, shifted));
        expect(moved.vertexCount).toBe(still.vertexCount);
        expect(moved.positions[0]).toBeCloseTo(firstX + 10, 3);
    });
});

describe('selections and vantage points', () => {
    it('selects by residue, by name and by distance', () => {
        const { atoms } = loaded;
        const count = (m: Uint8Array) => m.reduce((a, b) => a + b, 0);
        expect(count(select(atoms, 'all'))).toBe(304);
        expect(count(select(atoms, 'ligands'))).toBe(0);
        const trp = select(atoms, { residues: [6] });
        const near = select(atoms, { within: 4, of: { residues: [6] } });
        // Neighbours are whole residues and never include the reference itself.
        for (let i = 0; i < atoms.count; i++) if (trp[i]) expect(near[i]).toBe(0);
        const neighbours = new Set<number>();
        for (let i = 0; i < atoms.count; i++) if (near[i]) neighbours.add(atoms.residueSeq[atoms.residueOf[i]]);
        expect(neighbours.has(5)).toBe(true);
        expect(neighbours.has(7)).toBe(true);
        expect(neighbours.size).toBeLessThan(19);
        expect(findLigands(atoms)).toEqual([]);
    });

    it('looks at a buried group from its open side', () => {
        // A wall of atoms at x = +5 hides the target from +x; every other side is clear.
        const points: number[] = [0, 0, 0];
        for (let y = -6; y <= 6; y += 1.5) for (let z = -6; z <= 6; z += 1.5) points.push(5, y, z);
        const xyz = new Float32Array(points);
        const mask = new Uint8Array(xyz.length / 3);
        mask[0] = 1;
        const blockedHint = clearestSide(xyz, mask, [0, 0, 0], 2, [1, 0, 0]);
        expect(blockedHint[0]).toBeLessThan(0.75); // refuses the hinted direction: it is the blocked one
        const freeHint = clearestSide(xyz, mask, [0, 0, 0], 2, [-1, 0, 0]);
        expect(freeHint[0]).toBeLessThan(-0.9); // keeps the hint when nothing is in the way
    });

    it('describes a pocket around a pretend ligand', () => {
        const { atoms } = loaded;
        // Treat the tryptophan side chain as the "ligand": the cage packs prolines against it.
        const indices: number[] = [];
        for (let i = 0; i < atoms.count; i++) if (atoms.residueSeq[atoms.residueOf[i]] === 6 && !(atoms.flags[i] & AtomFlag.Backbone) && !(atoms.flags[i] & AtomFlag.Hydrogen)) indices.push(i);
        const pocket = describePocket(atoms, { id: 'TRP', chain: 'A', seq: 6, atoms: indices });
        const names = new Set<string>();
        for (let i = 0; i < atoms.count; i++) if (pocket.residues[i]) names.add(atoms.residueName[atoms.residueOf[i]]);
        expect(names.has('PRO')).toBe(true);
    });
});
