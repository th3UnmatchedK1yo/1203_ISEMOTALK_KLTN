"""Read-only provenance checks pinned to the research source supplied by the operator."""
from __future__ import annotations
import hashlib
import json
import subprocess
from pathlib import Path
from importlib.metadata import version

EXPECTED_BUNDLE = "d0a7c2b25e4570efd0763afc5400787eab3ecc109aa947d58c96f2fef3e7c4df"
RESEARCH_COMMIT = 'ad39c09d99382fb5206646d38189c9f6472e4f74'
SOURCE_HASHES = {'src/ra_alser_v2/extract_features.py': '006cacefc6730218112dbe9344009fbb9f6f754e37a0c1258554214cff6ba0b3', 'src/ra_alser_v2_2/data_utils.py': 'f1a4436df7b24aff8594be2be9bdb1e6d0b1b3b6dff1e198eadecb900f44f46c', 'src/ra_alser_v2_2/train_v2.py': 'a1bec3eb07a750add1ad62d46096609a97279a2ead6825e5afd6b9cb6f8f035b', 'src/ra_alser_v2_2/metrics_utils.py': '1d31155fdbcccf7c9b4b58486e131ac120bfc678dbb81c3b74d5b49c1bef063c', 'src/ra_alser_v2_2/calibrate_eval.py': '2203e94aaf7d777ad94297f363aa3f17526354b9c2641090ee832285556148ea'}
PACKAGES = ("torch", "numpy", "scipy", "soundfile", "transformers", "py-vncorenlp", "tokenizers", "safetensors", "huggingface-hub")


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def digest(p):
    h = hashlib.sha256()
    with Path(p).open('rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()


def source_digest():
    return hashlib.sha256(json.dumps(SOURCE_HASHES, sort_keys=True).encode()).hexdigest()


def versions():
    return {p: version(p) for p in PACKAGES}


def verify_source(repo):
    repo = Path(repo).resolve(strict=True)
    commit = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD'], text=True).strip()
    # Source may be uncommitted. Content hashes, not merely HEAD, bind the implementation.
    require(all(digest(repo / p) == h for p, h in SOURCE_HASHES.items()), 'Research source differs from reviewed export; stop, do not substitute')
    return commit


def verify_bundle(bundle):
    bundle = Path(bundle).resolve(strict=True)
    require(digest(bundle/'bundle_manifest.json') == EXPECTED_BUNDLE, 'Frozen bundle manifest changed')
    m = json.loads((bundle/'bundle_manifest.json').read_text())
    require(m['status'] == 'frozen' and m['seed'] == 42 and m['primary'] == 'ra_alser_v2_2_top3', 'Wrong model identity')
    require(set(m['files_sha256']) == {'audio.pt','text.pt','gate.pt','calibration.json','backbone_manifest.json','inference_contract.json'}, 'Unexpected bundle files')
    require(all(digest(bundle/p)==h for p,h in m['files_sha256'].items()), 'Bundle member hash mismatch')
    return m
