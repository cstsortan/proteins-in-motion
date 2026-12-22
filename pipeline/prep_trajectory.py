"""Turn research molecular-dynamics trajectories into the streamed PMT1 format.

Sources (downloaded here, on your machine, and never committed):
  ATLAS   https://www.dsimb.inserm.fr/ATLAS  (CC BY-NC 4.0)  100 ns, CHARMM36m, explicit water
  mdCATH  https://huggingface.co/datasets/compsciencelab/mdCATH  (CC BY 4.0)
          up to 500 ns per run at 320-450 K, CHARMM22*, explicit water

Output per trajectory, under public/data/traj/<key>/:
  meta.json       provenance, timing, per-frame RMSD and radius of gyration, per-residue RMSF
  topology.pdb    the heavy atoms at frame 0 (what the viewer loads)
  chunk-NNN.pmt   coordinates, see trajformat.py

Hydrogens are dropped (the viewer does not draw them in replays), every frame is
superposed on the first one by its alpha carbons, and frames are thinned to `stride`.
"""
from __future__ import annotations

import io
import json
import os
import shutil
import sys
import zipfile

import numpy as np

from common import DATA, download, log
from trajformat import DEFAULT_QUANTUM, encode_chunk

CHUNK_FRAMES = 100

ATLAS = {
    # key: (pdb_chain, replicate, display name)
    "atlas-2ppp_A": ("2ppp_A", 1, "FKBP12"),
    "atlas-1i4m_A": ("1i4m_A", 1, "Prion protein"),
    "atlas-3dau_A": ("3dau_A", 1, "Dihydrofolate reductase"),
    "atlas-3lbl_A": ("3lbl_A", 1, "MDM2"),
}
ATLAS_STRIDE = 10  # 10 ps frames -> 100 ps

MDCATH = {
    # key: (domain, temperature K, replica, display name)
    "mdcath-2croA00-320": ("2croA00", 320, 0, "434 Cro protein at 320 K"),
    "mdcath-2croA00-450": ("2croA00", 450, 0, "434 Cro protein at 450 K"),
}

ATLAS_CITATION = "Vander Meersche Y, Cretin G, Gheeraert A, Gelly JC, Galochkina T. ATLAS: protein flexibility description from atomistic molecular dynamics simulations. Nucleic Acids Res. 2024;52(D1):D384-D392. doi:10.1093/nar/gkad1084"
MDCATH_CITATION = "Mirarchi A, Giorgino T, De Fabritiis G. mdCATH: A Large-Scale MD Dataset for Data-Driven Computational Biophysics. Sci Data 11, 1299 (2024). doi:10.1038/s41597-024-04140-z"


def kabsch_superpose(frames: np.ndarray, ref: np.ndarray, sel: np.ndarray) -> np.ndarray:
    """Rigidly fit every frame onto `ref` using the atoms in `sel`. frames: (F, N, 3)."""
    ref_sel = ref[sel]
    ref_c = ref_sel.mean(axis=0)
    out = np.empty_like(frames)
    for i, frame in enumerate(frames):
        c = frame[sel].mean(axis=0)
        h = (frame[sel] - c).T @ (ref_sel - ref_c)
        u, _, vt = np.linalg.svd(h)
        d = np.sign(np.linalg.det(vt.T @ u.T))
        rot = vt.T @ np.diag([1.0, 1.0, d]) @ u.T
        out[i] = (frame - c) @ rot.T + ref_c
    return out


def analyse(frames: np.ndarray, ca: np.ndarray) -> dict:
    """Per-frame RMSD to the first frame and radius of gyration, per-residue RMSF (all on CA, angstroms)."""
    x = frames[:, ca, :]
    rmsd = np.sqrt(((x - x[0]) ** 2).sum(axis=2).mean(axis=1))
    centre = x.mean(axis=1, keepdims=True)
    rgyr = np.sqrt(((x - centre) ** 2).sum(axis=2).mean(axis=1))
    rmsf = np.sqrt(((x - x.mean(axis=0)) ** 2).sum(axis=2).mean(axis=0))
    return {
        "rmsd": [round(float(v), 2) for v in rmsd],
        "rgyr": [round(float(v), 2) for v in rgyr],
        "rmsf": [round(float(v), 2) for v in rmsf],
    }


def resseq(number: int) -> str:
    """Residue number in the four PDB columns. Authors do number residues -1 and 0; keep those as they are."""
    if not -999 <= number <= 9999:
        raise ValueError(f"residue number {number} does not fit the PDB format")
    return f"{number:4d}"


def pdb_text(names, resnames, resids, elements, xyz, chain="A") -> str:
    lines = []
    for i, (n, rn, ri, el, p) in enumerate(zip(names, resnames, resids, elements, xyz), start=1):
        atom = n if len(n) == 4 or len(el) == 2 else " " + n
        lines.append(
            f"ATOM  {i % 100000:5d} {atom:<4s} {rn[:3]:>3s} {chain}{resseq(ri)}    "
            f"{p[0]:8.3f}{p[1]:8.3f}{p[2]:8.3f}  1.00  0.00          {el:>2s}"
        )
    lines.append("END")
    return "\n".join(lines) + "\n"


def write_bundle(key: str, frames: np.ndarray, topology_pdb: str, ca: np.ndarray, meta: dict) -> None:
    out = DATA / "traj" / key
    out.mkdir(parents=True, exist_ok=True)
    frames = frames - frames[0].mean(axis=0)
    chunks = []
    for start in range(0, len(frames), CHUNK_FRAMES):
        blob = encode_chunk(frames[start:start + CHUNK_FRAMES])
        name = f"chunk-{start // CHUNK_FRAMES:03d}.pmt"
        (out / name).write_bytes(blob)
        chunks.append({"file": name, "frames": int(min(CHUNK_FRAMES, len(frames) - start)), "bytes": len(blob)})
    (out / "topology.pdb").write_text(topology_pdb)
    meta = {
        **meta,
        "key": key,
        "format": "PMT1",
        "numAtoms": int(frames.shape[1]),
        "numFrames": int(frames.shape[0]),
        "quantum": DEFAULT_QUANTUM,
        "topology": "topology.pdb",
        "chunks": chunks,
        **analyse(frames, ca),
    }
    (out / "meta.json").write_text(json.dumps(meta))
    size = sum(c["bytes"] for c in chunks) / 1e6
    log(f"{key}: {frames.shape[0]} frames x {frames.shape[1]} atoms -> {size:.1f} MB in {len(chunks)} chunks")


def prep_atlas(key: str) -> None:
    import mdtraj as md

    pdb_chain, replicate, name = ATLAS[key]
    archive = download(f"https://www.dsimb.inserm.fr/ATLAS/api/ATLAS/protein/{pdb_chain}", f"atlas_{pdb_chain}_protein.zip", timeout=1800)
    info = json.loads(download(f"https://www.dsimb.inserm.fr/ATLAS/api/ATLAS/metadata/{pdb_chain}", f"atlas_{pdb_chain}_metadata.json").read_text())[pdb_chain]
    work = archive.parent / f"atlas_{pdb_chain}"
    work.mkdir(exist_ok=True)
    xtc, pdb = f"{pdb_chain}_prod_R{replicate}_fit.xtc", f"{pdb_chain}.pdb"
    with zipfile.ZipFile(archive) as z:
        for member in (xtc, pdb):
            if not (work / member).exists():
                z.extract(member, work)
    traj = md.load(str(work / xtc), top=str(work / pdb), stride=ATLAS_STRIDE)
    heavy = traj.topology.select("element != H")
    traj = traj.atom_slice(heavy)
    top = traj.topology
    ca = top.select("name CA")
    frames = kabsch_superpose(traj.xyz.astype(np.float64) * 10.0, traj.xyz[0].astype(np.float64) * 10.0, ca)
    atoms = list(top.atoms)
    topology = pdb_text(
        [a.name for a in atoms], [a.residue.name for a in atoms], [a.residue.resSeq for a in atoms],
        [a.element.symbol.upper() for a in atoms], frames[0] - frames[0].mean(axis=0), chain=pdb_chain.split("_")[1][:1],
    )
    write_bundle(key, frames, topology, ca, {
        "source": "ATLAS",
        "name": name,
        "title": info.get("protein_name", name),
        "pdbId": pdb_chain.split("_")[0].upper(),
        "chain": pdb_chain.split("_")[1],
        "uniprot": info.get("UniProt"),
        "organism": info.get("organism"),
        "replicate": replicate,
        "temperatureK": 300,
        "forceField": "CHARMM36m, explicit TIP3P water",
        "frameIntervalPs": float(traj.timestep),
        "sourceFrameIntervalPs": float(traj.timestep) / ATLAS_STRIDE,
        "citation": ATLAS_CITATION,
        "license": "CC BY-NC 4.0",
        "url": f"https://www.dsimb.inserm.fr/ATLAS/database/ATLAS/{pdb_chain}/{pdb_chain}.html",
    })
    # Each archive is 220 to 340 MB and is not needed once the bundle exists. Kept only in a cache the user chose.
    if "PM_CACHE" not in os.environ:
        shutil.rmtree(work, ignore_errors=True)
        archive.unlink(missing_ok=True)


def prep_mdcath(key: str) -> None:
    import fsspec
    import h5py

    domain, temperature, replica, name = MDCATH[key]
    url = f"https://huggingface.co/datasets/compsciencelab/mdCATH/resolve/main/data/mdcath_dataset_{domain}.h5"
    fs = fsspec.filesystem("http", headers={"User-Agent": "protein-motion-pipeline/0.1"})
    # Range requests: we read one run (a few MB) out of a file that is hundreds of MB.
    with fs.open(url, block_size=4 << 20) as remote, h5py.File(remote, "r") as h5:
        group = h5[domain]
        elements = np.array([e.decode() for e in group["element"][:]])
        resnames = [r.decode() for r in group["resname"][:]]
        resids = group["resid"][:]
        names = [line[12:16].strip() for line in group["pdbProteinAtoms"][()].decode().splitlines() if line.startswith("ATOM")]
        run = group[str(temperature)][str(replica)]
        coords = run["coords"][:].astype(np.float64)
        dssp = ["".join(c.decode() for c in row) for row in run["dssp"][:]]
    heavy = np.flatnonzero(elements != "H")
    names = [names[i] for i in heavy]
    ca = np.array([i for i, n in enumerate(names) if n == "CA"])
    frames = kabsch_superpose(coords[:, heavy, :], coords[0, heavy, :], ca)
    topology = pdb_text(names, [resnames[i] for i in heavy], [int(resids[i]) for i in heavy],
                        [elements[i].upper() for i in heavy], frames[0] - frames[0].mean(axis=0))
    write_bundle(key, frames, topology, ca, {
        "source": "mdCATH",
        "name": name,
        "title": name,
        "pdbId": domain[:4].upper(),
        "chain": domain[4],
        "domain": domain,
        "replicate": replica,
        "temperatureK": temperature,
        "forceField": "CHARMM22*, explicit TIP3P water",
        "frameIntervalPs": 1000.0,
        "sourceFrameIntervalPs": 1000.0,
        "dssp": dssp,
        "citation": MDCATH_CITATION,
        "license": "CC BY 4.0",
        "url": "https://huggingface.co/datasets/compsciencelab/mdCATH",
    })


def main(keys: list[str]) -> int:
    """Prepare the named bundles (default: all), then index every bundle that exists. Returns the number that failed."""
    failed = []
    for key in keys or [*MDCATH, *ATLAS]:
        if (DATA / "traj" / key / "meta.json").exists():
            continue
        log(f"trajectory {key}: preparing")
        try:
            (prep_atlas if key in ATLAS else prep_mdcath)(key)
        except Exception as exc:  # one unreachable archive should not cost the other replays
            failed.append(key)
            log(f"trajectory {key}: FAILED ({exc}). The app will run without this replay; run `npm run data` again to retry.")
    index = []
    for key in [*MDCATH, *ATLAS]:
        meta_path = DATA / "traj" / key / "meta.json"
        if not meta_path.exists():
            continue
        meta = json.loads(meta_path.read_text())
        index.append({k: meta.get(k) for k in ("key", "source", "name", "title", "pdbId", "chain", "uniprot", "temperatureK", "numAtoms", "numFrames", "frameIntervalPs", "license")})
    (DATA / "traj").mkdir(parents=True, exist_ok=True)
    (DATA / "traj" / "index.json").write_text(json.dumps(index, indent=1))
    log(f"trajectories: {len(index)} ready" + (f", {len(failed)} failed: {', '.join(failed)}" if failed else ""))
    return len(failed)


if __name__ == "__main__":
    sys.exit(1 if main(sys.argv[1:]) else 0)
