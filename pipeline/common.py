"""Shared paths and a cached downloader for the data pipeline."""
from __future__ import annotations

import os
import pathlib
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"
CACHE = pathlib.Path(os.environ.get("PM_CACHE", ROOT / ".cache")) / "downloads"
USER_AGENT = "protein-motion-pipeline/0.1"


def download(url: str, name: str | None = None, *, retries: int = 3, timeout: int = 600) -> pathlib.Path:
    """Fetch url into the download cache once and return the cached path."""
    CACHE.mkdir(parents=True, exist_ok=True)
    dest = CACHE / (name or url.split("/")[-1])
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    last: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            tmp = dest.with_suffix(dest.suffix + ".part")
            with urllib.request.urlopen(req, timeout=timeout) as resp, open(tmp, "wb") as out:
                while chunk := resp.read(1 << 20):
                    out.write(chunk)
            tmp.replace(dest)
            return dest
        except Exception as exc:  # network errors are retried, then surfaced
            last = exc
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"download failed: {url}: {last}")


def log(msg: str) -> None:
    print(f"[pipeline] {msg}", flush=True)
