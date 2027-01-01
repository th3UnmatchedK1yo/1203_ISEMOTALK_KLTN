"""Match two independent, time-boxed review sessions against private adjudicated events."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from study_summary import check, number, read_gold

LIMIT = 1800


def score(key, gold, rows):
    ids = [c["id"] for c in key["calls"]]
    check(
        2 <= len(ids) <= 32 and len(ids) == len(set(ids)) and set(ids) == set(gold),
        "Incomplete reference pool",
    )
    check(
        re.fullmatch("[a-f0-9]{64}", key["study"]) and key["roleSource"] in ("worker", "verified"),
        "Invalid study",
    )
    events = {}
    critical = set()
    for call in key["calls"]:
        cid = call["id"]
        check(number(call["duration"]) and 0 < call["duration"] <= 601, "Invalid call duration")
        for j, spans in enumerate(gold[cid]["windows"]):
            check(all(b <= call["duration"] + 0.01 for _, b in spans), "Reference past end of recording")
            events[cid, j] = spans
            if j in gold[cid]["critical"]:
                critical.add((cid, j))
    check(
        len(rows) == 2
        and {r["arm"] for r in rows} == {"C", "D"}
        and len({r["rater"].lower() for r in rows}) == 2,
        "Need distinct reviewers, one per condition",
    )
    found = {}
    scores = {}
    for r in rows:
        check(
            r["schema"] == "isemotalk.shift.v1"
            and r["study"] == key["study"]
            and r["roleSource"] == key["roleSource"]
            and re.fullmatch(r"[A-Za-z0-9_]{1,24}", r["rater"]),
            "Different sessions",
        )
        n = r["visited"]
        check(
            type(n) is int
            and 1 <= n <= len(ids)
            and number(r["seconds"])
            and 0 < r["seconds"] <= LIMIT
            and (r["seconds"] == LIMIT or n == len(ids)),
            "Interrupted session or exceeded 30 minutes",
        )
        seen = set()
        first = None
        elapsed = 0
        last = 0
        false = duplicates = 0
        check(isinstance(r["markers"], list), "Invalid markers")
        for marker in r["markers"]:
            cid = marker["id"]
            at, t = marker["at"], marker["elapsed"]
            check(
                cid in ids[:n]
                and number(t)
                and elapsed <= t <= r["seconds"]
                and t < LIMIT
                and number(at)
                and at <= key["calls"][ids.index(cid)]["duration"]
                and ids.index(cid) >= last,
                "Invalid marker time, order or ID",
            )
            last = ids.index(cid)
            elapsed = t
            hit = next(
                (e for e, spans in events.items() if e[0] == cid and any(a <= at < b for a, b in spans)), None
            )
            if hit is None:
                false += 1
            elif hit in seen:
                duplicates += 1
            else:
                seen.add(hit)
                if first is None:
                    first = t
        found[r["arm"]] = seen
        scores[r["arm"]] = dict(
            seconds=r["seconds"],
            poolExhaustedEarly=r["seconds"] < LIMIT,
            visited=n,
            unvisited=len(ids) - n,
            firstCorrectSeconds=first,
            found=len(seen),
            unmatched=false,
            duplicates=duplicates,
            missed=len(events) - len(seen),
            criticalMissed=len(critical - seen),
            recall=len(seen) / len(events) if events else None,
        )
    wins = found["D"] - found["C"]
    losses = found["C"] - found["D"]
    return dict(
        schema="isemotalk.shift-result.v1",
        study=key["study"],
        roleSource=key["roleSource"],
        budgetSeconds=LIMIT,
        calls=len(ids),
        events=len(events),
        critical=len(critical),
        arms=scores,
        added=len(wins),
        lost=len(losses),
        net=len(wins) - len(losses),
        # Use index within this randomized pool. Never export call identifiers or audio.
        differences=[
            dict(call=ids.index(e[0]) + 1, event=e[1] + 1, critical=e in critical, at=events[e][0][0],
                 foundBy="C" if e in losses else "D" if e in wins else "neither")
            for e in events if not (e in found["C"] and e in found["D"])
        ],
        criticalAdded=len(critical & wins),
        criticalLost=len(critical & losses),
        fullDuration=all(r["seconds"] == LIMIT for r in rows),
    )


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("key", type=Path)
    parser.add_argument("gold", type=Path)
    parser.add_argument("sessions", nargs=2, type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    result = score(
        json.loads(args.key.read_text()),
        read_gold(args.gold),
        [json.loads(p.read_text()) for p in args.sessions],
    )
    result["goldSha256"] = hashlib.sha256(args.gold.read_bytes()).hexdigest()
    with args.out.open("x") as f:
        json.dump(result, f, allow_nan=False, indent=2)
    print(json.dumps(result))
