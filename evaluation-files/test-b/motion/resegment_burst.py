#!/usr/bin/env python3
"""Polarity-invariant re-segmentation of the B2 burst.

Pre-registered thresholds — committed in d42e3b4f's successor BEFORE first run:
  INV_MEAN_DIFF   = 15.0   inv(n,n-1) < 15 => pure pixel-invert effect
  ASSET_ABS_CORR  = 0.70   greedy join frame to asset k if |corr| >= 0.70
                           vs asset k's FIRST frame; polarity = sign(corr)
  BLANK_STD       = 15.0   std < 15 => blank (carried from classify_burst.py)

corr is Pearson on z-scored 64x36 grayscale (as in classify_burst.py). Using
|corr| makes the measure invariant to polarity: an inverted copy of an asset
has corr ~ -1 but |corr| ~ 1, so it joins the same asset with polarity '-'.

Usage: python resegment_burst.py
"""
import json

import cv2
import numpy as np

PATH = "reference_videos_to_select/magazine edit, motion graphics.MP4"
SCAN = "evaluation-files/test-b/motion/out/scan.json"

# Pre-registered thresholds — do not edit after first run.
INV_MEAN_DIFF = 15.0
ASSET_ABS_CORR = 0.70
BLANK_STD = 15.0


def z(frame: np.ndarray) -> np.ndarray:
    g = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (64, 36)).astype(float)
    return (g - g.mean()) / (g.std() + 1e-6)


def corr(a: np.ndarray, b: np.ndarray) -> float:
    return float((a * b).mean())


def main() -> None:
    cap = cv2.VideoCapture(PATH)
    fr = [cap.read()[1] for _ in range(437)]
    cap.release()
    gray = [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY).astype(float) for f in fr]

    # ---- Direct checks (the two the reviewer specified) ----
    print("n   same(n,n-2)  inv(n,n-1)")
    for n in range(116, 148):
        a, b, c = gray[n - 3], gray[n - 2], gray[n - 1]  # n-2, n-1, n 1-based
        same = abs(c - a).mean()
        inv = abs((255.0 - b) - c).mean()
        print(f"{n:3d} {same:12.1f} {inv:12.1f}")

    # ---- Polarity-invariant greedy clustering, f112..149 ----
    Z = {n: z(fr[n - 1]) for n in range(112, 150)}
    assets: list[dict] = []  # each: {"first": n, "corr0": Z[first]}
    assignment: dict[int, tuple[int, str]] = {}
    for n in Z:
        g = gray[n - 1]
        if g.std() < BLANK_STD:
            assignment[n] = (0, "blank")
            continue
        best_k, best_corr = -1, 0.0
        for k, asset in enumerate(assets):
            c = corr(Z[n], asset["corr0"])
            if abs(c) >= abs(best_corr) and abs(c) >= ASSET_ABS_CORR:
                best_k, best_corr = k, c
        if best_k >= 0:
            assignment[n] = (best_k + 1, "+" if best_corr >= 0 else "-")
        else:
            assets.append({"first": n, "corr0": Z[n]})
            assignment[n] = (len(assets), "+")

    print("\nframe asset polarity  mean   std")
    for n in sorted(assignment):
        aid, pol = assignment[n]
        g = gray[n - 1]
        print(f"{n:5d} {aid:5d} {pol:>4s}  {g.mean():6.1f} {g.std():6.1f}")
    print(f"\nDISTINCT ASSETS across f112..149: {len(assets)}")
    print("asset first frames:", [a["first"] for a in assets])

    # ---- Re-segment all 25 raw scan candidates ----
    scan = json.load(open(SCAN))
    raw = scan["cuts"]  # 25 candidates
    print("\n25 CANDIDATES reclassified (image_change | polarity_flip | blank)")
    for c in raw:
        n = int(c.get("frame", c.get("startFrame")))
        g = gray[n - 1]
        if g.std() < BLANK_STD:
            cls = "blank"
        else:
            # compare candidate frame to next observed frame
            nxt = n + 1
            while nxt <= 437 and gray[nxt - 1].std() < BLANK_STD:
                nxt += 1
            if nxt > 437:
                cls = "image_change"
            else:
                cval = corr(Z[n], Z[nxt]) if n in Z and nxt in Z else 0.0
                inv = abs((255.0 - gray[n - 1]) - gray[nxt - 1]).mean()
                if abs(cval) >= ASSET_ABS_CORR and cval < 0 and inv < INV_MEAN_DIFF:
                    cls = "polarity_flip"
                elif abs(cval) >= ASSET_ABS_CORR and cval < 0:
                    cls = "polarity_variant"
                else:
                    cls = "image_change"
        print(f"  f{n:3d} {cls}")


if __name__ == "__main__":
    main()
