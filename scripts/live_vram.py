"""Sample worker process tree only. Start before Live replay and stop with Ctrl+C."""

import json
import subprocess
import time
from pathlib import Path


def pids(root):
    seen = set()
    todo = [root]
    while todo:
        pid = todo.pop()
        if pid in seen:
            continue
        seen.add(pid)
        for path in Path("/proc", pid, "task").glob("*/children"):
            try:
                todo.extend(path.read_text().split())
            except FileNotFoundError:
                pass
    return seen


def main():
    root = subprocess.check_output(
        ["systemctl", "--user", "show", "isemotalk-ai.service", "-p", "MainPID", "--value"], text=True
    ).strip()
    if int(root) < 1:
        raise RuntimeError("Missing AI worker")
    samples = []
    start = time.time()
    print("[LIVE] monitoring AI worker. Stop with Ctrl+C after export.")
    try:
        while True:
            ids = pids(root)
            data = subprocess.check_output(
                [
                    "nvidia-smi",
                    "-i",
                    "0",
                    "--query-compute-apps=pid,used_gpu_memory",
                    "--format=csv,noheader,nounits",
                ],
                text=True,
                timeout=5,
            )
            values = [
                int(m.strip())
                for pid, m in (line.split(",") for line in data.splitlines() if "," in line)
                if pid.strip() in ids and m.strip().isdigit()
            ]
            samples.append((time.time(), sum(values) if values else None))
            if len(samples) % 20 == 0:
                print("[LIVE] current MiB", samples[-1][1])
            time.sleep(0.25)
    except KeyboardInterrupt:
        path = Path.home() / ".local/share/isemotalk-experiments" / f"live-{int(start)}.json"
        path.write_text(json.dumps(samples))
        valid = [v for _, v in samples if v is not None]
        print(
            "[LIVE] sampled worker peak MiB",
            max(valid, default=None),
            "valid",
            len(valid),
            "samples",
            len(samples),
            "duration s",
            round(time.time() - start),
        )


if __name__ == "__main__":
    main()
