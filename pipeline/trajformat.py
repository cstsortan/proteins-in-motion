"""PMT1: the compact trajectory chunk format the browser streams.

A trajectory is a meta.json plus a list of chunk files. Each chunk is self-contained:

    gzip(
        "PMT1"                      4 bytes
        frames, atoms               2 x uint32 little-endian
        quantum                     float32, angstroms per integer step
        payload                     frames*atoms*3 int16, byte-shuffled
    )

Coordinates are quantized to `quantum` angstroms. The first frame of a chunk is stored
as is, every later frame as the difference from the frame before it (thermal motion makes
those differences small, so they compress well). Byte-shuffling writes all low bytes, then
all high bytes, which helps gzip further. src/motion/format.ts is the matching decoder.
"""
from __future__ import annotations

import gzip
import struct

import numpy as np

MAGIC = b"PMT1"
DEFAULT_QUANTUM = 0.01  # angstroms; well below thermal motion and experimental error


def encode_chunk(frames: np.ndarray, quantum: float = DEFAULT_QUANTUM) -> bytes:
    """frames: (F, N, 3) positions in angstroms."""
    frames = np.asarray(frames, dtype=np.float64)
    if frames.ndim != 3 or frames.shape[2] != 3:
        raise ValueError("frames must have shape (frames, atoms, 3)")
    q = np.rint(frames / quantum).astype(np.int64).reshape(frames.shape[0], -1)
    if np.abs(q).max(initial=0) > 32767:
        raise ValueError("coordinates exceed the int16 range; center the trajectory or raise the quantum")
    delta = q.copy()
    delta[1:] -= q[:-1]
    if np.abs(delta).max(initial=0) > 32767:
        raise ValueError("frame-to-frame step exceeds the int16 range")
    raw = delta.astype("<i2").tobytes()
    shuffled = raw[0::2] + raw[1::2]
    header = MAGIC + struct.pack("<IIf", frames.shape[0], frames.shape[1], quantum)
    return gzip.compress(header + shuffled, compresslevel=9, mtime=0)


def decode_chunk(blob: bytes) -> np.ndarray:
    data = gzip.decompress(blob)
    if data[:4] != MAGIC:
        raise ValueError("not a PMT1 chunk")
    n_frames, n_atoms, quantum = struct.unpack("<IIf", data[4:16])
    count = n_frames * n_atoms * 3
    body = np.frombuffer(data, dtype=np.uint8, offset=16)
    raw = np.empty(count * 2, dtype=np.uint8)
    raw[0::2] = body[:count]
    raw[1::2] = body[count:]
    delta = raw.view("<i2").astype(np.int64).reshape(n_frames, n_atoms * 3)
    q = np.cumsum(delta, axis=0)
    return (q * quantum).astype(np.float32).reshape(n_frames, n_atoms, 3)
