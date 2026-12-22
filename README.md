# Proteins in motion

Look up any protein, see its shape the way biochemists draw it, replay research simulations of it
moving, and pull on a small one while a molecular-dynamics engine computes the physics in your browser.

![The home page: a replay of adenylate kinase behind the list of tours and featured proteins](docs/home.jpg)

| | |
|---|---|
| ![Heating a protein until its helices come apart, replayed from mdCATH](docs/replay.jpg) | ![Pulling on trp-cage while OpenMM computes the response live](docs/live.jpg) |
| ![Imatinib in the pocket of ABL kinase, with RDKit-derived chemistry](docs/drug.jpg) | ![The SARS-CoV-2 spike, 23,694 atoms](docs/spike.jpg) |

## Run it

```sh
./start.sh
```

That one command installs the JavaScript dependencies, creates a Python environment, downloads and
prepares the data, builds the app and serves it at <http://localhost:5173> (or the next free port; the address is printed).
`npm start` does the same.
Use `./start.sh --dev` for a development server with hot reload.

You need:

- **Node.js 20 or newer** (built with 23.9).
- **Python 3.10 to 3.13**, used only to prepare data. Set `PYTHON=/path/to/python3.12` if `python3` is another version.
- **A browser with WebGPU** for the intended look: Chrome or Edge 113+, Safari 26+. Any browser with WebGL 2 gets the fallback renderer.
- **A network connection.** The first run downloads the packages and roughly 150 MB of data (each simulation is read out of a much larger
  file by range requests) and takes about five minutes. Later runs skip everything already prepared and start in under a minute. Search, and any
  protein that is not one of the featured twenty, are fetched from the public databases while you browse.

The prepared data (`public/data/`, 30 MB) is never committed. To keep the downloads somewhere you choose, and reuse them between
checkouts, set `PM_CACHE=/some/dir` before running.

If a simulation file cannot be reached, the app still starts; that replay shows a message saying how to retry.

## What is in it

- **Search** across the Protein Data Bank, the AlphaFold Database and UniProt by protein name, gene, disease, PDB ID or UniProt accession.
  Curated UniProt entries rank first, then human and model-organism proteins, then entries with experimental structures.
- **Twenty featured proteins** that open without a network round trip, grouped by what you can do with them.
- **Four ways to draw a structure**: ribbon, molecular surface, ball and stick, spacefill. Colour by chain, fold, sequence position, element,
  B-factor, simulated flexibility, or AlphaFold confidence.
- **Replays** of six research simulations (430 to 500 ns each) with a timeline, five speeds and a trace of how far the structure has drifted.
  Helices and strands can be recomputed for every frame, so you can watch them fray.
- **Live simulation** of six small proteins. Drag any atom to pull it with a spring; set the thermostat anywhere from 250 to 500 K.
- **A story for every protein**: function, location in the cell and disease notes from UniProt, with links to the entry and the paper.
- **Four guided tours** with camera moves and narration: how haemoglobin holds oxygen, how the coronavirus spike finds a cell,
  how imatinib fits one shape of a kinase, and what heat does to a fold.
- **Drug binding**: any ligand in any PDB entry gets a card with its structure drawn by RDKit, its drug-likeness properties, the residues it
  touches, and its polar contacts drawn in the 3D view.

Every view carries a line saying which of four things you are looking at: **Still** (measured), **Predicted** (AlphaFold),
**Replay** (a recording of someone else's simulation) or **Live** (computed now, on your machine).

## What is real here, and what is not

Real protein folding is far too slow to simulate live in a browser, and the app says so wherever it matters.

- A simulation advances in steps of about four femtoseconds. The fastest small proteins fold in about a microsecond, which is 250 million
  steps; most proteins take a thousand to a million times longer.
- On the machine this was built on (Apple M1 Pro, Chrome, 4 threads) the live engine advances trp-cage (304 atoms) by about 3.6 ps per second
  and ubiquitin (1,231 atoms) by about 0.4 ps per second. One microsecond of trp-cage would take about three days. The live view shows this
  number, computed from the speed it is actually achieving.
- So **motion over long timescales is replayed** from simulations that research groups ran on clusters and published, and **live interaction
  covers small, short movements**: thermal jitter, pulling a side chain, straining a helix. Nothing in the live view folds or unfolds.
- Live simulation treats water as a continuum (implicit solvent) rather than as molecules. That is a real approximation, chosen because it
  is what makes interactive speeds possible.
- Replays show protein heavy atoms only, one frame per nanosecond, blended between frames. The water, ions and hydrogens of the original
  simulations are left out. They were run at 320 K (47 °C) or hotter, which is how the dataset was made, and each view says so.
- Sliding a drug out of its pocket is an animation along a straight line, labelled as such. It is not docking and not a simulated binding path.
  "Polar contacts" are nitrogen and oxygen atoms within 3.5 Å: candidates for hydrogen bonds, not proof.
- AlphaFold models are predictions. They open coloured by confidence, with a note on how to read the low-confidence parts.
- Tour narration was written for this project and checked against the structures (residue numbers, ligands, chains) and the cited sources.
  It simplifies; the linked papers are the authority.

## Data sources and licences

Each source was checked against its own documentation and terms in December 2026. Attribution is shown in the app under
"Data, licences and limits", in the credits beside each protein, and in each tour's source list.

| Source | Used for | Licence | How it reaches the app |
|---|---|---|---|
| [RCSB Protein Data Bank](https://www.rcsb.org) | Experimental structures (BinaryCIF from `models.rcsb.org`), entry details and ligand chemistry (GraphQL at `data.rcsb.org`), full-text search (`search.rcsb.org`) | [CC0 1.0](https://www.rcsb.org/pages/usage-policy) | Fetched at runtime. The featured twenty are downloaded by the data build. |
| [AlphaFold Protein Structure Database](https://alphafold.ebi.ac.uk) | Predicted structures and per-residue confidence (`/api/prediction/{accession}`) | CC BY 4.0. Cite Jumper et al., *Nature* 596, 583 (2021) and Varadi et al., *Nucleic Acids Res.* 52, D368 (2024). | Fetched at runtime; one featured prediction downloaded by the data build. |
| [UniProt](https://www.uniprot.org) | Function, subcellular location and disease notes; search by name, gene and disease (REST at `rest.uniprot.org`) | CC BY 4.0. Cite The UniProt Consortium, *Nucleic Acids Res.* | Fetched at runtime; featured records downloaded by the data build. Notes are shown lightly trimmed (evidence tags removed), with a link to the entry. |
| [mdCATH](https://huggingface.co/datasets/compsciencelab/mdCATH) | Every replay: dihydrofolate reductase, adenylate kinase, MDM2 and the prion protein at 320 K, and the 434 Cro domain at 320 K and 450 K | CC BY 4.0. Mirarchi, Giorgino and De Fabritiis, *Sci. Data* 11, 1299 (2024), doi:10.1038/s41597-024-04140-z | Read by the data build with HTTP range requests and converted on your machine: one run each, hydrogens dropped, frames fitted onto the first, repacked. |
| [PDB-101 Molecule of the Month](https://pdb101.rcsb.org/motm) | Linked as further reading, by DOI | CC BY 4.0, RCSB PDB | Links only. No text or illustrations are copied. |

**Nothing from these sources is committed to this repository**, apart from one 25 KB test fixture taken from PDB entry 1L2Y (CC0).

Everything the built site contains is free to republish, commercially or not, with the credits above: CC0 and CC BY 4.0 data, and
permissively licensed software. Replays come only from mdCATH for that reason. An earlier version used a dataset licensed for
non-commercial use; the data build now deletes any such leftovers from `public/data/`, and the deploy check refuses a build that has one.

## Software

| Component | Role | Licence |
|---|---|---|
| [OpenMM](https://openmm.org) 8.6.1 | The molecular-dynamics engine. There is no official WebAssembly build, so the official source is compiled here with Emscripten (see below). The data build also uses the official Python package. | MIT for everything compiled here (the API, Reference and CPU platforms); OpenMM's bundled libraries carry their own permissive licences. Its full licence text ships beside the binary as `public/engine/OPENMM-LICENSES.txt`. |
| [Mol\*](https://molstar.org) 5.14 | Reading mmCIF, BinaryCIF and PDB files; assemblies; ribbon and molecular-surface geometry; DSSP. Official npm package. | MIT |
| [RDKit](https://www.rdkit.org) 2026.09 | Ligand drawings, substructure matching and descriptors. Official `@rdkit/rdkit` WebAssembly build. | BSD 3-Clause |
| [gemmi](https://gemmi.readthedocs.io), h5py, NumPy | Data build only: cleaning structures, reading trajectories. Not part of the site. | MPL 2.0, BSD |
| React, Vite, TypeScript, Vitest | App and tooling. | MIT, Apache 2.0 |
| STIX Two Text, Instrument Sans | Typefaces, bundled through Fontsource. | SIL Open Font License 1.1 |

## Licence

The code in this repository is under the [MIT licence](LICENSE). [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists every piece
of software and data it builds on, with its licence and the credit it asks for; the licence texts that have to travel with the
compiled engine and the RDKit binary are in `licenses/`. The build writes all of it into the site as `THIRD_PARTY_LICENSES.txt`,
together with the licence file of each npm package that was actually bundled.

## Publish it

```sh
npm run dist
```

prepares the data if needed, builds the app into `dist/` (41 MiB, 133 files) and checks that the result is complete and fits
[Cloudflare Pages](https://developers.cloudflare.com/pages/platform/limits/): every file under 25 MiB (the largest is 7 MiB), fewer
than 20,000 files, every featured replay and live system present, every replay under CC BY 4.0, licence notices included. Then:

```sh
npx wrangler pages deploy dist
```

`dist/` is a plain static site, so any host works if it sends two headers on every response:
`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Without them the browser withholds
`SharedArrayBuffer`, and live simulation says it is unavailable; the rest of the app still works. `public/_headers` sets both for
Cloudflare Pages (and Netlify, which reads the same file). The prepared data is served from the site itself. The calls the browser makes
to RCSB, the AlphaFold Database and UniProt are ordinary cross-origin requests that those services allow, so they keep working on an isolated page.
No path or address is tied to a domain. Checked with `npx wrangler pages dev dist`: isolation on, live simulation running, searches and
remote structures loading.

### Visit counting

The built page (not the development server) loads [Umami](https://umami.is) from the author's own server to count visits. It sets no
cookies. Besides visits it counts four actions by name: a protein opened, a replay played, a live simulation pulled, a tour started.
A featured protein is reported by its name in the featured list; any other protein only as "other", and search text is never sent.
The page address is reported without its `#/...` part for the same reason. If the script is blocked, nothing else changes.

The tag is added by `visitCounter` in `vite.config.ts` and reports only from `proteins.tsortanidis.app`, so a copy served from
anywhere else stays silent. **If you publish your own copy, remove that plugin or point it at your own counter.** One thing to keep
if you do: the page is cross-origin isolated, so a script from another origin needs `crossorigin="anonymous"` and a server that
answers with `Access-Control-Allow-Origin`. `npm run dist` fails if the attribute is missing.

## How it works

```
engine/     C wrapper around OpenMM and the script that compiles both to WebAssembly
public/engine/openmm.{js,wasm}   the compiled engine (2 MB, committed)
pipeline/   Python: prepares simulation systems, converts trajectories, fetches featured data
src/mol/    structure file -> atom table -> sphere, stick and mesh buffers
src/render/ WebGPU renderer and WebGL 2 fallback
src/motion/ trajectory streaming and playback
src/md/     the engine in a Web Worker, and its client
src/chem/   ligand detection, pocket contacts, RDKit
src/data/   database clients, search ranking, featured proteins, tours
src/app/    one controller that owns the viewer and the state
src/ui/     React components and the stylesheet
tests/      checks (see below)
```

**Engine.** `engine/build.sh` compiles OpenMM's Reference and CPU platforms with threads, SIMD and WebAssembly exceptions, plus a small C API
(`engine/src/pm_openmm.cpp`): create a system from OpenMM's own XML, step, read positions and energies, and tether an atom to a point with a
spring. The app runs it in a Web Worker on up to four threads. Threads need `SharedArrayBuffer`, which browsers allow only on cross-origin
isolated pages, so the dev and preview servers send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`,
and `public/_headers` tells a static host to do the same (see "Publish it").

Systems are parameterised by the data build with real OpenMM: AMBER ff99SB-ILDN, OBC implicit solvent, hydrogen-mass repartitioning, 4 fs
steps, a Langevin thermostat. Each is minimised and relaxed natively, and its energy is recorded so the browser can check its own answer
against it. The live view prints that comparison.

The compiled engine is committed, so you do not need Emscripten. To rebuild it: `npm run engine` (fetches Emscripten 7.0.5 and the OpenMM
source, about 1.8 GB, into `PM_CACHE`; a few minutes).

**Trajectories.** `pipeline/prep_trajectory.py` superposes every frame on the first, drops hydrogens, and writes PMT1 chunks of 100 frames:
coordinates quantised to 0.01 Å, stored as differences between frames, byte-shuffled and gzipped (`pipeline/trajformat.py`,
`src/motion/format.ts`). A 450 ns run of 1,509 atoms becomes 2.3 MB. The browser shows the first chunk at once and streams the rest.

**Rendering.** Mol\* parses files and builds ribbon and surface meshes, without its own canvas. A renderer written for this project draws
them: atoms as ray-cast sphere impostors, bonds as tubes, then ambient occlusion, outlines, depth fog and a selection halo in a deferred pass.
It was chosen over Mol\*'s renderer for the look, and so that atom positions can be replaced every frame cheaply. On the build machine the
23,694-atom spike holds 60 frames per second, the display's limit. The frame rate and renderer are shown at the bottom left of every view.
Without WebGPU, a WebGL 2 renderer draws the same scene with simpler shading; append `?renderer=webgl` to try it.

## Checks

```sh
npm test
```

runs, after the data build has created `.venv`:

- **Vitest (19 checks)**: the trajectory decoder against a chunk written by the Python encoder; a structure file through to atom table,
  bonds, secondary structure, sphere, stick and ribbon buffers, including moving the ribbon; selections, pocket detection and camera
  placement; search ranking; the featured list and tours; the replay clock; that visit counting names only featured proteins and
  cannot break the page.
- **Engine (8 checks, `node tests/engine.check.mjs`)**: energy conservation over 20 ps on both platforms; the WebAssembly energy of a real
  protein against native OpenMM (within 10⁻¹¹ kJ/mol on the scalar platform, 10⁻³ on the SIMD one); 10 ps at 300 K staying at temperature
  without blowing up; a pull tether moving its atom and releasing cleanly. The protein checks are skipped, with a message, if the data has not been built.
- **Pipeline (8 checks)**: encode and decode within half a quantum, with no error building up across frames; superposition undoing a rigid
  motion without mirroring; drift and flexibility analysis; residue numbering.
- **Phone layout (34 states at four screen sizes, `npm run test:phone`)**: opens every screen and state in headless Chrome as a touch
  phone at 360x780, 390x844, 430x932 and 844x390 and fails if the page is wider than the screen, if any element or text runs outside
  its box or is cut off, if controls overlap, or if a control is smaller than 44 by 44 pixels. It includes made-up names, identifiers
  and addresses with no spaces in them, which must wrap. Needs Chrome (set `CHROME` to its path if it is not found). Several states
  ask RCSB, UniProt or the AlphaFold Database, so it needs a network connection; the three that open a structure the site does not ship
  are skipped, with a message, when RCSB does not answer. `--shots <folder>` saves a picture of each state.

`npm run build` type-checks and builds. `npm run dist` also checks the result against the host's limits (see "Publish it").

## Limits and loose ends

- Verified in headless Chrome with WebGPU on an Apple M1 Pro, at 1440 by 900. Safari, Firefox and Windows have not been tried.
- On a phone or any small window the page becomes one column: molecule, transport, then the text (a phone on its side keeps the
  molecule on the left). That layout is checked in Chrome's phone emulation only, not on a real phone, and not with the on-screen
  keyboard open.
- Surfaces of very large assemblies (above 60,000 atoms) use a coarser Gaussian surface and take a few seconds to build.
- Search needs the network and depends on the public APIs staying as they are. Results are cached for the session only.
- The engine build is pinned to one Emscripten version and has only been run on macOS.
- Live simulation is offered for six prepared systems. Preparing an arbitrary PDB entry in the browser (adding hydrogens, assigning a
  force field) is not implemented.
