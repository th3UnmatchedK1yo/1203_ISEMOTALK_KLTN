import unittest
from uuid import uuid4

from assist_report import report


def fixture(**overrides):
    record = dict(
        schema="isemotalk.assist.v1",
        policy="rules-v1",
        mode="replay",
        roleSource="unknown",
        fixture=False,
        sessionId=str(uuid4()),
        dropped=1,
        seconds=6,
        unfinished=0,
        delayMs=[500, 900],
        p50=500,
        p95=900,
        turns=[
            dict(
                id="t1",
                at=1,
                end=2,
                speaker="unknown",
                decision="ABSTAIN",
                conflict=False,
                predicted=None,
                confidence=None,
                human=None,
            ),
            dict(
                id="t2",
                at=3,
                end=4,
                speaker="unknown",
                decision="ABSTAIN",
                conflict=True,
                predicted=None,
                confidence=None,
                human="unclear",
            ),
        ],
        actions=[
            dict(id="t1", at=1, action="check", feedback=None),
            dict(id="t2", at=3, action="review", feedback=None),
        ],
    )
    return {**record, **overrides}


class TestReport(unittest.TestCase):
    def test_separate_missing_no_result_and_mock(self):
        a = fixture()
        b = fixture()
        b["actions"][0]["feedback"] = "useful"
        c = fixture(fixture=None, turns=[], actions=[], delayMs=[], p50=None, p95=None)
        data, queue = report([a, b, c, fixture(fixture=True), fixture(mode="host", roleSource="track")])
        self.assertEqual(len(data["cohorts"]), 4)
        r = data["cohorts"]["worker/replay/unknown"]
        self.assertEqual(r["feedback"]["usefulAmongRated"], 1)
        self.assertEqual(r["feedback"]["missing"], 1)
        self.assertEqual(r["feedback"]["shown"], 2)
        self.assertIsNone(r["byRule"]["repeat"]["usefulAmongRated"])
        self.assertTrue(queue[0]["secondOpinion"])
        self.assertFalse(queue[-1]["conflict"])
        self.assertEqual(r["p95Ms"], 900)
        self.assertNotIn(a["sessionId"], str(data))

    def test_reject_duplicate_or_invalid_session(self):
        a = fixture()
        for cases in (
            [a, a],
            [fixture(p50=901)],
            [fixture(mode="join")],
            [fixture(actions=[a["actions"][0]] * 2)],
        ):
            with self.assertRaises(ValueError):
                report(cases)
        a["turns"][1]["predicted"] = "sad"
        with self.assertRaises(ValueError):
            report([a])

    def test_separate_adoption_and_missed(self):
        row = fixture(policy="rules-v2", outcome="pending", missed=["t1"])
        for a in row["actions"]:
            a.update(adopted=None, confirmed=None)
        row["actions"][0].update(adopted=True, feedback="wrong", action="escalate")
        summary, q = report([row, fixture()])
        self.assertEqual(len(summary["cohorts"]), 2)
        r = summary["cohorts"]["worker/replay/unknown/rules-v2"]
        self.assertEqual(
            (r["used"], r["feedback"]["wrong"], r["missed"], r["outcomes"]["pending"]), (1, 1, 1, 1)
        )
        self.assertEqual(q[0]["turn"], "t1")
