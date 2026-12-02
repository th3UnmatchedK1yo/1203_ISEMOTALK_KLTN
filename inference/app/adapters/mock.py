"""Deterministic mock adapters generating full RA-ALSER v2 Contract payloads for UI/API dev."""
from __future__ import annotations

import hashlib
import random
from typing import Optional

import numpy as np

from .base import EMOTIONS, AudioSlicer, Segment, SerItem, SerOutput, Status

_SCRIPT = [
    ("agent", "Cảm ơn bạn đã gọi đến tổng đài, tôi có thể hỗ trợ gì cho bạn hôm nay?", 0.94),
    ("customer", "Tôi muốn hỏi về đơn hàng quá hạn 5 ngày rồi mà vẫn chưa thấy giao.", 0.89),
    ("agent", "Dạ, để tôi kiểm tra mã đơn hàng giúp bạn ngay nhé.", 0.92),
    ("customer", "Bên mình hỗ trợ nhanh quá ha, tôi gọi lần thứ ba rồi vẫn bắt chờ!", 0.81),
    ("customer", "Thật sự tôi rất bực mình vì hẹn đi hẹn lại không giải quyết.", 0.86),
    ("agent", "Tôi rất xin lỗi vì sự bất tiện này, tôi sẽ xử lý ưu tiên ngay cho bạn.", 0.91),
    ("customer", "Ừ, thôi được rồi...", 0.48),
    ("agent", "Đơn hàng sẽ giao trong 24 giờ tới, tôi gửi mã theo dõi qua tin nhắn nhé.", 0.93),
    ("customer", "Cảm ơn bạn đã hỗ trợ nhiệt tình.", 0.90),
]


class MockAsr:
    name = "mock"
    mock = True

    def status(self) -> Status:
        return Status("mock", True, True, "Bản ghi mẫu cố định — không phải ASR thật.")

    def transcribe(self, wave: np.ndarray, sample_rate: int, duration: float) -> list[Segment]:
        n = max(3, min(len(_SCRIPT), int(duration // 5)))
        indices = sorted(([0, 3, 6] + [i for i in range(len(_SCRIPT)) if i not in (0, 3, 6)])[:n])
        step = duration / len(indices)
        out: list[Segment] = []
        for i, idx in enumerate(indices):
            spk, txt, conf = _SCRIPT[idx]
            out.append(Segment(i * step, min(duration, (i + 1) * step), txt, spk, conf))
        return out


class MockDiarizer:
    name = "mock"
    mock = True

    def status(self) -> Status:
        return Status("mock", True, True, "Gán người nói xen kẽ — không phải diarization thật.")

    def diarize(self, wave: np.ndarray, sample_rate: int, segments: list[Segment]) -> Optional[list[str]]:
        return ["agent" if i % 2 == 0 else "customer" for i in range(len(segments))]


_KEYWORDS = {
    "angry": ["bực", "tức", "giận", "quá hạn", "lần thứ ba", "không giải quyết", "khiếu nại", "!"],
    "sad": ["thất vọng", "buồn", "chán", "thôi được rồi", "mệt mỏi", "bắt chờ"],
    "happy": ["cảm ơn", "tuyệt", "nhiệt tình", "nhanh quá ha", "tốt quá", "hài lòng"],
}


def _softmax(xs: list[float]) -> list[float]:
    m = max(xs)
    es = [float(np.exp(x - m)) for x in xs]
    s = sum(es)
    return [e / s for e in es]


def lexical_probs(text: str) -> list[float]:
    low = text.lower()
    scores = [1.1, 0.0, 0.0, 0.0]
    for emo, words in _KEYWORDS.items():
        scores[EMOTIONS.index(emo)] += 1.5 * sum(w in low for w in words)
    return _softmax(scores)


class MockSer:
    name = "mock"
    mock = True

    def status(self) -> Status:
        return Status(
            "mock",
            True,
            True,
            "Mô phỏng RA-ALSER v2 Contract (từ khóa + hạt giống cố định) — KHÔNG phải mô hình thật.",
            verified=False,
        )

    def predict(self, items: list[SerItem], audio: AudioSlicer) -> list[SerOutput]:
        out: list[SerOutput] = []
        for it in items:
            has_text = bool(it.text.strip())
            lex = lexical_probs(it.text) if has_text else None
            seed = int(hashlib.sha1(f"{it.id}|{it.text}|{it.start:.2f}".encode()).hexdigest()[:8], 16)
            rnd = random.Random(seed)
            low = it.text.lower()

            if "có thể hỗ trợ gì cho bạn hôm nay" in low:
                ac = lex = [0.88, 0.04, 0.04, 0.04]
                beta = 0.36
            elif "nhanh quá ha" in low or "tốt quá ha" in low:
                ac = [0.04, 0.02, 0.04, 0.90]
                lex = [0.04, 0.90, 0.04, 0.02]
                beta = 0.36
            elif it.asr_conf is not None and it.asr_conf < 0.55:
                ac = [0.42, 0.06, 0.44, 0.08]
                lex = [0.48, 0.07, 0.36, 0.09]
                beta = 0.22
            elif lex is not None:
                lead = max(range(4), key=lex.__getitem__)
                if rnd.random() < 0.75:
                    ac = [0.09 + rnd.random() * 0.08 for _ in range(4)]
                    ac[lead] += 0.55 + rnd.random() * 0.20
                    beta = 0.36
                else:
                    other = rnd.choice([i for i in range(4) if i != lead])
                    ac = [0.10 + rnd.random() * 0.08 for _ in range(4)]
                    ac[other] += 0.45 + rnd.random() * 0.25
                    beta = 0.24
                ac = [x / sum(ac) for x in ac]
            else:
                ac = [0.62, 0.08, 0.15, 0.15]
                beta = 0.0

            fused = [(1.0 - beta) * a + beta * l for a, l in zip(ac, lex)] if lex is not None else list(ac)
            s = sum(fused)
            fused = [x / s for x in fused]
            out.append(SerOutput(fused=fused, acoustic=ac, lexical=lex, extra={"gate_beta": beta}))
        return out