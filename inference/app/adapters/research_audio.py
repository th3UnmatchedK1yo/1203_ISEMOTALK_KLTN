"""Frozen v2.2 audio decoding: match research extract_features.read_wave/resample.

SoundFile is primary; the research implementation explicitly uses FFmpeg for
containers SoundFile cannot decode. No alternative AI model or guessed feature.
"""
from __future__ import annotations
import math
from pathlib import Path
import numpy as np
from .base import ModelNotReady
from .. import audio


def decode_research_channels(path: Path, target: int = 16000) -> np.ndarray:
    try:
        import soundfile as sf
        from scipy.signal import resample_poly
    except ImportError as exc:
        raise ModelNotReady("Frozen waveform preprocessing requires soundfile and scipy") from exc
    try:
        x, sr = sf.read(path, dtype="float32", always_2d=True)
    except (RuntimeError, OSError):
        # This is the existing research decoder path for unsupported containers.
        info = audio.probe(path)
        x = audio.decode(path, target, info.channels).reshape(-1, info.channels)
        sr = target
    if not len(x) or not np.isfinite(x).all() or sr <= 0:
        raise audio.AudioError("Invalid research waveform")
    if sr != target:
        g = math.gcd(int(sr), target)
        x = resample_poly(x, target // g, int(sr) // g, axis=0).astype(np.float32)
    if not len(x) or not np.isfinite(x).all():
        raise audio.AudioError("Invalid resampled research waveform")
    return np.asarray(x, dtype=np.float32)
