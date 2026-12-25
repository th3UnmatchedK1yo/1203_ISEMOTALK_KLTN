"""Orchestration: turns audio files + adapters into RA-ALSER v2 results (local & stateless remote)."""
from __future__ import annotations

import math
import threading
from time import perf_counter_ns
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import numpy as np

from . import audio
from .adapters.base import (
    AsrAdapter,
    ModelNotReady,
    DiarizerAdapter,
    Segment,
    SerAdapter,
    SerItem,
    enrich_prediction,
    slice_bounds,
)
from .config import Settings


class PathNotAllowed(Exception):
    pass


@dataclass
class Loaded:
    info: audio.AudioInfo
    mono: np.ndarray
    stereo: Optional[np.ndarray]
    split_reliable: bool


class InferenceService:
    def __init__(self, settings: Settings, asr: AsrAdapter, diarizer: DiarizerAdapter, ser: SerAdapter) -> None:
        self.s = settings
        self.asr, self.diarizer, self.ser = asr, diarizer, ser
        self._cache_key: Optional[tuple] = None
        self._cache: Optional[Loaded] = None
        self._lock = threading.Lock()
        self._analyze_lock = threading.Lock()

    def resolve(self, raw: str, allow_external: bool = False) -> Path:
        p = Path(raw).expanduser().resolve()
        if not allow_external:
            if not self.s.allow_path_endpoints:
                raise PathNotAllowed("Local path endpoints are disabled.")
            root = self.s.uploads_dir
            if root != p and root not in p.parents:
                raise PathNotAllowed("Đường dẫn nằm ngoài thư mục tải lên được phép.")
        if not p.is_file():
            raise audio.AudioError("Không tìm thấy tệp âm thanh trên máy chủ suy luận.")
        return p

    def _load(self, p: Path, *, cache: bool = True) -> Loaded:
        key = (str(p), p.stat().st_mtime_ns)
        with self._lock:
            if cache and self._cache_key == key and self._cache is not None:
                return self._cache
        info = audio.probe(p)
        if not math.isfinite(info.duration) or info.duration <= 0 or info.duration > self.s.max_duration_sec:
            raise audio.AudioError("Audio duration outside configured limit.")
        sr = self.s.sample_rate
        if getattr(self.asr, "name", "") == "phowhisper_shared":
            from .adapters.research_audio import decode_research_channels
            channels = decode_research_channels(p, sr)
            if channels.shape[1] != info.channels:
                raise audio.AudioError("Research decoder channel count differs from probe")
            # Exact resampled waveform duration, not rounded container metadata.
            info = audio.AudioInfo(len(channels) / sr, info.channels, info.sample_rate)
            stereo = channels if info.channels == 2 else None
            loaded = Loaded(info, channels.mean(axis=1, dtype=np.float32), stereo,
                            stereo is not None and audio.channel_split_is_reliable(stereo))
        elif info.channels == 2:
            stereo = audio.decode(p, sr, 2)
            loaded = Loaded(info, stereo.mean(axis=1).astype(np.float32), stereo, audio.channel_split_is_reliable(stereo))
        else:
            loaded = Loaded(info, audio.decode(p, sr, 1), None, False)
        if cache:
            with self._lock:
                self._cache_key, self._cache = key, loaded
        return loaded

    def _speaker_wave(self, loaded: Loaded, speaker: str, agent_channel: int) -> np.ndarray:
        if loaded.split_reliable and loaded.stereo is not None and speaker in ("agent", "customer"):
            ch = agent_channel if speaker == "agent" else 1 - agent_channel
            return loaded.stereo[:, ch]
        return loaded.mono

    def _make_slicer(self, loaded: Loaded, agent_channel: int):
        sr = self.s.sample_rate

        def slicer(start: float, end: float, speaker: str) -> np.ndarray:
            wave = self._speaker_wave(loaded, speaker, agent_channel)
            i0, i1 = slice_bounds(len(wave), start, end, loaded.info.duration, sr)
            return wave[i0:i1]

        return slicer

    def _probe_loaded(self, loaded: Loaded) -> dict:
        return {
            "duration": round(loaded.info.duration, 3),
            "channels": loaded.info.channels,
            "sampleRate": loaded.info.sample_rate,
            "peaks": audio.peaks(loaded.mono),
        }

    def _transcribe_loaded(self, loaded: Loaded, agent_channel: int, *, internal: bool = False) -> dict:
        sr, duration = self.s.sample_rate, loaded.info.duration
        segments: list[Segment] = []
        if loaded.split_reliable and loaded.stereo is not None and not self.asr.mock:
            for ch in (0, 1):
                speaker = "agent" if ch == agent_channel else "customer"
                for seg in self.asr.transcribe(loaded.stereo[:, ch], sr, duration):
                    seg.speaker = speaker
                    segments.append(seg)
            speaker_source = "channel"
        else:
            segments = self.asr.transcribe(loaded.mono, sr, duration)
            speaker_source = "mock" if self.asr.mock else "none"
        segments = sorted((s for s in segments if s.text.strip() and s.end > s.start), key=lambda s: (s.start, s.end))
        return {
            "segments": [
                {
                    "start": s.start,
                    "end": s.end,
                    "text": s.text.strip(),
                    **({"speaker": s.speaker} if s.speaker else {}),
                    **({"asrConf": round(float(s.asr_conf), 4)} if s.asr_conf is not None else {}),
                    **({"_segment": s} if internal else {}),
                }
                for s in segments
            ],
            "speakerSource": speaker_source,
            "provenance": "mock" if self.asr.mock else "real",
        }

    def _diarize_loaded(self, loaded: Loaded, segs: list[dict]) -> dict:
        segments = [Segment(float(s["start"]), float(s["end"]), s.get("text", "")) for s in segs]
        speakers = self.diarizer.diarize(loaded.mono, self.s.sample_rate, segments)
        if speakers is None:
            return {"speakers": [], "method": "none", "detail": self.diarizer.status().detail}
        return {"speakers": speakers, "method": "mock" if self.diarizer.mock else "model"}

    def _emotion_loaded(self, loaded: Loaded, utterances: list[dict], agent_channel: int) -> dict:
        self._validate_utterances(loaded, utterances)
        slicer = self._make_slicer(loaded, agent_channel)
        items = [
            SerItem(
                u["id"],
                float(u["start"]),
                float(u["end"]),
                u.get("text", ""),
                u.get("speaker", "unknown"),
                u["_segment"].asr_conf if "_segment" in u else u.get("asrConf", u.get("asr_conf")),
                u["_segment"].low_conf_ratio if "_segment" in u else None,
                u["_segment"].audio_feature if "_segment" in u else None,
                u["_segment"].clip_sha256 if "_segment" in u else None,
                u["_segment"].asr_log_word_count if "_segment" in u else None,
            )
            for u in utterances
        ]
        outs = self.ser.predict(items, slicer)
        if len(outs) != len(items):
            raise RuntimeError(f"Mô hình trả {len(outs)} kết quả cho {len(items)} câu.")
        try:
            predictions = [
                enrich_prediction(it, o, lac_qhat=self.s.lac_qhat,
                                  conflict_threshold=self.s.conflict_jsd_threshold,
                                  mock=self.ser.mock)
                for it, o in zip(items, outs)
            ]
        except (ValueError, TypeError, KeyError) as e:
            raise ModelNotReady(f"Invalid SER output contract: {e}") from e
        return {"provenance": "mock" if self.ser.mock else "real", "predictions": predictions}

    def probe(self, raw: str, allow_external: bool = False) -> dict:
        return self._probe_loaded(self._load(self.resolve(raw, allow_external)))

    def transcribe(self, raw: str, agent_channel: int, allow_external: bool = False) -> dict:
        return self._transcribe_loaded(self._load(self.resolve(raw, allow_external)), agent_channel)

    def diarize(self, raw: str, segs: list[dict], allow_external: bool = False) -> dict:
        return self._diarize_loaded(self._load(self.resolve(raw, allow_external)), segs)

    def emotion(self, raw: str, utterances: list[dict], agent_channel: int, allow_external: bool = False) -> dict:
        return self._emotion_loaded(self._load(self.resolve(raw, allow_external)), utterances, agent_channel)

    def analyze_file(
        self,
        raw: str,
        agent_channel: int = 0,
        utterances_override: Optional[list[dict]] = None,
        allow_external: bool = False,
    ) -> dict:
        """Stateless all-in-one call analysis for remote VPS/Modal GPU deployment."""
        with self._analyze_lock:
            try:
                # Monotonic wall time inside the worker. Excludes queueing and HTTP.
                started = perf_counter_ns()
                loaded = self._load(self.resolve(raw, allow_external=allow_external), cache=False)
                return self._analyze_loaded(loaded, agent_channel, utterances_override, started)
            finally:
                # Features are owned by local segments, never a cross-request cache.
                if getattr(self.asr, "name", "") == "phowhisper_shared":
                    import torch
                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()

    @staticmethod
    def _validate_utterances(loaded: Loaded, utterances: list[dict]) -> None:
        ids = set()
        for u in utterances:
            uid = u["id"]
            start, end = float(u["start"]), float(u["end"])
            if uid in ids or not uid:
                raise audio.AudioError("Duplicate or empty utterance ID.")
            ids.add(uid)
            if not math.isfinite(start) or not math.isfinite(end) or not 0 <= start < end or start >= loaded.info.duration or end > loaded.info.duration + 2:
                raise audio.AudioError(f"Invalid utterance bounds: {uid}")

    def _analyze_loaded(self, loaded: Loaded, agent_channel: int, utterances_override: Optional[list[dict]], started: int) -> dict:
        timings = {}

        def finish(stage: str, since: int) -> None:
            timings[stage] = round((perf_counter_ns() - since) / 1_000_000, 3)

        probe = self._probe_loaded(loaded)
        finish("validate", started)
        if utterances_override is not None:
            segs = [
                {
                    "id": u.get("id") or f"u{i+1:04d}",
                    "start": float(u["start"]),
                    "end": float(u["end"]),
                    "text": str(u.get("text", "")).strip(),
                    "speaker": u.get("speaker") or "unknown",
                    "asrConf": u.get("asrConf", u.get("asr_conf")),
                }
                for i, u in enumerate(utterances_override)
            ]
            speaker_source = "provided" if all(s["speaker"] != "unknown" for s in segs) else "unassigned"
            asr_prov = "provided"
        else:
            started = perf_counter_ns()
            tr = self._transcribe_loaded(loaded, agent_channel, internal=True)
            finish("transcribe", started)
            segs = [
                {
                    "id": f"u{i+1:04d}",
                    "start": s["start"],
                    "end": s["end"],
                    "text": s["text"],
                    "speaker": s.get("speaker") or "unknown",
                    "asrConf": s.get("asrConf"),
                    "_segment": s["_segment"],
                }
                for i, s in enumerate(tr["segments"])
            ]
            speaker_source = "unassigned" if tr["speakerSource"] == "none" else tr["speakerSource"]
            asr_prov = tr["provenance"]

        if not segs:
            raise audio.AudioError("No speech segments; audio-only inference requires explicitly timed segments.")
        self._validate_utterances(loaded, segs)
        diarization_prov = "not_run"
        if any(s["speaker"] == "unknown" for s in segs):
            started = perf_counter_ns()
            dz = self._diarize_loaded(loaded, segs)
            if dz["method"] != "none":
                finish("diarize", started)
            diarization_prov = dz["method"]
            if dz["method"] != "none" and len(dz["speakers"]) == len(segs):
                for s, spk in zip(segs, dz["speakers"]):
                    if s["speaker"] == "unknown":
                        s["speaker"] = spk
                speaker_source = "mock" if dz["method"] == "mock" else "model"

        started = perf_counter_ns()
        emo = self._emotion_loaded(loaded, segs, agent_channel)
        finish("emotion", started)
        provenance = "mock" if "mock" in (asr_prov, emo["provenance"], diarization_prov) else "real"
        return {
            "contractVersion": "ra_alser_v2",
            "stageDurationsMs": timings,
            "probe": probe,
            "speakerSource": speaker_source,
            "provenance": provenance,
            "asrProvenance": asr_prov,
            "serProvenance": emo["provenance"],
            "diarizationProvenance": diarization_prov,
            "utterances": [{k: v for k, v in s.items() if k != "_segment"} for s in segs],
            "predictions": emo["predictions"],
        }

    def device(self) -> str:
        import importlib.util

        if importlib.util.find_spec("torch") is None:
            return "cpu (chưa cài torch)"
        import torch

        return f"cuda:0 · {torch.cuda.get_device_name(0)}" if torch.cuda.is_available() else "cpu"

    def health(self) -> dict:
        comps = {"asr": self.asr.status(), "diarization": self.diarizer.status(), "ser": self.ser.status()}
        mocks = [c.mock for c in comps.values()]
        mode = "mock" if all(mocks) else "real" if not any(mocks) else "mixed"
        ok = audio.ffmpeg_available() and all(c.ready for c in comps.values())
        return {
            "status": "ok" if ok else "degraded",
            "mode": mode,
            "device": self.device(),
            "ffmpeg": audio.ffmpeg_available(),
            "contractVersion": "ra_alser_v2",
            "components": {k: v.to_dict() for k, v in comps.items()},
        }
