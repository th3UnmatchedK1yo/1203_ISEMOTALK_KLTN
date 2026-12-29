import csv
import json
import wave
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.adapters.base import Segment
from app.benchmark import BenchService, PROFILES, benchmark, config, report, summarize
from app.service import InferenceService


def test_explicit_real_never_falls_back_to_mock():
    with patch("app.benchmark.Settings.load", return_value=config(True)):
        with pytest.raises(ValueError, match="verified"):
            config(False)


def test_reencode_removes_only_cached_features():
    svc = BenchService(config(True), SimpleNamespace(mock=False), None, None)
    segment = Segment(0, 3, "private", "customer", 0.9, 0.1, object(), "digest", 1.2)
    turns = [dict(_segment=segment, id="u1")]
    with patch.object(InferenceService, "_emotion_loaded", return_value={}) as predict:
        svc.profile = "asr"
        assert not svc._emotion_loaded(None, turns, 0)["predictions"]
        predict.assert_not_called()
        svc.profile = "shared"
        svc._emotion_loaded(None, turns, 0)
        assert predict.call_args.args[1][0]["_segment"] is segment
        svc.profile = "reencode"
        svc._emotion_loaded(None, turns, 0)
        assert predict.call_args.args[1][0]["_segment"] == replace(
            segment, audio_feature=None, clip_sha256=None
        )
        assert segment.audio_feature is not None
        with pytest.raises(RuntimeError, match="Missing shared"):
            svc._emotion_loaded(None, [dict(_segment=replace(segment, asr_conf=None))], 0)


def test_ratio_uses_total_audio_and_excludes_first_inference():
    def row(elapsed, duration):
        return dict(elapsed_ms=elapsed, audio_s=duration, asr_ms=100, ser_ms=None, peak_mib=None)

    samples = [row(9000, 2), row(1000, 2), row(2000, 8)]
    stat = summarize(samples)
    assert stat["rtf"] == pytest.approx(0.3)
    assert (stat["median_ms"], stat["p95_ms"], stat["first_ms"]) == (1500, 2000, 9000)
    assert stat["peak_mib"] is None and stat["ser_ms"] is None
    runs = {
        p: dict(
            samples=samples,
            inputs="a",
            asr="b",
            decisions="same",
            device="cpu",
            hardware="CPU",
            model=None,
            diarization="mock",
        )
        for p in PROFILES
    }
    runs["shared"]["decisions"] = "different"
    assert not report(runs, 2, 1, True, 0)["same_outputs"]
    runs["reencode"]["samples"] = [*samples[:2], dict(samples[2], audio_s=7)]
    with pytest.raises(ValueError, match="Mismatched audio"):
        report(runs, 2, 1, True, 0)
    runs["reencode"]["samples"] = samples
    runs["shared"]["asr"] = "other transcript"
    with pytest.raises(ValueError, match="Mismatched"):
        report(runs, 2, 1, True, 0)


def test_demo_writes_only_anonymous_measurements(tmp_path):
    path = tmp_path / "do-not-publish.wav"
    with wave.open(str(path), "wb") as f:
        f.setparams((1, 2, 16000, 0, "NONE", ""))
        f.writeframes(bytes(64000))
    out = tmp_path / "out"
    benchmark([path], out, demo=True, repeats=1, channel=0, timeout=45)
    result = json.loads((out / "benchmark.json").read_text())
    assert result["mode"] == "mock" and result["device"] == "cpu"
    assert result["same_outputs"] and set(result["profiles"]) == set(PROFILES)
    assert result["profiles"]["asr"]["ser_ms"] is None
    assert result["profiles"]["shared"]["ser_ms"] is not None
    with (out / "measurements.csv").open() as f:
        rows = list(csv.DictReader(f))
        assert len(rows) == 6
        assert all(
            set(x) == {"profile", "sample", "phase", "audio_s", "elapsed_ms", "asr_ms", "ser_ms", "peak_mib"}
            for x in rows
        )
    assert all("do-not-publish" not in f.read_text() for f in out.iterdir())
    with pytest.raises(ValueError, match="new output"):
        benchmark([path], out, demo=True, repeats=1, channel=0, timeout=45)


def test_recording_intervals_keep_repeats_together_and_gate_outputs():
    from app.benchmark import paired_intervals

    runs = {}
    for profile, factor in zip(PROFILES, (100, 150, 200), strict=True):
        warm = [dict(elapsed_ms=factor * duration, audio_s=duration) for duration in (1, 2, 3, 4, 5)]
        runs[profile] = dict(samples=[dict(elapsed_ms=9999, audio_s=1), *warm, *warm])
    assert paired_intervals(runs, 4, True) is None
    assert paired_intervals(runs, 5, True) == dict(extra_seconds=[180, 180], saving_pct=[25, 25])
    assert paired_intervals(runs, 5, False)["saving_pct"] is None


def test_cuda_guard_is_early(tmp_path):
    with pytest.raises(ValueError, match="CUDA is required"):
        benchmark(
            [tmp_path / "no.wav"],
            tmp_path / "out",
            demo=True,
            repeats=1,
            channel=0,
            timeout=1,
            require_cuda=True,
        )
