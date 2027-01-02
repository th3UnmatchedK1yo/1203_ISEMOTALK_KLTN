import unittest
import numpy as np
import p1_dev as p


class CalibrationTests(unittest.TestCase):
    def test_pairs(self):
        a = dict(
            split="dev",
            dataset="visec",
            uid="u",
            label_id="2",
            speaker_id="s",
            asr_text="",
            condition="clean",
        )
        b = dict(a, condition=p.VIEWS[1])
        self.assertEqual(p.paired([b, a], 1)["clean"], [("s", 2, 1, False)])
        for rows in (
            [a],
            [a, b, a],
            [a, dict(b, label_id="0")],
            [a, b, dict(a, split="train")],
            [a, b, dict(a, split="test")],
        ):
            with self.assertRaises(ValueError):
                p.paired(rows, 1)

    def test_disjoint(self):
        s = np.repeat(list("abcdefghi"), 3)
        seen = np.zeros(len(s), int)
        for train, cal, val in p.folds(s):
            self.assertFalse(set(s[train]) & set(s[cal]))
            self.assertFalse(set(s[val]) & set(s[train | cal]))
            seen += val
        self.assertTrue((seen == 1).all())

    def test_fallback_and_quantile(self):
        z = np.array([[3, 1, 2, 1]] * 4)
        h = np.zeros(4, bool)
        prob = p.probs(z, h, 2)
        np.testing.assert_array_equal(prob, p.probs(z, h, 1))
        self.assertEqual(p.quantile(prob, np.arange(4), 0.1), 1)
        self.assertAlmostEqual(p.quantile(prob, np.arange(4), 0.2), 1 - prob.min())

    def test_policy(self):
        prob = np.array(
            [[0.4, 0.4, 0.1, 0.1], [0.4, 0.4, 0.1, 0.1], [0.3, 0.1, 0.5, 0.1], [0.1, 0.1, 0.1, 0.7]]
        )
        m = p.metrics(prob, np.arange(4), np.array([False, True, False, True]), 0.75)
        self.assertEqual((m["quiet"], m["risk"], m["riskNonnegative"], m["auto"]), (1, 2, 1, 1))

    def test_paired_sweep(self):
        z = np.random.default_rng(11).normal(size=(40, 4))
        h = np.arange(40) % 3 > 0
        d = {k: (z, h, ~h) for k in p.VIEWS}
        rows = list(p.sweep(d, np.arange(40) % 4, np.arange(40).astype(str), 0.95, 0.78))
        self.assertEqual(len(rows), 18)
        for *_, m in rows:
            self.assertEqual(m["auto"] + m["risk"] + m["quiet"], 40)
            self.assertEqual(m["uar"], rows[0][-1]["uar"])
