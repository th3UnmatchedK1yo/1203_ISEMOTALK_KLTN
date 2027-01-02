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


def decode(path, rate):
    raw = subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-f",
            "wav",
            "-i",
            str(path),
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
        ],
        capture_output=True,
        check=True,
        timeout=100,
    ).stdout
    check(rate <= len(raw) // 2 <= 3600 * rate, "Invalid call duration")
    return np.frombuffer(raw, dtype="<i2")


def windows(x8, x16, y):
    # Match the old DEV speech mask exactly. Encoder sees 16 kHz only.
    n = min(len(x8) // 16000, len(y) // 8)
    rms = np.sqrt(np.mean((x8[: n * 16000].astype(np.float32).reshape(n, 80, 200) / 32768) ** 2, axis=2))
    keep = (rms > 0.003).mean(1) >= 0.15
    check(keep.any() and len(x16) >= n * 32000, "Unaligned call")
    return x16[: n * 32000].reshape(n, 32000)[keep].astype(np.float32) / 32768, y[: n * 8].reshape(n, 8)[
        keep
    ].mean(1)


def scores(y, pred, threshold):
    ys, ps = np.concatenate(y), np.concatenate(pred)
    hits = [v for a, b in zip(y, pred, strict=True) if (v := recall(a, b, threshold)) is not None]
    return dict(
        ccc=ccc(ys, ps),
        mae=float(np.abs(ys - ps).mean()),
        lowCalls=len(hits),
        recall20=float(np.mean(hits)) if hits else None,
    )


def encoder(bundle):
    import torch
    from app.adapters import ra_alser_v2_2 as ra
    from p1_dev import PIN

    os.environ["ISEMO_EXPECTED_BUNDLE_SHA256"] = PIN
    ok, reason = ra.verify_frozen_bundle_dir(bundle)
    check(ok, reason)
    manifest = json.loads((bundle / "backbone_manifest.json").read_text())
    check(
        manifest["audio_kind"] == "pw_top3_audio_aug"
        and manifest["phowhisper_repo"] == ra.DEFAULT_PW_REPO
        and manifest["phowhisper_rev"] == ra.DEFAULT_PW_REV,
        "Wrong acoustic encoder",
    )
    (processor, pw), device = ra.get_shared_phowhisper(ra.DEFAULT_PW_REPO, ra.DEFAULT_PW_REV, "cuda")
    check(device.type == "cuda", "GPU required")
    pw.eval().requires_grad_(False)
    head = ra.UniHead("pw_top3_audio")
    head.load_state_dict(torch.load(bundle / "audio.pt", map_location="cpu", weights_only=True))
    head.to(device).eval().requires_grad_(False)

    @torch.inference_mode()
    def embed(x):
        inp = processor(
            list(x),
            sampling_rate=16000,
            return_tensors="pt",
            padding="max_length",
            max_length=480000,
            truncation=True,
            return_attention_mask=True,
        )
        states = pw.model.encoder(
            input_features=inp.input_features.to(device, dtype=next(pw.parameters()).dtype),
            output_hidden_states=True,
            return_dict=True,
        ).hidden_states
        pooled = ra.mask_pool(states, [2.0] * len(x)).half().float()
        v = (pooled[:, 4:7] * head.layer_weights.softmax(0)[None, :, None]).sum(1)
        return head.net[:-1](v).cpu().numpy()

    return embed


def probe(train, dev, device):
    import torch

    torch.manual_seed(42)
    x = torch.as_tensor(np.concatenate([a for a, _ in train]), device=device)
    y = torch.as_tensor(np.concatenate([b for _, b in train]), device=device, dtype=torch.float32)
    mu = x.mean(0)
    sd = x.std(0, unbiased=False).clamp_min(1e-5)
    x = (x - mu) / sd
    model = torch.nn.Sequential(
        torch.nn.Linear(256, 64),
        torch.nn.GELU(),
        torch.nn.Dropout(0.2),
        torch.nn.Linear(64, 1),
        torch.nn.Sigmoid(),
    ).to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=0.001)
    for _ in range(10):
        for idx in torch.randperm(len(x), device=device).split(256):
            loss = torch.nn.functional.mse_loss(model(x[idx]).flatten(), y[idx])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
    model.eval()
    with torch.no_grad():
        predictions = [
            model((torch.as_tensor(a, device=device) - mu) / sd).flatten().cpu().numpy() for a, _ in dev
        ]
    truth = [b for _, b in dev]
    labels = np.concatenate([b for _, b in train])
    threshold = float(np.quantile(labels, 0.1))
    return (
        dict(
            threshold=threshold,
            constant=scores(truth, [np.full_like(b, labels.mean()) for b in truth], threshold),
            frozen=scores(truth, predictions, threshold),
        ),
        model.state_dict(),
        mu,
        sd,
    )


def main():
    import torch

    sys.path[:0] = [
        str(Path(__file__).resolve().parent),
        str(Path(__file__).resolve().parents[1] / "inference"),
    ]
    from p1_dev import PIN

    root = Path.home() / "private-allosat/corpus"
    out = Path(sys.argv[1])
    pairs, g = inventory(root)
    check((len(g["train"]), len(g["dev"])) == (201, 42), "AlloSat split mismatch")
    embed = encoder(Path.home() / "research/qdser_kltn/artifacts/model_bundle_v2_2")
    train, dev, ids, seen = [], [], [], set()
    for k in g["train"] + g["dev"]:
        path, ann = pairs[k]
        _, y = verify_grid(path, ann)
        x8 = decode(path, 8000)
        digest = sha(x8.tobytes())
        check(digest not in seen, "Duplicate call")
        seen.add(digest)
        ids.append([digest, sha(ann.read_bytes())])
        clips, target = windows(x8, decode(path, 16000), y)
        z = np.concatenate([embed(clips[i : i + 16]) for i in range(0, len(clips), 16)])
        check(z.shape == (len(target), 256) and np.isfinite(z).all(), "Encoder failed")
        (train if k in g["train"] else dev).append((z, target))
        if len(ids) % 10 == 0:
            print("[FR]", len(ids), "/ 243")
    fp = sha(json.dumps(["dev", len(train), ids]).encode())
    check(
        fp == "efb5a9e9a2a1cc4f4dfa1c95aa29bbe5b8be1ea0dd6dc14fa8c7674d4925902f"
        and sum(len(b) for _, b in dev) == 8073,
        "Reference grid or audio changed",
    )
    report, weights, mu, sd = probe(train, dev, "cuda")
    report.update(
        bundle=PIN,
        split="dev",
        fingerprint=fp,
        train=201,
        dev=42,
        windows=8073,
        gpu=torch.cuda.get_device_name(),
        peakMiB=torch.cuda.max_memory_allocated() / 2**20,
    )
    torch.save(dict(weights=weights, mu=mu, sd=sd), out / "fr_probe.pt")
    (out / "fr.json").write_text(json.dumps(report, allow_nan=False))
    print("[PASS] AlloSat", json.dumps(report))


if __name__ == "__main__":
    main()
