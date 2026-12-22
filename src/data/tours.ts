/**
 * Guided tours. The narration is written for this project; the facts come from the
 * structures themselves and the sources credited with each tour. Camera positions are
 * derived from what each step looks at, so they survive changes to the renderer.
 */
import type { ColorScheme } from '../mol/colors';
import type { Sel } from '../mol/select';
import type { DrawStyle } from '../viewer/viewer';
import { motmUrl, type Target } from './sources';

export interface TourStep {
    title: string;
    text: string;
    /** Switch to a different structure or simulation for this step. */
    target?: Target;
    style?: DrawStyle;
    scheme?: ColorScheme;
    /** Stay in colour while everything else fades. */
    focus?: Sel;
    /** Drawn as balls and sticks on top of the ribbon. */
    detail?: Sel;
    /** Outlined in the accent colour. */
    emphasis?: Sel;
    /** What the camera frames. Omit to keep the whole molecule in view. */
    look?: Sel;
    /** How much room to leave round the framed atoms (1 = tight). */
    room?: number;
    spin?: boolean;
    /** Show polar contacts between a ligand and its pocket, and open its chemistry card. */
    ligand?: string;
    /** For replay steps: where to start, and whether to recompute helices as the chain moves. */
    replay?: { from?: number; rate?: number; refold?: boolean; play?: boolean };
}

export interface Tour {
    id: string;
    title: string;
    lead: string;
    target: Target;
    assembly?: string;
    minutes: number;
    steps: TourStep[];
    sources: { label: string; url: string }[];
}

const doi = (id: string): string => `https://doi.org/${id}`;

export const TOURS: Tour[] = [
    {
        id: 'haemoglobin',
        title: 'How blood carries oxygen',
        lead: 'Haemoglobin, from four chains down to a single iron atom.',
        target: { kind: 'pdb', id: '4HHB' },
        minutes: 3,
        steps: [
            {
                title: 'Four chains, one machine',
                text: 'Haemoglobin fills your red blood cells. It is built from four protein chains: two called alpha and two called beta, shown here in four colours. Each is a bundle of helices, and the four pack round a central channel.',
                style: 'cartoon', scheme: 'chain', spin: true,
            },
            {
                title: 'Four places to hold oxygen',
                text: 'Each chain cradles a flat ring called haem, with one iron atom at its centre. Each iron can hold one oxygen molecule, so a single haemoglobin carries up to four.',
                style: 'cartoon', scheme: 'chain', focus: { names: ['HEM'] }, emphasis: { names: ['HEM'] },
            },
            {
                title: 'Iron, held from below',
                text: 'The iron is anchored to the protein by one histidine side chain (His 87 on this alpha chain). Oxygen binds on the opposite face, where a second histidine (His 58) helps hold it in place. This crystal was grown without oxygen, so that site is empty.',
                style: 'cartoon', scheme: 'element',
                focus: { any: [{ chain: 'A', names: ['HEM'] }, { chain: 'A', residues: [58, 87] }] },
                detail: { chain: 'A', residues: [58, 87] },
                look: { any: [{ chain: 'A', names: ['HEM'] }, { chain: 'A', residues: [58, 87] }] }, room: 1.5,
            },
            {
                title: 'One residue, one disease',
                text: 'Position 6 of each beta chain is a glutamate, on the outer surface. In sickle-cell disease a single DNA letter change replaces it with valine. That small greasy patch lets oxygen-free haemoglobin molecules stick to one another and stack into stiff fibres, which bend the red cell into a sickle.',
                style: 'surface', scheme: 'chain',
                detail: { chain: ['B', 'D'], residues: [6] }, emphasis: { chain: ['B', 'D'], residues: [6] },
                look: { chain: 'B', residues: [6] }, room: 3.2,
            },
            {
                title: 'Every atom',
                text: 'The same molecule as about 4,500 atoms (hydrogens are not shown). When one haem takes up oxygen, the chains shift against each other and the other three bind more easily. That teamwork lets haemoglobin fill up in the lungs and empty in the tissues.',
                style: 'spacefill', scheme: 'chain', spin: true,
            },
        ],
        sources: [
            { label: 'Structure: PDB 4HHB. Fermi, Perutz, Shaanan and Fourme, J. Mol. Biol. 175, 159 (1984)', url: doi('10.1016/0022-2836(84)90472-8') },
            { label: 'Further reading: Molecule of the Month: Hemoglobin. S. Dutta and D. Goodsell, RCSB PDB-101 (2003)', url: motmUrl('2003_5') },
            { label: 'Function and disease notes: UniProt P69905 and P68871', url: 'https://www.uniprot.org/uniprotkb/P68871/entry' },
        ],
    },
    {
        id: 'imatinib',
        title: 'A drug that fits one shape',
        lead: 'Imatinib in the pocket of ABL kinase, and why one mutation defeats it.',
        target: { kind: 'pdb', id: '2HYY' },
        assembly: '1',
        minutes: 4,
        steps: [
            {
                title: 'A growth switch stuck on',
                text: 'ABL is a kinase: an enzyme that passes on "grow and divide" signals by attaching phosphate groups to other proteins. Cells normally keep it under tight control. In chronic myeloid leukaemia two chromosomes swap pieces and produce BCR-ABL, a version that never switches off.',
                style: 'cartoon', scheme: 'structure', spin: true,
            },
            {
                title: 'The drug in its pocket',
                text: 'Imatinib (sold as Glivec or Gleevec) lies in the cleft between the two lobes of the kinase, where the fuel molecule ATP would normally bind. With the cleft occupied the enzyme cannot work.',
                style: 'cartoon', scheme: 'structure', emphasis: { names: ['STI'] },
                look: { within: 7, of: { names: ['STI'] } }, room: 1.5,
            },
            {
                title: 'What holds it there',
                text: 'Dashed lines mark nitrogen and oxygen atoms of drug and protein that sit within 3.5 Å of each other: close enough for hydrogen bonds. They reach Met 318 in the hinge between the lobes, Thr 315, Glu 286 and Asp 381. The rest of the fit is shape: greasy rings packed against greasy side chains.',
                style: 'cartoon', scheme: 'element', ligand: 'STI',
                focus: { any: [{ names: ['STI'] }, { within: 4, of: { names: ['STI'] } }] },
                detail: { within: 4, of: { names: ['STI'] } },
                look: { names: ['STI'] }, room: 1.5,
            },
            {
                title: 'It only fits the "off" shape',
                text: 'Three residues, Asp 381, Phe 382 and Gly 383, act as a hinge at the mouth of the pocket. Imatinib binds only when they are flipped outward, the shape of the resting enzyme. Few other kinases rest in quite this shape, which is much of why the drug is selective.',
                style: 'cartoon', scheme: 'structure',
                focus: { any: [{ names: ['STI'] }, { chain: 'A', residues: [381, 382, 383] }] },
                detail: { chain: 'A', residues: [381, 382, 383] }, emphasis: { chain: 'A', residues: [381, 382, 383] },
                look: { any: [{ names: ['STI'] }, { chain: 'A', residues: [381, 382, 383] }] }, room: 1.4,
            },
            {
                title: 'Resistance in one residue',
                text: 'Thr 315 sits at the back of the pocket and gives the drug one of its hydrogen bonds. Some patients relapse when this threonine mutates to the bulkier isoleucine: the bond is lost and the new side chain blocks the way in. Later drugs were designed to work round it.',
                style: 'cartoon', scheme: 'element',
                focus: { any: [{ names: ['STI'] }, { chain: 'A', residues: [315] }] },
                detail: { chain: 'A', residues: [315] }, emphasis: { chain: 'A', residues: [315] },
                look: { any: [{ names: ['STI'] }, { chain: 'A', residues: [315] }] }, room: 1.3,
            },
            {
                title: 'Buried in the surface',
                text: 'On the molecular surface the drug almost disappears into the protein. The card below shows the molecule as a chemist draws it, with properties computed in your browser by RDKit. Slide it out of the pocket to see the hole it leaves.',
                style: 'surface', scheme: 'chain', ligand: 'STI', emphasis: { names: ['STI'] },
                look: { within: 9, of: { names: ['STI'] } }, room: 1.7,
            },
        ],
        sources: [
            { label: 'Structure: PDB 2HYY. Cowan-Jacob and others, Acta Cryst. D63, 80 (2007)', url: doi('10.1107/S0907444906047287') },
            { label: 'Further reading: Molecule of the Month: c-Abl Protein Kinase and Imatinib. A. Abel and others, RCSB PDB-101 (2023)', url: motmUrl('2023_7') },
            { label: 'Function and disease notes: UniProt P00519', url: 'https://www.uniprot.org/uniprotkb/P00519/entry' },
        ],
    },
    {
        id: 'spike',
        title: 'The spike that opens the door',
        lead: 'The coronavirus spike protein before it meets a cell: 23,000 atoms.',
        target: { kind: 'pdb', id: '6VXX' },
        minutes: 3,
        steps: [
            {
                title: 'Three chains wound together',
                text: 'The spike studs the surface of SARS-CoV-2. It is a trimer: three identical chains, each more than 1,200 amino acids long, twisted round a common axis. This cryo-electron microscopy structure shows it "closed", before it has met a cell.',
                style: 'cartoon', scheme: 'chain', spin: true,
            },
            {
                title: 'The part that finds the cell',
                text: 'Near the top of each chain is the receptor-binding domain. It recognises ACE2, a protein on the surface of human cells. Here all three domains are folded down, hiding the patch that touches ACE2. To bind, one of them has to swing up.',
                style: 'cartoon', scheme: 'chain', focus: { residues: { from: 319, to: 541 } },
                look: { residues: { from: 319, to: 541 } }, room: 1.25,
            },
            {
                title: 'The contact patch',
                text: 'Outlined: the residues that touch ACE2 (438 to 506). Several stretches are missing because they were too mobile to be seen in this experiment. Mutations in later variants, such as the one at position 501, fall here, changing how tightly the spike grips and how well antibodies recognise it.',
                style: 'cartoon', scheme: 'chain', focus: { residues: { from: 319, to: 541 } },
                emphasis: { chain: 'A', residues: { from: 438, to: 506 } }, detail: { chain: 'A', residues: [501] },
                look: { chain: 'A', residues: { from: 438, to: 506 } }, room: 1.8,
            },
            {
                title: 'A coat of sugars',
                text: 'The small ball-and-stick groups are sugars that the infected cell attaches to the spike. Only the first one or two of each chain are ordered enough to see; on the real virus they branch into a bushy coat that hides much of the surface from the immune system.',
                style: 'surface', scheme: 'chain', emphasis: { names: ['NAG'] },
            },
            {
                title: 'A loaded spring',
                text: 'Lower down are the long helices that drive fusion. Once the spike has bound and been cut by enzymes of the host cell, they snap outward, harpoon the cell membrane and pull virus and cell together. The protein in this structure carries two engineered prolines (986 and 987) that lock it in the shape you see, the same trick used in the spike made by mRNA vaccines.',
                style: 'cartoon', scheme: 'chain', focus: { residues: { from: 912, to: 1035 } },
                detail: { residues: [986, 987] }, emphasis: { residues: [986, 987] },
                look: { residues: { from: 912, to: 1035 } }, room: 1.15,
            },
            {
                title: 'All 23,000 atoms',
                text: 'Every atom of the model at once, drawn at full frame rate. Drag to turn it, scroll to zoom.',
                style: 'spacefill', scheme: 'chain', spin: true,
            },
        ],
        sources: [
            { label: 'Structure: PDB 6VXX. Walls and others, Cell 181, 281 (2020)', url: doi('10.1016/j.cell.2020.02.058') },
            { label: 'Further reading: Molecule of the Month: SARS-CoV-2 Spike. D. Goodsell, RCSB PDB-101 (2020)', url: motmUrl('2020_6') },
            { label: 'Function notes: UniProt P0DTC2', url: 'https://www.uniprot.org/uniprotkb/P0DTC2/entry' },
        ],
    },
    {
        id: 'unfolding',
        title: 'Heat a protein and watch it let go',
        lead: 'A research simulation of a small protein, first warm, then far too hot.',
        target: { kind: 'replay', id: 'mdcath-2croA00-320' },
        minutes: 3,
        steps: [
            {
                title: 'A protein that is never still',
                text: 'This is Cro, a small DNA-binding protein from a virus that infects bacteria: five short helices. You are not looking at a still picture. It is a replay of a simulation run on a research computing cluster for the mdCATH dataset, at 320 K (47 °C). Each second of playback covers many nanoseconds.',
                style: 'cartoon', scheme: 'structure', replay: { from: 0, rate: 30, play: true },
            },
            {
                title: 'Where it moves most',
                text: 'Colour now shows how far each residue strayed from its average position over the whole run: blue held steady, red was restless. The ends of the chain flail while the helices in the middle keep their shape. Folded does not mean rigid.',
                style: 'cartoon', scheme: 'flexibility', replay: { rate: 30, play: true },
            },
            {
                title: 'Now turn up the heat',
                text: 'The same protein simulated at 450 K (177 °C), far hotter than anything it meets in nature. Simulators use extreme heat on purpose: it makes unfolding happen within nanoseconds, a span a computer can cover.',
                target: { kind: 'replay', id: 'mdcath-2croA00-450' },
                style: 'cartoon', scheme: 'structure', replay: { from: 0, rate: 30, refold: true, play: true },
            },
            {
                title: 'Losing the fold',
                text: 'Helices are worked out afresh for every frame, so you can watch them fray, break and vanish as the chain loses its shape. The trace in the bar below shows how far the structure has drifted from where it began.',
                target: { kind: 'replay', id: 'mdcath-2croA00-450' },
                style: 'cartoon', scheme: 'structure', replay: { from: 120, rate: 30, refold: true, play: true },
            },
            {
                title: 'What cannot be computed while you watch',
                text: 'This run covers about 500 nanoseconds and needed a GPU cluster. Real folding, from loose chain to working protein, takes microseconds to seconds: thousands to billions of times longer. No browser can compute that live. So long movements here are replays of research simulations, and the physics that runs live in your browser is kept for small proteins and short moments.',
                target: { kind: 'replay', id: 'mdcath-2croA00-450' },
                style: 'ballAndStick', scheme: 'chain', replay: { rate: 30, refold: true, play: true },
            },
        ],
        sources: [
            { label: 'Simulation: mdCATH, domain 2croA00. Mirarchi, Giorgino and De Fabritiis, Sci. Data 11, 1299 (2024). CC BY 4.0', url: doi('10.1038/s41597-024-04140-z') },
            { label: 'Starting structure: PDB 2CRO. Mondragón, Wolberger and Harrison, J. Mol. Biol. 205, 179 (1989)', url: doi('10.1016/0022-2836(89)90374-4') },
        ],
    },
];

export const tourById = (id: string): Tour | undefined => TOURS.find(t => t.id === id);
