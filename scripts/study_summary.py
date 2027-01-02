#!/usr/bin/env python3
"""Aggregate versioned QA study conditions, keeping cohorts and unpaired calls separate."""

import argparse
import csv
import json
import math
import re
import random
import os
import statistics
from collections import defaultdict
from pathlib import Path

FIELDS = {
    **dict.fromkeys(("open", "need", "solution", "closing"), {"pass", "miss", "na", "unclear"}),
    "op": {"compliant", "minor_issue", "violation", "inconclusive"},
    "emo": {"confirmed_calm", "customer_frustrated", "escalated_risk", "inconclusive"},
    "outcome": {"resolved", "pending", "unresolved", "unclear"},
}


def check(ok, message):
    if not ok:
        raise ValueError(message)


V1 = "isemotalk.trial.v1"
V2 = "isemotalk.trial.v2"
V3 = "isemotalk.trial.v3"
REASONS = ("not_found", "unclear_role", "unclear_audio")
BUDGETS = (5, 10, 15, 30, 60, 120, 300)


def number(x):
    return type(x) in (int, float) and math.isfinite(x) and x >= 0


def validate_exposure(row):
    x = row["exposure"]
    if row["arm"] in "AB":
        check(x is None, "Unexpected assistance in A/B")
        return
    check(isinstance(x, dict), "Missing cue counts")
    if "D_accepted" in x or "D_risk_review" in x:
        check(all(type(x.get(k)) is int and x[k]>=0 for k in ("D_accepted","D_risk_review"))
              and x["D_accepted"]+x["D_risk_review"]==x["emotion"], "Invalid policy breakdown")
    keys = ("turns", "unknown", "customers", "text", "unassigned_text", "emotion")
    check(all(type(x[k]) is int and x[k] >= 0 for k in keys), "Invalid cue count")
    check(
        x["turns"] > 0
        and x["unknown"] + x["customers"] <= x["turns"]
        and x["unassigned_text"] <= min(x["unknown"], x["text"])
        and x["text"] - x["unassigned_text"] + x["emotion"] <= x["turns"] - x["unknown"]
        and x["emotion"] <= x["customers"]
        and (row["arm"] == "D" or x["emotion"] == 0)
        and number(x["extra_seconds"])
        and x["extra_seconds"] <= row["duration"] + 0.02
        and (x["emotion"] or not x["extra_seconds"]),
        "Inconsistent exposure",
    )


def interval95(values, estimator=statistics.mean):
    # Resample the D-C differences of whole calls, never their markers or individual arms.
    if len(values) < 5:
        return None
    rng = random.Random(1203)
    draws = sorted(estimator(rng.choices(values, k=len(values))) for _ in range(2000))
    return [round(draws[i], 5) for i in (49, 1949)]


def exposed(group):
    c = group["C"][0]["exposure"]
    d = group["D"][0]["exposure"]
    check(
        all(c[k] == d[k] for k in ("turns", "unknown", "customers", "text", "unassigned_text")),
        "C and D have different role or keyword counts",
    )
    return d


def diagnostics(groups, scored_groups, pairs):
    counts = [exposed(group) for group in groups]
    scored = [exposed(group) for group in scored_groups]
    times = [g["D"][0]["seconds"] - g["C"][0]["seconds"] for g in groups]
    by_budget = {}
    for b in map(str, BUDGETS):
        diffs = [d["recall"][b] - c["recall"][b] for c, d in pairs]
        subset = [v for v, x in zip(diffs, scored, strict=True) if x["emotion"]]
        by_budget[b] = dict(
            recall_ci=interval95(diffs),
            added_delta=round(statistics.mean(subset), 4) if subset else None,
        )
    return dict(
        D_accepted=sum(x["D_accepted"] for x in counts) if all("D_accepted" in x for x in counts) else None,
        D_risk_review=sum(x["D_risk_review"] for x in counts) if all("D_risk_review" in x for x in counts) else None,
        added=sum(x["emotion"] > 0 for x in counts),
        extended=sum(x["extra_seconds"] > 0 for x in counts),
        unchanged=sum(x["text"] > 0 and not x["emotion"] for x in counts),
        empty=sum(not x["text"] and not x["emotion"] for x in counts),
        unknown_roles=sum(x["unknown"] > 0 for x in counts),
        no_customer=sum(not x["customers"] for x in counts),
        fallback=sum(x["unassigned_text"] > 0 for x in counts),
        scored_added=sum(x["emotion"] > 0 for x in scored),
        time_ci=interval95(times, statistics.median),
        budgets=by_budget,
    )


def case_rows(groups, observations, cohort):
    for group, observed in zip(groups, observations, strict=True):
        x = exposed(group)
        c, d = observed["C"], observed["D"]
        for b in map(str, BUDGETS):
            before, after = c["found"][b], d["found"][b]
            yield dict(
                callId=group["C"][0]["callId"],
                source=cohort,
                heard_budget=b,
                unknown_turns=x["unknown"],
                text=x["text"],
                emotion=x["emotion"],
                D_accepted=x.get("D_accepted"),
                D_risk_review=x.get("D_risk_review"),
                extra_seconds=x["extra_seconds"],
                c_no_mark=group["C"][0]["noEvidence"],
                d_no_mark=group["D"][0]["noEvidence"],
                gained=len(after - before),
                lost=len(before - after),
                both_missed=c["event_count"] - len(before | after),
                critical_total=len(c["critical"]),
                critical_lost=";".join(str(i + 1) for i in sorted((before - after) & c["critical"])),
                critical_gained=";".join(str(i + 1) for i in sorted((after - before) & c["critical"])),
                critical_missed_both=";".join(str(i + 1) for i in sorted(c["critical"] - before - after)),
                seconds_D_minus_C=round(group["D"][0]["seconds"] - group["C"][0]["seconds"], 3),
            )


def validate(row):
    schema = row["schema"]
    check(
        schema in (V1, V2, V3) and row["arm"] in tuple("ABC" if schema == V1 else "ABCD"),
        "Unknown condition or format",
    )
    check(
        re.fullmatch(r"[\w-]{1,80}", row["callId"], re.ASCII)
        and re.fullmatch(r"\w{1,24}", row["rater"], re.ASCII),
        "Use coded identifiers",
    )
    check(row["provenance"] in ("real", "mock", "imported", "synthetic", None), "Unknown provenance")
    absent = schema == V3 and row["noEvidence"] is not None
    if schema == V3:
        validate_exposure(row)
        check(not row["callId"].startswith("-"), "Invalid call code")
        check(re.fullmatch(r"[0-9a-f]{64}", row["snapshot"]), "Invalid input fingerprint")
        if absent:
            check(
                row["noEvidence"] in REASONS
                and row["markers"] == []
                and row["evidenceAt"] is None
                and row["firstMarkerSeconds"] is None,
                "Invalid no-evidence trial",
            )
    for k in ("seconds", "heardSeconds", "duration") + (
        () if absent else ("firstMarkerSeconds", "evidenceAt")
    ):
        x = row[k]
        check(type(x) in (int, float) and math.isfinite(x) and x >= 0, "Invalid " + k)
    check(
        0 < row["duration"]
        and row["heardSeconds"] <= row["duration"] + 0.02
        and (absent or row["evidenceAt"] <= row["duration"] + 0.02),
        "Audio timeline mismatch",
    )
    check((schema != V3 and row["arm"] != "A") or row["heardSeconds"] > 0, "Trial requires playback")
    check(
        row["seconds"] > 0 and (absent or row["firstMarkerSeconds"] <= row["seconds"] + 0.02),
        "Timing mismatch",
    )
    check(all(row["answers"][k] in allowed for k, allowed in FIELDS.items()), "Invalid verdict")

    if absent:
        return
    if schema in (V2, V3):
        check(re.fullmatch(r"[0-9a-f]{64}", row["snapshot"]), "Invalid input fingerprint")
        history = row["markers"]
        check(isinstance(history, list) and history, "Missing markers")
        last_elapsed = last_heard = 0
        for mark in history:
            check(
                isinstance(mark, dict) and all(number(mark[k]) for k in ("elapsed", "at", "heard")),
                "Invalid evidence marker",
            )
            check(
                last_elapsed <= mark["elapsed"] <= row["seconds"]
                and last_heard <= mark["heard"] <= row["heardSeconds"]
                and mark["heard"] > 0
                and mark["at"] <= row["duration"],
                "Inconsistent marker history",
            )
            last_elapsed, last_heard = mark["elapsed"], mark["heard"]
        check(
            history[-1]["at"] == row["evidenceAt"] and history[0]["elapsed"] == row["firstMarkerSeconds"],
            "Inconsistent first or final marker",
        )


def intervals(text):
    """Each ; separates events. Each | separates equivalent spans of the same event."""
    if not text.strip():
        return []
    events = []
    occupied = []
    for group in text.split(";"):
        spans = []
        for span in group.split("|"):
            a, b = map(float, span.split("-"))
            check(number(a) and number(b) and a < b, "Invalid reference interval")
            check(all(b <= lo or hi <= a for lo, hi in occupied), "Overlapping reference events")
            spans.append((a, b))
        occupied.extend(spans)
        events.append(spans)
    return events


def read_gold(path):
    refs = {}
    if path:
        with path.open(encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            columns = reader.fieldnames or []
            check(
                len(columns) == len(set(columns)) and {"callId", *FIELDS} <= set(columns),
                "Missing or duplicate reference columns",
            )
            for r in reader:
                check(re.fullmatch(r"[\w-]{1,80}", r["callId"] or "", re.ASCII), "Invalid call code in gold")
                check(r["callId"] not in refs, "Duplicate reference")
                check(all(r[k] in allowed for k, allowed in FIELDS.items()), "Invalid reference")
                check(None not in r, "Too many CSV columns")
                r["windows"] = intervals(r.get("evidence") or "")
                # One-based event numbers; alternatives in the same group share a number.
                critical = (r.get("critical_events") or "").strip()
                indices = [int(i) - 1 for i in critical.split(";")] if critical else []
                check(
                    len(indices) == len(set(indices)) and all(0 <= i < len(r["windows"]) for i in indices),
                    "Invalid critical event numbers for " + r["callId"],
                )
                r["critical"] = set(indices)
                refs[r["callId"]] = r
        check(refs, "Empty reference file")
    return refs


def mid(values):
    xs = list(values)
    return round(statistics.median(xs), 3) if xs else None


def measure(row, windows, critical=frozenset()):
    def event(at):
        return next((i for i, spans in enumerate(windows) if any(lo <= at < hi for lo, hi in spans)), None)

    check(
        all(hi <= row["duration"] for group in windows for _, hi in group),
        "Evidence exceeds recording duration for " + row["callId"],
    )
    hits = {}
    for mark in row["markers"]:
        target = event(mark["at"])
        if target is not None:
            hits.setdefault(target, mark)
    found = {str(b): {k for k, m in hits.items() if m["heard"] <= b} for b in BUDGETS}
    return dict(
        event_count=len(windows),
        critical=critical,
        found=found,
        final_hit=row["evidenceAt"] is not None and event(row["evidenceAt"]) is not None,
        marker_precision=sum(event(m["at"]) is not None for m in row["markers"]) / len(row["markers"])
        if row["markers"]
        else None,
        first_correct=next((m["elapsed"] for m in hits.values()), None),
        recall={b: len(events) / len(windows) for b, events in found.items()},
    )


def evidence_stats(scored):
    first = [x["first_correct"] for x in scored if x["first_correct"] is not None]
    precision = [x["marker_precision"] for x in scored if x["marker_precision"] is not None]
    critical_n = sum(len(x["critical"]) for x in scored)
    return dict(
        missed_critical_at_heard_seconds={
            str(b): sum(len(x["critical"] - x["found"][str(b)]) for x in scored) if critical_n else None
            for b in BUDGETS
        },
        evidence_n=len(scored),
        any_hit_n=len(first),
        final_hit_rate=round(statistics.mean(x["final_hit"] for x in scored), 4) if scored else None,
        marker_precision=round(statistics.mean(precision), 4) if precision else None,
        precision_n=len(precision),
        median_first_correct_seconds=mid(first),
        recall_at_heard_seconds={
            str(b): round(statistics.mean(x["recall"][str(b)] for x in scored), 4) if scored else None
            for b in BUDGETS
        },
    )


def paired_call_counts(pairs, budget):
    """Count calls, keeping losses of a specific critical event despite net improvements."""
    more = fewer = critical_calls = lost = gained = more_with_loss = 0
    for c, d in pairs:
        before, after = c["found"][budget], d["found"][budget]
        more += len(after) > len(before)
        fewer += len(after) < len(before)
        critical = c["critical"]
        if critical:
            critical_calls += 1
            if (before - after) & critical:
                lost += 1
                more_with_loss += len(after) > len(before)
            if (after - before) & critical:
                gained += 1
    return dict(
        more=more,
        fewer=fewer,
        equal=len(pairs) - more - fewer,
        critical_calls=critical_calls,
        lost_critical_calls=lost,
        gained_critical_calls=gained,
        more_with_critical_loss=more_with_loss,
    )


def verify_schedule(rows, path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        plan = [(r["callId"], r["rater"], r["arm"]) for r in csv.DictReader(f)]
    observed = [(r["callId"], r["rater"], r["arm"]) for r in rows]
    check(
        len(plan) == len(set(plan)) and sorted(plan) == sorted(observed),
        "Missing, duplicated or unassigned trials. Compare files with the schedule.",
    )
    if rows and rows[0].get("schema") in (V2, V3):
        assignments = defaultdict(list)
        for call, rater, arm in plan:
            assignments[call].append((rater, arm))
        check(
            all(
                sorted(a for _, a in group) == list("ABCD") and len({r for r, _ in group}) == 4
                for group in assignments.values()
            ),
            "Each scheduled call needs four distinct A/B/C/D trials",
        )


def summarize(rows, refs, cases=None):
    check(len({r["schema"] for r in rows}) == 1, "Use a separate directory for each protocol")
    schema = rows[0]["schema"]
    arms_order = "ABCD" if schema in (V2, V3) else "ABC"
    seen = set()
    grouped = defaultdict(list)
    inputs = {}
    for row in rows:
        validate(row)
        identity = (row["provenance"], row.get("snapshot"), row["duration"])
        check(inputs.setdefault(row["callId"], identity) == identity, "Different inputs for " + row["callId"])
        key = (row["callId"], row["rater"])
        check(key not in seen, "Repeated rater/call. Check assignment and duplicate downloads: " + str(key))
        seen.add(key)
        grouped[row["provenance"] or "unknown"].append(row)
    result = {}
    for cohort, xs in sorted(grouped.items()):
        bycall = defaultdict(lambda: defaultdict(list))
        for x in xs:
            bycall[x["callId"]][x["arm"]].append(x)
        complete = []
        for key, arms in bycall.items():
            check(
                len({x["duration"] for group in arms.values() for x in group}) == 1,
                "Duration changed for " + key,
            )
            if schema in (V2, V3):
                check(all(len(group) == 1 for group in arms.values()), "Assign one reviewer per arm per call")
            if len(arms) == len(arms_order):
                complete.append(arms)
        # Score a matched call once, retaining event IDs for paired comparisons at each budget.
        observations = []
        scored_groups = []
        if schema in (V2, V3):
            for group in complete:
                ref = refs.get(group["A"][0]["callId"], {})
                if ref.get("windows"):
                    scored_groups.append(group)
                    observations.append(
                        {
                            k: measure(group[k][0], ref["windows"], ref.get("critical", set()))
                            for k in arms_order
                        }
                    )
        stats = {}
        for arm in arms_order:
            assigned = [x for x in xs if x["arm"] == arm]
            comparable = [x for g in complete for x in g[arm]]
            scored = [(x["answers"], refs[x["callId"]]) for x in comparable if x["callId"] in refs]
            acc = {
                k: round(sum(a[k] == b[k] for a, b in scored) / len(scored), 4) if scored else None
                for k in FIELDS
            }
            positive = [a for a, b in scored if b["op"] == "violation"]
            false_negative = sum(a["op"] != "violation" for a in positive)
            stats[arm] = dict(
                total=len(assigned),
                matched_trials=len(comparable),
                reviewers=len(set(x["rater"] for x in comparable)),
                median_seconds=mid(x["seconds"] for x in comparable),
                median_first_marker_seconds=mid(
                    x["firstMarkerSeconds"] for x in comparable if x["firstMarkerSeconds"] is not None
                ),
                median_played_fraction=mid(x["heardSeconds"] / x["duration"] for x in comparable),
                reference_n=len(scored),
                agreement_by_field=acc,
                reference_violations=len(positive),
                missed_violations=false_negative if positive else None,
                missed_violation_rate=round(false_negative / len(positive), 4) if positive else None,
            )
            if schema in (V2, V3):
                stats[arm].update(evidence_stats([o[arm] for o in observations]))

            if schema == V3:
                stats[arm]["without_marker"] = {
                    reason: sum(x["noEvidence"] == reason for x in comparable) for reason in REASONS
                }

        def delta(arm):
            return mid(
                statistics.median(x["seconds"] for x in g["C"])
                - statistics.median(x["seconds"] for x in g[arm])
                for g in complete
            )

        result[cohort] = dict(
            protocol=schema,
            calls=len(bycall),
            matched_calls=len(complete),
            unmatched_calls=len(bycall) - len(complete),
            median_paired_seconds_C_minus_A=delta("A"),
            median_paired_seconds_C_minus_B=delta("B"),
            arms=stats,
        )
        if schema in (V2, V3):
            differences = [g["D"][0]["seconds"] - g["C"][0]["seconds"] for g in complete]
            # Retain a paired effect and its denominator. No comparison on successful trials alone.
            pairs = [(o["C"], o["D"]) for o in observations]
            result[cohort].update(
                median_paired_time_reduction_pct=mid(
                    100 * (1 - g["D"][0]["seconds"] / g["C"][0]["seconds"]) for g in complete
                ),
                reference_events=sum(c["event_count"] for c, _ in pairs),
                critical_events=sum(len(c["critical"]) for c, _ in pairs),
                paired_calls_at_heard_seconds={b: paired_call_counts(pairs, b) for b in map(str, BUDGETS)},
                paired_events_at_heard_seconds={
                    b: dict(
                        gained=sum(len(d["found"][b] - c["found"][b]) for c, d in pairs),
                        lost=sum(len(c["found"][b] - d["found"][b]) for c, d in pairs),
                        both=sum(len(c["found"][b] & d["found"][b]) for c, d in pairs),
                        neither=sum(c["event_count"] - len(c["found"][b] | d["found"][b]) for c, d in pairs),
                    )
                    for b in map(str, BUDGETS)
                },
                median_paired_seconds_D_minus_C=mid(differences),
                evidence_pairs=len(pairs),
                gained_final_hits=sum(not c["final_hit"] and d["final_hit"] for c, d in pairs),
                lost_final_hits=sum(c["final_hit"] and not d["final_hit"] for c, d in pairs),
                recall_delta_D_minus_C={
                    str(b): round(
                        statistics.mean(d["recall"][str(b)] - c["recall"][str(b)] for c, d in pairs), 4
                    )
                    if pairs
                    else None
                    for b in BUDGETS
                },
            )
            if schema == V3:
                result[cohort]["exposure"] = diagnostics(complete, scored_groups, pairs)
                if cases is not None:
                    cases.extend(case_rows(scored_groups, observations, cohort))
    return result


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument(
        "directory", type=Path, help="Directory of trial-*.json downloads from one fixed snapshot"
    )
    cli.add_argument(
        "--gold", type=Path, help="Independent CSV with callId and the seven fields in gold-template.csv"
    )
    cli.add_argument(
        "--schedule", type=Path, help="Require exactly the assigned trials, including every planned call"
    )
    cli.add_argument("--cases", type=Path, help="New private CSV of matched v3 cases with reference events")
    cli.add_argument(
        "--strict",
        action="store_true",
        help="Require v3, planned assignments and timed references for every call",
    )
    ns = cli.parse_args()
    os.umask(0o077)
    try:
        paths = sorted(ns.directory.glob("trial-*.json"))
        check(paths, "No trial-*.json downloads")
        rows = [json.loads(p.read_bytes()) for p in paths]
        if ns.schedule:
            verify_schedule(rows, ns.schedule)
        cases = [] if ns.cases else None
        refs = read_gold(ns.gold)
        if ns.strict:
            check(
                ns.schedule and ns.gold and all(x["schema"] == V3 for x in rows),
                "Strict mode needs v3 trials, --schedule and --gold",
            )
            check(
                set(refs) == {x["callId"] for x in rows} and all(r["windows"] for r in refs.values()),
                "Need reference intervals for exactly the scheduled calls",
            )
        report = summarize(rows, refs, cases)
        if ns.cases:
            check(cases, "Need complete v3 calls with reference intervals for --cases")
            with ns.cases.open("x", encoding="utf-8-sig", newline="") as f:
                writer = csv.DictWriter(f, fieldnames=list(cases[0]))
                writer.writeheader()
                writer.writerows(cases)
        print(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False))
    except (ValueError, TypeError, KeyError, OSError, OverflowError) as e:
        cli.error(str(e))
