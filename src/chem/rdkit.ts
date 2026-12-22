/**
 * Cheminformatics in the browser with RDKit's official WebAssembly build (@rdkit/rdkit, BSD-3).
 * Loaded only when a ligand card is opened: the module is about 6 MB.
 */
import rdkitScriptUrl from '@rdkit/rdkit?url';
import rdkitWasmUrl from '@rdkit/rdkit/RDKit_minimal.wasm?url';

interface JSMol {
    is_valid(): boolean;
    get_descriptors(): string;
    get_svg_with_highlights(details: string): string;
    get_substruct_match(query: JSMol): string;
    delete(): void;
}
interface RDKitModule {
    version(): string;
    get_mol(input: string): JSMol | null;
    get_qmol(input: string): JSMol | null;
}

let loading: Promise<RDKitModule> | null = null;

function loadRDKit(): Promise<RDKitModule> {
    loading ??= new Promise<RDKitModule>((resolve, reject) => {
        // RDKit ships a classic script that defines a global initialiser.
        const script = document.createElement('script');
        script.src = rdkitScriptUrl;
        script.onload = () => {
            const init = (window as unknown as { initRDKitModule?: (options: object) => Promise<RDKitModule> }).initRDKitModule;
            if (!init) return reject(new Error('RDKit did not load.'));
            init({ locateFile: () => rdkitWasmUrl }).then(resolve, reject);
        };
        script.onerror = () => reject(new Error('RDKit did not load.'));
        document.head.append(script);
    });
    loading.catch(() => { loading = null; });
    return loading;
}

export interface LigandChemistry {
    rdkitVersion: string;
    /** 2D depiction as an SVG document. */
    svg: string;
    /** How many of the atoms in contact with the protein could be located in the drawing. */
    highlighted: number;
    weight: number;
    logP: number;
    donors: number;
    acceptors: number;
    polarSurface: number;
    rotatableBonds: number;
    aromaticRings: number;
    heavyAtoms: number;
    /** Lipinski's rule of five: which of the four criteria are broken. */
    ruleOfFiveViolations: string[];
}

/**
 * @param smiles the molecule, from the PDB's chemical component dictionary
 * @param queryBlock the ligand as found in the crystal structure (see ligandQueryBlock)
 * @param contactAtoms positions in queryBlock of atoms that touch the protein
 */
export async function analyseLigand(smiles: string, queryBlock: string | null, contactAtoms: number[]): Promise<LigandChemistry> {
    const rdkit = await loadRDKit();
    const mol = rdkit.get_mol(smiles);
    if (!mol || !mol.is_valid()) {
        mol?.delete();
        throw new Error('RDKit could not read this molecule.');
    }
    try {
        let highlight: number[] = [];
        const query = queryBlock ? rdkit.get_qmol(queryBlock) : null;
        if (query) {
            try {
                // match.atoms[i] is the drawn atom that corresponds to atom i of the crystal ligand.
                const match = JSON.parse(mol.get_substruct_match(query) || '{}') as { atoms?: number[] };
                if (match.atoms) highlight = contactAtoms.map(i => match.atoms![i]).filter(i => i !== undefined);
            } finally {
                query.delete();
            }
        }
        const svg = mol.get_svg_with_highlights(JSON.stringify({
            width: 300, height: 180, atoms: highlight, bonds: [], clearBackground: false, bondLineWidth: 1.3,
            highlightColour: [0.165, 0.294, 0.843, 0.28], highlightRadius: 0.38, addStereoAnnotation: false, padding: 0.04,
        }));
        const d = JSON.parse(mol.get_descriptors()) as Record<string, number>;
        const violations = [d.amw > 500 && 'weight over 500', d.CrippenClogP > 5 && 'logP over 5', d.lipinskiHBD > 5 && 'more than 5 H-bond donors', d.lipinskiHBA > 10 && 'more than 10 H-bond acceptors'].filter(Boolean) as string[];
        return {
            rdkitVersion: rdkit.version(), svg, highlighted: highlight.length,
            weight: d.amw, logP: d.CrippenClogP, donors: d.NumHBD, acceptors: d.NumHBA, polarSurface: d.tpsa,
            rotatableBonds: d.NumRotatableBonds, aromaticRings: d.NumAromaticRings, heavyAtoms: d.NumHeavyAtoms, ruleOfFiveViolations: violations,
        };
    } finally {
        mol.delete();
    }
}
