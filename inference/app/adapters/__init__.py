"""Builds the adapter set from settings."""
from __future__ import annotations
from ..config import Settings
from .base import AsrAdapter, DiarizerAdapter, SerAdapter
from .asr_phowhisper import PhoWhisperAsr
from .diarization import NoDiarizer, PyannoteDiarizer
from .mock import MockAsr, MockDiarizer, MockSer
from .ser_checkpoint import CheckpointSer

def build_asr(s: Settings) -> AsrAdapter:
    if s.asr == "mock":
        return MockAsr()
    if s.asr == "phowhisper":
        return PhoWhisperAsr(s.asr_model, s.asr_device)
    if s.asr == "phowhisper_shared":
        from .ra_alser_v2_2 import SharedPhoWhisperAsr
        return SharedPhoWhisperAsr(s.asr_model, device=s.asr_device)
    raise ValueError(f"ISEMO_ASR khong hop le: {s.asr!r}")

def build_diarizer(s: Settings) -> DiarizerAdapter:
    if s.diarization == "mock":
        return MockDiarizer()
    if s.diarization == "none":
        return NoDiarizer()
    if s.diarization == "spectral_vi":
        from .diarization import SpectralDiarizer
        return SpectralDiarizer()
    if s.diarization == "pyannote":
        return PyannoteDiarizer(s.hf_token)
    raise ValueError(f"ISEMO_DIARIZATION khong hop le: {s.diarization!r}")

def build_ser(s: Settings) -> SerAdapter:
    if s.ser == "mock":
        return MockSer()
    if s.ser == "checkpoint":
        return CheckpointSer(s.ser_factory, s.ser_config, s.allow_unverified)
    raise ValueError(f"ISEMO_SER khong hop le: {s.ser!r}")
