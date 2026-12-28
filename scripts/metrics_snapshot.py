"""Write aggregate Prometheus snapshots. No network listener, API secret or worker required."""

import argparse
import json
import math
import os
import shutil
import sqlite3
import statistics
import subprocess
import time
from contextlib import closing
from pathlib import Path
from tempfile import NamedTemporaryFile

OUTPUT = Path(__file__).resolve().parents[1] / "monitoring" / "snapshot"


def stages(raw):
    """Accept only worker durations, never infer times from web batch timestamps."""
    try:
        entries = json.loads(raw)
        items = {e["stage"]: e for e in entries}
        if len(items) != len(entries):
            return None
        values = {}
        for stage in ("validate", "transcribe", "diarize", "emotion"):
            item = items[stage]
            if stage == "diarize" and item["state"] == "skipped":
                continue
            ms = item["inferenceMs"]
            if item["state"] != "done" or type(ms) not in (int, float) or ms < 0 or not math.isfinite(ms):
                return None
            values[stage] = ms / 1000
        return values
    except (TypeError, KeyError, ValueError, OverflowError, RecursionError):
        return None


def studio(path):
    # Same effective review rule as server/src/repo.ts. Only the queue spans all sources.
    uri = path.resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=1)) as db:
        db.execute("PRAGMA query_only = ON")
        db.execute("BEGIN")
        queue = dict(db.execute("SELECT status, count(*) FROM calls GROUP BY status"))
        ready, done = db.execute("""
            SELECT count(*), count(*) FILTER (WHERE review_status='reviewed'
              AND op_status!='unassessed' AND emo_status!='unassessed')
            FROM calls WHERE status='ready' AND provenance='real'""").fetchone()
        metrics = {f"jobs_{state}": queue.get(state, 0) for state in ("queued", "processing", "failed")}
        metrics.update(real_ready=ready, reviewed=done, backlog=ready - done)
        n, accepted, abstained, alerts, known, confidence, reviewed, corrected = db.execute("""
            SELECT count(*),count(*) FILTER (WHERE decision='AUTO_ACCEPT'),
              count(*) FILTER (WHERE decision='ABSTAIN'),count(*) FILTER (WHERE conflict_alert=1),
              count(conflict_alert),avg(CASE WHEN fu_conf BETWEEN 0 AND 1 THEN fu_conf END),
              count(*) FILTER (WHERE decision='AUTO_ACCEPT' AND (orig_text IS NULL OR orig_text=text)
                AND review_decision IN ('confirmed','corrected')),
              count(*) FILTER (WHERE decision='AUTO_ACCEPT' AND (orig_text IS NULL OR orig_text=text)
                AND review_decision='corrected' AND review_emotion!=fu_emotion)
            FROM utterances u JOIN calls c ON c.id=u.call_id
            WHERE c.status='ready' AND c.provenance='real'
              AND u.decision IN ('AUTO_ACCEPT','ABSTAIN')""").fetchone()
        metrics.update(decisions=n, labels_checked=reviewed)
        if n:
            metrics.update(auto_accept_ratio=accepted / n, abstain_ratio=abstained / n)
        if known:
            metrics["conflict_ratio"] = alerts / known
        if confidence is not None:
            metrics["confidence_mean"] = confidence
        if reviewed:
            metrics["correction_ratio"] = corrected / reviewed
        emotions = dict(
            db.execute("""
            SELECT fu_emotion, count(*) FROM utterances u JOIN calls c ON c.id=u.call_id
            WHERE c.status='ready' AND c.provenance='real' AND u.decision='AUTO_ACCEPT'
            GROUP BY fu_emotion""")
        )
        for label in ("neutral", "happy", "angry", "sad"):
            metrics[f"accepted_{label}"] = emotions.get(label, 0)
        rows = db.execute("""
            SELECT duration,stage_log FROM calls WHERE status='ready' AND provenance='real'
              AND source='upload' AND duration>0 ORDER BY created_at DESC,id DESC LIMIT 200""").fetchall()
    times = [
        (d, v) for d, raw in rows if (v := stages(raw)) and isinstance(d, (int, float)) and math.isfinite(d)
    ]
    metrics.update(sample_calls=len(rows), timed_calls=len(times))
    if times:
        metrics["stage_rtf"] = sum(sum(v.values()) for _, v in times) / sum(d for d, _ in times)
        for key in ("validate", "transcribe", "diarize", "emotion"):
            observations = [v[key] for _, v in times if key in v]
            if observations:
                metrics[key + "_median_seconds"] = statistics.median(observations)
    return metrics


def gpu(index):
    try:
        args = [
            "nvidia-smi",
            "-i",
            str(index),
            "--query-gpu=utilization.gpu,memory.used,memory.total",
            "--format=csv,noheader,nounits",
        ]
        line = subprocess.run(args, check=True, capture_output=True, text=True, timeout=3).stdout
        load, used, total = map(int, line.strip().split(","))
        if 0 <= load <= 100 and 0 <= used <= total and total:
            return {
                "gpu_up": 1,
                "gpu_busy_ratio": load / 100,
                "gpu_used_bytes": used * 1048576,
                "gpu_total_bytes": total * 1048576,
            }
    except (ValueError, OSError, subprocess.SubprocessError):
        pass
    return {"gpu_up": 0}


def snapshot(db, gpu_index=None):
    out = {"snapshot_timestamp_seconds": int(time.time())}
    try:
        out.update(studio(db))
        out["db_up"] = 1
    except (sqlite3.Error, OSError):
        out["db_up"] = 0
    if gpu_index is not None:
        out.update(gpu(gpu_index))
    try:
        out["host_load_1m"] = os.getloadavg()[0]
        out["disk_free_bytes"] = shutil.disk_usage(db.parent).free
        out["host_uptime_seconds"] = float(Path("/proc/uptime").read_text().split()[0])
        mem = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines())
        out["host_available_bytes"] = int(mem["MemAvailable"].split()[0]) * 1024
    except (KeyError, OSError, ValueError, AttributeError, IndexError):
        pass
    return "".join(f"# TYPE isemo_{k} gauge\nisemo_{k} {v}\n" for k, v in sorted(out.items()))


def write(text, folder=OUTPUT):
    folder.mkdir(mode=0o700, exist_ok=True)
    with NamedTemporaryFile("w", dir=folder, delete=False) as f:
        f.write(text)
    Path(f.name).replace(folder / "metrics")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--db", type=Path, required=True)
    cli.add_argument("--gpu-index", type=int, help="Optional system-wide GPU, not worker-specific")
    cli.add_argument("--watch", action="store_true", help="Update every 30 seconds until interrupted")
    args = cli.parse_args()
    if not args.db.is_file() or (args.gpu_index is not None and args.gpu_index < 0):
        cli.error("Expected an existing Studio DB and nonnegative GPU index")
    try:
        while True:
            payload = snapshot(args.db, args.gpu_index)
            write(payload)
            if "isemo_db_up 0\n" in payload:
                print("Cannot read Studio schema or database", flush=True)
                if not args.watch:
                    raise SystemExit(1)
            if not args.watch:
                break
            time.sleep(30)
    except KeyboardInterrupt:
        pass
