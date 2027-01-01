"""Score opt-in, local Live logs. No network, transcripts, audio or model updates."""

import argparse
import json
import math
import os
import re
from collections import Counter, defaultdict
from pathlib import Path
from uuid import UUID

RATINGS = ("useful", "wrong", "late")
TYPES = ("repeat", "promise", "check", "confirm", "escalate", "verify")


def check(ok):
    if not ok:
        raise ValueError("Invalid or duplicated Live session. Keep one final export per session.")


def integer(n):
    return type(n) is int and 0 <= n <= 86_400_000


def quantile(times, q):
    return sorted(times)[math.ceil(len(times) * q) - 1] if times else None


def validate(row, seen):
    check(row["schema"] == "isemotalk.assist.v1" and row["policy"] in ("rules-v1", "rules-v2"))
    key = row["sessionId"]
    check(str(UUID(key)) == key and key not in seen)
    seen.add(key)
    check(row["mode"] in ("replay", "host", "mic"))
    if row["mode"] == "mic":
        check(row["roleSource"] == "unknown")
    check(row["roleSource"] in (("track",) if row["mode"] == "host" else ("unknown", "left", "right")))
    check(all(integer(row[k]) for k in ("seconds", "dropped", "unfinished")))
    times = row["delayMs"]
    check(isinstance(times, list) and len(times) <= 240 and all(integer(n) for n in times))
    check(row["p50"] == quantile(times, 0.5) and row["p95"] == quantile(times, 0.95))
    check(isinstance(row["turns"], list) and isinstance(row["actions"], list))
    check(bool(times) == bool(row["turns"]) and len(times) <= len(row["turns"]))
    check(type(row["fixture"]) is bool if times else row["fixture"] is None)
    turns = {}
    for t in row["turns"]:
        check(re.fullmatch(r"t[1-9][0-9]{0,6}", t["id"]) and t["id"] not in turns)
        check(t["speaker"] in ("customer", "agent", "unknown") and type(t["conflict"]) is bool)
        check(0 <= t["at"] < t["end"] <= 610)
        check(t["human"] in (None, "unclear", "happy", "sad", "angry", "neutral"))
        if t["decision"] == "ABSTAIN":
            check(t["predicted"] is None and t["confidence"] is None)
        else:
            check(t["decision"] == "AUTO_ACCEPT" and t["human"] is None)
        turns[t["id"]] = t
    if row["policy"] == "rules-v2":
        check(row["outcome"] in ("unknown", "resolved", "pending", "unresolved"))
        check(
            isinstance(row["missed"], list)
            and len(row["missed"]) == len(set(row["missed"]))
            and set(row["missed"]) <= turns.keys()
        )
    used = set()
    for a in row["actions"]:
        check(a["id"] in turns and a["id"] not in used and a["at"] == turns[a["id"]]["at"])
        used.add(a["id"])
        check(a["action"] in (*TYPES, "review") and a["feedback"] in (*RATINGS, None))
        if row["policy"] == "rules-v2":
            check(a["adopted"] is None or type(a["adopted"]) is bool)
            check(type(a["confirmed"]) is bool if a["action"] == "promise" else a["confirmed"] is None)
        if a["action"] == "review":
            check(a["feedback"] is None and turns[a["id"]]["conflict"])


def rates(actions):
    counts = Counter(a["feedback"] for a in actions)
    n = len(actions) - counts[None]
    return dict(
        shown=len(actions),
        rated=n,
        missing=counts[None],
        nuisanceAmongRated=counts["wrong"] / n if n else None,
        usefulAmongRated=counts["useful"] / n if n else None,
        **{r: counts[r] for r in RATINGS},
    )


def report(rows):
    seen, cohorts, queue = set(), defaultdict(list), []
    for row in rows:
        validate(row, seen)
        source = {True: "mock", False: "worker", None: "no-result"}[row["fixture"]]
        name = "/".join([source, row["mode"], row["roleSource"]])
        if row["policy"] == "rules-v2":
            name += "/rules-v2"
        cohorts[name].append(row)
        for t in row["turns"]:
            missed = t["id"] in row.get("missed", [])
            if missed or (t["decision"] == "ABSTAIN" and t["human"] in (None, "unclear")):
                queue.append(
                    dict(
                        cohort=name,
                        sessionId=row["sessionId"],
                        turn=t["id"],
                        at=t["at"],
                        end=t["end"],
                        conflict=t["conflict"],
                        secondOpinion=t["human"] == "unclear",
                        missed=missed,
                    )
                )
    check(seen)
    result = {}
    for key, group in cohorts.items():
        times = [ms for r in group for ms in r["delayMs"]]
        turns = [t for r in group for t in r["turns"]]
        abstain = [t for t in turns if t["decision"] == "ABSTAIN"]
        actions = [a for r in group for a in r["actions"] if a["action"] != "review"]
        result[key] = dict(
            sessions=len(group),
            completed=len(times),
            dropped=sum(r["dropped"] for r in group),
            unfinished=sum(r["unfinished"] for r in group),
            p50Ms=quantile(times, 0.5),
            p95Ms=quantile(times, 0.95),
            turns=len(turns),
            abstained=len(abstain),
            voted=sum(t["human"] is not None for t in abstain),
            unclear=sum(t["human"] == "unclear" for t in abstain),
            feedback=rates(actions),
            missed=sum(len(r.get("missed", [])) for r in group),
            decisions=sum(a.get("adopted") is not None for a in actions),
            used=sum(a.get("adopted") is True for a in actions),
            confirmedPromises=sum(a.get("confirmed") is True for a in actions),
            outcomes=dict(Counter(r.get("outcome", "unknown") for r in group)),
            byRule={k: rates([a for a in actions if a["action"] == k]) for k in TYPES},
        )
    queue.sort(
        key=lambda x: (not x["missed"], not x["conflict"], not x["secondOpinion"], x["sessionId"], x["at"])
    )
    return {"schema": "isemotalk.assist-summary.v1", "cohorts": result}, queue


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser()
    p.add_argument("directory", type=Path)
    p.add_argument("--out", type=Path, required=True)
    args = p.parse_args()

    def records():
        for f in sorted(args.directory.glob("assist-*.json")):
            check(not f.is_symlink() and f.is_file() and f.stat().st_size <= 8_000_000)
            yield json.loads(f.read_text(encoding="utf8"))

    try:
        summary, queue = report(records())
        args.out.mkdir(mode=0o700)
        for name, data in (("summary.json", summary), ("review-private.json", queue)):
            (args.out / name).write_text(json.dumps(data, indent=2, allow_nan=False), encoding="utf8")
    except (TypeError, ValueError, AttributeError, KeyError, OSError) as e:
        raise SystemExit("Check assist-*.json exports, duplicates and use a new output directory.") from e
    print(json.dumps(summary, allow_nan=False))


if __name__ == "__main__":
    main()
