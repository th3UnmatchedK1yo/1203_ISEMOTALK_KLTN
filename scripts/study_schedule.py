"""Generate a reproducible rotation with only coded identifiers, never answers or transcripts."""

import argparse
import csv
import random
import re
import sys
from pathlib import Path


def schedule(ids, raters, seed):
    ids, raters = list(ids), list(raters)
    if (
        not ids
        or len(ids) != len(set(ids))
        or not all(re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_-]{0,79}", x) for x in ids)
    ):
        raise ValueError("Use one unique call code per line")
    if (
        len(set(raters)) != len(raters)
        or len(raters) < 4
        or not all(re.fullmatch(r"[a-zA-Z0-9_]{1,24}", x) for x in raters)
    ):
        raise ValueError("Use at least four distinct reviewer codes")
    rng = random.Random(seed)
    rng.shuffle(ids)
    rng.shuffle(raters)
    assignments = {r: [] for r in raters}
    for i, call in enumerate(ids):
        for j, arm in enumerate("ABCD"):
            reviewer = raters[(i + j) % len(raters)]
            assignments[reviewer].append((call, arm))
    for r, work in assignments.items():
        rng.shuffle(work)
        for position, (call, arm) in enumerate(work, start=1):
            yield r, position, call, arm


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("calls", type=Path, help="One call code per line")
    cli.add_argument("raters", nargs="+", help="Pseudonymous reviewer codes")
    cli.add_argument("--seed", type=int, required=True)
    args = cli.parse_args()
    try:
        calls = [s.strip() for s in args.calls.read_text(encoding="utf-8-sig").splitlines() if s.strip()]
        rows = list(schedule(calls, args.raters, args.seed))
        out = csv.writer(sys.stdout, lineterminator="\n")
        out.writerow(["rater", "order", "callId", "arm"])
        out.writerows(rows)
    except (ValueError, OSError) as e:
        cli.error(str(e))
