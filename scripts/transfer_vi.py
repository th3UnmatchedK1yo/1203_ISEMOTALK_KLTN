"""Predeclared audio-head continuation. No ASR changes, gate refit, TEST or bundle export."""

import csv
import json
import hashlib
import os
import sys
from pathlib import Path
from collections import Counter

import numpy as np
import torch
from torch.nn import functional as F

sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parents[1] / "inference")]
import p1_dev as p
from app.adapters import ra_alser_v2_2 as ra

ROOT = Path.home() / "research/qdser_kltn"
SEEDS = (13, 42, 2026)
LABELS = ["neutral", "happy", "sad", "angry"]
check = p.check


def table(path):
    with path.open(encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def select(rows, audit):
    p.paired(rows)
    keep = {r["uid"] for r in audit if r["decision"].lower() == "keep"}
    groups = {}
    for ds, split, condition, n in [
        ("visec", "train", "clean", 1907),
        ("visec", "train", "deg_8k_train", 1907),
        ("lucee", "external", "clean", 701),
        ("vnemos", "external", "clean", 198),
        ("visec", "dev", "clean", 341),
        ("visec", "dev", "deg_8k_5db", 341),
    ]:
        ids = {}
        for i, r in enumerate(rows):
            if (r["dataset"].lower(), r["split"], r["condition"]) != (ds, split, condition):
                continue
            uid = r["uid"]
            check(
                uid
                and uid not in ids
                and LABELS[int(r["label_id"])] == r["emotion"].lower()
                and int(r["label_id"]) in range(4),
                "Invalid row identity",
            )
            check(split != "external" or uid in keep, "External audit mismatch")
            ids[uid] = i
        check(len(ids) == n, "Count mismatch " + ds + condition)
        groups[(ds if split == "external" else split, condition)] = ids
    clean = groups["train", "clean"]
    noise = groups["train", "deg_8k_train"]
    check(clean.keys() == noise.keys(), "Training pair mismatch")
    for u, i in clean.items():
        check(
            all(rows[i][k] == rows[noise[u]][k] for k in ["speaker_id", "fold", "label_id"])
            and int(rows[i]["fold"]) in (2, 3, 4),
            "Training fold mismatch",
        )
    check(
        sum(map(len, groups.values())) == len(set().union(*[set(g.values()) for g in groups.values()])),
        "Index overlap",
    )
    return [np.array([g[u] for u in sorted(g)]) for g in groups.values()]


def schedule(vis, noise, lu, y, seed, steps=150):
    # 100 per update: 70 shared examples + 30 LUCEE or label-matched VISEC controls.
    rng = np.random.default_rng(seed)
    pools = [np.flatnonzero(y[vis] == i) for i in range(4)]
    check(all(len(x) > 0 for x in pools), "Class missing")
    for _ in range(steps):
        a = rng.integers(len(vis), size=70)
        b = rng.choice(lu, 30)
        c = np.array([rng.choice(pools[k]) for k in y[b]])
        shared = np.where(rng.random(70) < 0.35, noise[a], vis[a])
        # The 30 control replacements stay clean just like the LUCEE examples.
        yield np.r_[shared, vis[c]], np.r_[shared, b]


def adapt(model, features, labels, indices, seed):
    torch.manual_seed(seed)
    opt = torch.optim.AdamW(
        [
            {"params": model.net.parameters(), "lr": 3e-5, "weight_decay": 0.01},
            {"params": [model.layer_weights], "lr": 0.002, "weight_decay": 0.0},
        ]
    )
    prior = labels[np.concatenate(indices)].bincount(minlength=4).float()
    prior = (prior / prior.sum()).log()
    model.train()
    for ids in indices:
        loss = F.cross_entropy(model(features[ids]) + prior, labels[ids])
        check(torch.isfinite(loss).item(), "Nonfinite loss")
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
    return model.eval()


@torch.inference_mode()
def predict(models, cal, features, idx):
    a, t, g = models
    x, txt, q, h = features
    za = a(x[idx]).cpu().numpy() / cal["T_a"]
    zt = t(txt[idx]).cpu().numpy() / cal["T_t"]
    aux = np.array(
        [
            (ra._entropy_norm(u), ra._entropy_norm(v), ra._jsd_base2(u, v))
            for u, v in zip(ra._softmax(za), ra._softmax(zt))
        ],
        np.float32,
    )
    beta = 0.5 * g(torch.from_numpy(np.column_stack([q[idx], aux])).to(x.device)).cpu().numpy()[:, None]
    z = (1 - beta) * za + beta * zt
    z[~h[idx]] = za[~h[idx]]
    check(np.isfinite(z).all(), "Invalid logits")
    return p.probs(z, h[idx], cal["T_fuse"])


def metrics(prob, y):
    pred = prob.argmax(1)
    c = prob.max(1)
    hits = pred == y
    bins = np.minimum((15 * c).astype(int), 14)
    return dict(
        uar=float(np.mean([hits[y == i].mean() for i in range(4)])),
        accuracy=float(hits.mean()),
        ece=float(sum(abs((hits[bins == i] - c[bins == i]).sum()) for i in range(15)) / len(y)),
        nll=float(-np.log(prob[np.arange(len(y)), y].clip(1e-12)).mean()),
    )


def load_heads(folder, seed, device):
    info = json.loads((folder / "backbone_manifest.json").read_text())
    cal = json.loads((folder / "calibration.json").read_text())
    ra.validate_calibration(cal)
    check(
        info["seed"] == seed
        and info["selected_variant"] == p.MODEL
        and info["audio_kind"] == "pw_top3_audio_aug"
        and info["text_kind"] == "phobert_seg_text"
        and cal["label_order"] == LABELS
        and cal["branch_scaled"],
        "Wrong candidate",
    )
    models = (ra.UniHead("pw_top3_audio"), ra.UniHead("phobert_seg_text"), ra.ConvexGate())
    for m, name in zip(models, ["audio", "text", "gate"], strict=True):
        m.load_state_dict(torch.load(folder / (name + ".pt"), weights_only=True, map_location="cpu"))
        m.eval().to(device)
    return models, cal


def main(out):
    check(torch.cuda.is_available(), "CUDA required")
    torch.backends.cuda.matmul.allow_tf32 = False
    device = "cuda"
    folder = ROOT / "outputs/ra_alser_v2_final/features"
    v = ROOT / "outputs/ra_alser_v2_2"
    bundle = ROOT / "artifacts/model_bundle_v2_2"
    os.environ["ISEMO_EXPECTED_BUNDLE_SHA256"] = p.PIN
    ok, reason = ra.verify_frozen_bundle_dir(bundle)
    check(ok, reason)
    plan = json.loads((v / "training/plan.json").read_text())
    check(plan["aug_p"] == 0.35, "Augmentation changed")
    for name in ["items.csv", "pw_multilayer.npy", "pb_asr.npy", "asr_quality.npy"]:
        p.verify(folder / name, plan)
    rows = table(folder / "items.csv")
    audit = table(ROOT / "outputs/external_pilot_v2_seed42/external_audit.csv")
    print(
        "[VNEMOS audit]",
        dict(
            Counter(
                r["decision"]
                for r in audit
                if "vnemos" in r["uid"].lower() or r.get("dataset", "").lower() == "vnemos"
            )
        ),
    )
    vis, noise, lu, vn, clean, deg = select(rows, audit)
    y = np.array([int(r["label_id"]) for r in rows])
    has = np.array([bool(r["asr_text"].strip()) for r in rows])
    x, t, q = [
        np.load(folder / (name + ".npy"), allow_pickle=False)
        for name in ("pw_multilayer", "pb_asr", "asr_quality")
    ]
    check(len(rows) == len(x) == len(t) == len(q), "Cache length mismatch")
    train = np.r_[vis, noise, lu]
    evaluation = np.r_[vn, clean, deg]
    check(
        not set(rows[i]["uid"] for i in train).intersection(rows[i]["uid"] for i in evaluation), "UID overlap"
    )

    def hashes(indices):
        return {hashlib.sha256(x[i].tobytes()).digest() for i in indices}

    check(hashes(train).isdisjoint(hashes(evaluation)), "Duplicate pooled audio across splits")
    q[~has] = 0
    features = (
        torch.tensor(x, device=device, dtype=torch.float32),
        torch.tensor(t, device=device, dtype=torch.float32),
        q,
        has,
    )
    labels = torch.tensor(y, device=device)
    scopes = {"VISEC_DEV_clean": clean, "VISEC_DEV_deg_8k_5db": deg, "VNEMOS": vn}
    results = []
    for seed in SEEDS:
        src = bundle if seed == 42 else v / "candidates" / str(seed)
        reference = {
            r["scope"]: r for r in table(v / f"evaluation/{seed}/classification.csv") if r["model"] == p.MODEL
        }
        batches = list(schedule(vis, noise, lu, y, seed))
        for arm, name in enumerate(["v22", "visec_matched", "v3_mix"]):
            models, cal = load_heads(src, seed, device)
            if arm:
                adapt(models[0], features[0], labels, [pair[arm - 1] for pair in batches], seed)
                torch.save(models[0].state_dict(), out / f"{seed}_{name}.pt")
            for key, idx in scopes.items():
                prob = predict(models, cal, features, idx)
                m = metrics(prob, y[idx])
                if not arm:
                    check(
                        all(abs(float(reference[key][k]) - m[k]) < 1e-5 for k in ("uar", "accuracy", "nll")),
                        "v2.2 parity " + key,
                    )
                results.append(dict(seed=seed, arm=name, scope=key, n=len(idx), **m))
                np.save(out / f"{seed}_{name}_{key}.npy", prob)
        print(
            "[VI] completed seed",
            seed,
            "VNEMOS UAR",
            {r["arm"]: round(r["uar"], 5) for r in results if r["seed"] == seed and r["scope"] == "VNEMOS"},
        )
    for key in scopes:
        for arm in ("v22", "visec_matched", "v3_mix"):
            values = [r["uar"] for r in results if r["scope"] == key and r["arm"] == arm]
            print(
                "[VI]",
                key,
                arm,
                "UAR mean/SD",
                round(float(np.mean(values)), 5),
                round(float(np.std(values, ddof=1)), 5),
            )
    (out / "vi.json").write_text(
        json.dumps(
            dict(
                results=results,
                cache=plan["cache_sha256"],
                bundle42=p.PIN,
                steps=150,
                seedList=SEEDS,
                asr="cached unchanged",
                calibration="inherited, exploratory only",
                vnemos_order=hashlib.sha256(json.dumps([rows[i]["uid"] for i in vn]).encode()).hexdigest(),
            ),
            allow_nan=False,
        )
    )
    print("[PASS] VI audio head continuation, no serving export")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
