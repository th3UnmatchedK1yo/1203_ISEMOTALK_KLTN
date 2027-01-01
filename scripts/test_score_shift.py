import unittest
from score_shift import score


class TestShift(unittest.TestCase):
    def setUp(self):
        self.key = dict(
            study="a" * 64, roleSource="worker", calls=[dict(id=i, duration=90) for i in ["a", "b"]]
        )
        self.gold = {
            "a": dict(windows=[[(0, 2), (5, 6)], [(12, 15)]], critical={1}),
            "b": dict(windows=[[(0, 8)]], critical=set()),
        }
        self.rows = [
            dict(
                schema="isemotalk.shift.v1",
                study="a" * 64,
                roleSource="worker",
                arm=k,
                rater=k,
                seconds=1800,
                visited=1,
                markers=[dict(id="a", at=v, elapsed=j + 2) for j, v in enumerate(points)],
            )
            for k, points in [("C", [13]), ("D", [1, 5.5, 6])]
        ]

    def test_whole_pool_no_double_count(self):
        r = score(self.key, self.gold, self.rows)
        self.assertEqual([r[k] for k in ["net", "added", "criticalLost"]], [0, 1, 1])
        self.assertEqual([r["arms"]["D"][k] for k in ["missed", "duplicates", "unmatched"]], [2, 1, 1])
        self.assertAlmostEqual(r["arms"]["C"]["recall"], 1 / 3)

    def test_invalid(self):
        for field, v in [
            ("rater", "d"),
            ("visited", 0),
            ("seconds", 900),
            ("seconds", 1801),
            ("study", "e" * 64),
            ("markers", [dict(id="a", at=1, elapsed=1800)]),
        ]:
            with self.assertRaises(ValueError):
                score(self.key, self.gold, [{**self.rows[0], field: v}, self.rows[1]])
