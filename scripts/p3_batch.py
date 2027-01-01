"""Offline P3 only. Read original calls, never contact the web or inference endpoint."""

import csv
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "inference"))
from app.role_attribution import cluster, orient, attribute, contrast, listening_indices, guided
from app.adapters.research_audio import decode_research_channels

HOME = Path.home()
PIN = "d0a7c2b25e4570efd0763afc5400787eab3ecc109aa947d58c96f2fef3e7c4df"
META = "07b8d8d87ed278806072a94aca77894f6a221f82ac80d48c8a3aef8c966524e2"
stage = "start"
log = sys.stdout


def progress(name):
    global stage
    stage = name
    print("[P3]", name, file=log, flush=True)


def require(ok):
    if not ok:
        raise ValueError(stage)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pcm(path, seen):
    x = decode_research_channels(path)
    y = x.mean(axis=1)
    key = sha(np.rint(np.clip(y, -1, 1) * 32767).astype("<i2").tobytes())
    require(key not in seen)
    seen.add(key)
    return y


def classify(wave, ts, channels=False):
    labels = (
        [{"agent": 0, "customer": 1}.get(t["speaker"], -1) for t in ts]
        if channels
        else cluster(wave, 16000, [SimpleNamespace(start=t["start"], end=t["end"]) for t in ts])
    )
    texts = [t["text"] for t in ts]
    roles = orient(labels, texts) if channels else attribute(labels, texts)
    return dict(roles=roles, clusters=labels, clustered=sum(c >= 0 for c in labels))


def pilot(seen):
    progress("metadata")
    folder = HOME / "ov-pilot01"
    (meta,) = (HOME / ".cache/huggingface/hub/datasets--nhatminh--OneVoice/snapshots").glob(
        "efda4f27a33e*/metadata.csv"
    )
    require(sha(meta.read_bytes()) == META)
    ids = (folder / "pilot-ids.txt").read_text().splitlines()
    with meta.open(encoding="utf-8-sig") as f:
        rows = {"OV-" + sha(r["file_name"].removeprefix("./").encode())[:16]: r for r in csv.DictReader(f)}
    require(len(ids) == 8 and set(ids) == set(sorted(rows, key=lambda i: sha(("1203" + i).encode()))[:8]))
    for i, code in enumerate(ids):
        progress("pilot-" + str(i + 1))
        rec = json.loads((folder / (code + "-clean.json")).read_text())
        wave = folder / "pilot/audio" / (code + ".wav")
        require(sha(wave.read_bytes()) == rec["hash"])
        ts = rec["turns"]
        require(all(t["speaker"] == "unknown" for t in ts))
        pred = classify(pcm(wave, seen), ts)
        truth = rows[code]["needs_attention"].lower() in ("true", "1", "yes", "1.0")
        require(rec["o"]["truth"] == truth)
        yield dict(cohort="tts", turns=ts, script=rows[code]["turns_json"], truth=truth, **pred)


def uploads(seen):
    progress("uploads")
    base = HOME / "isemotalk-prod-data"
    root = (base / "uploads").resolve(strict=True)
    db = sqlite3.connect((base / "isemotalk.db").as_uri() + "?mode=ro", uri=True)
    db.execute("pragma query_only=on")
    db.execute("begin")
    db.row_factory = sqlite3.Row
    try:
        for cid in ["CALL-0001", "CALL-0002"]:
            call = db.execute(
                "select audio_file,channels from calls where id=? and status='ready' and provenance='real'",
                (cid,),
            ).fetchone()
            path = (root / call["audio_file"]).resolve(strict=True)
            require(path.is_relative_to(root))
            wave = pcm(path, seen)
            ts = []
            for r in db.execute("select * from utterances where call_id=? order by idx", (cid,)):
                ts.append(
                    dict(
                        id=r["id"],
                        idx=r["idx"],
                        start=r["start"],
                        end=r["end"],
                        text=r["orig_text"] if r["orig_text"] is not None else r["text"],
                        speaker=r["orig_speaker"] or r["speaker"],
                        decision=r["decision"],
                        fused=dict(emotion=r["fu_emotion"], confidence=r["fu_conf"]),
                        conformalSet=json.loads(r["conformal_set"] or "[]"),
                        jsdCrossModal=r["jsd_cross_modal"],
                        metadataStatus=r["metadata_status"],
                        conflictAlert=bool(r["conflict_alert"]),
                        review=dict(decision=None, emotion=None, note=""),
                        flagged=False,
                        textEdited=False,
                        speakerEdited=False,
                    )
                )
            pred = (
                classify(wave, ts)
                if call["channels"] == 1
                else dict(roles=[t["speaker"] for t in ts], clustered=None)
            )
            yield dict(cohort="upload", turns=ts, **pred)
    finally:
        db.close()


def datahive(seen):
    progress("offline-cpu-bundle")
    require(os.environ.get("CUDA_VISIBLE_DEVICES") == "" and os.environ.get("HF_HUB_OFFLINE") == "1")
    from app.benchmark import config, FACTORY, InferenceService, build_asr, build_diarizer, build_ser
    from app.audio import probe
    import torch

    require(not torch.cuda.is_available())
    os.environ.update(
        ISEMO_MODE="real",
        ISEMO_ASR="phowhisper_shared",
        ISEMO_ASR_MODEL="vinai/PhoWhisper-base",
        ISEMO_ASR_DEVICE="cpu",
        ISEMO_DIARIZATION="none",
        ISEMO_SER="checkpoint",
        ISEMO_SER_FACTORY=FACTORY,
        ISEMO_EXPECTED_BUNDLE_SHA256=PIN,
        ISEMO_RA_SERVING_CANDIDATE="1",
        ISEMO_ALLOW_UNVERIFIED="0",
    )
    s = config(False)
    service = InferenceService(s, build_asr(s), build_diarizer(s), build_ser(s))
    require(service.ser.status().verified)
    root = HOME / "datasets/isemotalk_benchmarks/datahive_vi"
    files = sorted((probe(p).duration, p) for p in root.rglob("*.mp3") if probe(p).channels == 2)
    require(len(files) >= 2)
    count = 0
    for duration, path in files:
        progress("datahive-" + str(count + 1) + "-seconds-" + str(round(duration)))
        wave = pcm(path, seen)
        res = service.analyze_file(str(path), agent_channel=0, allow_external=True)
        require(res["provenance"] == "real" and service.ser._model.device.type == "cpu")
        yield dict(
            cohort="datahive",
            result=res,
            **classify(wave, res["utterances"], res["speakerSource"] == "channel"),
        )
        count += 1
        if count == 2:
            break


def analyze(calls):
    progress("metrics")
    proc = subprocess.run(
        ["node", "--import", "tsx", "server/src/experiments/p3_cli.ts"],
        cwd=ROOT,
        input=json.dumps(calls),
        text=True,
        capture_output=True,
        timeout=120,
    )
    require(proc.returncode == 0)
    return json.loads(proc.stdout)


def report(rows):
    from collections import Counter

    for cohort in ("tts", "upload", "datahive"):
        group = [r for r in rows if r["cohort"] == cohort]
        if not group:
            continue

        def total(items):
            counts = Counter()
            for item in items:
                counts.update(item)
            return dict(counts)

        print(cohort, len(group), "all", total(r["all"] for r in group), file=log)
        if cohort == "tts":
            print(
                "E1 proxy / E2 script",
                {
                    k: sum(r[k] for r in group)
                    for k in (
                        "clustered",
                        "matched",
                        "comparable",
                        "roleAgreements",
                        "falseCustomer",
                        "missedCustomerAsAgent",
                        "clusterComparable",
                        "bestPermutationMatches",
                        "wordEdits",
                        "scriptWords",
                    )
                },
                file=log,
            )
        if cohort != "datahive":
            print(
                cohort,
                "per-call (clustered,assigned,customer,proxy overlap,proxy agreements)",
                [
                    (
                        r["clustered"],
                        r["all"]["turns"] - r["candidate"]["unknown"],
                        r["candidate"]["customer"]["turns"],
                        r.get("comparable"),
                        r.get("roleAgreements"),
                    )
                    for r in group
                ],
                file=log,
            )
        for arm in ["baseline", "candidate"] + (["assisted"] if cohort == "tts" else []):
            items = [r[arm] for r in group]
            print(
                cohort,
                arm,
                "unknown",
                sum(t["unknown"] for t in items),
                "customer",
                total(t["customer"] for t in items),
                "C/D cues",
                sum(t["C"] for t in items),
                sum(t["D"] for t in items),
                "synthetic call C/D" if cohort == "tts" else "no gold",
                [dict(Counter(t[k] for t in items)) for k in ("callC", "callD")] if cohort == "tts" else "",
                file=log,
            )


def main(mode, build):
    require(mode in ("full", "cached"))
    seen = set()
    calls = [*pilot(seen), *uploads(seen)]
    rows = analyze(calls)
    report(rows)
    print("[P3] experimental contrast", file=log)
    alt = []
    for call in calls:
        labels = call.get("clusters")
        if labels is None:
            alt.append(call)
            continue
        roles = contrast(labels, [t["text"] for t in call["turns"]])
        alt.append(dict(call, roles=roles))
    challenge = analyze(alt)
    report(challenge)
    assisted = None
    mono = calls[-1]
    if mono.get("clusters") is not None:
        turns = mono["turns"]
        labels = mono["clusters"]
        indices = listening_indices(labels, turns)
        if indices:
            windows = [(turns[i]["start"], turns[i]["end"]) for i in indices]
            token = sha(json.dumps([build, labels, windows, sorted(seen)]).encode())[:12]
            print("[LISTEN] CALL-0002", token, windows, file=log)
            answer = os.environ.get("P3_LISTEN", "")
            if answer:
                require(answer.startswith(token + "-"))
                roles = guided(labels, indices, answer[13:])
                if roles is not None:
                    assisted = analyze([dict(mono, roles=roles)])[0]["candidate"]
                    print("[HUMAN-ASSISTED] mono only", assisted, file=log)
                else:
                    print("[UNRESOLVED] ambiguous listening result", file=log)
    if mode == "full":
        extra = analyze(list(datahive(seen)))
        report(extra)
        rows.extend(extra)
    require(len(rows) == len(seen) == (12 if mode == "full" else 10))
    out = Path(tempfile.mkdtemp(prefix="p3-", dir=HOME))
    (out / "metrics.json").write_text(
        json.dumps(
            dict(build=build, mode=mode, rows=rows, cachedContrast=challenge, humanAssistedMono=assisted),
            indent=2,
        )
    )
    print("[PASS]", mode, len(rows), out.name, file=log)


if __name__ == "__main__":
    # Third party model loaders may print private paths or recognized text.
    log = os.fdopen(os.dup(1), "w", buffering=1)
    with open(os.devnull, "w") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
    try:
        main(*sys.argv[1:])
    except Exception as exc:
        import traceback

        frame = traceback.extract_tb(exc.__traceback__)[-1]
        print("[STOP]", stage, type(exc).__name__, Path(frame.filename).name, frame.lineno, file=log)
        sys.exit(1)
