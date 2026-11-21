#!/usr/bin/env python3
"""Affine flip fit + transient/permanent re-segmentation of the B2 burst.

Pre-registered thresholds (commit BEFORE first run):
  AFFINE_SLOPE_MAX = -0.5   slope a < -0.5 => inverted polarity
  AFFINE_MAE_MAX   = 12.0   residual MAE < 12 => invert-with-levels confirmed
  RETURN_RATIO     = 0.30   transient if min(back, fwd) < 0.30 * d

Affine fit per candidate: c ~ a*b + k (least squares over gray levels), where
b = frame n-1, c = frame n. An invert plus a level/contrast change gives a < -0.5
with small residual MAE. The 0.30 return test was derived on the 10 burst
candidates, so those are CALIBRATION only; the other 15 are the held-out test.

Controls printed beside every result:
  same-asset control  = smooth-motion neighbour pair (D ~ 8-37)
  different-asset     = f143 vs f146 across the black blank
"""
import json

import cv2
import numpy as np

PATH = "reference_videos_to_select/magazine edit, motion graphics.MP4"
SCAN = "evaluation-files/test-b/motion/out/scan.json"

# Pre-registered — do not edit after first run.
AFFINE_SLOPE_MAX = -0.5
AFFINE_MAE_MAX = 12.0
RETURN_RATIO = 0.30
BURST_CANDIDATES = {116, 117, 131, 132, 133, 134, 142, 143, 144, 146}  # calibration set


def D(fr: list[np.ndarray], a: int, b: int) -> float:
    return float(np.abs(fr[a - 1].astype(float) - fr[b - 1].astype(float)).mean())


def affine(fr: list[np.ndarray], b_n: int, c_n: int) -> tuple[float, float]:
    x = fr[b_n - 1].astype(float).ravel()
    y = fr[c_n - 1].astype(float).ravel()
    A = np.vstack([x, np.ones_like(x)]).T
    a, k = np.linalg.lstsq(A, y, rcond=None)[0]
    mae = float(np.abs(a * x + k - y).mean())
    return float(a), mae


def main() -> None:
    cap = cv2.VideoCapture(PATH)
    fr = [cap.read()[1] for _ in range(437)]
    cap.release()
    gray = [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY) for f in fr]

    print("=== CONTROLS ===")
    print(f"same-asset  D(119,118)={D(gray,119,118):.1f}  D(125,124)={D(gray,125,124):.1f}  D(139,138)={D(gray,139,138):.1f}")
    print(f"different   D(143,146)={D(gray,143,146):.1f}  (across black blank)")

    print("\n=== AFFINE FLIP FIT (c ~ a*b + k), b=n-1 c=n ===")
    print("n     slope_a   MAE    verdict")
    flip_frames = [116, 131, 132, 133, 134, 142, 143, 145]
    n_invert = 0
    for n in flip_frames:
        a, mae = affine(gray, n - 1, n)
        ok = a < AFFINE_SLOPE_MAX and mae < AFFINE_MAE_MAX
        n_invert += int(ok)
        print(f"{n:5d} {a:9.3f} {mae:6.2f}  {'INVERT+LEVELS' if ok else 'no'}")

    print("\n=== RETURN TEST on all 25 candidates ===")
    print("cand  set          d=D(n,n-1)  back  fwd   ratio  kind")
    scan = json.load(open(SCAN))
    cands = sorted({int(c.get("frame", c.get("startFrame"))) for c in scan["cuts"]})
    counts = {"transient": 0, "permanent": 0, "calibration": 0, "test": 0}
    kinds: list[tuple[int, str, str]] = []
    for n in cands:
        d = D(gray, n, n - 1)
        back = min(D(gray, n, n - k) for k in (2, 3))
        fwd = min(D(gray, n - 1, n + k) for k in (1, 2))
        ratio = min(back, fwd) / d if d > 1e-6 else 1.0
        kind = "transient" if ratio < RETURN_RATIO else "permanent"
        subset = "calib" if n in BURST_CANDIDATES else "test"
        counts[kind] += 1
        counts[subset] += 1
        kinds.append((n, kind, subset))
        print(f"{n:5d} {subset:11s} {d:10.1f} {back:6.1f} {fwd:5.1f} {ratio:7.3f}  {kind}")

    print("\n=== MACHINE COUNTS ===")
    print(f"candidates total: {len(cands)}")
    print(f"transient: {counts['transient']}   permanent: {counts['permanent']}")
    print(f"calibration: {counts['calib']}   held-out test: {counts['test']}")
    print(f"affine invert+levels confirmed: {n_invert}/{len(flip_frames)} flip frames")

    print("\n=== LUMA REQUESTED ===")
    print("f220..226:")
    for n in range(220, 227):
        g = gray[n - 1]
        print(f"  f{n} mean={g.mean():.1f} std={g.std():.1f}")
    print("f300..305:")
    for n in range(300, 306):
        g = gray[n - 1]
        print(f"  f{n} mean={g.mean():.1f} std={g.std():.1f}")


if __name__ == "__main__":
    main()
