import tempfile
import unittest
from pathlib import Path
import wave

import numpy as np
import torch

import transfer_fr as fr
import transfer_audit as audit
import transfer_vi as vi


class TransferTests(unittest.TestCase):
    def test_mask_and_timeline(self):
        x = np.repeat(np.array([1000, 0, 2000], np.int16), 16000)
        clips, target = fr.windows(x, x.repeat(2), np.arange(24) / 24)
        self.assertEqual(clips.shape, (2, 32000))
        np.testing.assert_allclose(target, [3.5 / 24, 19.5 / 24])
        with self.assertRaises(ValueError):
            fr.windows(x, x, np.arange(24) / 24)

    def test_fr_probe(self):
        rng = np.random.default_rng(5)
        data = [(rng.normal(size=(30, 256)).astype(np.float32), rng.random(30)) for _ in range(4)]
        m, w, mu, sd = fr.probe(data[:2], data[2:], "cpu")
        self.assertTrue(np.isfinite(m["frozen"]["mae"]))
        self.assertEqual(len(w), 4)
        self.assertTrue((sd > 0).all())
        np.testing.assert_allclose(mu.numpy(), np.vstack([x for x, _ in data[:2]]).mean(0), atol=1e-6)

    def test_fr_grid_and_audit(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            wav = path / "a.wav"
            ann = path / "a.csv"
            with wave.open(str(wav), "wb") as f:
                f.setparams((1, 2, 8000, 0, "NONE", "NONE"))
                f.writeframes(np.ones(16000, dtype="<i2").tobytes())
            ann.write_text("name;timestep;satisfaction\n" + "".join(f"a;{i / 4};0.4\n" for i in range(1, 9)))
            self.assertEqual(len(fr.verify_grid(wav, ann)[1]), 8)
            self.assertEqual(len(fr.decode(wav, 16000)), 32000)
            ann.write_text("Season,Episode,Emotion,Split,Text\n1,2,joy,train,private\n1,2,sad,dev,x\n")
            m = audit.audit(path)
            self.assertEqual(m["checks"]["readable"], 1)
            self.assertEqual(m["multiSplitEpisodes"], 1)
            self.assertNotIn("private", str(m))
            self.assertFalse(m["trainingEligible"])

    def test_matched_training(self):
        ids = np.arange(40)
        y = np.arange(120) % 4
        s = list(vi.schedule(ids, ids + 40, ids + 80, y, 13, steps=3))
        for a, b in s:
            np.testing.assert_array_equal(y[a], y[b])
            np.testing.assert_array_equal(a[:70], b[:70])
            self.assertTrue((a < 80).all() and (b[70:] >= 80).all())
        x = torch.randn(120, 7, 1024)
        m = vi.ra.UniHead("pw_top3_audio")
        before = m.layer_weights.detach().clone()
        vi.adapt(m, x, torch.tensor(y), [b for _, b in s], 13)
        self.assertFalse(torch.equal(before, m.layer_weights))
        self.assertFalse(m.training)

    def test_exact_fallback(self):
        models = (vi.ra.UniHead("pw_top3_audio"), vi.ra.UniHead("phobert_seg_text"), vi.ra.ConvexGate())
        for model in models:
            model.eval()
        x = torch.randn(8, 7, 1024)
        inputs = (x, torch.randn(8, 768), np.zeros((8, 4), np.float32), np.zeros(8, bool))
        pred = vi.predict(models, dict(T_a=2, T_t=3, T_fuse=0.5), inputs, np.arange(8))
        np.testing.assert_allclose(pred, torch.softmax(models[0](x) / 2, dim=1).detach().numpy(), atol=1e-6)
