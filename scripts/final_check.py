"""Verify cached predictions and reproduce the DEV baselines before a one-shot AlloSat run."""

import hashlib
import json
import sys
from pathlib import Path

import numpy as np

sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parents[1] / "inference")]
import transfer_fr as fr
import transfer_vi as vi
from p1_dev import check, PIN

HOME = Path.home()
SOURCE = HOME / "transfer-results-nn0C4aDK"
CORPUS = HOME / "private-allosat/corpus"
FP = "efb5a9e9a2a1cc4f4dfa1c95aa29bbe5b8be1ea0dd6dc14fa8c7674d4925902f"
FINAL = HOME / ".local/share/isemotalk-experiments"
FR = FINAL / "allosat-locked-v1"


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def save(path, obj):
    tmp = path.with_suffix(".writing")
    tmp.write_text(json.dumps(obj, allow_nan=False, sort_keys=True))
    tmp.replace(path)


def summary(prob, y):
    check(
        prob.shape == (len(y), 4)
        and np.isfinite(prob).all()
        and (prob >= 0).all()
        and np.allclose(prob.sum(1), 1),
        "Invalid distribution",
    )
    m = vi.metrics(prob, y)
    pred = prob.argmax(1)
    for i, label in enumerate(vi.LABELS):
        check((y == i).any(), "Missing class")
        m[label] = float((pred[y == i] == i).mean())
    m["neutral_to_angry"] = float((pred[y == 0] == 3).mean())
    return m


def audit():
    cache = vi.ROOT / "outputs/ra_alser_v2_final/features/items.csv"
    prior = json.loads((SOURCE / "vi.json").read_text())
    check(prior["bundle42"] == PIN and digest(cache) == prior["cache"]["items.csv"], "Inputs changed")
    rows = vi.table(cache)
    _, _, _, vn, clean, deg = vi.select(
        rows, vi.table(vi.ROOT / "outputs/external_pilot_v2_seed42/external_audit.csv")
    )
    check(
        fr.sha(json.dumps([rows[i]["uid"] for i in vn]).encode()) == prior["vnemos_order"],
        "VNEMOS order mismatch",
    )
    y = np.array([int(r["label_id"]) for r in rows])
    results = []
    for scope, ids in [("VISEC_DEV_clean", clean), ("VISEC_DEV_deg_8k_5db", deg), ("VNEMOS", vn)]:
        print("[N]", scope, len(ids), np.bincount(y[ids]).tolist())
        for arm in ("v22", "visec_matched", "v3_mix"):
            runs = []
            for seed in vi.SEEDS:
                m = summary(np.load(SOURCE / f"{seed}_{arm}_{scope}.npy", allow_pickle=False), y[ids])
                (ref,) = [
                    r for r in prior["results"] if (r["seed"], r["scope"], r["arm"]) == (seed, scope, arm)
                ]
                check(
                    all(abs(ref[k] - m[k]) < 1e-7 for k in ("uar", "ece", "nll", "accuracy")),
                    "Stored metric mismatch",
                )
                results.append(dict(scope=scope, seed=seed, arm=arm, **m))
                runs.append(m)
            print(
                "[AUDIT]",
                scope,
                arm,
                {k: round(float(np.mean([r[k] for r in runs])), 5) for k in m},
                "neutral by seed",
                [round(r["neutral"], 4) for r in runs],
            )
    save(FINAL / "per_class.json", results)


def ridge_features(raw):
    x = raw.astype(np.float32) / 32768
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
    return np.concatenate(pieces)


def extract(pair):
    path, ann = pair
    _, y = fr.verify_grid(path, ann)
    raw = fr.decode(path, 8000)
    feat = ridge_features(raw)
    n = min(len(feat), len(y)) // 8
    batch = feat[: 8 * n].reshape(n, 8, -1)
    good = batch[:, :, -1].mean(1) >= 0.15
    x = np.column_stack([batch.mean(axis=1), batch.std(axis=1)])[good]
    check(len(x) > 0, "No eligible speech")
    return x, y[: 8 * n].reshape(n, 8).mean(1)[good], raw, [fr.sha(raw.tobytes()), digest(ann)]


def ridge(train):
    x, y = map(np.concatenate, zip(*train))
    mu, sd = x.mean(0), x.std(0)
    sd[sd < 1e-7] = 1.0
    z = (x - mu) / sd
    coef = np.linalg.solve(z.T @ z + 10 * np.eye(z.shape[1]), z.T @ (y - y.mean()))
    return lambda a: np.clip(y.mean() + ((a - mu) / sd) @ coef, 0, 1)


def fr_test():
    import torch

    if (FR / "results.json").exists():
        print("[SEALED]", (FR / "results.json").read_text())
        return
    pairs, g = fr.inventory(CORPUS)
    check(tuple(map(len, (g["train"], g["dev"], g["test"]))) == (201, 42, 60), "Official splits mismatch")
    ref = json.loads((SOURCE / "fr.json").read_text())
    check(
        ref["fingerprint"] == FP
        and ref["bundle"] == PIN
        and ref["split"] == "dev"
        and ref["windows"] == 8073,
        "Wrong probe source",
    )
    state = torch.load(SOURCE / "fr_probe.pt", map_location="cuda", weights_only=True)
    model = torch.nn.Sequential(
        torch.nn.Linear(256, 64),
        torch.nn.GELU(),
        torch.nn.Dropout(0.2),
        torch.nn.Linear(64, 1),
        torch.nn.Sigmoid(),
    ).cuda()
    model.load_state_dict(state["weights"])
    model.eval().requires_grad_(False)
    embed = fr.encoder(vi.ROOT / "artifacts/model_bundle_v2_2")

    @torch.inference_mode()
    def predict(path, raw, y):
        _, full = fr.verify_grid(path[0], path[1])
        clips, labels = fr.windows(raw, fr.decode(path[0], 16000), full)
        check(np.array_equal(labels, y), "Window mismatch")
        z = np.concatenate([embed(clips[i : i + 16]) for i in range(0, len(clips), 16)])
        return model((torch.from_numpy(z).cuda() - state["mu"]) / state["sd"]).flatten().cpu().numpy()

    train, dev, ids = [], [], []
    print("[FR] Checking 201 train + 42 dev before test")
    for k in g["train"] + g["dev"]:
        x, y, raw, key = extract(pairs[k])
        ids.append(key)
        (train if k in g["train"] else dev).append((x, y))
    check(fr.sha(json.dumps(["dev", 201, ids]).encode()) == FP, "Train/DEV drift")
    seen = {i[0] for i in ids}
    check(len(seen) == 243, "Duplicate train/DEV")
    threshold = float(np.quantile(np.concatenate([b for _, b in train]), 0.1))
    check(threshold == ref["threshold"], "Threshold mismatch")
    baseline = ridge(train)
    truth = [y for _, y in dev]
    rm = fr.scores(truth, [baseline(x) for x, _ in dev], threshold)
    check(
        abs(rm["ccc"] - 0.19403854659545758) < 1e-6 and abs(rm["recall20"] - 0.3145693825627554) < 1e-6,
        "Ridge DEV parity",
    )
    neural = []
    for k, (_, y) in zip(g["dev"], dev, strict=True):
        neural.append(predict(pairs[k], fr.decode(pairs[k][0], 8000), y))
    nm = fr.scores(truth, neural, threshold)
    check(all(abs(nm[k] - ref["frozen"][k]) < 1e-5 for k in ("ccc", "mae", "recall20")), "Frozen DEV parity")
    print("[FR] DEV parity PASS")
    lock = dict(
        bundle=PIN,
        probe=digest(SOURCE / "fr_probe.pt"),
        trainDev=FP,
        threshold=threshold,
        windowSeconds=2,
        ridge=10,
        seed=42,
        epochs=10,
        lr=0.001,
        batch=256,
        encoderBatch=16,
        hidden=64,
        dropout=0.2,
        optimizer="AdamW",
        testOrder=fr.sha(json.dumps(g["test"]).encode()),
        code=[digest(Path(f)) for f in (__file__, fr.__file__)],
    )
    FR.mkdir(exist_ok=True)
    path = FR / "protocol.json"
    if not path.exists():
        save(path, lock)
    check(json.loads(path.read_text()) == lock, "Locked protocol changed")
    result = []
    for i, k in enumerate(g["test"]):
        cache = FR / f"call-{i:02}.json"
        if not cache.exists():
            x, y, raw, key = extract(pairs[k])
            check(key[0] not in seen, "Overlapping test audio")
            save(
                cache,
                dict(
                    key=key,
                    y=y.tolist(),
                    ridge=baseline(x).tolist(),
                    frozen=predict(pairs[k], raw, y).tolist(),
                ),
            )
        row = json.loads(cache.read_text())
        check(row["key"][0] not in seen, "Duplicate test call")
        seen.add(row["key"][0])
        result.append(row)
        if (i + 1) % 10 == 0:
            print("[FR] sealed", i + 1, "/ 60")
    ys = [np.array(r["y"]) for r in result]
    report = dict(
        split="test",
        calls=len(ys),
        windows=sum(map(len, ys)),
        protocol=digest(path),
        **{k: fr.scores(ys, [np.array(r[k]) for r in result], threshold) for k in ("ridge", "frozen")},
    )
    save(FR / "results.json", report)
    print("[PASS] AlloSat test", json.dumps(report))


if __name__ == "__main__":
    FINAL.mkdir(parents=True, exist_ok=True)
    {"audit": audit, "fr": fr_test}[sys.argv[1]]()
