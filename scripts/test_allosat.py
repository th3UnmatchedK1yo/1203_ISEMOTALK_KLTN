import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

from allosat import evaluate, features, inventory, recall, verify_grid, windows


def fixture(root):
    for directory in ["audio", "annotations/labels", "annotations/Annotation_a1", "splits"]:
        (root / directory).mkdir(parents=True, exist_ok=True)
    for k in range(10):
        name = "call_" + str(k)
        with wave.open(str(root / "audio" / (name + ".wav")), "wb") as f:
            f.setparams((1, 2, 8000, 0, "NONE", "NONE"))
            f.writeframes((7000 * np.sin(np.arange(64000) * (0.07 + 0.01 * k))).astype("<i2").tobytes())
        (root / "annotations/labels" / (name + ".csv")).write_text(
            "name;timestep;satisfaction\n"
            + "".join(f"{name};{i / 4};{(i + k) / 100}\n" for i in range(1, 33))
        )
        (root / "annotations/Annotation_a1" / (name + ".csv")).write_text("not consensus")
    for split, ids in [("train", range(6)), ("dev", [6, 7]), ("test", [8, 9])]:
        (root / "splits" / (split + ".txt")).write_text("".join(f"call_{i}.wav\n" for i in ids))


class TestAlloSat(unittest.TestCase):
    def test_separation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture(root)
            pairs, g = inventory(root)
            self.assertEqual(len(pairs), 10)
            self.assertEqual(len(g["test"]), 2)
            audio, ann = pairs["call0"]
            t, y = verify_grid(audio, ann)
            x, v, times = windows(features(audio)[0], t, y)
            self.assertAlmostEqual(v[0], 0.045)
            self.assertEqual(times.tolist(), [0, 2, 4, 6])
            result = evaluate([(x, v, times)], [(x, v + 0.5, times)])
            self.assertAlmostEqual(result["threshold"], np.quantile(v, 0.1))
            self.assertIsNone(result["constant"]["recall20"])
            ann.write_text(ann.read_text().replace(";0.25;", ";0.5;"))
            with self.assertRaises(ValueError):
                verify_grid(audio, ann)
            (root / "splits/dev.txt").write_text("call_0\ncall_6\ncall_7")
            with self.assertRaises(ValueError):
                inventory(root)

    def test_tie(self):
        y = np.array([1, 0, 1, 1, 1])
        self.assertEqual(recall(y, np.ones(5), 0.1), 0.2)
        self.assertEqual(recall(y, y, 0.1), 1)


class TestTuning(unittest.TestCase):
    def test_tune_holdout_isolation(self):
        from allosat import context

        rng = np.random.default_rng(81)
        data = [(rng.normal(size=(8, 3)), rng.uniform(0, 0.9, 8), np.arange(8) * 2) for _ in range(9)]
        a, b = {}, {}
        test = data[6:]
        first = evaluate(data[:6], test, a)
        evaluate(data[:6], [(x, 1 - y, t) for x, y, t in test], b)
        assert a == b
        assert a["temporal"]["folds"] == 5
        assert first["slots"] == 6
        assert np.isclose(sum(first["weights"]["temporal"]), 2)
        assert first["contrasts"]["temporal"]["callMae"]["n"] == 3
        values = context(np.array([[2.0], [4.0], [10.0]]), [0, 2, 6])
        assert values[:, 1].tolist() == [2.0, 2.5, 10.0]
