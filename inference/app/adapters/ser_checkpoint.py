"""Adapter for verified RA-ALSER v2 trained checkpoints."""
from __future__ import annotations

import hashlib
import importlib
import inspect
import json
import os
import importlib.util
import sys
import threading
from pathlib import Path
from typing import Optional

from .base import EMOTIONS, AudioSlicer, ModelNotReady, SerItem, SerOutput, Status


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def verification_path(config_path: Path) -> Path:
    return config_path.with_name("verification.json")


def read_verification(config_path: Path, factory: Optional[str] = None) -> tuple[bool, str]:
    if factory == "app.adapters.ra_alser_v2_2:load_ra_alser_v2_2":
        if config_path.name != "backbone_manifest.json":
            return False, "Frozen factory requires backbone_manifest.json"
        try:
            from .ra_alser_v2_2 import verify_frozen_bundle_dir
        except ImportError:
            return False, "Frozen candidate dependencies unavailable"
        return verify_frozen_bundle_dir(config_path.parent)
    vp = verification_path(config_path)
    if not vp.is_file():
        return False, "chưa có verification.json — chạy: python -m app.verify --manifest <tệp.jsonl>"
    try:
        v = json.loads(vp.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return False, "verification.json bị hỏng"
    if not isinstance(v, dict) or v.get("verified") is not True:
        return False, "xác minh không đạt"
    if v.get("configSha256") != sha256_file(config_path):
        return False, "cấu hình đã thay đổi sau lần xác minh — chạy lại python -m app.verify"
    if factory is not None and v.get("factory") != factory:
        return False, "factory không khớp lần xác minh"
    return True, f"đã xác minh (macro-F1 {v.get('macroF1')}, n={v.get('n')})"


class CheckpointSer:
    name = "checkpoint"
    mock = False

    def __init__(self, factory: str, config_path: str, allow_unverified: bool = False) -> None:
        self.factory = factory
        self.config_path = Path(config_path) if config_path else None
        self.allow_unverified = allow_unverified
        self._model = None
        self._accepts_asr_conf = False
        self._accepts_quality_cache = False
        self._accepts_log_word_count = False
        self._labels: list[str] = list(EMOTIONS)
        self._lock = threading.Lock()

    def _problem(self) -> Optional[str]:
        if not self.factory or ":" not in self.factory:
            return 'Chưa cấu hình ISEMO_SER_FACTORY (dạng "module:function").'
        if self.config_path is None or not self.config_path.is_file():
            return f"Không thấy tệp cấu hình ISEMO_SER_CONFIG ({self.config_path or 'chưa đặt'})."
        return None

    def status(self) -> Status:
        problem = self._problem()
        if problem:
            return Status(self.name, False, False, problem, verified=False)
        if self.factory == "app.adapters.ra_alser_v2_2:load_ra_alser_v2_2":
            if os.environ.get("ISEMO_RA_SERVING_CANDIDATE") != "1":
                return Status(self.name, False, False, "Frozen serving candidate disabled pending parity", verified=False)
            if any(importlib.util.find_spec(m) is None for m in ("torch", "transformers", "py_vncorenlp")):
                return Status(self.name, False, False, "Frozen candidate dependencies unavailable", verified=False)
        ok, why = read_verification(self.config_path, self.factory)
        if not ok and (not self.allow_unverified or self.factory == "app.adapters.ra_alser_v2_2:load_ra_alser_v2_2"):
            return Status(self.name, False, False, f"Checkpoint chưa được xác minh: {why}", verified=False)
        suffix = "" if ok else f" (BỎ QUA xác minh: {why})"
        return Status(self.name, True, False, f"{self.factory}{suffix}", verified=ok)

    def _load(self):
        if self._model is not None:
            return self._model
        st = self.status()
        if not st.ready:
            raise ModelNotReady(st.detail)
        module_name, _, func_name = self.factory.partition(":")
        try:
            cfg = json.loads(self.config_path.read_text(encoding="utf-8"))
            cfg.setdefault("_config_dir", str(self.config_path.parent))
            if self.factory != "app.adapters.ra_alser_v2_2:load_ra_alser_v2_2" and cfg["_config_dir"] not in sys.path:
                sys.path.insert(0, cfg["_config_dir"])
            model = getattr(importlib.import_module(module_name), func_name)(cfg)
        except Exception as e:
            raise ModelNotReady(f"Không nạp được mô hình SER qua {self.factory}: {e}") from e
        pred_fn = getattr(model, "predict", None)
        if not callable(pred_fn):
            raise ModelNotReady(f"{self.factory} phải trả về đối tượng có phương thức predict(waveform, text, speaker).")
        sig = inspect.signature(pred_fn)
        self._accepts_asr_conf = "asr_conf" in sig.parameters or any(
            p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
        )
        self._accepts_quality_cache = all(k in sig.parameters for k in ("low_conf_ratio", "audio_feature", "clip_sha256"))
        self._accepts_log_word_count = "asr_log_word_count" in sig.parameters
        labels = [str(x).lower() for x in cfg.get("label_order", cfg.get("labels", EMOTIONS))]
        if sorted(labels) != sorted(EMOTIONS):
            raise ModelNotReady(f"labels phải là hoán vị của {list(EMOTIONS)}, nhận được {labels}.")
        self._labels = labels
        self._model = model
        return model

    def _canonical(self, probs) -> Optional[list[float]]:
        if probs is None:
            return None
        if isinstance(probs, dict):
            return [float(probs[e]) for e in EMOTIONS]
        vec = [float(x) for x in probs]
        if len(vec) != len(self._labels):
            raise ValueError(f"mô hình trả {len(vec)} xác suất, cần {len(self._labels)}")
        by_label = dict(zip(self._labels, vec))
        return [by_label[e] for e in EMOTIONS]

    @staticmethod
    def _first(res, *keys):
        for k in keys:
            if k in res and res[k] is not None:
                return res[k]
        return None

    def predict(self, items: list[SerItem], audio: AudioSlicer) -> list[SerOutput]:
        with self._lock:
            model = self._load()
            outputs: list[SerOutput] = []
            for it in items:
                try:
                    wave = audio(it.start, it.end, it.speaker)
                    if self._accepts_quality_cache:
                        res = model.predict(wave, it.text, it.speaker, asr_conf=it.asr_conf,
                                            low_conf_ratio=it.low_conf_ratio, audio_feature=it.audio_feature,
                                            clip_sha256=it.clip_sha256,
                                            **({"asr_log_word_count": it.asr_log_word_count} if self._accepts_log_word_count else {}))
                    elif self._accepts_asr_conf:
                        res = model.predict(wave, it.text, it.speaker, asr_conf=it.asr_conf)
                    else:
                        res = model.predict(wave, it.text, it.speaker)
                    fused = self._canonical(self._first(res, "fused", "probs_cal"))
                    if fused is None:
                        raise KeyError("fused / probs_cal")
                    ac = self._canonical(self._first(res, "acoustic", "probs_audio"))
                    lx = self._canonical(self._first(res, "lexical", "probs_text"))
                    extra = {
                        k: res[k]
                        for k in (
                            "gate_beta",
                            "jsd_cross_modal",
                            "asr_conf",
                            "reliability_score",
                            "conformal_set",
                            "decision",
                            "abstain_reason",
                        )
                        if k in res
                    }
                    if self.factory == "app.adapters.ra_alser_v2_2:load_ra_alser_v2_2" and "conflict_alert" in res:
                        extra["conflict_alert"] = res["conflict_alert"]
                    outputs.append(SerOutput(fused=fused, acoustic=ac, lexical=lx, extra=extra))
                except ModelNotReady:
                    raise
                except Exception as e:
                    raise ModelNotReady(f"Mô hình SER lỗi ở câu {it.id}: {e}") from e
            return outputs