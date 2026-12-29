import csv
import json
import tempfile
import unittest
from pathlib import Path

from scripts.study_schedule import schedule, write_kit
from scripts.study_summary import FIELDS, V3, interval95, summarize, verify_schedule


def sample(call="C1", extra=True, blank=""):
    answers = {k: sorted(v)[0] for k, v in FIELDS.items()}
    ref = dict(answers, windows=[[(1, 4)], [(8, 11)]], critical={0})
    rows = []
    for arm in "ABCD":
        cue = arm == "D" and extra
        x = (
            dict(
                turns=3,
                customers=1,
                unknown=1,
                text=1,
                unassigned_text=1,
                emotion=int(cue),
                extra_seconds=4 if cue else 0,
            )
            if arm in "CD"
            else None
        )
        at = 9 if cue else 2
        rows.append(
            dict(
                callId=call,
                rater="R" + arm,
                arm=arm,
                schema=V3,
                snapshot="1" * 64,
                provenance="mock",
                duration=20,
                seconds=15 if cue else 12,
                heardSeconds=10,
                answers=answers,
                exposure=x,
                noEvidence="unclear_role" if arm in blank else None,
                firstMarkerSeconds=None if arm in blank else 7,
                evidenceAt=None if arm in blank else at,
                markers=[] if arm in blank else [dict(heard=4, elapsed=7, at=at)],
            )
        )
    return rows, {call: ref}


class TrialV3(unittest.TestCase):
    def test_no_marker_is_a_miss_not_an_exclusion(self):
        cases = []
        s = summarize(*sample(blank="D"), cases)["mock"]
        d = s["arms"]["D"]
        self.assertEqual(s["matched_calls"], 1)
        self.assertEqual(s["median_paired_seconds_D_minus_C"], 3)
        self.assertEqual(s["recall_delta_D_minus_C"]["30"], -0.5)
        self.assertEqual(d["missed_critical_at_heard_seconds"]["30"], 1)
        self.assertEqual(d["without_marker"]["unclear_role"], 1)
        self.assertIsNone(d["marker_precision"])
        self.assertIsNone(d["median_first_marker_seconds"])
        self.assertEqual(d["final_hit_rate"], 0)
        self.assertEqual(cases[0]["critical_lost"], "1")
        self.assertNotIn("rater", cases[0])
        self.assertNotIn("snapshot", cases[0])

    def test_controls_and_no_mark_must_be_consistent(self):
        for change in [
            {"noEvidence": "unclear_role"},
            {"markers": []},
            {"exposure": None},
            {"heardSeconds": 0},
            {"noEvidence": "fake"},
        ]:
            rows, refs = sample()
            rows[-1].update(change)
            with self.assertRaises(ValueError):
                summarize(rows, refs)
        for key, value in [("text", 0), ("unknown", 0), ("emotion", 2), ("extra_seconds", -1)]:
            rows, refs = sample()
            rows[-1]["exposure"][key] = value
            with self.assertRaises(ValueError):
                summarize(rows, refs)

    def test_exposure_denominators_and_intervals(self):
        all_rows, refs = [], {}
        for i in range(7):
            rows, ref = sample(str(i), extra=i % 2 == 0, blank="D" if i == 0 else "")
            all_rows.extend(rows)
            if i != 6:
                refs.update(ref)
        s = summarize(all_rows, refs)["mock"]
        x = s["exposure"]
        self.assertEqual((x["added"], x["unchanged"], x["extended"], x["scored_added"]), (4, 3, 4, 3))
        self.assertEqual(x["fallback"], 7)
        self.assertEqual(x["budgets"]["30"]["added_delta"], -0.1667)
        self.assertEqual(x["time_ci"], [0, 3])
        self.assertEqual(x["budgets"]["30"]["recall_ci"], interval95([-0.5, 0, 0, 0, 0, 0]))
        self.assertIsNone(interval95([1, 1, 1, 1]))

    def test_kit_matches_schedule_and_never_overwrites(self):
        ids, raters = ["A1", "B1"], ["R1", "R2", "R3", "R4"]
        rows = list(schedule(ids, raters, 1203))
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "kit"
            write_kit(path, ids, raters, rows, 1203)
            trials = []
            for r in raters:
                record = json.loads((path / "assignments" / f"plan-{r}.json").read_text())
                self.assertEqual(record["rater"], r)
                trials.extend(dict(t, rater=r, schema=V3) for t in record["tasks"])
            verify_schedule(trials, path / "plan.csv")
            with (path / "gold.csv").open(encoding="utf-8-sig") as f:
                self.assertEqual([r["callId"] for r in csv.DictReader(f)], ids)
            with self.assertRaises(FileExistsError):
                write_kit(path, ids, raters, rows, 1203)
