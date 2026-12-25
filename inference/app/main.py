"""FastAPI inference service for ISEmoTalk (supports local & remote multipart/form-data)."""
from __future__ import annotations

import hmac
import json
import tempfile
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, TypeAdapter, ValidationError, model_validator
from starlette.concurrency import run_in_threadpool

from . import audio
from .adapters import build_asr, build_diarizer, build_ser
from .adapters.base import ModelNotReady
from .config import Settings
from .service import InferenceService, PathNotAllowed
from .worker_job import analyze_isolated, JobError, validate_id


class PathBody(BaseModel):
    path: str


class TranscribeBody(PathBody):
    agent_channel: int = Field(0, ge=0, le=1)


class SegmentIn(BaseModel):
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    text: str = Field(default="", max_length=20000)

    @model_validator(mode="after")
    def check_times(self):
        if self.end <= self.start:
            raise ValueError("end must be greater than start")
        return self


class DiarizeBody(PathBody):
    segments: list[SegmentIn] = Field(max_length=5000)


class UtteranceIn(SegmentIn):
    id: str = Field(min_length=1, max_length=200)
    speaker: Literal["agent", "customer", "unknown"] = "unknown"
    asrConf: Optional[float] = Field(default=None, ge=0, le=1, allow_inf_nan=False)


class EmotionBody(PathBody):
    utterances: list[UtteranceIn] = Field(min_length=1, max_length=5000)
    agent_channel: int = Field(0, ge=0, le=1)


def create_app(settings: Optional[Settings] = None, service: Optional[InferenceService] = None) -> FastAPI:
    settings = settings or Settings.load()
    svc = service or InferenceService(settings, build_asr(settings), build_diarizer(settings), build_ser(settings))
    app = FastAPI(title="ISEmoTalk RA-ALSER v2 Inference", version="2.0.0")
    app.state.service = svc

    @app.middleware("http")
    async def verify_api_key(request: Request, call_next):
        if settings.api_key and request.url.path.startswith("/v1/"):
            if not hmac.compare_digest(request.headers.get("x-api-key", "").encode(), settings.api_key.encode()):
                return JSONResponse(status_code=401, content={"detail": {"code": "unauthorized", "message": "Invalid X-API-Key."}})
        if not settings.allow_path_endpoints and request.url.path in {"/v1/audio/probe", "/v1/transcribe", "/v1/diarize", "/v1/emotion"}:
            return JSONResponse(status_code=403, content={"detail": "Local path endpoints are disabled."})
        return await call_next(request)

    @app.exception_handler(JobError)
    async def _job_error(_: Request, e: JobError):
        return JSONResponse(status_code=e.status, content={"detail": {"code": e.code, "message": str(e)}})

    @app.exception_handler(ModelNotReady)
    async def _not_ready(_: Request, e: ModelNotReady):
        return JSONResponse(status_code=503, content={"detail": {"code": "model_not_ready", "message": str(e)}})

    @app.exception_handler(audio.AudioError)
    async def _bad_audio(_: Request, e: audio.AudioError):
        return JSONResponse(status_code=400, content={"detail": {"code": "bad_audio", "message": str(e)}})

    @app.exception_handler(PathNotAllowed)
    async def _forbidden(_: Request, e: PathNotAllowed):
        return JSONResponse(status_code=403, content={"detail": {"code": "forbidden_path", "message": str(e)}})

    @app.get("/health")
    def liveness():
        return {"status": "ok"}

    @app.get("/v1/health")
    def health():
        return svc.health()

    @app.post("/v1/analyze")
    async def analyze(
        request: Request,
        file: UploadFile = File(...),
        agent_channel: int = Form(0),
        utterances_json: Optional[str] = Form(None),
    ):
        if agent_channel not in (0, 1):
            raise HTTPException(status_code=422, detail="agent_channel phải là 0 hoặc 1.")
        tmp_path: Optional[str] = None
        try:
            job_id = request.headers.get("x-job-id")
            if settings.worker_timeout_sec:
                validate_id(job_id)
            overrides = None
            if utterances_json is not None:
                if len(utterances_json) > 2_000_000:
                    raise HTTPException(status_code=413, detail="Transcript too large.")
                try:
                    raw = json.loads(utterances_json)
                    if not isinstance(raw, list) or not 1 <= len(raw) <= 5000:
                        raise ValueError("expected 1..5000 utterances")
                    if not all(isinstance(u, dict) for u in raw):
                        raise ValueError("expected utterance objects")
                    rows = []
                    for i, u in enumerate(raw):
                        u = dict(u)
                        if "id" not in u:
                            u["id"] = f"u{i+1:04d}"
                        if "asrConf" not in u and "asr_conf" in u:
                            u["asrConf"] = u["asr_conf"]
                        rows.append(u)
                    overrides = [u.model_dump() for u in TypeAdapter(list[UtteranceIn]).validate_python(rows)]
                    if len({u["id"] for u in overrides}) != len(overrides):
                        raise ValueError("duplicate utterance IDs")
                except (ValueError, ValidationError, TypeError) as e:
                    raise HTTPException(status_code=422, detail="Invalid utterances_json (IDs, timestamps, speaker or confidence).") from e
            suffix = Path(file.filename or "audio.wav").suffix.lower()
            if suffix not in {".wav", ".mp3", ".m4a", ".ogg", ".flac", ".webm", ".aac", ".mp4"}:
                raise HTTPException(status_code=415, detail="Unsupported audio filename extension.")
            size = 0
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
                tmp_path = tmp.name
                while chunk := await file.read(1 << 20):
                    size += len(chunk)
                    if size > settings.max_upload_bytes:
                        raise HTTPException(status_code=413, detail="Audio exceeds configured upload limit.")
                    tmp.write(chunk)
            if not size:
                raise HTTPException(status_code=400, detail="Empty audio upload.")
            if settings.worker_timeout_sec:
                return await run_in_threadpool(analyze_isolated, settings, tmp_path, agent_channel, overrides, job_id)
            return await run_in_threadpool(svc.analyze_file, tmp_path, agent_channel=agent_channel, utterances_override=overrides, allow_external=True)
        finally:
            await file.close()
            if tmp_path:
                Path(tmp_path).unlink(missing_ok=True)

    @app.post("/v1/audio/probe")
    def probe(body: PathBody):
        return svc.probe(body.path)

    @app.post("/v1/transcribe")
    def transcribe(body: TranscribeBody):
        return svc.transcribe(body.path, body.agent_channel)

    @app.post("/v1/diarize")
    def diarize(body: DiarizeBody):
        return svc.diarize(body.path, [s.model_dump() for s in body.segments])

    @app.post("/v1/emotion")
    def emotion(body: EmotionBody):
        ids = [u.id for u in body.utterances]
        if len(set(ids)) != len(ids):
            raise HTTPException(status_code=422, detail="Mã câu nói bị trùng.")
        return svc.emotion(body.path, [u.model_dump() for u in body.utterances], body.agent_channel)

    return app


app = create_app()
