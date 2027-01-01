"""Read only the pilot's normalized WAVs and original ASR turns. No script, labels or worker."""

import hashlib
import importlib.util
import json
import re
import sys
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np

spec = importlib.util.spec_from_file_location(
    "mono_roles", Path(__file__).resolve().parents[1] / "inference/app/mono_roles.py"
)
roles = importlib.util.module_from_spec(spec)
spec.loader.exec_module(roles)


def predict(folder):
    items = {}
    for code in (folder / "pilot/calls.txt").read_text().splitlines():
        if not re.fullmatch(r"OV-[a-f0-9]{16}", code) or code in items:
            raise ValueError("Unexpected pilot identifier")
        record = json.loads((folder / (code + "-clean.json")).read_text())
        source = folder / "pilot/audio" / (code + ".wav")
        if hashlib.sha256(source.read_bytes()).hexdigest() != record["hash"]:
            raise ValueError("Pilot WAV mismatch")
        with wave.open(str(source)) as f:
            if (f.getframerate(), f.getsampwidth(), f.getnchannels()) != (16000, 2, 1):
                raise ValueError("Expected normalized PCM")
            x = np.frombuffer(f.readframes(f.getnframes()), "<i2").astype(np.float32) / 32768
        ts = [SimpleNamespace(**t) for t in record["turns"]]
        clusters = roles.cluster(x, 16000, ts)
        speakers = roles.orient(clusters, [t.text for t in ts])
        items[code] = [dict(cluster=c, role=r) for c, r in zip(clusters, speakers, strict=True)]
    return items


if __name__ == "__main__":
    print(json.dumps(predict(Path(sys.argv[1]))))
