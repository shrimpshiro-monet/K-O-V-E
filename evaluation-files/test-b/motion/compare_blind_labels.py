#!/usr/bin/env python3
"""Machine comparison: extractor labels vs the committed blind labels.

Answers the "10/15 but only four disagreements" question without hand counting.
Extractor rule is the one that actually produced the event list:
  blank      if std(frame) < BLANK_STD
  transient  if min(back, fwd) / D(n, n-1) < RETURN_RATIO
  permanent  otherwise
Blind labels come from dna/burst-events-final.json (frames in sourceFrames)
plus the dropped list, which the blind pass called "no cut".
"""
import json

import cv2
import numpy as np

PATH = "reference_videos_to_select/magazine edit, motion graphics.MP4"
SCAN = "evaluation-files/test-b/motion/out/scan.json"
FINAL = "evaluation-files/test-b/motion/dna/burst-events-final.json"

RETURN_RATIO = 0.30
BLANK_STD = 15.0
CALIB = {116, 117, 131, 132, 133, 134, 142, 143, 144, 146}


def D(fr, a, b):
    return float(np.abs(fr[a - 1].astype(float) - fr[b - 1].astype(float)).mean())


def main():
    cap = cv2.VideoCapture(PATH)
    fr = [cap.read()[1] for _ in range(437)]
    cap.release()
    gray = [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY) for f in fr]

    scan = json.load(open(SCAN))
    cands = sorted({int(c.get("frame", c.get("startFrame"))) for c in scan["cuts"]})
    held = [n for n in cands if n not in CALIB]

    final = json.load(open(FINAL))
    blind = {}
    for event in final["events"]:
        for f in event["sourceFrames"]:
            blind[f] = event["kind"]
    for f in final.get("dropped", []):
        blind[f] = "no-cut"

    print("cand  extractor   blind       agree  d      back   fwd    ratio")
    agree = 0
    rows = []
    for n in held:
        if gray[n - 1].std() < BLANK_STD:
            ex = "blank"
            d = back = fwd = ratio = float("nan")
        else:
            d = D(gray, n, n - 1)
            back = min(D(gray, n, n - k) for k in (2, 3))
            fwd = min(D(gray, n - 1, n + k) for k in (1, 2))
            ratio = min(back, fwd) / d if d > 1e-6 else 1.0
            ex = "transient" if ratio < RETURN_RATIO else "permanent"
        b = blind.get(n, "MISSING")
        # permanent->cut, blank->blank, transient->flip/flash are agreements.
        ok = (ex == "permanent" and b == "cut") or (ex == "blank" and b == "blank") or (ex == "transient" and b in ("flip", "flash"))
        agree += int(ok)
        rows.append((n, ex, b, ok))
        print(f"{n:5d} {ex:12s} {b:11s} {'Y' if ok else 'N':5s} {d:6.1f} {back:6.1f} {fwd:5.1f} {ratio:7.3f}")

    print(f"\nMACHINE AGREEMENT: {agree}/{len(held)}")
    print("disagreements:", [n for n, _, _, ok in rows if not ok])


if __name__ == "__main__":
    main()
