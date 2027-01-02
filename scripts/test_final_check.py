import unittest
from pathlib import Path
import tempfile
import wave

import numpy as np
import final_check as fc
import exp3


class LockedRuns(unittest.TestCase):
    def test_recall_and_neutral(self):
        y = np.array([0, 0, 1, 2, 3])
        p = np.eye(4)[[0, 3, 1, 2, 3]]
        result = fc.summary(p, y)
        self.assertEqual(result["neutral"], 0.5)
        self.assertEqual(result["neutral_to_angry"], 0.5)
        self.assertEqual(result["uar"], 0.875)
        with self.assertRaises(ValueError):
            fc.summary(p * 0.5, y)

    def test_paired(self):
        y = [True, True, False, False]
        a = exp3.paired(y, [True, False, False, False], [True, True, True, False])
        self.assertEqual(a["D"]["tp"], 2)
        self.assertEqual(a["D"]["fp"], 1)
        self.assertEqual(a["pairedDelta"]["fn"]["ci95"][1], 0)
        b = exp3.paired(y, y, y)
        self.assertEqual(b["pairedDelta"]["f1"]["ci95"], [0, 0])
        with self.assertRaises(ValueError):
            exp3.paired(y, y, [False] * 4)

    def test_lock(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "protocol.json"
            exp3.lock(path, {"n": 120})
            exp3.lock(path, {"n": 120})
            with self.assertRaises(ValueError):
                exp3.lock(path, {"n": 119})

    def test_matched_allosat_grid(self):
        with tempfile.TemporaryDirectory() as d:
            a = Path(d) / "a.wav"
            t = Path(d) / "a.csv"
            raw = np.repeat(np.array([0, 1200, 700, 0], np.int16), 16000)
            with wave.open(str(a), "wb") as f:
                f.setparams((1, 2, 8000, 0, "NONE", "NONE"))
                f.writeframes(raw.tobytes())
            y = np.arange(32) / 32
            t.write_text(
                "name;timestep;satisfaction\n" + "".join(f"a;{(i + 1) / 4};{v}\n" for i, v in enumerate(y))
            )
            x, truth, x8, _ = fc.extract((a, t))
            clips, target = fc.fr.windows(x8, fc.fr.decode(a, 16000), y)
            self.assertEqual(len(x), 2)
            self.assertEqual(len(clips), 2)
            np.testing.assert_array_equal(truth, target)
            self.assertTrue(np.isfinite(fc.ridge([(x, truth)])(x)).all())
