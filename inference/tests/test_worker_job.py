"""No network, CUDA, model or production state required."""

import contextlib
import os
import sqlite3
import subprocess
import sys
from dataclasses import replace

import pytest

from app.config import Settings
from app.worker_job import JobError, _communicate, reserve, validate_id

pytestmark = pytest.mark.skipif(os.name != "posix", reason="Opt-in POSIX worker")


def test_lock_across_two_processes_and_replay(tmp_path):
    with reserve(tmp_path, "a" * 32):
        code = """import sys
from pathlib import Path
from app.worker_job import reserve, JobError
try:
    with reserve(Path(sys.argv[1]), 'b'*32):
        raise RuntimeError("acquired occupied slot")
except JobError as exc:
    assert exc.status == 429
"""
        subprocess.run([sys.executable, "-c", code, str(tmp_path)], check=True, timeout=10)
    with pytest.raises(JobError) as duplicate, reserve(tmp_path, "a" * 32):
        pytest.fail("repeated job was started")
    assert duplicate.value.status == 409
    with reserve(tmp_path, "b" * 32):
        pass


def test_timed_out_child_is_reaped_before_reuse(tmp_path):
    with pytest.raises(JobError) as error, reserve(tmp_path, "1" * 32) as fd:
        proc = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(15)"],
            pass_fds=(fd,),
            stdin=subprocess.PIPE,
            start_new_session=True,
        )
        _communicate(proc, b"", 0.12)
    assert error.value.status == 504
    assert proc.returncode is not None and proc.returncode < 0
    with reserve(tmp_path, "2" * 32):
        pass
    with contextlib.closing(sqlite3.connect(tmp_path / "jobs.sqlite")) as db:
        assert db.execute("SELECT state FROM jobs ORDER BY id").fetchall() == [("timeout",), ("complete",)]


def test_failure_leaves_slot_available(tmp_path):
    with pytest.raises(RuntimeError), reserve(tmp_path, "a" * 32):
        raise RuntimeError("fixture")
    with reserve(tmp_path, "b" * 32):
        pass
    with contextlib.closing(sqlite3.connect(tmp_path / "jobs.sqlite")) as db:
        assert db.execute("SELECT state FROM jobs ORDER BY id").fetchall() == [("failed",), ("complete",)]


def test_invalid_isolation_settings_are_rejected(tmp_path):
    cfg = replace(
        Settings.load(),
        allow_path_endpoints=False,
        api_key="unit-test",
        worker_timeout_sec=30,
        worker_job_dir=str(tmp_path),
    )
    for patch in (
        {"allow_path_endpoints": True},
        {"worker_timeout_sec": 180},
        {"worker_job_dir": "relative"},
    ):
        with pytest.raises(ValueError):
            replace(cfg, **patch)
    for job_id in (None, "", "x", "Z" * 32):
        with pytest.raises(JobError):
            validate_id(job_id)
