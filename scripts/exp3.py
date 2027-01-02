"""Offline call-level paired evaluation. No human event truth inferred from synthetic labels."""

import json
import sys
import tempfile
import subprocess
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import p3_batch as b
from final_check import FINAL, check, save, digest

OUT = FINAL / "exp3-v1"


def paired(truth, c, d, draws=10000):
    y, c, d = [np.asarray(a, bool) for a in (truth, c, d)]
    check(len(y) == len(c) == len(d) and len(y) > 0 and not (c & ~d).any(), "Non-paired C/D")
    idx = np.random.default_rng(1203).integers(len(y), size=(draws, len(y)))

    def measures(pred):
        tp, fp, fn = [a[idx].sum(1) for a in (pred & y, pred & ~y, ~pred & y)]

        def div(a, b):
            return np.divide(a, b, out=np.full_like(a, np.nan, dtype=float), where=b > 0)

        return dict(
            tp=tp,
            fp=fp,
            fn=fn,
            precision=div(tp, tp + fp),
            recall=div(tp, tp + fn),
            f1=div(2 * tp, 2 * tp + fp + fn),
        )

    def point(pred):
        tp, fp, fn, tn = [int(a.sum()) for a in (pred & y, pred & ~y, ~pred & y, ~pred & ~y)]
        return dict(
            tp=tp,
            fp=fp,
            fn=fn,
            tn=tn,
            precision=tp / (tp + fp) if tp + fp else None,
            recall=tp / (tp + fn) if tp + fn else None,
            f1=2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None,
        )

    a, z = measures(c), measures(d)
    before, after = point(c), point(d)
    delta = {}
    for k in a:
        v = z[k] - a[k]
        finite = v[np.isfinite(v)]
        delta[k] = dict(
            estimate=after[k] - before[k] if after[k] is not None and before[k] is not None else None,
            ci95=np.quantile(finite, [0.025, 0.975]).tolist() if len(finite) else None,
            valid=len(finite),
        )
    return dict(C=point(c), D=point(d), pairedDelta=delta)


def summary(rows):
    y = [r["truth"] for r in rows]
    result = {}
    for name in ("baseline", "candidate"):
        group = [r[name] for r in rows]
        c = [t["C"] > 0 for t in group]
        d = [t["D"] > 0 for t in group]
        accept = [t["C"] + t["D_accepted"] > 0 for t in group]
        result[name] = dict(
            **paired(y, c, d),
            C_plus_accepted=paired(y, c, accept)["D"],
            cues={k: sum(t[k] for t in group) for k in ("C", "D", "D_accepted", "D_risk_review", "unknown")},
            customer=sum(t["customer"]["turns"] for t in group),
            riskOnlyAddedTP=sum(bool(r and not a and g) for r, a, g in zip(d, accept, y)),
            riskOnlyAddedFP=sum(bool(r and not a and not g) for r, a, g in zip(d, accept, y)),
        )
    return result


def worker():
    from app.benchmark import InferenceService, build_asr, build_diarizer, build_ser

    s = b.settings(True)
    service = InferenceService(s, build_asr(s), build_diarizer(s), build_ser(s))
    check(service.ser.status().verified, "Unverified worker")
    return service


def inference(service, wav, stereo=False):
    result = service.analyze_file(str(wav), agent_channel=0, allow_external=True)
    check(result["provenance"] == "real" and service.ser._model.device.type == "cuda", "CUDA required")
    ts = result["utterances"]
    y = b.pcm(wav, set())
    if stereo:
        check(result["speakerSource"] == "channel", "Unresolved stereo")
    pred = b.classify(y, ts, stereo)
    if not stereo:
        check(all(t["speaker"] == "unknown" for t in ts), "Expected mono")
        pred["roles"] = b.contrast(pred["clusters"], [t["text"] for t in ts])
    # The datahive schema is the existing no-gold path; the private outcome joins after scoring.
    sample = dict(cohort="datahive", result=result, **pred)
    cases = b.stereo_sensitivity(sample, {"channelSplit": True}) if stereo else {}
    row, *branches = b.analyze([sample, *cases.values()])
    return dict(
        all=row["all"],
        candidate=row["candidate"],
        baseline=row["baseline"],
        hypotheses={k: r["candidate"] for k, r in zip(cases, branches, strict=True)},
    )


def lock(path, plan):
    if not path.exists():
        save(path, plan)
    check(json.loads(path.read_text()) == plan, "Protocol changed")


def onevoice():
    OUT.mkdir(parents=True, exist_ok=True)
    if (OUT / "summary.json").exists():
        print("[EXP3]", (OUT / "summary.json").read_text())
        return
    (meta,) = (b.HOME / ".cache/huggingface/hub/datasets--nhatminh--OneVoice/snapshots").glob(
        "efda4f27a33e*/metadata.csv"
    )
    with tempfile.TemporaryDirectory(dir=OUT) as folder:
        tmp = Path(folder)
        subprocess.run(
            [
                "node",
                "--import",
                "tsx",
                "scripts/exp3_prepare.mjs",
                meta.parent,
                b.HOME / "ov-pilot01/pilot-ids.txt",
                tmp,
            ],
            cwd=b.ROOT,
            check=True,
        )
        plan = json.loads((tmp / "plan.json").read_text())
        plan["bundle"] = b.PIN
        plan["source"] = [
            digest(b.ROOT / k)
            for k in (
                "scripts/exp3.py",
                "scripts/exp3_prepare.mjs",
                "scripts/p3_batch.py",
                "shared/decisionPolicy.ts",
                "inference/app/role_attribution.py",
                "server/src/experiments/p3.ts",
            )
        ]
        lock(OUT / "plan.json", plan)
        service = worker()
        rows = []
        for i, item in enumerate(plan["calls"]):
            path = OUT / (item["id"] + ".json")
            raw = tmp / (item["id"] + ".pcm")
            check(digest(raw) == item["pcm"], "PCM changed")
            if not path.exists():
                wav = tmp / "clip.wav"
                with wave.open(str(wav), "wb") as f:
                    f.setparams((1, 2, 16000, 0, "NONE", "NONE"))
                    f.writeframes(raw.read_bytes())
                save(path, inference(service, wav))
            rows.append(dict(json.loads(path.read_text()), truth=item["truth"]))
            if (i + 1) % 10 == 0:
                print("[EXP3]", i + 1, "/120")
        check(len(rows) == 120, "Incomplete holdout")
        report = summary(rows)
        save(OUT / "summary.json", report)
        print("[EXP3]", json.dumps(report))


def hive():
    from app.audio import probe

    root = b.HOME / "datasets/isemotalk_benchmarks/datahive_vi"
    files = sorted(root.rglob("*.mp3"), key=lambda f: b.sha(f.name.encode()))
    check(len(files) == 8, "Expected eight DataHive sources")
    folder = FINAL / "datahive"
    folder.mkdir(parents=True, exist_ok=True)
    previous = json.loads((b.HOME / "p2-gpu-qknz6ajo/metrics.json").read_text())
    check(previous["build"].startswith("9eb3a7a"), "Old run mismatch")
    seen = set()
    rows = []
    service = None
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        for i, f in enumerate(files):
            info = probe(f)
            check(info.channels == 2 and info.duration >= 240, "Expected stereo")
            start = int((info.duration - 180) / 2)
            wav = Path(tmp) / "clip.wav"
            subprocess.run(
                [
                    "ffmpeg",
                    "-nostdin",
                    "-v",
                    "error",
                    "-y",
                    "-ss",
                    str(start),
                    "-i",
                    str(f),
                    "-t",
                    "180",
                    "-map",
                    "0:a:0",
                    "-ar",
                    "16000",
                    "-c:a",
                    "pcm_s16le",
                    str(wav),
                ],
                check=True,
            )
            pcm = b.sha(b.pcm(wav, seen).tobytes())
            key = dict(source=b.sha(f.name.encode()), start=start, pcm=pcm, channelSplit=True, seconds=180)
            cache = folder / f"clip-{i}.json"
            if i < 4:
                r = previous["rows"][i]
                check(all(r["excerpt"][k] == v for k, v in key.items()), "Previous clip changed")
            elif cache.exists():
                r = json.loads(cache.read_text())
                check(r["excerpt"] == key, "DataHive source changed")
            else:
                if service is None:
                    service = worker()
                r = dict(inference(service, wav, True), excerpt=key)
                save(cache, r)
            rows.append(r)
            print("[DH]", i + 1, "/8")
    result = {}
    for name in ("candidate", "leftCustomer", "rightCustomer"):
        vals = [r["candidate"] if name == "candidate" else r["hypotheses"][name] for r in rows]
        result[name] = {
            k: sum(v[k] for v in vals) for k in ("C", "D", "unknown", "D_accepted", "D_risk_review")
        }
        result[name]["cuesPerMinute"] = result[name]["D"] / 24
    result["turns"] = sum(r["all"]["turns"] for r in rows)
    save(folder / "all.json", dict(summary=result, rows=rows))
    print("[DATAHIVE] 8 x 180s, no gold", json.dumps(result))


if __name__ == "__main__":
    {"onevoice": onevoice, "hive": hive}[sys.argv[1]]()
