"""Checks for the data pipeline. Run: .venv/bin/python -m unittest discover -s pipeline -p 'test_*.py'

`python pipeline/test_pipeline.py --write-fixture` rewrites the chunk that tests/format.test.ts
decodes in TypeScript, so the Python writer and the browser reader are tested against the same bytes.
"""
from __future__ import annotations

import gzip
import json
import pathlib
import sys
import unittest

import numpy as np

from prep_trajectory import analyse, kabsch_superpose, pdb_text, resseq
from trajformat import DEFAULT_QUANTUM, decode_chunk, encode_chunk

FIXTURES = pathlib.Path(__file__).resolve().parent.parent / "tests" / "fixtures"


def fixture_frames() -> np.ndarray:
    """Four frames of six atoms: a start far from the origin, then small thermal-sized steps."""
    rng = np.random.default_rng(7)
    start = rng.uniform(-40, 40, size=(1, 6, 3))
    steps = rng.normal(0, 0.6, size=(3, 6, 3)).cumsum(axis=0)
    return np.round(np.concatenate([start, start + steps]), 3)


def rotation(axis, angle: float) -> np.ndarray:
    axis = np.asarray(axis, dtype=float)
    axis /= np.linalg.norm(axis)
    k = np.array([[0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    return np.eye(3) + np.sin(angle) * k + (1 - np.cos(angle)) * (k @ k)


class TrajectoryFormat(unittest.TestCase):
    def test_round_trip_is_within_half_a_quantum(self):
        rng = np.random.default_rng(1)
        frames = rng.uniform(-60, 60, size=(1, 200, 3)) + rng.normal(0, 0.8, size=(25, 200, 3)).cumsum(axis=0)
        decoded = decode_chunk(encode_chunk(frames))
        self.assertEqual(decoded.shape, frames.shape)
        # float32 output adds a little rounding on top of the quantization
        self.assertLessEqual(np.abs(decoded - frames).max(), DEFAULT_QUANTUM / 2 + 1e-4)

    def test_errors_do_not_accumulate_across_frames(self):
        frames = np.linspace(0, 50, 400).reshape(400, 1, 1) * np.ones((1, 3, 3))
        decoded = decode_chunk(encode_chunk(frames))
        self.assertLessEqual(np.abs(decoded[-1] - frames[-1]).max(), DEFAULT_QUANTUM / 2 + 1e-4)

    def test_rejects_what_int16_cannot_hold(self):
        with self.assertRaises(ValueError):
            encode_chunk(np.full((1, 1, 3), 400.0))  # 400 A / 0.01 A > 32767
        with self.assertRaises(ValueError):
            decode_chunk(gzip.compress(b"NOPE" + bytes(18)))

    def test_committed_fixture_matches_the_writer(self):
        blob = (FIXTURES / "chunk.pmt").read_bytes()
        expected = np.array(json.loads((FIXTURES / "chunk.json").read_text())["xyz"]).reshape(4, 6, 3)
        np.testing.assert_allclose(decode_chunk(blob), expected, atol=DEFAULT_QUANTUM / 2 + 1e-4)
        np.testing.assert_allclose(expected, fixture_frames(), atol=1e-9)


class Preparation(unittest.TestCase):
    def test_superposition_undoes_a_rigid_motion(self):
        rng = np.random.default_rng(3)
        ref = rng.normal(0, 8, size=(40, 3))
        moved = np.stack([ref @ rotation([1, 2, 3], a).T + [5 * a, -3, 2] for a in (0.4, 1.3, 2.9)])
        fitted = kabsch_superpose(moved, ref, np.arange(0, 40, 2))
        np.testing.assert_allclose(fitted, np.broadcast_to(ref, fitted.shape), atol=1e-8)

    def test_superposition_never_mirrors(self):
        rng = np.random.default_rng(4)
        ref = rng.normal(0, 8, size=(30, 3))
        mirrored = (ref * [1, 1, -1])[None]
        fitted = kabsch_superpose(mirrored, ref, np.arange(30))
        self.assertGreater(np.abs(fitted[0] - ref).max(), 1.0)  # a mirror image cannot be rotated onto the original

    def test_analysis_reports_drift_and_flexibility(self):
        ref = np.zeros((5, 3))
        ref[:, 0] = np.arange(5) * 3.8
        frames = np.stack([ref, ref.copy(), ref.copy()])
        frames[1:, 4, 1] += 2.0  # only the last atom moves, by 2 A, in two of three frames
        result = analyse(frames, np.arange(5))
        self.assertEqual(len(result["rmsd"]), 3)
        self.assertAlmostEqual(result["rmsd"][0], 0.0, places=6)
        self.assertAlmostEqual(result["rmsd"][1], 2.0 / np.sqrt(5), delta=0.006)  # stored to two decimals
        self.assertEqual(int(np.argmax(result["rmsf"])), 4)

    def test_residue_numbers_keep_their_sign(self):
        # mdCATH numbers its first residue -1; wrapping that to 9999 once sent it to the end of the chain.
        self.assertEqual(resseq(-1), "  -1")
        self.assertEqual(resseq(9999), "9999")
        with self.assertRaises(ValueError):
            resseq(10000)
        text = pdb_text(["N", "CA"], ["MET", "GLN"], [-1, 0], ["N", "C"], np.zeros((2, 3)))
        numbers = [int(line[22:26]) for line in text.splitlines() if line.startswith("ATOM")]
        self.assertEqual(numbers, [-1, 0])


if __name__ == "__main__":
    if "--write-fixture" in sys.argv:
        frames = fixture_frames()
        FIXTURES.mkdir(parents=True, exist_ok=True)
        (FIXTURES / "chunk.pmt").write_bytes(encode_chunk(frames))
        (FIXTURES / "chunk.json").write_text(json.dumps({"frames": 4, "atoms": 6, "quantum": DEFAULT_QUANTUM, "xyz": frames.reshape(-1).tolist()}))
        print("fixture written")
    else:
        unittest.main()
