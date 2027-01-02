"""Read only local MELD-VIET candidates. Never import labels as training targets."""

import csv
import json
import hashlib
import subprocess
import os
import re
from collections import Counter
from pathlib import Path


def roots(home):
    if os.getenv("MELD_VIET_ROOT"):
        path = Path(os.environ["MELD_VIET_ROOT"]).expanduser().resolve(strict=True)
        if not path.is_dir():
            raise ValueError("Expected MELD directory")
        return [path]
    result = set()
    for base in [
        home,
        home / "datasets",
        home / "datasets/isemotalk_benchmarks",
        home / "services/isemotalk-private/datasets",
        home / "research/qdser_kltn/data",
        home / ".cache/huggingface/hub",
    ]:
        if base.is_dir():
            for folder in base.iterdir():
                if folder.is_dir() and re.search("meld.*vi|vi.*meld", folder.name, re.I):
                    result.add(folder.resolve())
    return sorted(result)


def audit(folder):
    media = []
    meta = []
    ext = Counter()
    for f in sorted(folder.rglob("*")):
        if not f.is_file() or ".cache" in f.relative_to(folder).parts:
            continue
        suffix = f.suffix.lower()
        ext[suffix] += 1
        if suffix in (".wav", ".mp3", ".mp4", ".flac", ".m4a", ".ogg"):
            media.append(f)
        if suffix in (".csv", ".tsv", ".jsonl"):
            meta.append(f)
    counts = Counter()
    groups = {}
    labels = Counter()
    for path in meta:
        try:
            with path.open(encoding="utf-8-sig") as f:
                rows = (
                    (json.loads(line) for line in f)
                    if path.suffix.lower() == ".jsonl"
                    else csv.DictReader(f, delimiter="\t" if path.suffix.lower() == ".tsv" else ",")
                )
                for row in rows:
                    r = {str(k).lower(): str(v or "").strip().lower() for k, v in row.items()}
                    counts["rows"] += 1
                    label = r.get("emotion") or r.get("label", "")
                    labels[
                        label
                        if label
                        in (
                            "anger",
                            "angry",
                            "sadness",
                            "sad",
                            "joy",
                            "happy",
                            "neutral",
                            "surprise",
                            "fear",
                            "disgust",
                        )
                        else ("other" if label else "missing")
                    ] += 1
                    counts["withSpeaker"] += bool(r.get("speaker") or r.get("speaker_id"))
                    counts["withText"] += bool(r.get("text") or r.get("utterance") or r.get("transcript"))
                    episode = r.get("episode")
                    season = r.get("season")
                    split = r.get("split") or next(
                        (key for key in ["train", "dev", "test"] if key in path.stem.lower()), ""
                    )
                    if season and episode and split:
                        groups.setdefault((season, episode), set()).add(split)
        except (ValueError, AttributeError, csv.Error):
            counts["badTables"] += 1
    seen = set()
    for f in media[:64]:
        try:
            digest = hashlib.sha256(f.read_bytes()).digest()
            counts["duplicateSampleBytes"] += digest in seen
            seen.add(digest)
            raw = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-select_streams",
                    "a:0",
                    "-show_entries",
                    "stream=sample_rate,channels:format=duration",
                    "-of",
                    "json",
                    str(f),
                ],
                capture_output=True,
                timeout=12,
                check=True,
            )
            obj = json.loads(raw.stdout)
            stream = obj["streams"][0]
            counts["mono"] += int(stream["channels"]) == 1
            counts["below16k"] += int(stream["sample_rate"]) < 16000
            counts["underHalfSecond"] += float(obj["format"]["duration"]) < 0.5
            counts["readable"] += 1
        except (OSError, ValueError, KeyError, IndexError, subprocess.SubprocessError):
            counts["probeErrors"] += 1
    return dict(
        media=len(media),
        sample=min(64, len(media)),
        tables=len(meta),
        parquet=ext[".parquet"],
        archives=ext[".zip"] + ext[".tar"] + ext[".gz"],
        checks=dict(counts),
        labels=dict(labels),
        multiSplitEpisodes=sum(len(v) > 1 for v in groups.values()) if groups else None,
        trainingEligible=False,
    )


if __name__ == "__main__":
    dirs = roots(Path.home())
    print("[MELD] local candidates", len(dirs), "excluded from training")
    for i, folder in enumerate(dirs):
        print("[MELD]", i, json.dumps(audit(folder)))
