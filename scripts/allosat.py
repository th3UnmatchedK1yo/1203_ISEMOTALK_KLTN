"""Local AlloSat acoustic baseline. No ASR, transcript, server, emotion remapping or GPU."""

import argparse
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import wave
import unicodedata

import numpy as np


def check(test, message):
    if not test:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def norm(s):
    return re.sub(
        "[^a-z0-9]", "", unicodedata.normalize("NFKD", s.casefold()).encode("ascii", "ignore").decode()
    )


def number(s):
    v = float(s.strip().replace(",", "."))
    check(math.isfinite(v), "Non-finite annotation")
    return v


def labels(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        rows = csv.DictReader(f, delimiter=";")
        check(rows.fieldnames == ["name", "timestep", "satisfaction"], "Incorrect label table")
        points = [(number(row["timestep"]), number(row["satisfaction"])) for row in rows]
    check(len(points) >= 8, "Insufficient labels")
    t, y = np.asarray(points).T
    # This distribution starts at 0.25 seconds. Map each end tick to its preceding interval.
    check(
        np.allclose(t, np.arange(1, len(t) + 1) / 4, rtol=0, atol=1e-5),
        "Expected complete 250 ms labels starting at 0.25 s",
    )
    check(y.min() >= 0 and y.max() <= 1, "Unexpected satisfaction scale in release")
    return t, y


def inventory(root):
    root = root.resolve(strict=True)
    if (root / "AlloSat_corpus").is_dir():
        root = root / "AlloSat_corpus"

    def index(folder, extension):
        found = {}
        for f in sorted((root / folder).glob("*." + extension)):
            key = norm(f.stem)
            check(
                f.resolve().is_relative_to(root)
                and f.is_file()
                and not f.is_symlink()
                and key
                and key not in found,
                "Invalid or duplicate utterance ID",
            )
            found[key] = f
        return found

    audio = index("audio", "wav")
    official = index("annotations/labels", "csv")
    check(audio and audio.keys() == official.keys(), "Expected one annotations/labels CSV for every WAV")
    groups = {}
    seen = set()
    for split in ("train", "dev", "test"):
        files = list(root.rglob(split + ".txt"))
        check(len(files) == 1 and files[0].resolve().is_relative_to(root), "Missing or duplicated split file")
        group = []
        for line in files[0].read_text(encoding="utf-8-sig").splitlines():
            name = line.strip().replace(chr(92), "/").rsplit("/", 1)[-1]
            if not name:
                continue
            key = norm(re.sub(r"(?i)\.(wav|csv|ctm|stm)$", "", name))
            check(key in audio and key not in seen, "Unknown, repeated or overlapping ID in " + split)
            seen.add(key)
            group.append(key)
        check(group, "Empty split")
        groups[split] = group
    check(seen == audio.keys(), "Split files do not cover all calls")
    return {k: (a, official[k]) for k, a in audio.items()}, groups


def verify_grid(audio, annotation):
    with wave.open(str(audio)) as f:
        duration = f.getnframes() / f.getframerate()
    t, y = labels(annotation)
    check(abs(duration - t[-1]) <= 0.51, "Annotation and audio duration differ")
    return t, y


def features(wav):
    # Keep the original timeline. Restrict FFmpeg to local audio, with a one-hour ceiling.
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-f",
        wav.suffix[1:].lower(),
        "-i",
        str(wav),
        "-vn",
        "-t",
        "3601",
        "-ac",
        "1",
        "-ar",
        "8000",
        "-f",
        "s16le",
        "pipe:1",
    ]
    raw = subprocess.run(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=100, check=True
    ).stdout
    x = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
    check(8000 <= len(x) <= 3600 * 8000, "Unexpected file duration")
    chunks = x[: len(x) // 2000 * 2000].reshape(-1, 2000)
    pieces = []
    for i in range(0, len(chunks), 128):
        v = chunks[i : i + 128].reshape(-1, 10, 200)
        level = np.sqrt(np.mean(v * v, axis=2))
        mag = np.abs(np.fft.rfft(v * np.hanning(200), axis=2))
        mass = mag.sum(axis=2) + 1e-7
        centroid = (mag * np.arange(mag.shape[-1])).sum(axis=2) / mass
        zc = (np.diff(np.signbit(v), axis=2)).mean(axis=2)
        bands = [mag[:, :, a:b].sum(axis=2) / mass for a, b in [(2, 8), (8, 25), (25, 60), (60, 95)]]
        parts = [np.log(level + 1e-6), centroid, zc, *bands]
        pieces.append(
            np.stack(
                [f(z, axis=1) for z in parts for f in (np.mean, np.std)] + [(level > 0.003).mean(axis=1)],
                axis=1,
            )
        )
    values = np.concatenate(pieces)
    # Non-overlapping 2 s windows. No borrowing future frames or annotations in gaps.
    return values, sha(raw)


def windows(feat, t, y):
    duration = len(feat) / 4
    check(t[-1] <= duration + 0.51 and t[-1] >= duration - 5, "Audio and annotation timelines differ")
    idx = np.rint(t * 4).astype(int) - 1
    keep = idx < len(feat)
    check(len(np.unique(idx[keep])) == keep.sum(), "Duplicate annotation time bin")
    labels = np.full(len(feat), np.nan)
    labels[idx[keep]] = y[keep]
    n = len(labels) // 8
    batch = feat[: 8 * n].reshape(n, 8, -1)
    target = labels[: 8 * n].reshape(n, 8)
    good = (batch[:, :, -1].mean(axis=1) >= 0.15) & np.isfinite(target).all(axis=1)
    features = np.column_stack([batch.mean(axis=1), batch.std(axis=1)])
    return features[good], target.mean(axis=1)[good], np.flatnonzero(good) * 2


def ccc(y, p):
    denom = np.var(y) + np.var(p) + (np.mean(y) - np.mean(p)) ** 2
    return float(2 * np.mean((y - y.mean()) * (p - p.mean())) / denom) if denom > 1e-12 else None


def recall(y, p, threshold):
    mask = y <= threshold
    if not mask.any():
        return None
    k = math.ceil(len(p) / 5)
    cutoff = np.partition(p, k - 1)[k - 1]
    below, eq = p < cutoff, p == cutoff
    tp = mask[below].sum() + mask[eq].mean() * (k - below.sum())
    return float(tp / mask.sum())


def evaluate(train, test):
    x, y = map(np.concatenate, zip(*[(r[0], r[1]) for r in train]))
    threshold = float(np.quantile(y, 0.1))
    mu = x.mean(axis=0)
    sd = x.std(axis=0)
    sd[sd < 1e-7] = 1.0
    z = (x - mu) / sd
    coef = np.linalg.solve(z.T @ z + 10 * np.eye(z.shape[1]), z.T @ (y - y.mean()))
    preds = [np.clip(y.mean() + ((a - mu) / sd) @ coef, 0, 1) for a, _, _ in test]
    truth = [r[1] for r in test]

    def score(pred):
        ys, ps = np.concatenate(truth), np.concatenate(pred)
        hits = [v for a, b in zip(truth, pred, strict=True) if (v := recall(a, b, threshold)) is not None]
        return dict(
            ccc=ccc(ys, ps),
            mae=float(np.abs(ys - ps).mean()),
            lowCalls=len(hits),
            recall20=float(np.mean(hits)) if hits else None,
        )

    # Fixed example, never select the most favourable trace.
    t = test[0][2]
    return dict(
        threshold=threshold,
        train=len(train),
        test=len(test),
        windows=sum(map(len, truth)),
        constant=score([np.full_like(yy, y.mean(), dtype=float) for yy in truth]),
        acoustic=score(preds),
        trace=[
            [int(i), round(float(a), 3), round(float(b), 3)]
            for i, a, b in zip(t, truth[0], preds[0], strict=True)
        ],
    )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root", type=Path)
    p.add_argument("--inspect", action="store_true")
    p.add_argument("--split", choices=["dev", "test"], default="dev")
    p.add_argument("--n", type=int, help="Small dev-only run with N calls, including training calls")
    p.add_argument("--out", type=Path)
    args = p.parse_args()
    os.umask(0o077)
    pairs, groups = inventory(args.root)
    print(json.dumps({"matched": len(pairs), **{k: len(v) for k, v in groups.items()}}), flush=True)
    if args.inspect:
        samples = sum(len(verify_grid(*pair)[0]) for pair in pairs.values())
        print("[PASS] Disjoint IDs and aligned annotation grids", len(pairs), "Samples", samples)
        return
    training = groups["train"]
    held = groups[args.split]
    if args.n is not None:
        check(args.split == "dev" and args.n >= 5, "Use >=5 calls and dev only for a pilot")
        count = math.ceil(args.n / 5)
        check(count <= len(held) and args.n - count <= len(training), "Not enough calls")
        training = training[: args.n - count]
        held = held[:count]
    check(args.out and not args.out.exists(), "Use --out NEW.json")
    train, test = [], []
    seen = set()
    ids = []
    order = training + held
    for j, key in enumerate(order):
        audio, annotation = pairs[key]
        t, y = verify_grid(audio, annotation)
        feat, h = features(audio)
        check(h not in seen, "Repeated decoded call")
        seen.add(h)
        x, target, seconds = windows(feat, t, y)
        check(len(x) > 0, "No eligible speech windows, call index " + str(j + 1))
        (train if j < len(training) else test).append((x, target, seconds))
        ids.append([h, sha(annotation.read_bytes())])
        if (j + 1) % 10 == 0:
            print("Processed", j + 1, "/", len(order), flush=True)
    report = dict(
        schema="isemotalk.allosat.v1",
        split=args.split,
        pilot=args.n is not None,
        fingerprint=sha(json.dumps([args.split, len(train), ids]).encode()),
        **evaluate(train, test),
    )
    with args.out.open("x") as file:
        json.dump(report, file, allow_nan=False)
    print("[PASS]", args.out, json.dumps({k: v for k, v in report.items() if k != "trace"}))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, IndexError, OSError, subprocess.SubprocessError, wave.Error, EOFError) as error:
        print("[STOP]", error, file=sys.stderr)
        sys.exit(1)
