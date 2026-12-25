"""Frozen RA-ALSER v2.2 serving adapter + shared PhoWhisper-base ASR adapter for ISEmoTalk.

Loads the frozen research bundle `artifacts/model_bundle_v2_2/` (ra_alser_v2_2_top3, seed 42):
  - audio.pt            : Uni('pw_top3_audio') mixing PhoWhisper-base layers L4..L6
  - text.pt             : Uni('phobert_seg_text') over VnCoreNLP-segmented PhoBERT-base-v2
  - gate.pt             : Convex logit gate (7 -> 16 -> 1), beta = 0.5 * sigmoid(.)
  - calibration.json    : OOF-fitted T_a, T_t, T_fuse, LAC quantiles, reliability_weights
  - backbone_manifest.json / bundle_manifest.json / verification.json
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import threading
import re
import importlib.util
from pathlib import Path
from typing import Any, Optional

import numpy as np
import torch
from torch import nn

from .base import EMOTIONS, ModelNotReady, Segment, Status, slice_bounds

SR = 16000
EPS = 1e-12
DEFAULT_PW_REPO = "vinai/PhoWhisper-base"
DEFAULT_PW_REV = "7ebdb9e88f5cc5271fb88f4d642c82ff9388650e"
DEFAULT_PB_REPO = "vinai/phobert-base-v2"
DEFAULT_PB_REV = "e2375d266bdf39c6e8e9a87af16a5da3190b0cc8"


class UniHead(nn.Module):
    """Exact state_dict layout of train_v2.Uni for pw_top3_audio / pw_last_audio / phobert_seg_text."""

    def __init__(self, kind: str) -> None:
        super().__init__()
        self.kind = kind
        if kind == "pw_top3_audio":
            self.layer_weights = nn.Parameter(torch.zeros(3))
            dim, drop = 1024, 0.35
        elif kind == "pw_ml_audio":
            self.layer_weights = nn.Parameter(torch.zeros(7))
            dim, drop = 1024, 0.35
        elif kind == "pw_last_audio":
            dim, drop = 1024, 0.35
        elif kind == "phobert_seg_text":
            dim, drop = 768, 0.5
        else:
            raise ValueError(f"Unsupported head kind: {kind}")
        self.net = nn.Sequential(
            nn.Linear(dim, 256),
            nn.GELU(),
            nn.LayerNorm(256),
            nn.Dropout(drop),
            nn.Linear(256, 4),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if self.kind == "pw_top3_audio":
            x = (x[:, 4:7] * self.layer_weights.softmax(0)[None, :, None]).sum(1)
        elif self.kind == "pw_ml_audio":
            x = (x * self.layer_weights.softmax(0)[None, :, None]).sum(1)
        elif self.kind == "pw_last_audio":
            x = x[:, -1]
        return self.net(x)


class ConvexGate(nn.Module):
    """Exact state_dict layout of train_v2.Gate."""

    def __init__(self, constant: bool = False) -> None:
        super().__init__()
        self.constant = constant
        if constant:
            self.bias = nn.Parameter(torch.tensor(-1.5))
        else:
            self.mlp = nn.Sequential(nn.Linear(7, 16), nn.GELU(), nn.Linear(16, 1))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return torch.sigmoid(self.bias.expand(len(x)) if self.constant else self.mlp(x).squeeze(1))


def mask_pool(states: tuple[torch.Tensor, ...], durations: list[float]) -> torch.Tensor:
    """Valid-frame mean + population std pooling over 20ms Whisper encoder frames."""
    t = torch.arange(states[0].shape[1], device=states[0].device)[None, :]
    n = torch.tensor(
        [min(states[0].shape[1], max(1, math.ceil(d / 0.02))) for d in durations],
        device=t.device,
    )
    m = (t < n[:, None]).unsqueeze(-1)
    results = []
    for h in states:
        hf = h.float()
        mean = (hf * m).sum(1) / n[:, None]
        var = ((hf - mean[:, None, :]).square() * m).sum(1) / n[:, None]
        results.append(torch.cat((mean, (var + 1e-8).sqrt()), dim=-1))
    return torch.stack(results, dim=1)


def _softmax(z: np.ndarray) -> np.ndarray:
    a = np.asarray(z, dtype=np.float32)
    a = a - np.max(a, axis=-1, keepdims=True)
    e = np.exp(a)
    return e / np.sum(e, axis=-1, keepdims=True)


def _entropy_norm(p: np.ndarray) -> float:
    p = np.asarray(p, dtype=np.float64)
    return float(-np.sum(p * np.log(np.clip(p, EPS, 1.0))) / np.log(len(p)))


def _jsd_base2(pa: np.ndarray, pt: np.ndarray) -> float:
    a = np.asarray(pa, dtype=np.float32)
    t = np.asarray(pt, dtype=np.float32)
    m = np.clip((a + t) / 2, EPS, 1.0)
    d = 0.5 * float(np.sum(a * np.log2(np.clip(a, EPS, 1.0) / m) + t * np.log2(np.clip(t, EPS, 1.0) / m)))
    return float(np.clip(d, 0.0, 1.0))


def rms_hangover_vad(
    wave: np.ndarray,
    sample_rate: int = SR,
    frame_ms: int = 20,
    hangover_ms: int = 300,
    min_speech_sec: float = 0.35,
    max_segment_sec: float = 28.0,
) -> list[tuple[float, float]]:
    """Pure-NumPy RMS + hangover VAD (zero external deps, deterministic, <=28s chunks)."""
    x = np.asarray(wave, dtype=np.float32).reshape(-1)
    if len(x) == 0 or not np.all(np.isfinite(x)):
        return []
    frame_len = max(1, int(sample_rate * frame_ms / 1000))
    n_frames = len(x) // frame_len
    if n_frames == 0:
        return []
    frames = x[: n_frames * frame_len].reshape(n_frames, frame_len)
    rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    q20, q85 = float(np.quantile(rms, 0.20)), float(np.quantile(rms, 0.85))
    if q85 < 1e-4:
        return []
    thr = max(1e-3, q20 + 0.25 * (q85 - q20))
    hang_frames = max(1, int(round(hangover_ms / frame_ms)))
    active = np.zeros(n_frames, dtype=bool)
    hold = 0
    for i, val in enumerate(rms):
        if val >= thr:
            active[i] = True
            hold = hang_frames
        elif hold > 0:
            active[i] = True
            hold -= 1

    raw_segs: list[tuple[float, float]] = []
    start_i: Optional[int] = None
    for i, flag in enumerate(active):
        if flag and start_i is None:
            start_i = i
        elif not flag and start_i is not None:
            s, e = start_i * frame_len / sample_rate, i * frame_len / sample_rate
            if e - s >= min_speech_sec:
                raw_segs.append((s, e))
            start_i = None
    if start_i is not None:
        s, e = start_i * frame_len / sample_rate, len(x) / sample_rate
        if e - s >= min_speech_sec:
            raw_segs.append((s, e))

    out: list[tuple[float, float]] = []
    for s, e in raw_segs:
        cur = s
        while e - cur > max_segment_sec:
            out.append((round(cur, 3), round(cur + max_segment_sec, 3)))
            cur += max_segment_sec
        if e - cur >= 0.2:
            out.append((round(cur, 3), round(e, 3)))
    return out


_PW_LOCK = threading.Lock()
_PW_CACHE: dict[tuple[str, str, str], tuple[Any, Any]] = {}


def _resolve_device(pref: str = "auto") -> torch.device:
    if pref not in ("auto", "cuda", "cpu"):
        raise ModelNotReady("Unsupported device")
    if pref == "cuda" and not torch.cuda.is_available():
        raise ModelNotReady("CUDA requested but unavailable")
    if pref == "cuda" or (pref == "auto" and torch.cuda.is_available()):
        return torch.device("cuda:0")
    return torch.device("cpu")


def get_shared_phowhisper(
    repo: str = DEFAULT_PW_REPO,
    revision: str = DEFAULT_PW_REV,
    device_pref: str = "auto",
):
    device = _resolve_device(device_pref)
    key = (repo, revision, str(device))
    with _PW_LOCK:
        if key in _PW_CACHE:
            return _PW_CACHE[key], device
        from transformers import AutoProcessor, WhisperForConditionalGeneration

        dtype = torch.float16 if device.type == "cuda" else torch.float32
        local_only = os.environ.get("HF_HUB_OFFLINE", "0") in ("1", "true", "yes")
        processor = AutoProcessor.from_pretrained(repo, revision=revision, local_files_only=local_only)
        model = (
            WhisperForConditionalGeneration.from_pretrained(
                repo, revision=revision, torch_dtype=dtype, local_files_only=local_only
            )
            .to(device)
            .eval()
        )
        if model.config.encoder_layers != 6 or model.config.d_model != 512:
            raise ModelNotReady("Unexpected frozen PhoWhisper architecture")
        _PW_CACHE[key] = (processor, model)
        return (processor, model), device


def verify_frozen_bundle_dir(bundle_dir: Path) -> tuple[bool, str]:
    """Integrity check against an independently supplied frozen manifest digest.

    This verifies file bytes, not training/serving numerical parity or authorship.
    """
    try:
        root = bundle_dir.resolve(strict=True)
        bm_path = root / "bundle_manifest.json"
        vf_path = root / "verification.json"
        if any(p.is_symlink() or not p.is_file() for p in (bm_path, vf_path)):
            return False, "Missing manifest/verification or symlink"
        bm = json.loads(bm_path.read_text(encoding="utf-8"))
        vf = json.loads(vf_path.read_text(encoding="utf-8"))
        if not isinstance(bm, dict) or not isinstance(vf, dict):
            return False, "Invalid manifest object"
        expected = os.environ.get("ISEMO_EXPECTED_BUNDLE_SHA256", "").lower()
        actual = hashlib.sha256(bm_path.read_bytes()).hexdigest()
        if not re.fullmatch(r"[0-9a-f]{64}", expected) or actual != expected or vf.get("bundleSha256") != actual:
            return False, "Independent expected manifest digest missing or mismatched"
        if bm.get("status") != "frozen" or vf.get("status") != "verified":
            return False, "Unexpected manifest status schema (inspect actual frozen metadata)"
        required = {"audio.pt", "text.pt", "gate.pt", "calibration.json", "backbone_manifest.json"}
        files = bm.get("files_sha256")
        if not isinstance(files, dict) or not required.issubset(files):
            return False, "Manifest must bind every required weight/config file"
        for rel, digest in files.items():
            if not isinstance(rel, str) or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
                return False, "Invalid file digest entry"
            path = root / rel
            if Path(rel).is_absolute() or ".." in Path(rel).parts or path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(root):
                return False, "Invalid artifact path"
            h = hashlib.sha256()
            with path.open("rb") as f:
                for block in iter(lambda: f.read(1 << 20), b""):
                    h.update(block)
            if h.hexdigest() != digest:
                return False, f"Digest mismatch: {rel}"
        return True, "Frozen manifest and required file digests match; numerical parity not implied"
    except (OSError, ValueError, TypeError, KeyError) as e:
        return False, f"Invalid bundle: {type(e).__name__}"


def clip_digest(wave: np.ndarray) -> str:
    return hashlib.sha256(np.ascontiguousarray(wave, dtype=np.float32).tobytes()).hexdigest()


def token_quality(lp: np.ndarray) -> tuple[Optional[float], Optional[float]]:
    if not len(lp):
        return None, None
    if not np.all(np.isfinite(lp)):
        raise ModelNotReady("Nonfinite lexical token log probabilities")
    return float(np.exp(min(0.0, lp.mean()))), float(np.mean(lp < math.log(0.5)))


def checked_pooled_feature(wave: np.ndarray, feature: np.ndarray, digest: Optional[str]) -> np.ndarray:
    clip = np.asarray(wave, dtype=np.float32).reshape(-1)[:30 * SR]
    arr = np.asarray(feature, dtype=np.float32)
    if arr.shape != (7, 1024) or not np.all(np.isfinite(arr)) or digest != clip_digest(clip):
        raise ModelNotReady("Cached ASR feature does not match exact SER clip")
    return arr


class SharedPhoWhisperAsr:
    """Real Vietnamese ASR using pinned PhoWhisper-base + RMS hangover VAD + token confidence."""

    name = "phowhisper_shared"
    mock = False

    def __init__(
        self,
        repo: str = DEFAULT_PW_REPO,
        revision: str = DEFAULT_PW_REV,
        device: str = "auto",
    ) -> None:
        self.repo = repo
        self.revision = revision
        self.device_pref = device
        self._lock = threading.Lock()

    def status(self) -> Status:
        ready = importlib.util.find_spec("transformers") is not None and (self.device_pref != "cuda" or torch.cuda.is_available())
        return Status(self.name, ready, False, f"{self.repo}@{self.revision[:8]} ({self.device_pref}); actual weights loaded lazily")

    @torch.inference_mode()
    def transcribe(self, wave: np.ndarray, sample_rate: int, duration: float) -> list[Segment]:
        if sample_rate != SR:
            raise ValueError(f"Expected {SR} Hz mono audio, got {sample_rate}")
        spans = rms_hangover_vad(wave, sample_rate=SR)
        return self.transcribe_spans(wave, sample_rate, duration, spans)

    @torch.inference_mode()
    def transcribe_spans(self, wave: np.ndarray, sample_rate: int, duration: float, spans: list[tuple[float, float]]) -> list[Segment]:
        """Decode supplied exact DEV spans, or VAD spans from transcribe()."""
        if sample_rate != SR:
            raise ValueError("Unexpected sample rate")
        if not spans:
            return []
        if any(not 0 <= s < e <= duration + 0.001 or e - s > 30.001 for s, e in spans):
            raise ModelNotReady("Invalid ASR clip bounds")
        with self._lock:
            (processor, pw), device = get_shared_phowhisper(self.repo, self.revision, self.device_pref)
            dtype = next(pw.parameters()).dtype
            tok = processor.tokenizer
            special = set(tok.all_special_ids)
            ts_begin = tok.convert_tokens_to_ids("<|0.00|>")

            out: list[Segment] = []
            batch_size = 4
            for st_idx in range(0, len(spans), batch_size):
                batch_spans = spans[st_idx : st_idx + batch_size]
                clips = [
                    np.asarray(wave[i0:i1], dtype=np.float32)[:30 * SR]
                    for s, e in batch_spans
                    for i0, i1 in [slice_bounds(len(wave), s, e, duration, SR) ]
                ]
                inp = processor(
                    clips,
                    sampling_rate=SR,
                    return_tensors="pt",
                    padding="max_length",
                    max_length=30 * SR,
                    truncation=True,
                    return_attention_mask=True,
                )
                feats = inp.input_features.to(device, dtype=dtype)
                # One encoder pass for exactly this ASR clip. Keep only pooled CPU vectors.
                from transformers.modeling_outputs import BaseModelOutput
                enc = pw.model.encoder(input_features=feats, output_hidden_states=True, return_dict=True)
                pooled = mask_pool(enc.hidden_states, [len(c) / SR for c in clips]).cpu().numpy().astype(np.float16)
                if pooled.shape != (len(clips), 7, 1024):
                    raise ModelNotReady("Unexpected frozen PhoWhisper feature shape")
                encoder_calls = 0
                def unexpected_encoder_call(*_):
                    nonlocal encoder_calls
                    encoder_calls += 1
                hook = pw.model.encoder.register_forward_hook(unexpected_encoder_call)
                try:
                    gen = pw.generate(
                        input_features=feats,
                        encoder_outputs=BaseModelOutput(last_hidden_state=enc.last_hidden_state),
                        attention_mask=inp.attention_mask.to(device),
                        language="vi",
                        task="transcribe",
                        return_timestamps=False,
                        return_dict_in_generate=True,
                        output_scores=True,
                        do_sample=False,
                        num_beams=1,
                        max_new_tokens=224,
                    )
                finally:
                    hook.remove()
                if encoder_calls:
                    raise ModelNotReady("PhoWhisper generate ran encoder again; single-pass acceptance failed")
                seq = gen.sequences
                texts = tok.batch_decode(seq, skip_special_tokens=True)
                scores = pw.compute_transition_scores(seq, gen.scores, normalize_logits=True)
                suffix = seq[:, -scores.shape[1] :] if scores.shape[1] else seq[:, :0]

                for i, ((s, e), txt) in enumerate(zip(batch_spans, texts)):
                    cleaned = txt.strip()
                    if not cleaned:
                        continue
                    ids = suffix[i].tolist()
                    vals = scores[i].float().cpu().numpy()
                    keep = np.array(
                        [
                            j not in special
                            and (ts_begin is None or ts_begin == tok.unk_token_id or j < ts_begin)
                            for j in ids
                        ],
                        dtype=bool,
                    )
                    lp = vals[keep & np.isfinite(vals)]
                    conf, low = token_quality(lp)
                    # Exact reference quality row for nonempty text with no scored lexical token.
                    # These are the research-defined zeros, not an estimated confidence.
                    count = math.log1p(len(cleaned.split())) if len(lp) else 0.0
                    if not len(lp):
                        conf, low = 0.0, 0.0
                    out.append(Segment(start=s, end=e, text=cleaned, asr_conf=conf,
                                       low_conf_ratio=low, audio_feature=pooled[i].copy(),
                                       clip_sha256=clip_digest(clips[i]),
                                       asr_log_word_count=count))
                del enc, gen, scores, pooled, feats
            return out


def validate_calibration(cal: dict) -> None:
    try:
        for name in ("T_a", "T_t", "T_fuse"):
            value = float(cal[name])
            if not math.isfinite(value) or value <= 0:
                raise ValueError(name)
        alpha = float(cal["alpha"])
        q = float(cal["lac_quantiles"][f"{alpha:.2f}"])
        w = np.asarray(cal["reliability_weights"], dtype=np.float64)
        if not 0 < alpha < 1 or not 0 <= q <= 1 or w.shape != (3,) or not np.all(np.isfinite(w)) or np.any(w < 0) or not np.isclose(w.sum(), 1):
            raise ValueError("invalid calibration")
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise ModelNotReady("Frozen calibration schema is missing/invalid; inspect research artifact") from exc


class RaAlserV22Model:
    """Inference runtime for frozen artifacts/model_bundle_v2_2/."""

    def __init__(self, cfg: dict) -> None:
        bundle_dir = Path(cfg.get("bundle_dir") or cfg["_config_dir"]).expanduser().resolve()
        ok, detail = verify_frozen_bundle_dir(bundle_dir)
        if not ok:
            raise ModelNotReady(f"Frozen bundle verification failed: {detail}")

        if os.environ.get("ISEMO_RA_SERVING_CANDIDATE") != "1":
            raise ModelNotReady("Serving candidate not enabled; run independent preprocessing/calibration parity checks first")
        self.bundle_dir = bundle_dir
        self.manifest = json.loads((bundle_dir / "backbone_manifest.json").read_text(encoding="utf-8"))
        self.cal = json.loads((bundle_dir / "calibration.json").read_text(encoding="utf-8"))
        self.labels = tuple(self.manifest.get("label_order", self.manifest.get("labels", [])))
        if len(self.labels) != 4 or set(self.labels) != set(EMOTIONS):
            raise ModelNotReady("Frozen label order missing/invalid; cannot infer class mapping")
        # Required explicit calibration, not mock defaults.
        validate_calibration(self.cal)
        self.conflict_threshold = 0.25
        if self.cal.get("label_order") != list(self.labels) or self.cal.get("branch_scaled") is not True or self.cal.get("reliability_method") != "R" or float(self.cal["alpha"]) != 0.20:
            raise ModelNotReady("Frozen calibration policy differs from research v2.2")
        self.alpha_key = f"{float(self.cal['alpha']):.2f}"
        self.device_pref = str(cfg.get("device") or os.environ.get("ISEMO_ASR_DEVICE", "auto"))

        pw_repo = self.manifest["phowhisper_repo"]
        pw_rev = self.manifest["phowhisper_rev"]
        if (pw_repo, pw_rev) != (DEFAULT_PW_REPO, DEFAULT_PW_REV):
            raise ModelNotReady("Frozen PhoWhisper revision does not match shared ASR adapter")
        (self.processor, self.pw), self.device = get_shared_phowhisper(pw_repo, pw_rev, self.device_pref)
        self.dtype = next(self.pw.parameters()).dtype

        self.segmenter = self._load_segmenter(cfg.get("segmenter_dir"))
        from transformers import AutoModel, AutoTokenizer

        pb_repo = self.manifest["phobert_repo"]
        pb_rev = self.manifest["phobert_rev"]
        local_only = os.environ.get("HF_HUB_OFFLINE", "0") in ("1", "true", "yes")
        if not re.fullmatch(r"[0-9a-f]{40}", pb_rev):
            raise ModelNotReady("PhoBERT revision is not pinned")
        self.pb_tok = AutoTokenizer.from_pretrained(pb_repo, revision=pb_rev, local_files_only=local_only)
        self.pb = (
            AutoModel.from_pretrained(pb_repo, revision=pb_rev, torch_dtype=self.dtype, local_files_only=local_only)
            .to(self.device)
            .eval()
        )

        audio_kind = self.manifest["audio_kind"].removesuffix("_tau0").removesuffix("_aug")
        text_kind = self.manifest["text_kind"].removesuffix("_tau0").removesuffix("_aug")
        if audio_kind != "pw_top3_audio" or text_kind != "phobert_seg_text":
            raise ModelNotReady("Unexpected frozen head architecture")
        self.audio_head = UniHead(audio_kind).to(self.device)
        self.audio_head.load_state_dict(torch.load(bundle_dir / "audio.pt", map_location=self.device, weights_only=True))
        self.audio_head.eval()

        self.text_head = UniHead(text_kind).to(self.device)
        self.text_head.load_state_dict(torch.load(bundle_dir / "text.pt", map_location=self.device, weights_only=True))
        self.text_head.eval()

        gate_sd = torch.load(bundle_dir / "gate.pt", map_location=self.device, weights_only=True)
        self.gate = ConvexGate(constant=("bias" in gate_sd)).to(self.device)
        self.gate.load_state_dict(gate_sd)
        self.gate.eval()

    @staticmethod
    def _load_segmenter(explicit_dir: Optional[str]):
        import py_vncorenlp

        configured = explicit_dir or os.environ.get("ISEMO_VNCORENLP_DIR", "").strip()
        if not configured:
            raise ModelNotReady("Explicit segmenter_dir or ISEMO_VNCORENLP_DIR required")
        loc = Path(configured).expanduser().resolve()
        if not loc.is_dir() or not (loc / "models").is_dir() or not list(loc.glob("VnCoreNLP-*.jar")):
            raise ModelNotReady("Configured VnCoreNLP assets missing or invalid; no substitute segmenter")
        cwd = os.getcwd()
        try:
            return py_vncorenlp.VnCoreNLP(annotators=["wseg"], save_dir=str(loc))
        finally:
            os.chdir(cwd)

    @torch.inference_mode()
    def _encode_audio(self, wave: np.ndarray) -> tuple[torch.Tensor, float]:
        clip = np.asarray(wave, dtype=np.float32).reshape(-1)
        if len(clip) == 0 or not np.all(np.isfinite(clip)):
            raise ModelNotReady("Empty or nonfinite audio segment")
        clip = clip[: 30 * SR]
        dur = len(clip) / SR
        inp = self.processor(
            [clip],
            sampling_rate=SR,
            return_tensors="pt",
            padding="max_length",
            max_length=30 * SR,
            truncation=True,
            return_attention_mask=True,
        )
        feats = inp.input_features.to(self.device, dtype=self.dtype)
        enc = self.pw.model.encoder(input_features=feats, output_hidden_states=True, return_dict=True)
        pooled = torch.as_tensor(mask_pool(enc.hidden_states, [dur]).cpu().numpy().astype(np.float16), dtype=torch.float32, device=self.device)
        return pooled, dur

    @torch.inference_mode()
    def _encode_text(self, text: str) -> torch.Tensor:
        seg_text = " ".join(self.segmenter.word_segment(text.replace("\n", " ")))
        inp = self.pb_tok([seg_text], padding=True, truncation=True, max_length=256, return_tensors="pt").to(self.device)
        h = self.pb(**inp).last_hidden_state.float()
        m = inp["attention_mask"].unsqueeze(-1)
        pooled = ((h * m).sum(1) / m.sum(1).clamp_min(1)).cpu().numpy().astype(np.float16)
        return torch.as_tensor(pooled, dtype=torch.float32, device=self.device)

    @torch.inference_mode()
    def predict(
        self,
        waveform: np.ndarray,
        text: str,
        speaker: str = "unknown",
        asr_conf: Optional[float] = None,
        low_conf_ratio: Optional[float] = None,
        audio_feature: Optional[np.ndarray] = None,
        clip_sha256: Optional[str] = None,
        asr_log_word_count: Optional[float] = None,
    ) -> dict[str, Any]:
        del speaker
        if audio_feature is not None:
            arr = checked_pooled_feature(waveform, audio_feature, clip_sha256)
            a_feat = torch.as_tensor(arr[None, ...], device=self.device, dtype=torch.float32)
            dur = min(len(waveform), 30 * SR) / SR
        else:
            if clip_sha256 is not None:
                raise ModelNotReady("Missing ASR pooled feature")
            # Explicitly supplied timed transcripts have no ASR encoder result to reuse.
            a_feat, dur = self._encode_audio(waveform)
        za_raw = self.audio_head(a_feat).cpu().numpy()[0]
        ta = float(self.cal["T_a"])
        tt = float(self.cal["T_t"])
        tfuse = float(self.cal["T_fuse"])

        za = za_raw / ta
        pa = _softmax(za)

        clean_text = (text or "").strip()
        has_text = bool(clean_text)

        if has_text and (asr_conf is None or not math.isfinite(asr_conf) or not 0 <= asr_conf <= 1 or low_conf_ratio is None or not math.isfinite(low_conf_ratio) or not 0 <= low_conf_ratio <= 1 or asr_log_word_count is None or not math.isfinite(asr_log_word_count) or asr_log_word_count < 0):
            if audio_feature is not None:
                raise ModelNotReady("Real ASR quality vector incomplete")
            # No calibrated quality features for provided/unknown ASR confidence.
            # Do not invent a confidence or issue a selective AUTO_ACCEPT.
            return {"probs_cal": dict(zip(self.labels, map(float, pa))), "probs_audio": dict(zip(self.labels, map(float, pa))),
                    "probs_text": None, "gate_beta": None, "asr_conf": None,
                    "reliability_score": None, "conformal_set": None, "decision": "ABSTAIN",
                    "abstain_reason": "MODEL_METADATA_UNAVAILABLE"}
        if has_text:
            t_feat = self._encode_text(clean_text)
            zt_raw = self.text_head(t_feat).cpu().numpy()[0]
            zt = zt_raw / tt
            pt = _softmax(zt)
            q_vec = np.array([asr_conf, low_conf_ratio, asr_log_word_count, math.log1p(dur)], dtype=np.float32)
            c_asr = float(q_vec[0])
            jsd_val = _jsd_base2(pa, pt)
            gate_in = np.array(
                [q_vec[0], q_vec[1], q_vec[2], q_vec[3], _entropy_norm(pa), _entropy_norm(pt), jsd_val],
                dtype=np.float32,
            )[None, :]
            beta = np.float32(0.5) * self.gate(torch.as_tensor(gate_in, device=self.device)).cpu().numpy()[0]
            z_fuse = (np.float32(1.0) - beta) * za + beta * zt
            beta = float(beta)
            p_cal = _softmax(z_fuse / tfuse)
        else:
            pt = None
            c_asr = None
            jsd_val = None
            beta = 0.0
            p_cal = pa  # Exact calibrated audio fallback (bypasses T_fuse)

        sp = np.sort(p_cal)
        margin_val = float(sp[-1] - sp[-2])
        w = np.asarray(self.cal["reliability_weights"], dtype=np.float64)
        rel_comp = np.array(
            [margin_val, (1.0 - jsd_val) if jsd_val is not None else 0.5, c_asr if c_asr is not None else 0.0],
            dtype=np.float64,
        )
        rel_score = float(np.clip(np.dot(rel_comp, w), 0.0, 1.0))

        q_hat = float(self.cal["lac_quantiles"][self.alpha_key])
        thr = 1.0 - q_hat
        order = np.argsort(-p_cal, kind="stable")
        cset = [self.labels[int(j)] for j in order if float(p_cal[int(j)]) >= thr]

        # Research calibrate_eval.lac_sets explicitly includes the argmax if empty.
        # At frozen qhat=0.7822888 this branch is mathematically unreachable for 4 classes.
        if not cset:
            cset = [self.labels[int(p_cal.argmax())]]
        conflict_alert = bool(jsd_val is not None and jsd_val > self.conflict_threshold)
        if not np.all(np.isfinite(p_cal)):
            raise ModelNotReady("Nonfinite fused distribution")
        if len(cset) == 1:
            decision = "AUTO_ACCEPT"
            abstain_reason = None
        else:
            decision = "ABSTAIN"
            if conflict_alert:
                abstain_reason = "CONFORMAL_AMBIGUOUS_AND_MODAL_CONFLICT"
            else:
                abstain_reason = "CONFORMAL_AMBIGUOUS"

        dist = lambda vec: {e: float(v) for e, v in zip(self.labels, vec)}
        return {
            "label": self.labels[int(p_cal.argmax())],
            "conflict_alert": conflict_alert,
            "probs_cal": dist(p_cal),
            "probs_audio": dist(pa),
            "probs_text": dist(pt) if pt is not None else None,
            "gate_beta": beta,
            "jsd_cross_modal": jsd_val,
            "asr_conf": c_asr,
            "reliability_score": rel_score,
            "conformal_set": cset,
            "decision": decision,
            "abstain_reason": abstain_reason,
        }


def load_ra_alser_v2_2(cfg: dict) -> RaAlserV22Model:
    """Factory entrypoint for ISEMO_SER_FACTORY=app.adapters.ra_alser_v2_2:load_ra_alser_v2_2."""
    return RaAlserV22Model(cfg)
