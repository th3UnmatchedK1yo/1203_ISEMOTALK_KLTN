"""Opt-in Linux multipart worker. A private directory represents one shared execution slot."""

from __future__ import annotations

import contextlib
import json
import os
import re
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from dataclasses import asdict
from pathlib import Path


class JobError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code


def validate_id(job_id):
    if not re.fullmatch(r"[0-9a-f]{32}", job_id or ""):
        raise JobError(422, "job_id", "Use a unique 32-character hexadecimal X-Job-ID.")


@contextlib.contextmanager
def reserve(directory: Path, job_id: str):
    """Keep the lock until reaping, even if the HTTP caller disconnects."""
    import fcntl

    validate_id(job_id)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    stat = directory.stat()
    if directory.is_symlink() or stat.st_uid != os.getuid() or stat.st_mode & 0o077:
        raise JobError(503, "slot_config", "Worker job directory must be private and owned by the worker.")
    with (directory / "slot.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise JobError(429, "worker_busy", "Worker đang bận. Chưa chạy tác vụ này.") from exc
        with contextlib.closing(sqlite3.connect(directory / "jobs.sqlite", isolation_level=None)) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS jobs(
                  id TEXT PRIMARY KEY, state TEXT NOT NULL, started INTEGER NOT NULL, elapsed_ms INTEGER)""")
            # Holding this lock proves no cooperating job remains active for this slot.
            db.execute("UPDATE jobs SET state='interrupted' WHERE state='running'")
            try:
                db.execute("INSERT INTO jobs VALUES (?, 'running', ?, NULL)", (job_id, int(time.time())))
            except sqlite3.IntegrityError as exc:
                raise JobError(
                    409, "duplicate_job", "Mã tác vụ đã được dùng. Hệ thống không chạy lại tự động."
                ) from exc
            start = time.monotonic()
            state = "failed"
            try:
                yield lock.fileno()
                state = "complete"
            except subprocess.TimeoutExpired as exc:
                state = "timeout"
                raise JobError(504, "worker_timeout", "Worker đã dừng tác vụ quá hạn.") from exc
            finally:
                db.execute(
                    "UPDATE jobs SET state=?, elapsed_ms=? WHERE id=?",
                    (state, round((time.monotonic() - start) * 1000), job_id),
                )


def _communicate(proc, payload, timeout):
    try:
        proc.communicate(input=payload, timeout=timeout)
    finally:
        if proc.returncode is None:
            # Popen created a fresh session for this job only. Reap before releasing its slot.
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def analyze_isolated(settings, path, agent_channel, overrides, job_id):
    with reserve(Path(settings.worker_job_dir), job_id) as fd, tempfile.TemporaryFile() as out:
        # Transfer the request via an anonymous pipe, never via argv, logs or the ledger.
        payload = json.dumps(
            [asdict(settings), path, agent_channel, overrides], default=os.fspath, allow_nan=False
        ).encode()
        proc = subprocess.Popen(
            [sys.executable, "-m", "app.worker_job", str(out.fileno())],
            cwd=Path(__file__).resolve().parents[1],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            pass_fds=(fd, out.fileno()),
            start_new_session=True,
        )
        _communicate(proc, payload, settings.worker_timeout_sec)
        if proc.returncode:
            raise JobError(500, "worker_failed", "Tiến trình suy luận dừng bất thường.")
        out.seek(0)
        status, result = json.load(out)
        if status != 200:
            raise JobError(status, result["code"], result["message"])
        return result


def main():
    from .adapters import build_asr, build_diarizer, build_ser
    from .adapters.base import ModelNotReady
    from .audio import AudioError
    from .config import Settings
    from .service import InferenceService

    raw, path, channel, overrides = json.load(sys.stdin.buffer)
    raw["uploads_dir"] = Path(raw["uploads_dir"])
    cfg = Settings(**raw)
    try:
        service = InferenceService(cfg, build_asr(cfg), build_diarizer(cfg), build_ser(cfg))
        reply = [200, service.analyze_file(path, channel, overrides, allow_external=True)]
    except AudioError:
        reply = [400, {"code": "bad_audio", "message": "Không đọc được bản ghi."}]
    except ModelNotReady:
        reply = [503, {"code": "model_not_ready", "message": "Mô hình chưa sẵn sàng."}]
    with os.fdopen(int(sys.argv[1]), "w", encoding="utf-8") as stream:
        json.dump(reply, stream, allow_nan=False)


if __name__ == "__main__":
    main()
