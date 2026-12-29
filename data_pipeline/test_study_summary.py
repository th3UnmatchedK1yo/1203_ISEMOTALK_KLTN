import unittest

from scripts.study_summary import FIELDS, validate


class StudySummaryTests(unittest.TestCase):
    def test_audio_only_requires_recorded_playback(self):
        trial = dict(
            schema="isemotalk.trial.v1",
            callId="demo",
            rater="R01",
            provenance="mock",
            seconds=10,
            duration=8,
            firstMarkerSeconds=1,
            evidenceAt=0,
            answers={k: sorted(v)[0] for k, v in FIELDS.items()},
        )
        with self.assertRaisesRegex(ValueError, "requires playback"):
            validate(dict(trial, arm="A", heardSeconds=0))
        validate(dict(trial, arm="A", heardSeconds=1))
        for arm in ("B", "C"):
            validate(dict(trial, arm=arm, heardSeconds=0))


class EvidenceStudyTests(unittest.TestCase):
    def setUp(self):
        from scripts.study_summary import intervals, summarize, V2

        self.compare = summarize
        answers = {k: sorted(v)[0] for k, v in FIELDS.items()}
        self.gold = {"K1": dict(answers, windows=intervals("30-34|15-16;45-48"))}
        self.rows = [
            dict(
                schema=V2,
                arm=arm,
                callId="K1",
                rater="R" + arm,
                snapshot="a" * 64,
                provenance="mock",
                seconds=50,
                duration=60,
                heardSeconds=25,
                firstMarkerSeconds=7,
                evidenceAt=5,
                answers=answers,
                markers=[dict(at=5, elapsed=7, heard=4)],
            )
            for arm in "ABCD"
        ]

    def test_wrong_marker_with_correct_answers_and_alternatives(self):
        d = self.rows[-1]
        d["markers"].extend([dict(at=15, elapsed=10, heard=6), dict(at=32, elapsed=18, heard=12)])
        d.update(evidenceAt=32, seconds=40)
        out = self.compare(self.rows, self.gold)["mock"]
        self.assertEqual(out["arms"]["C"]["final_hit_rate"], 0)
        self.assertEqual(out["arms"]["D"]["final_hit_rate"], 1)
        self.assertEqual(out["arms"]["D"]["median_first_correct_seconds"], 10)
        self.assertEqual(out["recall_delta_D_minus_C"]["5"], 0)
        self.assertEqual(out["recall_delta_D_minus_C"]["15"], 0.5)
        self.assertEqual(out["gained_final_hits"], 1)
        self.assertEqual(out["median_paired_seconds_D_minus_C"], -10)

    def test_missing_refs_and_incomplete_calls_are_not_zeroes(self):
        self.assertIsNone(self.compare(self.rows, {})["mock"]["arms"]["D"]["final_hit_rate"])
        out = self.compare(self.rows[:-1], self.gold)["mock"]
        self.assertIsNone(out["median_paired_seconds_D_minus_C"])
        self.assertEqual(out["matched_calls"], 0)
        self.assertIsNone(out["median_paired_time_reduction_pct"])
        self.assertIsNone(out["arms"]["D"]["missed_critical_at_heard_seconds"]["30"])

    def test_same_recall_can_hide_a_lost_critical_event(self):
        self.gold["K1"]["critical"] = {0}
        self.rows[2].update(evidenceAt=30, markers=[dict(at=30, elapsed=7, heard=4)])
        self.rows[3].update(
            evidenceAt=46,
            seconds=55,
            markers=[
                dict(at=45, elapsed=7, heard=6),
                dict(at=46, elapsed=9, heard=8),
            ],
        )
        out = self.compare(self.rows, self.gold)["mock"]
        self.assertEqual(out["reference_events"], 2)
        self.assertEqual(out["critical_events"], 1)
        self.assertEqual(out["recall_delta_D_minus_C"]["10"], 0)
        self.assertEqual(
            out["paired_events_at_heard_seconds"]["10"], dict(gained=1, lost=1, both=0, neither=0)
        )
        self.assertEqual(out["paired_events_at_heard_seconds"]["5"]["gained"], 0)
        self.assertEqual(out["arms"]["D"]["missed_critical_at_heard_seconds"]["10"], 1)
        self.assertEqual(out["arms"]["C"]["missed_critical_at_heard_seconds"]["10"], 0)
        self.assertEqual(out["median_paired_time_reduction_pct"], -10)

    def test_critical_event_numbers_reference_groups_not_alternatives(self):
        import csv
        import tempfile
        from pathlib import Path
        from scripts.study_summary import read_gold

        with tempfile.TemporaryDirectory() as root:
            path = Path(root, "gold.csv")
            for value in ("0", "1;1", "3", "other", "1;2", ""):
                with path.open("w", newline="", encoding="utf-8") as f:
                    writer = csv.writer(f)
                    writer.writerow(["callId", *FIELDS, "evidence", "critical_events"])
                    writer.writerow(["K1", *self.rows[0]["answers"].values(), "3-5|12-15;20-22", value])
                if value in ("1;2", ""):
                    self.assertEqual(read_gold(path)["K1"]["critical"], {0, 1} if value else set())
                else:
                    with self.assertRaises(ValueError):
                        read_gold(path)

    def test_net_gain_may_hide_loss_on_the_same_call(self):
        from scripts.study_summary import intervals

        self.gold["K1"].update(windows=intervals("1-3;10-13;20-23;30-33"), critical={0, 1})
        c, d = self.rows[2:]
        c.update(evidenceAt=1, markers=[dict(at=1, elapsed=7, heard=4)])
        d.update(evidenceAt=31, markers=[
            dict(at=10, elapsed=7, heard=4),
            dict(at=11, elapsed=8, heard=5),
            dict(at=31, elapsed=16, heard=12),
        ])
        report = self.compare(self.rows, self.gold)["mock"]
        by_budget = report["paired_calls_at_heard_seconds"]
        self.assertEqual(by_budget["10"]["equal"], 1)
        self.assertEqual(by_budget["10"]["more_with_critical_loss"], 0)
        self.assertEqual(report["recall_delta_D_minus_C"]["30"], 0.25)
        self.assertEqual(by_budget["30"], dict(
            more=1, fewer=0, equal=0, critical_calls=1, lost_critical_calls=1,
            gained_critical_calls=1, more_with_critical_loss=1,
        ))
        self.assertEqual(self.compare(self.rows, {})["mock"]["paired_calls_at_heard_seconds"]["30"]["equal"], 0)

    def test_paired_calls_count_only_complete_pairs_with_reference_windows(self):
        extra = [dict(row, callId="K2") for row in self.rows]
        extra[2].update(evidenceAt=30, markers=[dict(at=30, elapsed=7, heard=4)])
        gold = dict(self.gold, K2=self.gold["K1"])
        rows = self.rows + extra + [dict(self.rows[0], callId="K3")]
        counts = self.compare(rows, gold)["mock"]["paired_calls_at_heard_seconds"]["30"]
        self.assertEqual((counts["more"], counts["equal"], counts["fewer"]), (0, 1, 1))
        self.assertEqual(counts["critical_calls"], 0)

    def test_invalid_experiments(self):
        for change in [
            dict(schema="isemotalk.trial.v1"),
            dict(snapshot="b" * 64),
            dict(rater="RA"),
            dict(arm="A"),
            dict(evidenceAt=12),
            dict(heardSeconds=1),
            dict(provenance="real"),
        ]:
            with self.assertRaises(ValueError):
                self.compare(self.rows[:3] + [dict(self.rows[3], **change)], self.gold)

    def test_invalid_gold(self):
        from scripts.study_summary import intervals

        for text in ("5-3", "2-5;4-6", "nan-7", "5-inf"):
            with self.assertRaises(ValueError):
                intervals(text)
        self.gold["K1"]["windows"] = intervals("59-63")
        with self.assertRaises(ValueError):
            self.compare(self.rows, self.gold)


class RotationTests(unittest.TestCase):
    def test_every_recording_is_heard_once_per_arm_by_different_people(self):
        from scripts.study_schedule import schedule
        from collections import Counter

        calls = [f"C{i}" for i in range(12)]
        raters = [f"R{i}" for i in range(6)]
        records = list(schedule(calls, raters, 8))
        self.assertEqual(records, list(schedule(calls, raters, 8)))
        self.assertEqual(len(records), 48)
        self.assertEqual(len({(r, c) for r, _, c, _ in records}), 48)
        self.assertEqual(set(Counter((r, a) for r, _, _, a in records).values()), {2})
        for call in calls:
            self.assertEqual({a for _, _, c, a in records if c == call}, set("ABCD"))
        with self.assertRaises(ValueError):
            list(schedule(calls, raters[:3], 8))

    def test_assignment_file_checks_missing_and_wrong_trials(self):
        import tempfile
        from pathlib import Path
        from scripts.study_summary import verify_schedule

        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / "plan.csv"
            f.write_text("rater,order,callId,arm\nRM,1,CA,A\n", encoding="utf-8")
            verify_schedule([dict(rater="RM", callId="CA", arm="A")], f)
            with self.assertRaisesRegex(ValueError, "four distinct"):
                verify_schedule([dict(schema="isemotalk.trial.v2", rater="RM", callId="CA", arm="A")], f)
            for bad in [[], [dict(rater="RM", callId="CA", arm="B")]]:
                with self.assertRaises(ValueError):
                    verify_schedule(bad, f)

    def test_legacy_and_current_trials_stay_separate(self):
        from scripts.study_summary import summarize, V1

        trial = dict(
            schema=V1,
            callId="demo",
            provenance="mock",
            seconds=10,
            duration=8,
            firstMarkerSeconds=1,
            heardSeconds=2,
            evidenceAt=1,
            answers={k: sorted(v)[0] for k, v in FIELDS.items()},
        )
        report = summarize([dict(trial, arm=k, rater="R" + k) for k in "ABC"], {})["mock"]
        self.assertEqual(report["matched_calls"], 1)
        self.assertNotIn("D", report["arms"])
