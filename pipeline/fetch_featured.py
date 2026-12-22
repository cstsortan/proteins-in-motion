"""Local copies of the featured proteins, so they open instantly and offline.

For every entry in src/data/featured.json this saves, under public/data/featured/:

    <pdb>.bcif            the structure, from RCSB PDB (CC0 1.0)
    <pdb>.entry.json      entry details, from the RCSB GraphQL API (CC0 1.0)
    AF-<acc>.bcif/.json   the AlphaFold prediction and its metadata (CC BY 4.0)
    <acc>.uniprot.json    function, location and disease notes, from UniProt (CC BY 4.0)
    index.json            the list of files above; the app reads this first

The same URLs and the same GraphQL query are used by the app at run time for everything
that is not featured (src/data/sources.ts), so local and remote data have one shape.
"""
from __future__ import annotations

import json
import re
import shutil
import sys
import urllib.request

from common import DATA, ROOT, USER_AGENT, download, log

OUT = DATA / "featured"
SOURCES_TS = ROOT / "src" / "data" / "sources.ts"


def ts_constant(name: str) -> str:
    """Read a string constant from sources.ts so the query lives in one place."""
    text = SOURCES_TS.read_text()
    match = re.search(rf"export const {name} = [`']([^`']+)[`']", text)
    if not match:
        raise RuntimeError(f"{name} not found in {SOURCES_TS}")
    return match.group(1)


def post_json(url: str, payload: dict) -> dict:
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json", "User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.load(resp)


def main() -> int:
    featured = json.loads((ROOT / "src" / "data" / "featured.json").read_text())
    OUT.mkdir(parents=True, exist_ok=True)
    entry_query = ts_constant("ENTRY_QUERY")
    story_fields = ts_constant("STORY_FIELDS")

    pdb_ids = sorted({f["pdb"] for f in featured if f.get("pdb")})
    predictions = sorted({f["alphafold"] for f in featured if f.get("alphafold")})
    accessions = sorted({f["uniprot"] for f in featured if f.get("uniprot")})

    for pdb in pdb_ids:
        name = f"{pdb.lower()}.bcif"
        shutil.copyfile(download(f"https://models.rcsb.org/{name}", f"featured-{name}"), OUT / name)
    log(f"featured: {len(pdb_ids)} structures from RCSB PDB")

    entries = post_json("https://data.rcsb.org/graphql", {"query": entry_query, "variables": {"ids": pdb_ids}})["data"]["entries"]
    for entry in entries:
        (OUT / f"{entry['rcsb_id'].lower()}.entry.json").write_text(json.dumps(entry))
    log(f"featured: {len(entries)} entry descriptions")

    for acc in predictions:
        meta_path = download(f"https://alphafold.ebi.ac.uk/api/prediction/{acc}", f"featured-AF-{acc}.json")
        meta = json.loads(meta_path.read_text())[0]
        (OUT / f"AF-{acc}.json").write_text(json.dumps(meta))
        shutil.copyfile(download(meta["bcifUrl"], f"featured-AF-{acc}.bcif"), OUT / f"AF-{acc}.bcif")
    log(f"featured: {len(predictions)} AlphaFold predictions")

    for acc in accessions:
        url = f"https://rest.uniprot.org/uniprotkb/search?query=accession:{acc}&fields={story_fields}&format=json&size=1"
        results = json.loads(download(url, f"featured-{acc}.uniprot.json").read_text())["results"]
        if results:
            (OUT / f"{acc}.uniprot.json").write_text(json.dumps(results[0]))
    log(f"featured: {len(accessions)} UniProt records")

    wanted = {f"{p.lower()}{ext}" for p in pdb_ids for ext in (".bcif", ".entry.json")} | {f"AF-{a}{ext}" for a in predictions for ext in (".bcif", ".json")} | {f"{a}.uniprot.json" for a in accessions}
    for stale in OUT.iterdir():
        if stale.name not in wanted:  # left over from an earlier featured list
            stale.unlink()
    files = sorted(p.name for p in OUT.iterdir())
    (OUT / "index.json").write_text(json.dumps(files))
    log(f"featured: {len(files)} files, {sum((OUT / f).stat().st_size for f in files) / 1e6:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
