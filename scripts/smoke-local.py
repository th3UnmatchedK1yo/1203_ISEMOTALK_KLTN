"""Exercise a disposable authenticated CPU demo on loopback with no real recordings."""

import contextlib
import io
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import wave

import httpx
import numpy as np


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@contextlib.contextmanager
def run(args, cwd, env, health):
    proc = subprocess.Popen(args, cwd=cwd, env=env)
    try:
        for _ in range(150):
            if proc.poll() is not None:
                raise RuntimeError("Demo process stopped")
            try:
                if httpx.get(health, timeout=1, trust_env=False).status_code == 200:
                    break
            except httpx.TransportError:
                pass
            time.sleep(0.2)
        else:
            raise RuntimeError("Demo startup timed out")
        yield
    finally:
        proc.terminate()
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def main():
    root = Path(__file__).resolve().parents[1]
    key, password = secrets.token_hex(32), secrets.token_hex(24)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("ISEMO_", "INFERENCE_", "VITE_"))}
    with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:
        ai = port()
        worker = f"http://127.0.0.1:{ai}"
        # Override adapter choices explicitly, including when a local dotenv exists.
        worker_env = dict(
            env,
            ISEMO_MODE="mock",
            ISEMO_ASR="mock",
            ISEMO_DIARIZATION="mock",
            ISEMO_SER="mock",
            ISEMO_API_KEY=key,
            ISEMO_WORKER_TIMEOUT_SEC="60" if os.name == "posix" else "0",
            ISEMO_WORKER_JOB_DIR=str(Path(tmp) / "private-jobs"),
            ISEMO_ALLOW_PATH_ENDPOINTS="0",
        )
        stack.enter_context(
            run(
                [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(ai)],
                root / "inference",
                worker_env,
                worker + "/health",
            )
        )
        web = port()
        url = f"http://127.0.0.1:{web}"
        web_env = dict(
            env,
            NODE_ENV="development",
            ISEMO_DEMO_STATIC="1",
            HOST="127.0.0.1",
            PORT=str(web),
            TRUST_PROXY="0",
            INFERENCE_BASE_URL=worker,
            INFERENCE_API_KEY=key,
            INFERENCE_TRANSPORT="multipart",
            ISEMO_DATA_DIR=tmp,
            ISEMO_QA_PASSWORD=password,
            ISEMO_ADMIN_PASSWORD=secrets.token_hex(24),
            ISEMO_AUDIO_MINUTES_24H="1",
            ISEMO_MAX_ACTIVE_JOBS="2",
        )
        stack.enter_context(
            run(["node", "--import", "tsx", "server/src/index.ts"], root, web_env, url + "/api/health")
        )
        client = stack.enter_context(httpx.Client(base_url=url, headers={"Origin": url}, trust_env=False))
        assert 'lang="vi"' in client.get("/").raise_for_status().text
        assert client.get("/api/calls").status_code == 401
        assert httpx.get(worker + "/v1/health", trust_env=False).status_code == 401
        client.post(
            "/api/auth/login", json={"username": "qa_reviewer", "password": password}
        ).raise_for_status()
        audio = io.BytesIO()
        with wave.open(audio, "wb") as file:
            file.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            file.writeframes((np.sin(np.arange(48000) * 0.04) * 1000).astype("<i2").tobytes())
        response = client.post(
            "/api/calls/upload", files={"audio": ("fixture.wav", audio.getvalue(), "audio/wav")}
        )
        cid = response.raise_for_status().json()["id"]
        for _ in range(160):
            detail = client.get("/api/calls/" + cid).raise_for_status().json()
            if detail["status"] in ("ready", "failed"):
                break
            time.sleep(0.25)
        assert detail["status"] == "ready", detail.get("error")
        assert detail["provenance"] == "mock" and detail["utterances"]
        assert {"validate", "transcribe", "emotion"} <= {
            s["stage"] for s in detail["stageLog"] if s.get("inferenceMs", -1) >= 0
        }
        if os.name == "posix":
            job = detail["stageLog"][0]["workerJobId"]
            duplicate = httpx.post(
                worker + "/v1/analyze",
                headers={"X-API-Key": key, "X-Job-ID": job},
                files={"file": ("fixture.wav", audio.getvalue(), "audio/wav")},
                trust_env=False,
            )
            assert duplicate.status_code == 409
        assert client.delete("/api/calls/" + cid).status_code == 403
        client.post("/api/auth/logout").raise_for_status()
        assert client.get("/api/calls").status_code == 401
        print("PASS isolated mock login, WAV upload, inference, timings, permissions, logout")


if __name__ == "__main__":
    main()
