"""Local, operator-run worker measurements. No HTTP route, server DB or study answers."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import multiprocessing
import os
import random
import statistics
import tempfile
import time
import wave
from dataclasses import replace
from pathlib import Path

from .adapters import build_asr, build_diarizer, build_ser
from .config import Settings
from .service import InferenceService

PROFILES = ("asr", "shared", "reencode")
FACTORY = "app.adapters.ra_alser_v2_2:load_ra_alser_v2_2"


class BenchService(InferenceService):
    """Exercise the same decode, transcription and assignment path in all three runs."""

    profile: str

    def _emotion_loaded(self, loaded, utterances, agent_channel):
        if self.profile == "asr":
            return {"predictions": [], "provenance": "not_run"}
        if not self.asr.mock:
            for u in utterances:
                seg = u["_segment"]
                if any(
                    v is None
                    for v in (
                        seg.audio_feature,
                        seg.clip_sha256,
                        seg.asr_conf,
                        seg.low_conf_ratio,
                        seg.asr_log_word_count,
                    )
                ):
                    raise RuntimeError("Missing shared features or quality metadata")
        if self.profile == "reencode":
            # Only withhold the cached representation. Keep text, wave bounds and ASR quality.
            utterances = [
                dict(u, _segment=replace(u["_segment"], audio_feature=None, clip_sha256=None))
                for u in utterances
            ]
        return super()._emotion_loaded(loaded, utterances, agent_channel)


def config(demo: bool) -> Settings:
    if demo:
        return Settings(
            mode="mock",
            asr="mock",
            diarization="mock",
            ser="mock",
            uploads_dir=Path.cwd(),
            asr_model="",
            asr_device="cpu",
            ser_factory="",
            ser_config="",
            allow_unverified=False,
            hf_token="",
        )
    s = Settings.load()
    if (
        s.mode != "real"
        or s.asr != "phowhisper_shared"
        or s.asr_model != "vinai/PhoWhisper-base"
        or s.ser != "checkpoint"
        or s.ser_factory != FACTORY
        or s.allow_unverified
        or s.diarization not in ("none", "pyannote")
        or s.asr_device not in ("cuda", "cpu")
    ):
        raise ValueError("Use the verified shared PhoWhisper / RA-ALSER deployment with explicit cpu or cuda")
    return s


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def fingerprint(values):
    return hashlib.sha256(json.dumps(values, sort_keys=True, allow_nan=False).encode()).hexdigest()


def measure(profile, paths, repeats, agent_channel, demo):
    s = config(demo)
    service = BenchService(s, build_asr(s), build_diarizer(s), build_ser(s))
    service.profile = profile
    if not demo and not service.ser.status().verified:
        raise RuntimeError("SER verification failed")
    cuda = None
    if s.asr_device == "cuda":
        import torch

        cuda = torch.cuda
        if not cuda.is_available():
            raise RuntimeError("CUDA is unavailable")
    # Read checksums outside timed sections. Only the combined input ID leaves this process.
    hashes = [digest(path) for path in paths]
    if not demo and len(hashes) != len(set(hashes)):
        raise ValueError("Duplicate recording content")
    samples = []
    reserved = []
    asr = []
    decisions = []
    for i, path in enumerate([paths[0]] + paths * repeats):
        if cuda:
            cuda.synchronize(0)
            cuda.reset_peak_memory_stats(0)
        start = time.perf_counter_ns()
        result = service.analyze_file(str(path), agent_channel=agent_channel, allow_external=True)
        if cuda:
            cuda.synchronize(0)
        elapsed = (time.perf_counter_ns() - start) / 1e6
        if not demo and result["provenance"] != "real":
            raise RuntimeError("Unexpected mock component")
        if not demo and profile != "asr" and service.ser._model.device.type != s.asr_device:
            raise RuntimeError("ASR/SER device mismatch")
        audio = result["probe"]["duration"]
        if audio <= 0 or elapsed <= 0:
            raise RuntimeError("Invalid duration")
        asr.append(fingerprint(result["utterances"]))
        decisions.append(fingerprint([(p["fused"]["emotion"], p["decision"]) for p in result["predictions"]]))
        if cuda and i > 0:
            reserved.append(cuda.max_memory_reserved(0) / 1048576)
        stages = result["stageDurationsMs"]
        samples.append(
            dict(
                phase="first" if i == 0 else "warm",
                audio_s=audio,
                elapsed_ms=elapsed,
                asr_ms=stages["transcribe"],
                ser_ms=stages["emotion"] if profile != "asr" else None,
                peak_mib=cuda.max_memory_allocated(0) / 1048576 if cuda else None,
            )
        )
    if hashes != [digest(p) for p in paths]:
        raise RuntimeError("Inputs changed during the benchmark")
    return dict(
        samples=samples,
        reserved_mib=max(reserved) if reserved else None,
        inputs=fingerprint(hashes),
        asr=fingerprint(asr),
        decisions=fingerprint(decisions),
        device=s.asr_device,
        model=None if demo else digest(Path(s.ser_config).parent / "bundle_manifest.json"),
        hardware=cuda.get_device_name(0) if cuda else "CPU",
        diarization=s.diarization,
    )


def _worker(destination, *args):
    try:
        result = measure(*args)
    except Exception as exc:
        # Avoid passing transcripts, encrypted service data or paths to the report.
        raise SystemExit("Measurement failed: " + type(exc).__name__) from None
    destination.write_text(json.dumps(result, allow_nan=False))


def summarize(samples):
    first, *warm = samples
    durations = sorted(r["elapsed_ms"] for r in warm)
    return dict(
        first_ms=first["elapsed_ms"],
        median_ms=statistics.median(durations),
        p95_ms=durations[math.ceil(0.95 * len(warm)) - 1],
        asr_ms=statistics.median(r["asr_ms"] for r in warm),
        ser_ms=statistics.median(r["ser_ms"] for r in warm) if first["ser_ms"] is not None else None,
        rtf=sum(durations) / (1000 * sum(r["audio_s"] for r in warm)),
        peak_mib=max(r["peak_mib"] for r in warm) if first["peak_mib"] is not None else None,
    )


def paired_intervals(runs, count, same_outputs):
    """Keep repeats and profiles together. Ratio of sums matches the headline RTF."""
    if count < 5:
        return None
    per_clip = []
    for i in range(count):
        rows = [runs[p]["samples"][i + 1 :: count] for p in PROFILES]
        per_clip.append(
            (
                sum(item["audio_s"] for item in rows[0]),
                *(sum(item["elapsed_ms"] for item in items) for items in rows),
            )
        )
    rng = random.Random(1203)
    extra, saving = [], []
    for _ in range(2000):
        sample = rng.choices(per_clip, k=count)
        audio, asr, shared, reencode = map(sum, zip(*sample, strict=True))
        extra.append(3.6 * (shared - asr) / audio)
        if same_outputs:
            saving.append(100 * (1 - shared / reencode))

    def bounds(values):
        values.sort()
        return [round(values[i], 6) for i in (49, 1949)]

    return dict(extra_seconds=bounds(extra), saving_pct=bounds(saving) if same_outputs else None)


def report(runs, count, repeats, demo, channel):
    base = runs["asr"]
    for p in PROFILES:
        other = runs[p]
        if any(other[k] != base[k] for k in ("inputs", "model", "asr", "device", "hardware", "diarization")):
            raise ValueError("Mismatched recordings, transcription, model or hardware. Comparison cancelled.")
        if [x["audio_s"] for x in other["samples"]] != [x["audio_s"] for x in base["samples"]]:
            raise ValueError("Mismatched audio durations")
        if len(other["samples"]) != count * repeats + 1:
            raise ValueError("Incomplete measurement")
    same = runs["shared"]["decisions"] == runs["reencode"]["decisions"]
    return dict(
        schema="isemotalk.benchmark.v1",
        order=list(runs),
        paired_95=None if demo else paired_intervals(runs, count, same),
        mode="mock" if demo else "real",
        device=base["device"],
        hardware=base["hardware"],
        diarization=base["diarization"],
        agent_channel=channel,
        recordings=count,
        repeats=repeats,
        audio_seconds=sum(r["audio_s"] for r in base["samples"][1 : count + 1]),
        input_sha256=base["inputs"],
        bundle_sha256=base["model"],
        same_outputs=same,
        profiles={
            p: dict(summarize(runs[p]["samples"]), reserved_mib=runs[p].get("reserved_mib")) for p in PROFILES
        },
    )


def benchmark(paths, out, *, demo, repeats, channel, timeout, require_cuda=False, reverse=False):
    if (
        not 1 <= repeats <= 20
        or not 1 <= len(paths) <= 100
        or channel not in (0, 1)
        or not 1 <= timeout <= 86400
    ):
        raise ValueError("Check repeats (1–20), recording count (1–100), channel and timeout")
    s = config(demo)
    if require_cuda and (demo or s.asr_device != "cuda"):
        raise ValueError("CUDA is required. Refusing CPU or demo measurements")
    if len(set(paths)) != len(paths) or any(
        not p.is_file() or p.stat().st_size > s.max_upload_bytes for p in paths
    ):
        raise ValueError("Invalid, duplicate or oversized input")
    if out.exists():
        raise ValueError("Use a new output directory")
    with tempfile.TemporaryDirectory() as tmp:
        results = {}
        for profile in reversed(PROFILES) if reverse else PROFILES:
            print(f"Measuring {profile} ({s.mode}, {s.asr_device})", flush=True)
            tmp_file = Path(tmp) / profile
            # A separate process releases model and CUDA memory before starting the next variant.
            proc = multiprocessing.get_context("spawn").Process(
                target=_worker, args=(tmp_file, profile, paths, repeats, channel, demo)
            )
            proc.start()
            try:
                proc.join(timeout)
                if proc.exitcode is None:
                    raise ValueError(f"{profile} exceeded the measurement deadline")
                if proc.exitcode:
                    raise ValueError(f"{profile} failed. No comparison published")
                results[profile] = json.loads(tmp_file.read_text())
            finally:
                if proc.is_alive():
                    proc.terminate()
                    proc.join(5)
                    if proc.is_alive():
                        proc.kill()
                        proc.join()
                proc.close()
        summary = report(results, len(paths), repeats, demo, channel)
        out.mkdir(mode=0o700, parents=True)
        with (out / "measurements.csv").open("x", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=["profile", "sample", *results["asr"]["samples"][0]])
            writer.writeheader()
            for profile in PROFILES:
                for i, row in enumerate(results[profile]["samples"]):
                    writer.writerow(dict(profile=profile, sample=i, **row))
        (out / "benchmark.json").write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n")
        print(f"Saved {s.mode} measurements. Compare locally with benchmark.json")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--demo", action="store_true", help="CPU mock pipeline, generated silence only")
    mode.add_argument(
        "--audio", type=Path, nargs="+", help="Approved local files for a real, offline benchmark"
    )
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--require-cuda", action="store_true", help="Fail if the real worker is not on CUDA")
    parser.add_argument(
        "--reverse", action="store_true", help="Reverse profile order for a separate replication"
    )
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--agent-channel", type=int, choices=(0, 1), default=0)
    parser.add_argument("--timeout", type=int, default=900, help="Seconds per profile")
    args = parser.parse_args()
    os.umask(0o077)
    os.environ["HF_HUB_OFFLINE"] = "1"
    try:
        with tempfile.TemporaryDirectory() as tmp:
            if args.demo:
                example = Path(tmp) / "mock.wav"
                with wave.open(str(example), "wb") as wav:
                    wav.setparams((1, 2, 16000, 0, "NONE", ""))
                    wav.writeframes(bytes(16000 * 2 * 20))
                paths = [example]
            else:
                paths = [p.expanduser().resolve() for p in args.audio]
            benchmark(
                paths,
                args.out.expanduser(),
                demo=args.demo,
                repeats=args.repeats,
                channel=args.agent_channel,
                timeout=args.timeout,
                require_cuda=args.require_cuda,
                reverse=args.reverse,
            )
    except (ValueError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
