from types import SimpleNamespace

import numpy as np
from app.mono_roles import cluster, orient


def test_consistent_anchors_only():
    assert orient([1, 0, -1], ["vâng", "Bên em xin chào", "ừ"]) == ["customer", "agent", "unknown"]
    assert orient([0, 1], ["a", "b"]) == ["unknown"] * 2
    assert orient([0, 1], ["Bên em", "Bên em"]) == ["unknown"] * 2
    assert orient([0, 0], ["Bên em", "tôi gọi để hỏi"]) == ["unknown"] * 2


def test_clustering_two_spectra_rejects_silence():
    x = np.arange(16000) / 16000
    wave = np.concatenate([np.sin(2 * np.pi * f * x) for f in [210, 430, 210, 430]])
    ts = [SimpleNamespace(start=i, end=i + 1) for i in range(4)]
    labels = cluster(wave, 16000, ts)
    assert set(labels) == {0, 1} and labels[0] == labels[2]
    assert cluster(wave * 0, 16000, ts) == [-1] * 4
