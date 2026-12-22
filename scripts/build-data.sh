#!/usr/bin/env bash
# Download and preprocess everything the app loads from public/data/ (which is never committed):
#   md/        six small proteins parameterised for the in-browser OpenMM engine
#   traj/      research trajectories from mdCATH (CC BY 4.0), repacked into the streamed PMT1 format
#   featured/  structures and UniProt notes for the featured proteins, so they open without the network
# Safe to run again: finished outputs are skipped. First run: about 1 GB of downloads, 5 to 10 minutes.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV="$ROOT/.venv"

if [ ! -x "$VENV/bin/python" ]; then
    PYTHON="${PYTHON:-python3}"
    if ! "$PYTHON" -c 'import sys; sys.exit(0 if (3, 10) <= sys.version_info[:2] <= (3, 13) else 1)' 2>/dev/null; then
        echo "The data pipeline needs Python 3.10 to 3.13 (OpenMM publishes wheels for those)." >&2
        echo "Found: $("$PYTHON" --version 2>&1 || echo "no $PYTHON"). Set PYTHON=/path/to/python3.12 and run again." >&2
        exit 1
    fi
    echo "[data] creating Python environment in .venv"
    "$PYTHON" -m venv "$VENV"
fi
if [ ! -f "$VENV/.requirements-installed" ] || [ "$ROOT/pipeline/requirements.txt" -nt "$VENV/.requirements-installed" ]; then
    echo "[data] installing pipeline dependencies (OpenMM, gemmi, h5py)"
    "$VENV/bin/python" -m pip install --quiet --disable-pip-version-check -r "$ROOT/pipeline/requirements.txt"
    touch "$VENV/.requirements-installed"
fi

"$VENV/bin/python" "$ROOT/pipeline/prep_md_system.py"
"$VENV/bin/python" "$ROOT/pipeline/fetch_featured.py"
# Each simulation is read out of a large file on Hugging Face by range requests; if one cannot be reached the app still runs without that replay.
"$VENV/bin/python" "$ROOT/pipeline/prep_trajectory.py" || echo "[data] WARNING: some replays could not be prepared (see above). Run 'npm run data' again to retry." >&2
echo "[data] done: $(du -sh "$ROOT/public/data" | cut -f1) in public/data"
