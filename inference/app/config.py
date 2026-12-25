"""Runtime configuration from environment variables (and optional inference/.env)."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv(ROOT / ".env")


def _env(name: str, default: str = "") -> str:
    return os.environ.get(f"ISEMO_{name}", default).strip()


@dataclass(frozen=True)
class Settings:
    mode: str
    asr: str
    diarization: str
    ser: str
    uploads_dir: Path
    asr_model: str
    asr_device: str
    ser_factory: str
    ser_config: str
    allow_unverified: bool
    hf_token: str
    sample_rate: int = 16000
    api_key: str = ""
    conflict_jsd_threshold: float = 0.25
    lac_qhat: float = 0.78
    allow_path_endpoints: bool = True
    max_upload_bytes: int = 300 * 1024 * 1024
    worker_timeout_sec: int = 0
    worker_job_dir: str = ""
    max_duration_sec: float = 3 * 60 * 60

    def __post_init__(self) -> None:
        import math
        for name in ("conflict_jsd_threshold", "lac_qhat"):
            value = getattr(self, name)
            if not math.isfinite(value) or not 0.0 <= value <= 1.0:
                raise ValueError(f"Invalid {name}: {value}")
        if self.max_upload_bytes <= 0 or not math.isfinite(self.max_duration_sec) or self.max_duration_sec <= 0:
            raise ValueError("Invalid upload/duration limit")
        if self.worker_timeout_sec:
            if not 0 < self.worker_timeout_sec < 180 or os.name != "posix":
                raise ValueError("Isolated jobs require POSIX and a worker deadline below the HTTP timeout")
            if self.allow_path_endpoints or not Path(self.worker_job_dir).is_absolute():
                raise ValueError("Isolated jobs require multipart-only mode and a private absolute job directory")
        if not self.allow_path_endpoints and not self.api_key:
            raise ValueError("Remote mode requires an API key")

    @staticmethod
    def load() -> "Settings":
        mode = _env("MODE", "mock").lower()
        real = mode == "real"
        return Settings(
            mode=mode,
            asr=_env("ASR", "phowhisper" if real else "mock").lower(),
            diarization=_env("DIARIZATION", "none" if real else "mock").lower(),
            ser=_env("SER", "checkpoint" if real else "mock").lower(),
            uploads_dir=Path(_env("UPLOADS_DIR", str(ROOT.parent / "server" / "data" / "uploads")))
            .expanduser()
            .resolve(),
            asr_model=_env("ASR_MODEL", "vinai/PhoWhisper-small"),
            asr_device=_env("ASR_DEVICE", "auto").lower(),
            ser_factory=_env("SER_FACTORY"),
            ser_config=_env("SER_CONFIG"),
            allow_unverified=_env("ALLOW_UNVERIFIED", "0") in ("1", "true", "yes"),
            hf_token=_env("HF_TOKEN") or os.environ.get("HF_TOKEN", ""),
            api_key=_env("API_KEY") or os.environ.get("INFERENCE_API_KEY", ""),
            conflict_jsd_threshold=float(_env("CONFLICT_JSD_THRESHOLD", "0.25")),
            lac_qhat=float(_env("LAC_QHAT", "0.78")),  # mock only until calibrated bundle exists
            allow_path_endpoints=_env("ALLOW_PATH_ENDPOINTS", "1").lower() in ("1", "true", "yes"),
            max_upload_bytes=int(_env("MAX_UPLOAD_MB", "300")) * 1024 * 1024,
            worker_timeout_sec=int(_env("WORKER_TIMEOUT_SEC", "0")),
            worker_job_dir=_env("WORKER_JOB_DIR"),
            max_duration_sec=float(_env("MAX_DURATION_SEC", "10800")),
        )
