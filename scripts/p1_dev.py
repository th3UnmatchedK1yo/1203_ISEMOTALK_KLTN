"""Exploratory seed-42 calibration on paired VISEC DEV. No model export or TEST reader."""

import csv
import hashlib
import json
import math
import os
import sys
from pathlib import Path

import numpy as np

PIN = "d0a7c2b25e4570efd0763afc5400787eab3ecc109aa947d58c96f2fef3e7c4df"
VIEWS = ("clean", "deg_8k_5db")
ALPHAS = (0.10, 0.15, 0.20, 0.25)
MODEL = "ra_alser_v2_2_top3"


def check(ok, message):
    if not ok:
        raise ValueError(message)


def paired(rows, expected=341):
    groups = {k: {} for k in VIEWS}
    train = set()
    for i, r in enumerate(rows):
        check(r["split"] in ("train", "dev", "external"), "Unexpected split")
        if r["dataset"].lower() != "visec":
            continue
        s = r["speaker_id"].strip()
        if r["split"] == "train":
            train.add(s)
        k = r["condition"]
        if r["split"] != "dev" or k not in groups:
            continue
        uid = r["uid"]
        check(s and uid and uid not in groups[k] and int(r["label_id"]) in range(4), "Invalid DEV row")
        groups[k][uid] = (s, int(r["label_id"]), i, bool(r["asr_text"].strip()))
    ids = sorted(groups["clean"])
    check(len(ids) == expected and ids == sorted(groups[VIEWS[1]]), "DEV pair mismatch")
    for u in ids:
        a, b = [g[u][:2] for g in groups.values()]
        check(a == b and a[0] not in train, "Inconsistent pair or speaker leakage")
    return {k: [g[u] for u in ids] for k, g in groups.items()}


def folds(speakers):
    ordered = sorted(set(speakers), key=lambda s: hashlib.sha256(s.encode()).digest())
    check(len(ordered) >= 5, "Too few speakers")
    mapping = {s: i % 5 for i, s in enumerate(ordered)}
    f = np.array([mapping[s] for s in speakers])
    for j in range(5):
        offset = (f - j) % 5
        yield offset >= 3, (offset == 1) | (offset == 2), offset == 0


def probs(z, has, temp):
    x = z.astype(float) / np.where(has, temp, 1.0)[:, None]
    x = np.exp(x - x.max(1, keepdims=True))
    return x / x.sum(1, keepdims=True)


def fit(z, has, y, idx):
    mask = idx & has
    check(mask.any(), "No text in temperature fold")

    def loss(t):
        p = probs(z[mask], has[mask], t)
        return -np.log(p[np.arange(mask.sum()), y[mask]].clip(1e-15)).mean()

    return min(np.geomspace(0.25, 4.0, 161), key=loss)


def quantile(p, y, alpha):
    n = len(y)
    rank = math.ceil((n + 1) * (1 - alpha))
    return 1.0 if rank > n else np.sort(1 - p[np.arange(n), y])[rank - 1]


def metrics(p, y, conflict, q):
    pred = p.argmax(1)
    row = np.arange(len(y))
    sets = p >= 1 - np.asarray(q).reshape(-1, 1)
    sets[row, pred] = True
    auto = sets.sum(1) == 1
    risk = ~auto & (sets[:, 2:].any(1) | conflict)
    c = p.max(1)
    hits = pred == y
    bins = np.minimum((15 * c).astype(int), 14)
    ece = sum(abs((hits[m] - c[m]).sum()) for m in (bins == i for i in range(15))) / len(y)
    check(set(y.tolist()) == set(range(4)), "Missing DEV class")
    return dict(
        uar=np.mean([hits[y == i].mean() for i in range(4)]),
        nll=-np.log(p[row, y].clip(1e-15)).mean(),
        ece=ece,
        coverage=sets[row, y].mean(),
        auto=int(auto.sum()),
        autoErrors=int((auto & ~hits).sum()),
        quiet=int((~auto & ~risk).sum()),
        risk=int(risk.sum()),
        riskNonnegative=int((risk & (y < 2)).sum()),
        negativeMiss=int(((y >= 2) & ~risk & ~(auto & (pred >= 2))).sum()),
        negativeAutoOnNonnegative=int((auto & (pred >= 2) & (y < 2)).sum()),
    )


def sweep(data, y, speakers, tf, qhat):
    # Fit only on degraded DEV. Apply each fold to BOTH views of the same held-out speakers.
    for k, (z, h, c) in data.items():
        yield k, "frozen", 0.20, [tf], [qhat], metrics(probs(z, h, tf), y, c, qhat)
    dz, dh, _ = data[VIEWS[1]]
    for mode in ("q_only", "T_and_q"):
        ts = np.zeros(len(y))
        qs = {a: np.zeros(len(y)) for a in ALPHAS}
        for train, cal, val in folds(speakers):
            t = tf if mode == "q_only" else fit(dz, dh, y, train)
            ts[val] = t
            pc = probs(dz[cal], dh[cal], t)
            for a in ALPHAS:
                qs[a][val] = quantile(pc, y[cal], a)
        check(np.all(ts > 0), "Incomplete cross-fit")
        for k, (z, h, c) in data.items():
            p = probs(z, h, ts)
            for a, q in qs.items():
                yield k, mode, a, ts, q, metrics(p, y, c, q)


def heads(bundle, folder, pairs, plan, n):
    import torch

    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "inference"))
    from app.adapters import ra_alser_v2_2 as ra

    os.environ["ISEMO_EXPECTED_BUNDLE_SHA256"] = PIN
    ok, msg = ra.verify_frozen_bundle_dir(bundle)
    check(ok, msg)
    cal = json.loads((bundle / "calibration.json").read_text())
    ra.validate_calibration(cal)
    check(
        cal["label_order"] == ["neutral", "happy", "sad", "angry"]
        and cal["branch_scaled"]
        and cal["alpha"] == 0.2,
        "Calibration schema",
    )

    def state(name):
        return torch.load(bundle / name, map_location="cpu", weights_only=True)

    gw = state("gate.pt")
    a, t, g = ra.UniHead("pw_top3_audio"), ra.UniHead("phobert_seg_text"), ra.ConvexGate("bias" in gw)
    for model, w in [(a, state("audio.pt")), (t, state("text.pt")), (g, gw)]:
        model.load_state_dict(w)
        model.eval()
    features = []
    for name, shape in [("pw_multilayer.npy", (7, 1024)), ("pb_asr.npy", (768,)), ("asr_quality.npy", (4,))]:
        path = folder / name
        verify(path, plan)
        x = np.load(path, mmap_mode="r", allow_pickle=False)
        check(x.shape == (n, *shape), "Feature shape")
        features.append(x)
    data = {}
    with torch.inference_mode():
        for k, rec in pairs.items():
            idx = [r[2] for r in rec]
            h = np.array([r[3] for r in rec])
            af, tf, q = [np.asarray(x[idx], np.float32) for x in features]
            q[~h] = 0
            za = a(torch.from_numpy(af)).numpy() / cal["T_a"]
            zt = t(torch.from_numpy(tf)).numpy() / cal["T_t"]
            extra = np.array(
                [
                    (ra._entropy_norm(u), ra._entropy_norm(v), ra._jsd_base2(u, v))
                    for u, v in zip(ra._softmax(za), ra._softmax(zt))
                ],
                np.float32,
            )
            beta = 0.5 * g(torch.from_numpy(np.column_stack((q, extra)))).numpy()[:, None]
            z = (1 - beta) * za + beta * zt
            z[~h] = za[~h]
            check(np.isfinite(z).all() and np.isfinite(extra).all(), "Nonfinite heads")
            data[k] = (z, h, h & (extra[:, 2] > 0.25))
    return data, cal


def verify(path, plan):
    with path.open("rb") as f:
        check(
            hashlib.file_digest(f, "sha256").hexdigest() == plan["cache_sha256"][path.name],
            "Cache hash mismatch",
        )


def main():
    root = Path.home() / "research/qdser_kltn"
    folder = root / "outputs/ra_alser_v2_final/features"
    out = root / "outputs/ra_alser_v2_2"
    plan = json.loads((out / "training/plan.json").read_text())
    verify(folder / "items.csv", plan)
    with (folder / "items.csv").open() as f:
        rows = list(csv.DictReader(f))
    pairs = paired(rows)
    spk, y, _, _ = zip(*pairs["clean"])
    data, cal = heads(root / "artifacts/model_bundle_v2_2", folder, pairs, plan, len(rows))
    with (out / "evaluation/42/classification.csv").open() as f:
        ref = {r["scope"]: r for r in csv.DictReader(f) if r["model"] == MODEL}
    results = list(sweep(data, np.array(y), spk, cal["T_fuse"], cal["lac_quantiles"]["0.20"]))
    for k, mode, _, _, _, m in results:
        if mode == "frozen":
            r = ref["VISEC_DEV_" + k]
            check(
                int(r["n"]) == len(y)
                and all(abs(m[key] - float(r[key])) < 1e-5 for key in ("uar", "nll", "ece")),
                "Frozen parity failed " + k,
            )
    print("[P1] frozen parity PASS", len(y), "pairs", len(set(spk)), "speakers")
    for k, mode, alpha, t, q, m in results:
        print(
            k,
            mode,
            alpha,
            "T range",
            round(float(min(t)), 4),
            round(float(max(t)), 4),
            "q range",
            round(float(min(q)), 4),
            round(float(max(q)), 4),
            json.dumps({key: round(v, 5) for key, v in m.items()}),
        )
    print("[PASS] exploratory DEV only, no selection or export")


if __name__ == "__main__":
    main()
