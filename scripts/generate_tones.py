"""Build two fixed, synthetic Vietnamese voice examples locally on Linux x86-64.

No recording, microphone, upload or dataset input. The speech engine is the pinned
espeakng-loader wheel from PyPI. Its native code is used during this build only.
"""

from array import array
import argparse
import ctypes as c
import hashlib
import io
from pathlib import Path
import sys
import tempfile
from urllib.request import urlopen
import wave
import zipfile

URL = (
    "https://files.pythonhosted.org/packages/de/1e/25ec5ab07528c0fbb215a61800a38eca05c8a99445515a02d7fa5debcb32/"
    "espeakng_loader-0.2.4-py3-none-manylinux_2_17_x86_64.manylinux2014_x86_64.whl"
)
SHA = "08721baf27d13d461f6be6eed9a65277e70d68234ff484fd8b9897b222cdcb6d"


def generate(tmp):
    lib = c.CDLL(str(tmp / "libespeak-ng.so"))
    sr = lib.espeak_Initialize(2, 0, str(tmp).encode(), 0)
    lib.espeak_Synth.argtypes = [
        c.c_char_p,
        c.c_size_t,
        c.c_uint,
        c.c_int,
        c.c_uint,
        c.c_uint,
        c.c_void_p,
        c.c_void_p,
    ]
    if sr != 22050 or sys.byteorder != "little":
        raise RuntimeError("Unexpected synthesizer output")
    pieces = []

    @c.CFUNCTYPE(c.c_int, c.POINTER(c.c_short), c.c_int, c.c_void_p)
    def save(data, n, _):
        if n:
            pieces.append(c.string_at(data, 2 * n))
        return 0

    lib.espeak_SetSynthCallback(save)

    def speak(text, rate, pitch, span):
        pieces.clear()
        if lib.espeak_SetVoiceByName(b"vi"):
            raise RuntimeError("Vietnamese voice missing")
        for a, b in [(1, rate), (3, pitch), (4, span)]:
            if lib.espeak_SetParameter(a, b, 0):
                raise RuntimeError("Parameter rejected")
        s = text.encode()
        if lib.espeak_Synth(s, len(s) + 1, 0, 1, 0, 1, 0, None) or lib.espeak_Synchronize():
            raise RuntimeError("Speech synthesis failed")
        data = array("h", b"".join(pieces))
        if not sr // 2 < len(data) < sr * 4:
            raise RuntimeError("Invalid speech length")
        wav = array("h", [0]) * 800
        for j in range((len(data) - 1) * 16000 // sr):
            k, r = divmod(j * sr, 16000)
            wav.append((data[k] * (16000 - r) + data[k + 1] * r) // 16000)
        wav.extend(array("h", [0]) * 6400)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as f:
            f.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            f.writeframes(wav.tobytes())
        return buf.getvalue()

    return {"a": speak("Ừ, vậy cũng được.", 143, 40, 27), "b": speak("Ừ! Vậy cũng được!", 173, 62, 78)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--wheel", type=Path, help="Already downloaded, hash-checked wheel for offline builds"
    )
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    if args.wheel:
        wheel = args.wheel.read_bytes()
    else:
        with urlopen(URL, timeout=30) as response:
            wheel = response.read(12000000)
    if hashlib.sha256(wheel).hexdigest() != SHA:
        raise RuntimeError("Unexpected eSpeak NG dependency")
    with tempfile.TemporaryDirectory() as td:
        with zipfile.ZipFile(io.BytesIO(wheel)) as archive:
            archive.extractall(td)
        tones = generate(Path(td) / "espeakng_loader")
    for key, data in tones.items():
        h = hashlib.sha256(data).hexdigest()
        if f"{key}: '{h}'" not in (root / "shared/tone.ts").read_text(encoding="utf-8"):
            raise RuntimeError("Unexpected example digest")
        print("Generated", key, h)
        target = root / "public" / f"tone-{key}.wav"
        if target.is_symlink():
            raise RuntimeError("Invalid output")
        if target.exists() and target.read_bytes() != data:
            raise RuntimeError("Unexpected existing asset")
        if not target.exists():
            with target.open("xb") as f:
                f.write(data)
