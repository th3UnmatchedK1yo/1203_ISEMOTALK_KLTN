"""Generate a reproducible rotation with only coded identifiers, never answers or transcripts."""

import argparse
import csv
import json
import os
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


def write_plan(target, rows):
    out = csv.writer(target, lineterminator="\n")
    out.writerow(["rater", "order", "callId", "arm"])
    out.writerows(rows)


def write_kit(root, calls, raters, rows, seed):
    if len({r.lower() for r in raters}) != len(raters) or len({c.lower() for c in calls}) != len(calls):
        raise ValueError("Use unique codes even on case-insensitive devices")
    root.mkdir(parents=True, mode=0o700)
    (root / "trials").mkdir(mode=0o700)
    (root / "assignments").mkdir(mode=0o700)
    (root / "calls.txt").write_text("\n".join(calls) + "\n", encoding="utf-8")
    (root / "seed.txt").write_text(str(seed) + "\n", encoding="utf-8")
    with (root / "plan.csv").open("x", newline="", encoding="utf-8") as f:
        write_plan(f, rows)
    for rater in raters:
        tasks = [dict(callId=c, arm=a) for r, _, c, a in rows if r == rater]
        if tasks:
            payload = dict(schema="isemotalk.plan.v3", rater=rater, tasks=tasks)
            (root / "assignments" / f"plan-{rater}.json").write_text(json.dumps(payload), encoding="utf-8")
    fields = Path(__file__).with_name("gold-template.csv").read_text(encoding="utf-8-sig").strip().split(",")
    for name in ("gold-a", "gold-b", "gold"):
        with (root / (name + ".csv")).open("x", newline="", encoding="utf-8-sig") as f:
            out = csv.writer(f)
            out.writerow(fields)
            out.writerows([[c] + [""] * (len(fields) - 1) for c in calls])


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("calls", type=Path, help="One call code per line")
    cli.add_argument("raters", nargs="+", help="Pseudonymous reviewer codes")
    cli.add_argument("--seed", type=int, required=True)
    cli.add_argument(
        "--kit",
        type=Path,
        help="New private directory with individual assignments and blank reference sheets",
    )
    args = cli.parse_args()
    os.umask(0o077)
    try:
        calls = [s.strip() for s in args.calls.read_text(encoding="utf-8-sig").splitlines() if s.strip()]
        rows = list(schedule(calls, args.raters, args.seed))
        if args.kit:
            write_kit(args.kit, calls, args.raters, rows, args.seed)
            print(f"Created {len(rows)} assignments for {len(calls)} calls")
        else:
            write_plan(sys.stdout, rows)
    except (ValueError, OSError) as e:
        cli.error(str(e))
