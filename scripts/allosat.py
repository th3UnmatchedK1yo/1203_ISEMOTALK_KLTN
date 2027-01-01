"""AlloSat satisfaction regression. CPU by default, optional frozen audio probe."""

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


def decode(wav, rate):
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
        str(rate),
        "-f",
        "s16le",
        "pipe:1",
    ]
    raw = subprocess.run(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=100, check=True
    ).stdout
    return raw


def features(wav):
    raw = decode(wav, 8000)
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


def context(x, seconds):
    # Causal context, reset after each silence. No trend computed through a gap.
    avg = x.copy()
    for j in range(1, len(x)):
        if seconds[j] - seconds[j - 1] == 2:
            avg[j] = 0.75 * avg[j - 1] + 0.25 * x[j]
    return np.column_stack([x, avg])


def fit(rows, penalty):
    x, y = map(np.concatenate, zip(*[(r[0], r[1]) for r in rows]))
    mu, sd = x.mean(axis=0), x.std(axis=0)
    sd[sd < 1e-7] = 1
    z = (x - mu) / sd
    coefs = np.linalg.solve(z.T @ z + penalty * np.eye(z.shape[1]), z.T @ (y - y.mean())) / sd
    return dict(bias=float(y.mean() - mu @ coefs), coef=coefs.tolist(), penalty=penalty)


def predict(model, rows):
    return [np.clip(model["bias"] + x @ model["coef"], 0, 1) for x, _, _ in rows]


def tune(train):
    """Select regularization by mean validation MAE giving each training call one vote."""
    check(len(train) >= 4, "Need at least four training calls")
    folds = np.array_split(np.random.default_rng(1203).permutation(len(train)), min(5, len(train)))
    grid = []
    for penalty in [1, 10, 100, 1000, 10000]:
        errors = []
        for fold in folds:
            keep = set(fold)
            model = fit([r for i, r in enumerate(train) if i not in keep], penalty)
            held = [train[i] for i in fold]
            errors.extend(
                float(np.mean(np.abs(p - r[1]))) for p, r in zip(predict(model, held), held, strict=True)
            )
        grid.append(dict(penalty=penalty, mae=float(np.mean(errors))))
    best = min(grid, key=lambda t: t["mae"])
    return dict(**fit(train, best["penalty"]), folds=len(folds), grid=grid)


def paired(truth, pred, base, threshold):
    # Paired resampling unit = a whole call. Recall conditional on low calls, not on frames.
    def interval(delta):
        if len(delta) < 2:
            return None
        vals = np.asarray(delta)
        samples = np.random.default_rng(1203).choice(vals, (2000, len(vals))).mean(axis=1)
        return np.quantile(samples, [0.025, 0.975]).tolist()

    def metric(v):
        return dict(n=len(v), delta=float(np.mean(v)) if v else None, ci95=interval(v))

    lows, mae = [], []
    for y, a, b in zip(truth, pred, base, strict=True):
        if np.any(y <= threshold):
            lows.append(recall(y, a, threshold) - recall(y, b, threshold))
        mae.append(float(np.mean(np.abs(y - a)) - np.mean(np.abs(y - b))))
    return dict(recall20=metric(lows), callMae=metric(mae))


def evaluate(train, test, models=None, embeddings=None):
    y = np.concatenate([r[1] for r in train])
    threshold = float(np.quantile(y, 0.1))
    truth = [r[1] for r in test]
    predictions = {"constant": [np.full_like(yy, y.mean(), dtype=float) for yy in truth]}
    baseline = fit(train, 10)
    predictions["acoustic"] = predict(baseline, test)
    if models is not None:
        models["acoustic"] = baseline
        for name, rows in [
            ("temporal", [(context(x, t), v, t) for x, v, t in train + test]),
            ("encoder", embeddings),
        ]:
            if rows is None:
                continue
            check(
                len(rows) == len(train) + len(test)
                and all(
                    np.array_equal(a[2], b[2]) and np.array_equal(a[1], b[1])
                    for a, b in zip(rows, train + test, strict=True)
                ),
                "Inconsistent branch windows",
            )
            models[name] = tune(rows[: len(train)])
            predictions[name] = predict(models[name], rows[len(train) :])

    def score(pred):
        ys, ps = np.concatenate(truth), np.concatenate(pred)
        hits = [v for a, b in zip(truth, pred, strict=True) if (v := recall(a, b, threshold)) is not None]
        return dict(
            ccc=ccc(ys, ps),
            mae=float(np.abs(ys - ps).mean()),
            lowCalls=len(hits),
            recall20=float(np.mean(hits)) if hits else None,
        )

    # Fixed first held-out call, full timeline with gaps. At cutoff ties show fractional selection.
    trace = []
    t = test[0][2]
    for j, (s, v) in enumerate(zip(t, truth[0], strict=True)):
        trace.append(
            [
                int(s),
                round(float(v), 5),
                *[round(float(p[0][j]), 5) for k, p in predictions.items() if k != "constant"],
            ]
        )
    weights = {}
    for name, p in predictions.items():
        values = p[0]
        k = math.ceil(len(values) / 5)
        limit = np.partition(values, k - 1)[k - 1]
        weight = (k - (values < limit).sum()) / (values == limit).sum()
        weights[name] = np.where(values < limit, 1, np.where(values == limit, weight, 0)).tolist()
    return dict(
        threshold=threshold,
        train=len(train),
        test=len(test),
        windows=sum(map(len, truth)),
        slots=sum(math.ceil(len(ys) / 5) for ys in truth),
        **{k: score(v) for k, v in predictions.items()},
        contrasts={
            k: paired(truth, v, predictions["constant" if k == "acoustic" else "acoustic"], threshold)
            for k, v in predictions.items()
            if k != "constant"
        },
        tuning={
            k: {f: m[f] for f in ["penalty", "grid", "folds"]}
            for k, m in (models or {}).items()
            if "grid" in m
        },
        trace=trace,
        weights=weights,
    )


def encoder(bundle, device):
    # Opt-in lab process only. No model download, text tokenization, role lookup or fine tuning.
    os.environ["HF_HUB_OFFLINE"] = "1"
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "inference"))
    import torch
    from app.adapters.ra_alser_v2_2 import (
        get_shared_phowhisper,
        verify_frozen_bundle_dir,
        UniHead,
        mask_pool,
    )

    ok, why = verify_frozen_bundle_dir(bundle)
    check(ok, why)
    manifest = json.loads((bundle / "backbone_manifest.json").read_text())
    check(
        manifest["audio_kind"].removesuffix("_aug") == "pw_top3_audio", "Expected frozen top-3 audio branch"
    )
    (proc, net), dev = get_shared_phowhisper(manifest["phowhisper_repo"], manifest["phowhisper_rev"], device)
    head = UniHead("pw_top3_audio")
    head.load_state_dict(torch.load(bundle / "audio.pt", map_location="cpu", weights_only=True))
    head.eval()

    @torch.inference_mode()
    def extract(wav, seconds):
        raw = decode(wav, 16000)
        sig = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
        result = []
        for start in range(0, len(seconds), 4):
            clips = [sig[s * 16000 : (s + 2) * 16000] for s in seconds[start : start + 4]]
            check(all(len(c) >= 31998 for c in clips), "Incomplete encoder interval")
            features = proc(
                clips,
                sampling_rate=16000,
                return_tensors="pt",
                padding="max_length",
                max_length=480000,
                truncation=True,
                return_attention_mask=True,
            ).input_features
            states = net.model.encoder(
                input_features=features.to(dev, dtype=net.dtype), output_hidden_states=True, return_dict=True
            ).hidden_states
            pooled = mask_pool(states, [2.0] * len(clips)).half().float().cpu()
            x = (pooled[:, 4:7] * head.layer_weights.softmax(0)[None, :, None]).sum(1)
            result.append(head.net[:3](x).numpy().astype(float))
        return np.concatenate(result)

    return extract


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root", type=Path)
    p.add_argument("--inspect", action="store_true")
    p.add_argument("--split", choices=["dev", "test"], default="dev")
    p.add_argument("--n", type=int, help="Small dev-only run with N calls, including training calls")
    p.add_argument("--out", type=Path)
    p.add_argument(
        "--tune", action="store_true", help="Tune on training calls only and save a separate model"
    )
    p.add_argument(
        "--encoder-bundle", type=Path, help="Optional verified RA-ALSER bundle, offline weights only"
    )
    p.add_argument("--device", choices=["cpu", "cuda"], default="cpu")
    args = p.parse_args()
    os.umask(0o077)
    pairs, groups = inventory(args.root)
    print(json.dumps({"matched": len(pairs), **{k: len(v) for k, v in groups.items()}}), flush=True)
    if args.inspect:
        samples = sum(
            len(verify_grid(*pair)[0])
            for split in ("train", "dev")
            for key in groups[split]
            for pair in [pairs[key]]
        )
        print(
            "[PASS] Disjoint IDs and aligned annotation grids",
            len(groups["train"]) + len(groups["dev"]),
            "Samples",
            samples,
        )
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
    artifact = args.out.with_suffix(".model.json")
    check(not args.encoder_bundle or args.tune, "Use --tune for the encoder comparison")
    check(not args.tune or not artifact.exists(), "Model file already exists")
    model = {} if args.tune else None
    embed = encoder(args.encoder_bundle, args.device) if args.encoder_bundle else None
    embeddings = [] if embed else None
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
        if embed:
            embeddings.append((embed(audio, seconds), target, seconds))
        ids.append([h, sha(annotation.read_bytes())])
        if (j + 1) % 10 == 0:
            print("Processed", j + 1, "/", len(order), flush=True)
    report = dict(
        schema="isemotalk.allosat.v2",
        split=args.split,
        pilot=args.n is not None,
        fingerprint=sha(json.dumps([args.split, len(train), ids]).encode()),
        bundle=os.environ.get("ISEMO_EXPECTED_BUNDLE_SHA256") if embed else None,
        **evaluate(train, test, model, embeddings),
    )
    if model is not None:
        with artifact.open("x") as f:
            json.dump(
                dict(
                    schema="isemotalk.ridge.v1",
                    trainFingerprint=sha(json.dumps(ids[: len(train)]).encode()),
                    threshold=report["threshold"],
                    bundle=report["bundle"],
                    models=model,
                ),
                f,
                allow_nan=False,
            )
        report["modelSha256"] = sha(artifact.read_bytes())
    with args.out.open("x") as file:
        json.dump(report, file, allow_nan=False)
    print(
        "[PASS]",
        args.out,
        json.dumps({k: v for k, v in report.items() if k not in ("trace", "weights", "tuning")}),
    )


if __name__ == "__main__":
    try:
        main()
    except (ValueError, IndexError, OSError, subprocess.SubprocessError, wave.Error, EOFError) as error:
        print("[STOP]", error, file=sys.stderr)
        sys.exit(1)
