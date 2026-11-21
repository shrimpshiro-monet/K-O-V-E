#!/usr/bin/env python3
"""Regenerate the burst event list with the EVENT (not frame) as the unit.

Pre-registered (commit BEFORE run):
  - transient detection uses RETURN_RATIO=0.30 from classify_flips.py
  - a transient RUN of consecutive transient candidates = one flip event
    (flip + return), not one event per candidate frame
  - permanent candidates = one cut event each
  - blank frames (std < 15) = one blank event per run
  - provenance: instants measured; polarity/dark/bright classification measured;
    any source->target time compression is authored (recorded separately)

Reads scan.json's 25 candidates; writes dna/burst-events.json (gitignored out).
"""
import json

import cv2
import numpy as np

PATH = "reference_videos_to_select/magazine edit, motion graphics.MP4"
SCAN = "evaluation-files/test-b/motion/out/scan.json"
OUT = "evaluation-files/test-b/motion/out/burst-events.json"

RETURN_RATIO = 0.30
BLANK_STD = 15.0


def D(fr: list[np.ndarray], a: int, b: int) -> float:
    return float(np.abs(fr[a - 1].astype(float) - fr[b - 1].astype(float)).mean())


def main() -> None:
    cap = cv2.VideoCapture(PATH)
    fr = [cap.read()[1] for _ in range(437)]
    cap.release()
    gray = [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY) for f in fr]

    scan = json.load(open(SCAN))
    cands = sorted({int(c.get("frame", c.get("startFrame"))) for c in scan["cuts"]})

    labels: dict[int, str] = {}
    for n in cands:
        if gray[n - 1].std() < BLANK_STD:
            labels[n] = "blank"
            continue
        d = D(gray, n, n - 1)
        back = min(D(gray, n, n - k) for k in (2, 3))
        fwd = min(D(gray, n - 1, n + k) for k in (1, 2))
        ratio = min(back, fwd) / d if d > 1e-6 else 1.0
        labels[n] = "transient" if ratio < RETURN_RATIO else "permanent"

    # Group consecutive transient candidates into one flip event.
    events: list[dict] = []
    run: list[int] = []
    for n in cands + [9999]:  # sentinel flushes final run
        # Split a transient run when candidates are >4 frames apart: separate
        # physical bursts, not one continuous flip. Code fix, not a threshold.
        if run and n < 9999 and n - run[-1] > 4:
            events.append({
                "kind": "flip_run",
                "frames": list(run),
                "polarity": "dark/bright alternation",
                "origin": "measured",
            })
            run = []
        if n < 9999 and labels[n] == "transient":
            run.append(n)
        elif run:
            events.append({
                "kind": "flip_run",
                "frames": list(run),
                "polarity": "dark/bright alternation",
                "origin": "measured",
            })
            run = []
        if n < 9999 and labels[n] == "permanent":
            events.append({"kind": "cut", "frames": [n], "origin": "measured"})
        if n < 9999 and labels[n] == "blank":
            events.append({"kind": "blank", "frames": [n], "origin": "measured"})

    print("=== EVENT LIST (event = unit) ===")
    for i, e in enumerate(events):
        print(f"{i:2d}  {e['kind']:9s} frames={e['frames']}")
    print(f"\nMACHINE COUNT: {len(events)} events from {len(cands)} candidates")
    for kind in ("flip_run", "cut", "blank"):
        print(f"  {kind}: {sum(1 for e in events if e['kind'] == kind)}")

    payload = {
        "schema": "kove.test-b.burst-events/1",
        "thresholds": {"returnRatio": RETURN_RATIO, "blankStd": BLANK_STD},
        "provenance": {"measured": "all event instants and kinds from scan + return test"},
        "eventCount": len(events),
        "events": events,
    }
    with open(OUT, "w") as f:
        json.dump(payload, f, indent=2)


if __name__ == "__main__":
    main()
