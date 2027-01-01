"""Fit a Vietnamese role suggestion model on OneVoice scripts, never on attention labels.

Requires numpy, scipy and scikit-learn.  Source nhatminh/OneVoice, CC BY-NC-SA 4.0.
All calls from the pilot's scenarios are excluded before selecting train/dev/held-out.
"""

import argparse
import csv
import hashlib
import json
from pathlib import Path
import re
import unicodedata

SOURCE = "07b8d8d87ed278806072a94aca77894f6a221f82ac80d48c8a3aef8c966524e2"
BINS = 4096


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def tokens(text):
    return re.findall(r"[^\W_]+", unicodedata.normalize("NFC", text.lower()))


def encode(words):
    grams = words + [a + " " + b for a, b in zip(words, words[1:])]
    return sorted({int(digest(w)[:8], 16) % BINS for w in grams})


def split(rows):
    pilot = sorted(rows, key=lambda r: digest("1203OV-" + digest(r["file_name"])[:16]))[:8]
    excluded = {r["primary_cat"] for r in pilot}
    groups = sorted({r["primary_cat"] for r in rows} - excluded, key=lambda g: digest("roles-v1/" + g))
    # No sharing of a primary scenario across train, model selection, holdout and pilot.
    return {
        "train": groups[2::5] + groups[3::5] + groups[4::5],
        "dev": groups[1::5],
        "held": groups[::5],
        "pilotGroups": sorted(excluded),
    }


def dataset(rows, groups):
    import numpy as np
    from scipy.sparse import csr_matrix

    selected = [r for r in rows if r["primary_cat"] in groups]
    indices, offsets, labels, lengths = [], [0], [], []
    for row in selected:
        for t in json.loads(row["turns_json"]):
            if t["speaker"] not in ("agent", "customer"):
                raise ValueError("Invalid role")
            words = tokens(t["text"])
            lengths.append(len(words))
            labels.append(int(t["speaker"] == "customer"))
            indices.extend(encode(words))
            offsets.append(len(indices))
    x = csr_matrix((np.ones(len(indices)), indices, offsets), shape=(len(labels), BINS))
    return x, np.array(labels), np.array(lengths), len(selected)


def train(source):
    import numpy as np
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import log_loss

    if hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE:
        raise ValueError("Expected the pinned OneVoice metadata.csv")
    with source.open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    groups = split(rows)
    x, y, _, train_n = dataset(rows, groups["train"])
    dx, dy, _, dev_n = dataset(rows, groups["dev"])
    grid = []
    for c in [0.03, 0.1, 0.3, 1.0]:
        model = LogisticRegression(C=c, random_state=1203, max_iter=500, tol=1e-7).fit(x, y)
        grid.append((float(log_loss(dy, model.predict_proba(dx))), c, model))
    _, c, model = min(grid)
    bias = round(float(model.intercept_[0]), 6)
    weights = model.coef_[0].round(6)
    hx, hy, lengths, held_n = dataset(rows, groups["held"])
    scores = hx @ weights + bias
    # A hint still needs human confirmation. Not a calibrated probability for ASR.
    keep = (lengths >= 3) & (abs(scores) >= np.log(9))
    correct = ((scores >= 0) == hy) & keep
    evaluation = dict(
        trainCalls=train_n,
        trainTurns=len(y),
        devCalls=dev_n,
        heldCalls=held_n,
        excludedCalls=len(rows) - train_n - dev_n - held_n,
        heldTurns=len(hy),
        suggested=int(keep.sum()),
        correct=int(correct.sum()),
        falseCustomer=int(((hy == 0) & (scores > 0) & keep).sum()),
        falseAgent=int(((hy == 1) & (scores < 0) & keep).sum()),
    )
    return dict(
        source="nhatminh/OneVoice (synthetic scripts), CC BY-NC-SA 4.0",
        license="https://creativecommons.org/licenses/by-nc-sa/4.0/",
        revision="efda4f27a33e66ba7561827d9c393ec7ff2cbf64",
        sha256=SOURCE,
        features="binary hashed word unigrams and bigrams, SHA256 prefix32",
        selection=[dict(C=a, devLogLoss=round(loss, 7)) for loss, a, _ in grid],
        C=c,
        heldScenarios=[digest(g)[:16] for g in groups["held"]],
        evaluation=evaluation,
        bias=bias,
        weights=weights.tolist(),
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("metadata", type=Path)
    p.add_argument("--out", type=Path, required=True)
    args = p.parse_args()
    result = train(args.metadata)
    with args.out.open("x") as f:
        json.dump(result, f, allow_nan=False, separators=(",", ":"))
        f.write("\n")
    print(result["selection"], result["C"], result["evaluation"])
