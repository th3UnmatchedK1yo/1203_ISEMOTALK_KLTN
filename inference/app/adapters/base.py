"""Adapter contracts & RA-ALSER v2 probability/reliability/conformal helpers."""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Callable, Optional, Protocol, Sequence

import numpy as np

EMOTIONS = ("neutral", "happy", "sad", "angry")
_EPS = 1e-12


class ModelNotReady(Exception):
    """Requested real model is not ready (missing checkpoint, unverified, or missing deps)."""


def slice_bounds(length: int, start: float, end: float, duration: float, sr: int) -> tuple[int, int]:
    if length <= 0:
        raise ModelNotReady("Empty audio")
    i0 = min(length - 1, round(max(0.0, start) * sr))
    i1 = min(length, max(i0 + 1, round(min(end, duration) * sr)))
    min_len = int(0.3 * sr)
    if i1 - i0 < min_len:
        pad = (min_len - (i1 - i0)) // 2 + 1
        i0, i1 = max(0, i0 - pad), min(length, i1 + pad)
    return i0, max(i1, i0 + 1)


@dataclass
class Status:
    adapter: str
    ready: bool
    mock: bool
    detail: str
    verified: Optional[bool] = None

    def to_dict(self) -> dict:
        d = {"adapter": self.adapter, "ready": self.ready, "mock": self.mock, "detail": self.detail}
        if self.verified is not None:
            d["verified"] = self.verified
        return d


@dataclass
class Segment:
    start: float
    end: float
    text: str
    speaker: Optional[str] = None
    asr_conf: Optional[float] = None
    low_conf_ratio: Optional[float] = None
    audio_feature: Optional[np.ndarray] = field(default=None, repr=False)
    clip_sha256: Optional[str] = None
    asr_log_word_count: Optional[float] = None


@dataclass
class SerItem:
    id: str
    start: float
    end: float
    text: str
    speaker: str
    asr_conf: Optional[float] = None
    low_conf_ratio: Optional[float] = None
    audio_feature: Optional[np.ndarray] = field(default=None, repr=False)
    clip_sha256: Optional[str] = None
    asr_log_word_count: Optional[float] = None


@dataclass
class SerOutput:
    """Class-probability vectors in canonical EMOTIONS order plus RA-ALSER v2 metadata."""

    fused: Sequence[float]
    acoustic: Optional[Sequence[float]] = None
    lexical: Optional[Sequence[float]] = None
    extra: dict = field(default_factory=dict)


AudioSlicer = Callable[[float, float, str], np.ndarray]


class AsrAdapter(Protocol):
    name: str
    mock: bool

    def status(self) -> Status: ...
    def transcribe(self, wave: np.ndarray, sample_rate: int, duration: float) -> list[Segment]: ...


class DiarizerAdapter(Protocol):
    name: str
    mock: bool

    def status(self) -> Status: ...
    def diarize(self, wave: np.ndarray, sample_rate: int, segments: list[Segment]) -> Optional[list[str]]: ...


class SerAdapter(Protocol):
    name: str
    mock: bool

    def status(self) -> Status: ...
    def predict(self, items: list[SerItem], audio: AudioSlicer) -> list[SerOutput]: ...


def normalize_probs(p: Sequence[float], what: str = "probabilities") -> list[float]:
    arr = [float(x) for x in p]
    if len(arr) != len(EMOTIONS) or any(not math.isfinite(x) or x < 0 for x in arr):
        raise ValueError(f"{what} must be {len(EMOTIONS)} finite non-negative numbers, got {arr!r}")
    total = sum(arr)
    if not math.isfinite(total) or total <= 0:
        raise ValueError(f"{what} sum to zero")
    return [x / total for x in arr]


def to_prediction(p: Sequence[float]) -> dict:
    probs = normalize_probs(p)
    i = max(range(len(probs)), key=probs.__getitem__)
    return {
        "emotion": EMOTIONS[i],
        "confidence": round(probs[i], 4),
        "probs": dict(zip(EMOTIONS, probs)),
    }


def compute_jsd_base2(pa: Sequence[float], pt: Sequence[float]) -> float:
    a = np.clip(normalize_probs(pa, "acoustic"), _EPS, 1.0)
    t = np.clip(normalize_probs(pt, "lexical"), _EPS, 1.0)
    m = 0.5 * (a + t)
    jsd = 0.5 * float(np.sum(a * np.log2(a / m)) + np.sum(t * np.log2(t / m)))
    return float(np.clip(jsd, 0.0, 1.0))


def compute_lac_conformal_set(probs: Sequence[float], q_hat: float = 0.78) -> list[str]:
    p = normalize_probs(probs, "fused")
    if not math.isfinite(q_hat) or not 0 <= q_hat <= 1:
        raise ValueError("q_hat must be finite in [0, 1]")
    threshold = 1.0 - float(q_hat)
    order = sorted(range(len(EMOTIONS)), key=lambda i: (-p[i], i))
    cset = [EMOTIONS[i] for i in order if p[i] >= threshold]
    return cset


def _optional_unit(value, name: str) -> Optional[float]:
    if value is None:
        return None
    v = float(value)
    if not math.isfinite(v) or not 0.0 <= v <= 1.0:
        raise ValueError(f"{name} must be finite in [0, 1]")
    return v


def enrich_prediction(
    item: SerItem,
    out: SerOutput,
    *,
    lac_qhat: float = 0.78,
    conflict_threshold: float = 0.25,
    mock: bool = False,
) -> dict:
    """Contract v2. Only MOCK may use illustrative gate/reliability/LAC defaults.

    Web conflict is explicitly base-2 JSD of the exposed modality vectors.
    A missing real decision or calibration never becomes AUTO_ACCEPT.
    """
    extra = out.extra or {}
    has_text = bool(item.text.strip()) and out.lexical is not None
    fused_p = normalize_probs(out.fused, "fused")
    ac_pred = to_prediction(out.acoustic) if out.acoustic is not None else None
    lx_pred = to_prediction(out.lexical) if has_text else None
    fu_pred = to_prediction(fused_p)
    jsd = compute_jsd_base2(out.acoustic, out.lexical) if ac_pred is not None and has_text else None
    asr = _optional_unit(extra.get("asr_conf", item.asr_conf), "asr_conf") if item.text.strip() else None
    gate = _optional_unit(extra.get("gate_beta"), "gate_beta")
    rel = _optional_unit(extra.get("reliability_score"), "reliability_score")
    cset = extra.get("conformal_set")
    decision = extra.get("decision")
    reason = extra.get("abstain_reason")
    conflict = bool(jsd is not None and jsd >= conflict_threshold)
    if not mock and "conflict_alert" in extra:
        # Frozen v2.2 carries its exact strict-threshold decision. JSD remains
        # recomputed from the exposed distributions for the public API.
        flag = extra["conflict_alert"]
        if type(flag) is not bool or (flag and jsd is None):
            raise ValueError("Invalid frozen conflict alert")
        if jsd is not None and abs(jsd - 0.25) > 1e-6 and flag != (jsd > 0.25):
            raise ValueError("Frozen conflict alert inconsistent with modality evidence")
        conflict = flag
    if mock:
        if gate is None:
            gate = 0.35 if has_text else 0.0
        if rel is None:
            sp = sorted(fused_p, reverse=True)
            margin = sp[0] - sp[1]
            rel = 0.8 * margin + 0.2 * (asr or 0.0) if has_text else margin
        if cset is None:
            cset = compute_lac_conformal_set(fused_p, lac_qhat)
        if decision is None:
            decision = "AUTO_ACCEPT" if len(cset) == 1 else "ABSTAIN"
    if cset is not None:
        if isinstance(cset, (str, bytes, dict)):
            raise ValueError("conformal_set must contain emotion labels")
        cset = list(cset)
        if any(e not in EMOTIONS for e in cset) or len(set(cset)) != len(cset):
            raise ValueError("Invalid conformal_set labels")
    if cset is not None and len(cset) == 1 and cset[0] != fu_pred["emotion"]:
        raise ValueError("LAC singleton does not match fused argmax")
    if reason is not None and not isinstance(reason, str):
        raise ValueError("abstain_reason must be a string")
    if decision not in (None, "AUTO_ACCEPT", "ABSTAIN"):
        raise ValueError("Invalid selective decision")
    complete = gate is not None and rel is not None and cset is not None and decision is not None
    if not mock and not complete:
        decision, reason = "ABSTAIN", "MODEL_METADATA_UNAVAILABLE"
    elif cset is None or len(cset) != 1:
        decision = "ABSTAIN"
        if cset == []:
            reason = "CONFORMAL_EMPTY"
    if decision == "ABSTAIN" and not reason:
        if mock and conflict:
            reason = "CONFORMAL_AMBIGUOUS_AND_MODAL_CONFLICT" if cset and len(cset) > 1 else "MODAL_CONFLICT"
        elif mock and asr is not None and asr < 0.55:
            reason = "LOW_ASR_CONFIDENCE"
        elif cset is not None and len(cset) > 1:
            reason = "CONFORMAL_AMBIGUOUS"
        else:
            reason = "MODEL_ABSTAIN"
    return {
        "id": item.id,
        "acoustic": ac_pred,
        "lexical": lx_pred,
        "fused": fu_pred,
        "gateBeta": gate,
        "jsdCrossModal": jsd,
        "jsdBasis": "base2_exposed_modalities" if jsd is not None else None,
        "asrConf": asr,
        "reliabilityScore": rel,
        "conformalSet": cset,
        "decision": decision,
        "abstainReason": reason if decision == "ABSTAIN" else None,
        "conflictAlert": conflict,
        "metadataStatus": "mock" if mock else "complete" if complete else "incomplete",
    }
