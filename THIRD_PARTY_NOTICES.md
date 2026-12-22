# Third-party notices

The code written for Proteins in motion is under the MIT licence (see `LICENSE`).
It is built on the data and software listed here. Each licence was read at its source in December 2026.

Nothing listed here forces a different licence on this project's own code, and nothing here forbids
publishing the built site, commercially or otherwise, as long as the credits below stay with it.
The built site carries this file, followed by the full licence texts, as `THIRD_PARTY_LICENSES.txt`.

## Data

### What the published site contains

The data build (`npm run data`) writes these files to `public/data/`, and the build copies them into the site.
None of them are committed to this repository.

| Source | What is taken | Licence | Credit |
|---|---|---|---|
| [mdCATH](https://huggingface.co/datasets/compsciencelab/mdCATH) | Six molecular-dynamics runs, replica 0 of each: domains `2croA00` (320 K and 450 K), `1u71A00`, `1ak2A00`, `2ruhA00` and `1e1gA00` (320 K). Stored under `data/traj/`. | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Mirarchi A, Giorgino T, De Fabritiis G. mdCATH: A Large-Scale MD Dataset for Data-Driven Computational Biophysics. *Sci Data* 11, 1299 (2024). doi:10.1038/s41597-024-04140-z |
| [RCSB Protein Data Bank](https://www.rcsb.org) | The structure and entry description of 19 featured entries (`data/featured/*.bcif`, `*.entry.json`), and the starting structures of the six live-simulation systems (`data/md/`: 1L2Y, 1YRF, 5AWL, 1CRN, 1UBQ, 3I40). | [CC0 1.0](https://www.rcsb.org/pages/usage-policy) | No credit is required. The app names the PDB ID and the primary citation of every entry it shows, as RCSB asks. |
| [AlphaFold Protein Structure Database](https://alphafold.ebi.ac.uk) | One predicted structure and its metadata, for human p53 (`data/featured/AF-P04637.*`). | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Jumper J et al. Highly accurate protein structure prediction with AlphaFold. *Nature* 596, 583 (2021). Varadi M et al. AlphaFold Protein Structure Database in 2024. *Nucleic Acids Res.* 52, D368 (2024). Google DeepMind and EMBL-EBI. |
| [UniProt](https://www.uniprot.org) | Function, location and disease notes of 18 featured proteins (`data/featured/*.uniprot.json`). | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | The UniProt Consortium. UniProt: the Universal Protein Knowledgebase in 2025. *Nucleic Acids Res.* 53, D609 (2025). |

Changes made to this data, as CC BY 4.0 asks to be stated:

- **mdCATH.** One run per replay is kept. Hydrogen atoms are dropped; water and ions were not in the dataset's coordinates.
  Every frame is fitted onto the first by its alpha carbons and centred. Coordinates are rounded to 0.01 Å and repacked
  (`pipeline/trajformat.py`). Histidine is renamed from its CHARMM names (HSD, HSE, HSP) to HIS. The drift, radius of gyration and
  flexibility shown in the app are computed by this project from those frames.
- **AlphaFold DB.** The file is stored unchanged.
- **UniProt.** Records are stored as returned for a fixed list of fields. The app shows the notes with evidence tags removed,
  beside a link to the full entry.
- **RCSB PDB.** Featured files are stored unchanged. For live simulation, hydrogens are added, the structure is relaxed, and
  force-field parameters are assigned with OpenMM (`pipeline/prep_md_system.py`).

### What the app fetches while you use it

Searches, and every protein outside the featured list, go straight from the visitor's browser to RCSB PDB (CC0 1.0),
the AlphaFold Protein Structure Database (CC BY 4.0) and UniProt (CC BY 4.0). The app shows the source and its licence beside
each result. [PDB-101 Molecule of the Month](https://pdb101.rcsb.org/motm) (CC BY 4.0, RCSB PDB) is linked as further reading;
no text or pictures are copied from it.

The published site also loads a visit counter, [Umami](https://umami.is) (MIT), from the author's own server. It is not in this
repository and not in the built files: the built page only refers to it. It sets no cookies. See "Visit counting" in the README.

### What this repository contains

- `tests/fixtures/1l2y-model1.pdb`: the first model of PDB entry 1L2Y (CC0 1.0).
- `docs/*.jpg`: screenshots of the app, showing data from the sources credited above.

## Software that ships with the site

| Component | Licence | Notes |
|---|---|---|
| [OpenMM](https://openmm.org) 8.6.1, compiled to WebAssembly (`public/engine/openmm.wasm`) | MIT. Portions copyright © 2008-2025 Stanford University and the Authors. | Only the API, the Reference platform and the CPU platform are compiled, and OpenMM licenses those three under MIT. Its LGPL parts (the CUDA and OpenCL platforms) are not compiled or shipped. The libraries OpenMM bundles in the compiled directories are permissive: SFMT (BSD 3-Clause), Hilbert curve code (Rice University notice), irrXML (zlib), L-BFGS and VkFFT (MIT), pocketfft (BSD 3-Clause), David Gay's `dtoa` (permissive notice), and quern, csha1 and JAMA/TNT (public domain). OpenMM's full licence file ships beside the binary as `engine/OPENMM-LICENSES.txt`; the two notices it does not carry are `licenses/pocketfft.txt` and `licenses/dtoa.txt`. |
| AMBER ff99SB-ILDN and OBC parameters, from the force-field files distributed with OpenMM | MIT, as part of OpenMM | Lindorff-Larsen K et al. *Proteins* 78, 1950 (2010). Onufriev A, Bashford D, Case DA. *Proteins* 55, 383 (2004). |
| [Emscripten](https://emscripten.org) 7.0.5 runtime and system libraries, linked into the engine | Emscripten: MIT or University of Illinois/NCSA. musl libc: MIT. LLVM libc++, libc++abi and compiler-rt: Apache 2.0 with LLVM exceptions (which waive the notice requirement for compiled output). | Texts: `licenses/Emscripten.txt`, `licenses/musl.txt`. |
| [Mol\*](https://molstar.org) 5.14 | MIT. Copyright (c) 2017 - now, Mol\* contributors. | Sehnal D et al. *Nucleic Acids Res.* 49, W431 (2021). |
| [RDKit](https://www.rdkit.org) 2026.09, the official `@rdkit/rdkit` WebAssembly build | BSD 3-Clause. Copyright (c) 2006-2015, Rational Discovery LLC, Greg Landrum, and Julie Penzotti and others. | Text: `licenses/RDKit.txt` (the npm package does not include it). |
| Libraries inside the RDKit binary, found by inspecting it | InChI 1.07.3: MIT. Schrödinger CoordGen: BSD 3-Clause. RingDecomposerLib: BSD 3-Clause. FreeType: FreeType Project License. zlib: zlib licence. Boost: Boost Software License 1.0. RapidJSON: MIT. Telex typeface: SIL Open Font License 1.1, Copyright 2011 The Telex Project Authors. | Texts in `licenses/`. Portions of this software are copyright © The FreeType Project (www.freetype.org). All rights reserved. RDKit's own repository is the authority on what its build includes. |
| React, React DOM, scheduler | MIT. Copyright (c) Meta Platforms, Inc. and affiliates. | |
| RxJS | Apache 2.0 | Used by Mol\*. |
| immutable, mutative, tslib | MIT, MIT, 0BSD | Used by Mol\*. |
| [STIX Two Text](https://github.com/stipub/stixfonts) | SIL Open Font License 1.1. Copyright 2001-2021 The STIX Fonts Project Authors. | Packaged by Fontsource. |
| [Instrument Sans](https://github.com/Instrument/instrument-sans) | SIL Open Font License 1.1. Copyright 2022 The Instrument Sans Project Authors. | Packaged by Fontsource. |

The list of npm packages is checked by the build: `THIRD_PARTY_LICENSES.txt` is assembled from the packages that were
actually bundled, with each one's own licence file.

## Software used to build, not shipped

None of this code is part of the site or of this repository.

| Component | Licence | Used for |
|---|---|---|
| Vite, Vitest, TypeScript, `@vitejs/plugin-react` | MIT, MIT, Apache 2.0, MIT | Building and checking the app |
| Emscripten SDK | MIT or NCSA | Compiling the engine |
| OpenMM (Python package) | MIT, with LGPL parts for GPU platforms | Preparing the live-simulation systems |
| NumPy, h5py, fsspec | BSD 3-Clause | Reading and converting trajectories |
| gemmi | MPL 2.0 | Cleaning structure files |
| aiohttp, requests | Apache 2.0 | Downloads |
