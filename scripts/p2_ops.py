"""FTISU P2 operations. No worker HTTP, environment dumps, DB mutations or transcript output."""

import hashlib
import os
import signal
import subprocess
import sys
from pathlib import Path

OLD = "acf06463da37d607fd374ff9eae29b8d6e7861a63e22f24c5c059b56b5a133bc"
CPU_ARGS = [b"-I", b"-B", b"-u", b"scripts/p3_batch.py", b"full", b"04551cc5ae96433a8fb16be7aea201b5f82e839e"]


def stop_cpu(proc=Path("/proc")):
    matches = []
    for p in proc.glob("[0-9]*"):
        try:
            if p.stat().st_uid != os.getuid():
                continue
            if (p / "cmdline").read_bytes().rstrip(b"\0").split(b"\0")[1:] != CPU_ARGS:
                continue
            fd = os.pidfd_open(int(p.name))
            try:
                if (p / "cmdline").read_bytes().rstrip(b"\0").split(b"\0")[1:] != CPU_ARGS:
                    continue
                if b"CUDA_VISIBLE_DEVICES=" not in (p / "environ").read_bytes().split(b"\0"):
                    continue
                if hashlib.sha256((p / "cwd/scripts/p3_batch.py").read_bytes()).hexdigest() != OLD:
                    continue
                matches.append((p.name, os.dup(fd)))
            finally:
                os.close(fd)
        except (OSError, ValueError):
            continue
    if len(matches) > 1:
        raise SystemExit("[STOP] Multiple original jobs, none stopped")
    if not matches:
        print("[CPU] original run finished or absent")
    for pid, fd in matches:
        try:
            signal.pidfd_send_signal(fd, signal.SIGTERM)
            print("[CPU] SIGTERM sent only to verified CPU batch", pid)
        except ProcessLookupError:
            print("[CPU] already finished")
        finally:
            os.close(fd)


def inventory():
    import csv
    import re
    from collections import Counter

    h = Path.home()
    for root in [h / "research/qdser_kltn", h / "SER_VI_TRANSFER"]:
        print("[REPO]", root.name, root.is_dir())
        if not root.is_dir():
            continue
        print(
            "HEAD",
            subprocess.run(
                ["git", "-C", str(root), "rev-parse", "--short=12", "HEAD"], capture_output=True, text=True
            ).stdout.strip()
            or "not tracked",
        )
        counts = Counter()
        rows = []
        for base, dirs, names in os.walk(root):
            loc = Path(base).relative_to(root)
            dirs[:] = sorted(
                d
                for d in dirs
                if not d.startswith(".")
                and d.lower()
                not in {
                    "envs",
                    "node_modules",
                    "venv",
                    "__pycache__",
                    "final_test",
                    "test",
                    "wavs",
                    "audio",
                    "uploads",
                    "chunks",
                }
                and len(loc.parts) < 7
            )
            for name in sorted(names):
                p = Path(base) / name
                rel = str(p.relative_to(root))
                if not re.fullmatch(r"[a-zA-Z0-9_./-]+", rel):
                    continue
                if re.search(
                    r"(train|calibrat|f4|mix|phowhisper|vnemos|continuation|split|strict)", name, re.I
                ) and name.endswith((".py", ".sh")):
                    counts["code"] += 1
                    if len(rows) < 40 or "ra_alser_v2_2/" in rel:
                        rows.append(rel)
                if name.endswith((".pt", ".ckpt", ".safetensors", ".npy", ".npz")):
                    counts[p.suffix] += 1
                if name.endswith((".jsonl", ".csv", ".json")) and re.search(
                    "dev|calib|test|vnemos|split|manifest", name, re.I
                ):
                    counts["metadata"] += 1
                    if counts["metadata"] <= 12 or (
                        counts["metadata"] <= 250
                        and re.search(r"vnemos|split|calib|dev|test", name, re.I)
                        and "outputs/" not in rel
                    ):
                        print("path only", rel)
        print("inventory", dict(counts))
        for row in rows:
            print("code", row)
        print("emotion2vec_base", (root / "models/emotion2vec_base").is_dir())
        for sub in (
            "outputs/ra_alser_v2_2/final_test",
            "outputs/ra_alser_v2_2/candidates",
            "outputs/ra_alser_v2_final/features",
        ):
            print(sub, "directory exists", (root / sub).is_dir())
        train = root / "src/ra_alser_v2_2/train_v2.py"
        if train.is_file():
            for n, line in enumerate(train.read_text().splitlines(), 1):
                if re.search(r"0?\.35\b|\b35\s*/\s*100|top3|telephony|aug_prob|FOLDS\s*=", line, re.I):
                    if re.search("token|secret|password|key|transcript", line, re.I):
                        continue
                    print("policy", n, re.sub(r"[^a-zA-Z0-9_ .,:=+*/()<>-]", "", line)[:150])
        cache = root / "outputs/ra_alser_v2_final/features/items.csv"
        if cache.is_file():
            counts = Counter()
            ids = set()
            labels = Counter()
            with cache.open(encoding="utf-8-sig") as f:
                for r in csv.DictReader(f):
                    ds, split, cond = [r.get(k, "").lower() for k in ("dataset", "split", "condition")]
                    if "test" in split or ds not in ("vnemos", "visec", "lucee"):
                        continue
                    if not re.fullmatch(r"[a-z_0-9-]{1,32}", split + cond):
                        continue
                    counts[ds, split, cond] += 1
                    if ds == "vnemos" and cond == "clean":
                        ids.add(r.get("uid"))
                        label = r.get("label", "")
                        labels[
                            label
                            if label in ("neutral", "happy", "sad", "angry", "0", "1", "2", "3")
                            else "other"
                        ] += 1
            print("non-test cache", dict(counts), "VNEMOS unique clean", len(ids), dict(labels))
        out = root / "outputs/ra_alser_v2_2"
        print(
            "v22 done",
            sum(1 for _ in (out / "training").glob("*/*/done.json")),
            "OOF files",
            sum(1 for _ in (out / "training").rglob("*oof*.np*")),
        )
        print(
            "v22 frozen files",
            sorted(
                p.name
                for p in (root / "artifacts/model_bundle_v2_2").glob("*")
                if p.suffix in (".json", ".pt")
            ),
        )
        for f in sorted((out / "evaluation").glob("*/classification.csv")):
            with f.open() as stream:
                print(
                    "VNEMOS n",
                    f.parent.name,
                    sorted(
                        {
                            r["n"]
                            for r in csv.DictReader(stream)
                            if r.get("scope", "").upper() == "VNEMOS" and r.get("n", "").isdigit()
                        }
                    ),
                )


if __name__ == "__main__":
    if sys.argv[1:] == ["stop-cpu"]:
        stop_cpu()
    elif sys.argv[1:] == ["inventory"]:
        inventory()
    else:
        raise SystemExit(2)
