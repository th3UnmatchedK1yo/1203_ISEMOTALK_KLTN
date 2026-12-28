import unittest

from scripts.study_summary import FIELDS, validate


class StudySummaryTests(unittest.TestCase):
    def test_audio_only_requires_recorded_playback(self):
        trial = dict(schema='isemotalk.trial.v1', callId='demo', rater='R01',
                     provenance='mock', seconds=10, duration=8, firstMarkerSeconds=1,
                     evidenceAt=0, answers={k: sorted(v)[0] for k, v in FIELDS.items()})
        with self.assertRaisesRegex(ValueError, 'requires playback'):
            validate(dict(trial, arm='A', heardSeconds=0))
        validate(dict(trial, arm='A', heardSeconds=1))
        for arm in ('B', 'C'):
            validate(dict(trial, arm=arm, heardSeconds=0))
