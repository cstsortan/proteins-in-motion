import { useEffect, useRef } from 'react';
import { app } from '../app/controller';
import { useStore } from './store';

/** Where everything comes from, on what terms, and what this page can and cannot compute. */
export function About() {
    const open = useStore(app.store, s => s.about);
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const d = dialog.current!;
        if (open && !d.open) d.showModal();
        if (!open && d.open) d.close();
    }, [open]);

    return (
        <dialog ref={dialog} className="about" onClose={() => app.store.set({ about: false })} onClick={event => { if (event.target === dialog.current) app.store.set({ about: false }); }}>
            <header className="about-head">
                <h2>What is real here, and what is not</h2>
                <button className="button quiet" onClick={() => app.store.set({ about: false })}>Close</button>
            </header>
            <div className="about-body">

                <h3>Four kinds of picture</h3>
                <p><span className="mark mark-still">Still</span> An experimental structure from the Protein Data Bank. It is a measurement, averaged over billions of molecules, frozen at one moment. Nothing moves.</p>
                <p><span className="mark mark-predicted">Predicted</span> A structure computed by AlphaFold from the amino-acid sequence. Nobody measured it. The confidence colours say where to believe it.</p>
                <p><span className="mark mark-replay">Replay</span> Motion recorded from a molecular-dynamics simulation that researchers ran on a computing cluster and published. You watch a recording; your computer only draws it.</p>
                <p><span className="mark mark-live">Live</span> Physics computed now, in this browser tab, by OpenMM compiled to WebAssembly. You can grab atoms and the molecule answers.</p>

                <h3>Why folding is replayed, not computed live</h3>
                <p>
                    Atoms jiggle every few femtoseconds, so a simulation has to advance in steps of about four femtoseconds. The fastest small proteins fold in about a microsecond: 250 million steps.
                    Most proteins need milliseconds to seconds. A browser manages a few hundred to a few thousand steps per second on a small protein, so live folding would take days to centuries.
                </p>
                <p>
                    So this page is honest about the split. Long movements, such as a protein breathing for hundreds of nanoseconds or coming apart when heated, are replays of research simulations.
                    Live simulation is limited to six small proteins (up to about 1,200 atoms), a simplified treatment of water, and the picoseconds you are willing to wait for: enough to see thermal motion, pull a side chain, or strain a helix, not to watch anything fold.
                </p>

                <h3>Data sources and licences</h3>
                <table>
                    <thead><tr><th>Source</th><th>Used for</th><th>Licence and credit</th></tr></thead>
                    <tbody>
                        <tr><td><a href="https://www.rcsb.org" target="_blank" rel="noreferrer">RCSB Protein Data Bank</a></td><td>Experimental structures, entry details, ligand chemistry, search</td><td>CC0 1.0. Fetched from RCSB when you open an entry.</td></tr>
                        <tr><td><a href="https://alphafold.ebi.ac.uk" target="_blank" rel="noreferrer">AlphaFold Protein Structure Database</a></td><td>Predicted structures and confidence</td><td>CC BY 4.0. Jumper et al., Nature 2021; Varadi et al., Nucleic Acids Res. 2024. Google DeepMind and EMBL-EBI.</td></tr>
                        <tr><td><a href="https://www.uniprot.org" target="_blank" rel="noreferrer">UniProt</a></td><td>Function, location and disease notes; search by name, gene and disease</td><td>CC BY 4.0. The UniProt Consortium, Nucleic Acids Res. 2025.</td></tr>
                        <tr><td><a href="https://huggingface.co/datasets/compsciencelab/mdCATH" target="_blank" rel="noreferrer">mdCATH</a></td><td>Every replay: dihydrofolate reductase, adenylate kinase, MDM2 and the prion protein at 320 K, and 434 Cro at 320 K and 450 K</td><td>CC BY 4.0. Mirarchi, Giorgino and De Fabritiis, Sci. Data 11, 1299 (2024). Changed for this site: one run per replay, protein atoms only, hydrogens dropped, every frame fitted onto the first, repacked.</td></tr>
                        <tr><td><a href="https://pdb101.rcsb.org/motm" target="_blank" rel="noreferrer">PDB-101 Molecule of the Month</a></td><td>Linked as further reading. No text or illustrations are copied.</td><td>CC BY 4.0. RCSB PDB.</td></tr>
                    </tbody>
                </table>

                <h3>Software</h3>
                <table>
                    <tbody>
                        <tr><td><a href="https://openmm.org" target="_blank" rel="noreferrer">OpenMM 8.6.1</a></td><td>The molecular-dynamics engine, compiled from the official source to WebAssembly for this project (CPU and Reference platforms). MIT licence. Eastman et al., J. Phys. Chem. B 2024.</td></tr>
                        <tr><td><a href="https://molstar.org" target="_blank" rel="noreferrer">Mol*</a></td><td>Reading structure files; ribbon and molecular-surface geometry. MIT licence. Sehnal et al., Nucleic Acids Res. 2021.</td></tr>
                        <tr><td><a href="https://www.rdkit.org" target="_blank" rel="noreferrer">RDKit</a></td><td>Drawing ligands and computing their properties, using the official WebAssembly build. BSD 3-Clause.</td></tr>
                        <tr><td><a href="https://gemmi.readthedocs.io" target="_blank" rel="noreferrer">gemmi</a>, <a href="https://www.h5py.org" target="_blank" rel="noreferrer">h5py</a></td><td>Preparing structures and trajectories in the data pipeline, which runs before the site is built and is not part of it. MPL 2.0 and BSD 3-Clause.</td></tr>
                        <tr><td>Rendering</td><td>Written for this project on WebGPU, with a WebGL 2 fallback: sphere impostors, ambient occlusion, outlines and depth fog.</td></tr>
                        <tr><td>Force field</td><td>AMBER ff99SB-ILDN with OBC implicit solvent, hydrogen-mass repartitioning, 4 fs steps, Langevin thermostat.</td></tr>
                    </tbody>
                </table>

                <p>
                    The code written for this site is under the MIT licence.
                    {import.meta.env.PROD && <> The notices and licence texts of everything it builds on are in <a href="THIRD_PARTY_LICENSES.txt" target="_blank" rel="noreferrer">one file</a>.</>}
                </p>
                {import.meta.env.PROD && <p>
                    This site counts visits, and four actions: opening a protein, playing a replay, pulling on a live simulation and starting a tour.
                    It uses no cookies. For a protein outside the featured list it records only that one was opened, not which, and it never records what you search for.
                    The counter is <a href="https://umami.is" target="_blank" rel="noreferrer">Umami</a>, running on the author's own server.
                </p>}

                <h3>Other limits worth knowing</h3>
                <ul>
                    <li>Dashed "polar contacts" are drawn from distances alone (nitrogen and oxygen atoms within 3.5 Å). They are candidates for hydrogen bonds, not proof of them.</li>
                    <li>Sliding a ligand out of its pocket is an illustration along a straight line, not a simulated binding path.</li>
                    <li>Replays show protein atoms only. The water and ions that were part of the original simulations are left out, and hydrogens are dropped to keep downloads small.</li>
                    <li>Tour narration was written for this project. It is a simplification, and the linked sources are the authority.</li>
                </ul>
            </div>
        </dialog>
    );
}
