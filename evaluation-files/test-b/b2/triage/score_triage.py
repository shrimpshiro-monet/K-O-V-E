#!/usr/bin/env python3
"""Score B2 human triage and the burst ablation.

Pre-registered rules (TRIAGE.md):
- triage PASS when at least half of 5-8 participants rank burst/flips top-two;
- ablation PASS when at least 7 of 8 raters choose the measured burst as closer
  to the reference (one-sided binomial p = 9/256 = 0.03516).

    python3 .../score_triage.py triage --responses responses.csv --out report.json
    python3 .../score_triage.py ablation --responses ablation.csv \
        --key ablation-key.json --out report.json
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from pathlib import Path

ASPECTS = ("burst", "camera", "page", "type", "music")
RANK_COLUMNS = {aspect: f"rank_{aspect}" for aspect in ASPECTS}
MIN_N = 5
MAX_N = 8
ABLATION_N = 8
ABLATION_PASS = 7


def read_rows(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        sys.exit(f"missing responses file: {path}")
    with path.open(newline="", encoding="utf-8-sig") as handle:
        rows = [row for row in csv.DictReader(handle) if any((v or "").strip() for v in row.values())]
    if not rows:
        sys.exit(f"no responses in {path}")
    return rows


def triage(args: argparse.Namespace) -> dict:
    rows = read_rows(args.responses)
    n = len(rows)
    if not MIN_N <= n <= MAX_N:
        sys.exit(f"triage needs {MIN_N}-{MAX_N} responses, got {n}")

    participants = []
    for row in rows:
        pid = (row.get("participant_id") or "").strip()
        if not pid:
            sys.exit("every response needs a participant_id")
        ranks = {}
        for aspect in ASPECTS:
            raw = (row.get(RANK_COLUMNS[aspect]) or "").strip()
            try:
                value = int(raw)
            except ValueError:
                sys.exit(f"{pid}: {RANK_COLUMNS[aspect]} must be an integer 1-5, got {raw!r}")
            if value < 1 or value > 5:
                sys.exit(f"{pid}: {RANK_COLUMNS[aspect]} must be 1-5, got {value}")
            ranks[aspect] = value
        if sorted(ranks.values()) != [1, 2, 3, 4, 5]:
            sys.exit(f"{pid}: ranks are not a permutation of 1-5: {ranks}")
        participants.append({"participantId": pid, "ranks": ranks})

    by_aspect = {}
    for aspect in ASPECTS:
        values = [p["ranks"][aspect] for p in participants]
        values_sorted = sorted(values)
        median = (
            values_sorted[n // 2]
            if n % 2 == 1
            else (values_sorted[n // 2 - 1] + values_sorted[n // 2]) / 2
        )
        by_aspect[aspect] = {
            "mean": round(sum(values) / n, 3),
            "median": median,
            "top2": sum(1 for value in values if value <= 2),
            "first": sum(1 for value in values if value == 1),
        }

    top2 = by_aspect["burst"]["top2"]
    passed = top2 * 2 >= n
    ordering = sorted(ASPECTS, key=lambda aspect: (by_aspect[aspect]["mean"], -by_aspect[aspect]["top2"]))
    report = {
        "schema": "kove.test-b.triage-report/1",
        "stage": "triage",
        "n": n,
        "participants": participants,
        "aspects": by_aspect,
        "rankingByMean": ordering,
        "burstTop2": top2,
        "burstTop2Fraction": round(top2 / n, 4),
        "rule": "PASS when burstTop2 / n >= 0.5",
        "pass": passed,
        "decision": "run ablation" if passed else "cap at plate-bake; do not run ablation",
        "ablationRun": False,
        "note": "No ablation result is implied by a triage PASS; it must be collected separately.",
    }
    write_report(args.out, report)
    print(
        f"triage n={n}: burst top2 {top2}/{n} "
        f"({report['burstTop2Fraction']:.2f}) -> {'PASS' if passed else 'FAIL'}"
    )
    for aspect in ordering:
        row = by_aspect[aspect]
        print(
            f"  {aspect:7s} mean {row['mean']:.2f} median {row['median']} "
            f"top2 {row['top2']} first {row['first']}"
        )
    print(f"decision: {report['decision']}")
    return report


def ablation(args: argparse.Namespace) -> dict:
    rows = read_rows(args.responses)
    n = len(rows)
    if n != ABLATION_N:
        sys.exit(f"ablation needs exactly {ABLATION_N} responses, got {n}")
    if not args.key.exists():
        sys.exit(f"missing ablation key: {args.key}")
    key = json.loads(args.key.read_text(encoding="utf-8")).get("key")
    if not isinstance(key, dict) or set(key) != {"A", "B"} or set(key.values()) != {"measured", "control"}:
        sys.exit(f"invalid ablation key: {args.key}")

    measured_wins = 0
    choices = []
    for row in rows:
        pid = (row.get("participant_id") or "").strip()
        choice = (row.get("choice") or "").strip().upper()
        if not pid:
            sys.exit("every response needs a participant_id")
        if choice not in {"A", "B"}:
            sys.exit(f"{pid}: choice must be A or B, got {choice!r}")
        winner = key[choice]
        if winner == "measured":
            measured_wins += 1
        choices.append({"participantId": pid, "choice": choice, "winner": winner})

    # P(X >= 7 | p=0.5, n=8) = (C(8,7) + C(8,8)) / 2^8 = 9/256, the
    # pre-registered threshold. Also report the observed one-sided tail so a
    # 6/8 result cannot be read as p=0.035.
    threshold_p = sum(math.comb(ABLATION_N, k) for k in range(ABLATION_PASS, ABLATION_N + 1)) / 2**ABLATION_N
    observed_p = sum(math.comb(ABLATION_N, k) for k in range(measured_wins, ABLATION_N + 1)) / 2**ABLATION_N
    passed = measured_wins >= ABLATION_PASS
    report = {
        "schema": "kove.test-b.ablation-report/1",
        "stage": "ablation",
        "n": n,
        "key": key,
        "choices": choices,
        "measuredWins": measured_wins,
        "controlWins": n - measured_wins,
        "rule": "PASS when measuredWins >= 7 of 8",
        "thresholdPValue": round(threshold_p, 6),
        "observedPValue": round(observed_p, 6),
        "pass": passed,
        "note": "Reruns need fresh raters and a new pre-registration.",
    }
    write_report(args.out, report)
    print(
        f"ablation n={n}: measured {measured_wins}, control {n - measured_wins} "
        f"-> {'PASS' if passed else 'FAIL'} "
        f"(threshold p={threshold_p:.4f}, observed p={observed_p:.4f})"
    )
    return report


def write_report(path: Path, report: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    p_triage = sub.add_parser("triage")
    p_triage.add_argument("--responses", type=Path, required=True)
    p_triage.add_argument("--out", type=Path, required=True)
    p_triage.set_defaults(func=triage)

    p_ablation = sub.add_parser("ablation")
    p_ablation.add_argument("--responses", type=Path, required=True)
    p_ablation.add_argument("--key", type=Path, required=True)
    p_ablation.add_argument("--out", type=Path, required=True)
    p_ablation.set_defaults(func=ablation)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
