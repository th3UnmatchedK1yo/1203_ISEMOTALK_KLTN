import unittest
from p3_batch import stereo_sensitivity


class StereoTests(unittest.TestCase):
    def test_opposite_maps_keep_inference_and_unknown_baseline(self):
        sample = dict(
            result=dict(speakerSource="channel", utterances=[{}, {}, {}]),
            clusters=[0, 1, 0],
            roles=["unknown"] * 3,
        )
        maps = stereo_sensitivity(sample, {"channelSplit": True})
        self.assertEqual(maps["leftCustomer"]["roles"], ["customer", "agent", "customer"])
        self.assertEqual(maps["rightCustomer"]["roles"], ["agent", "customer", "agent"])
        self.assertEqual(sample["roles"], ["unknown"] * 3)
        for v in maps.values():
            self.assertIs(v["result"], sample["result"])
        self.assertFalse(stereo_sensitivity(sample, {"channelSplit": False}))
        with self.assertRaises(ValueError):
            stereo_sensitivity(dict(sample, clusters=[-1, 0, 1]), {"channelSplit": True})
