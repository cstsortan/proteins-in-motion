"""Build all-atom OpenMM systems for the live simulation.

For each small protein: take the experimental structure from the PDB, add hydrogens,
assign AMBER ff99SB-ILDN with OBC implicit solvent, relax it, and write

    public/data/md/<key>.json   positions, a PDB of the prepared model, the serialized
                                OpenMM System (XML) and a reference energy

The browser hands the XML to the same OpenMM code compiled to WebAssembly, so the
physics that runs live is the physics defined here. The reference energy lets the
test suite check that the WebAssembly build reproduces native OpenMM.
"""
from __future__ import annotations

import base64
import io
import json
import sys

import gemmi
import numpy as np
import openmm
import openmm.app as app
import openmm.unit as unit

from common import DATA, download, log

FORCEFIELD = ("amber99sbildn.xml", "amber99_obc.xml")
FORCEFIELD_LABEL = "AMBER ff99SB-ILDN with OBC implicit solvent"
STEP_FS = 4.0
HYDROGEN_MASS_AMU = 4.0  # hydrogen mass repartitioning: lets constrained X-H bonds take 4 fs steps

# key -> (PDB id, chains to keep or None for all, display name)
SYSTEMS = {
    "1l2y": ("1L2Y", None, "Trp-cage miniprotein"),
    "1yrf": ("1YRF", None, "Villin headpiece"),
    "5awl": ("5AWL", None, "Chignolin (CLN025)"),
    "1crn": ("1CRN", None, "Crambin"),
    "1ubq": ("1UBQ", None, "Ubiquitin"),
    "3i40": ("3I40", None, "Insulin"),
}


def clean_structure(pdb_id: str, chains: list[str] | None) -> str:
    """Protein only, first model, first alternate location, no hydrogens, as PDB text."""
    path = download(f"https://files.rcsb.org/download/{pdb_id}.cif", f"{pdb_id}.cif")
    st = gemmi.read_structure(str(path))
    st.setup_entities()
    while len(st) > 1:
        del st[1]
    st.remove_alternative_conformations()
    st.remove_hydrogens()
    st.remove_ligands_and_waters()
    st.remove_empty_chains()
    if chains:
        for chain in list(st[0]):
            if chain.name not in chains:
                st[0].remove_chain(chain.name)
    return st.make_pdb_string()


def build(key: str) -> dict:
    pdb_id, chains, name = SYSTEMS[key]
    pdb = app.PDBFile(io.StringIO(clean_structure(pdb_id, chains)))
    forcefield = app.ForceField(*FORCEFIELD)
    modeller = app.Modeller(pdb.topology, pdb.positions)
    modeller.addHydrogens(forcefield, pH=7.0)
    system = forcefield.createSystem(modeller.topology, nonbondedMethod=app.NoCutoff, constraints=app.HBonds,
                                     hydrogenMass=HYDROGEN_MASS_AMU * unit.amu)

    # Relax on the fast native platform: minimize, then 20 ps at 300 K.
    integrator = openmm.LangevinMiddleIntegrator(300 * unit.kelvin, 1 / unit.picosecond, STEP_FS * unit.femtosecond)
    integrator.setRandomNumberSeed(7)
    sim = app.Simulation(modeller.topology, system, integrator, openmm.Platform.getPlatformByName("CPU"))
    sim.context.setPositions(modeller.positions)
    sim.minimizeEnergy()
    sim.context.setVelocitiesToTemperature(300 * unit.kelvin, 7)
    sim.step(10_000)
    state = sim.context.getState(getPositions=True)
    positions = np.asarray(state.getPositions(asNumpy=True).value_in_unit(unit.angstrom), dtype=np.float32)
    positions -= positions.mean(axis=0, dtype=np.float64).astype(np.float32)

    # Reference energy at exactly the float32 coordinates the browser will receive.
    ref_integrator = openmm.VerletIntegrator(0.001)
    ref = openmm.Context(system, ref_integrator, openmm.Platform.getPlatformByName("Reference"))
    ref.setPositions(positions.astype(np.float64) * 0.1)
    potential = ref.getState(getEnergy=True).getPotentialEnergy().value_in_unit(unit.kilojoule_per_mole)

    pdb_out = io.StringIO()
    app.PDBFile.writeFile(modeller.topology, positions * unit.angstrom, pdb_out, keepIds=True)

    return {
        "key": key,
        "pdbId": pdb_id,
        "name": name,
        "forcefield": FORCEFIELD_LABEL,
        "openmmVersion": openmm.__version__,
        "numAtoms": system.getNumParticles(),
        "numResidues": modeller.topology.getNumResidues(),
        "numConstraints": system.getNumConstraints(),
        "stepFs": STEP_FS,
        "referencePotentialKj": potential,
        "positions": base64.b64encode(positions.tobytes()).decode("ascii"),
        "pdb": pdb_out.getvalue(),
        "systemXml": openmm.XmlSerializer.serialize(system),
    }


def main(keys: list[str]) -> None:
    out_dir = DATA / "md"
    out_dir.mkdir(parents=True, exist_ok=True)
    index = []
    for key in keys or list(SYSTEMS):
        out = out_dir / f"{key}.json"
        if not out.exists():
            log(f"md system {key}: building")
            out.write_text(json.dumps(build(key)))
        meta = json.loads(out.read_text())
        index.append({k: meta[k] for k in ("key", "pdbId", "name", "forcefield", "numAtoms", "numResidues", "stepFs")})
        log(f"md system {key}: {meta['numAtoms']} atoms, {out.stat().st_size // 1024} KB")
    (out_dir / "index.json").write_text(json.dumps(index, indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
