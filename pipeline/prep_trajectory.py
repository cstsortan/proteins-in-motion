"""Turn research molecular-dynamics trajectories into the streamed PMT1 format.

Source (read here, on your machine, and never committed):
  mdCATH  https://huggingface.co/datasets/compsciencelab/mdCATH  (CC BY 4.0)
          up to 500 ns per run at 320-450 K, CHARMM22*, explicit water

Every replay comes from mdCATH because its licence lets anyone reuse the data with credit,
so the prepared bundles can be published with the site.

Output per trajectory, under public/data/traj/<key>/:
  meta.json       provenance, timing, per-frame RMSD and radius of gyration, per-residue RMSF
  topology.pdb    the heavy atoms at frame 0 (what the viewer loads)
  chunk-NNN.pmt   coordinates, see trajformat.py

Hydrogens are dropped (the viewer does not draw them in replays), every frame is
superposed on the first one by its alpha carbons.
"""
from __future__ import annotations

import json
import shutil
import sys

import numpy as np

from common import DATA, log
from trajformat import DEFAULT_QUANTUM, encode_chunk

CHUNK_FRAMES = 100

MDCATH = {
    # key: (domain, temperature K, replica, display name)
    "mdcath-2croA00-320": ("2croA00", 320, 0, "434 Cro protein at 320 K"),
    "mdcath-2croA00-450": ("2croA00", 450, 0, "434 Cro protein at 450 K"),
    "mdcath-1u71A00-320": ("1u71A00", 320, 0, "Human dihydrofolate reductase"),
    "mdcath-1ak2A00-320": ("1ak2A00", 320, 0, "Adenylate kinase"),
    "mdcath-2ruhA00-320": ("2ruhA00", 320, 0, "MDM2 with a tethered inhibitor peptide"),
    "mdcath-1e1gA00-320": ("1e1gA00", 320, 0, "Human prion protein"),
}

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
        # CHARMM names histidine by where its hydrogens sit (HSD, HSE, HSP). Hydrogens are dropped here, so it is plain HIS.
        resnames = ["HIS" if r in (b"HSD", b"HSE", b"HSP") else r.decode() for r in group["resname"][:]]
        resids = group["resid"][:]
        names = [line[12:16].strip() for line in group["pdbProteinAtoms"][()].decode().splitlines() if line.startswith("ATOM")]
        run = group[str(temperature)][str(replica)]
        coords = run["coords"][:].astype(np.float64)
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
        "citation": MDCATH_CITATION,
        "license": "CC BY 4.0",
        "url": "https://huggingface.co/datasets/compsciencelab/mdCATH",
    })


def main(keys: list[str]) -> int:
    """Prepare the named bundles (default: all), then index every bundle that exists. Returns the number that failed."""
    failed = []
    # public/data/traj is published with the site, so it holds the listed bundles and nothing else
    # (an earlier version of this script built replays from a source that is not free to republish).
    for stale in (DATA / "traj").glob("*"):
        if stale.is_dir() and stale.name not in MDCATH:
            log(f"trajectory {stale.name}: no longer listed, removing")
            shutil.rmtree(stale)
    for key in keys or MDCATH:
        if (DATA / "traj" / key / "meta.json").exists():
            continue
        log(f"trajectory {key}: preparing")
        try:
            prep_mdcath(key)
        except Exception as exc:  # one unreachable file should not cost the other replays
            failed.append(key)
            log(f"trajectory {key}: FAILED ({exc}). The app will run without this replay; run `npm run data` again to retry.")
    index = []
    for key in MDCATH:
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
