#!/usr/bin/env python3
"""Classify the B2 reference burst frames by image identity vs exposure.

Pre-registered thresholds (committed before first run — do not edit after
seeing output):

  corr >= 0.85       same image, changed exposure  -> brightness/opacity keyframe
  corr <= -0.5       inverted variant              -> separate asset
  0.5 <= corr < 0.85 same graphic, camera movement -> same asset, motion
  corr < 0.5         new image                     -> separate asset
  std < 15           blank                         -> blank frame

`corr` is Pearson correlation of the z-scored 64x36 grayscale frames between
consecutive frames, so it is invariant to a global brightness/exposure change.
A frame at luma 25 and its own full-brightness version correlate ~1.0 and are
classified as exposure, not a new image.

Usage:
  python classify_burst.py [start end]   # default 114 147 (1-based)
"""
import sys

import cv2
import numpy as np

PATH = "reference_videos_to_select/magazine edit, motion graphics.MP4"

# Pre-registered thresholds — do not edit after first run.
CORR_EXPOSURE = 0.85
CORR_INVERTED = -0.5
CORR_MOTION = 0.5
BLANK_STD = 15.0


def classify(corr: float | None, std: float) -> str:
    if std < BLANK_STD:
        return "blank"
    if corr is None:
        return "new_image"
    if corr >= CORR_EXPOSURE:
        return "exposure"
    if corr <= CORR_INVERTED:
        return "inverted"
    if corr >= CORR_MOTION:
        return "motion"
    return "new_image"


def z(frame: np.ndarray) -> np.ndarray:
    g = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (64, 36)).astype(float)
    return (g - g.mean()) / (g.std() + 1e-6)


def main() -> None:
    start = int(sys.argv[1]) if len(sys.argv) > 1 else 114
    end = int(sys.argv[2]) if len(sys.argv) > 2 else 147
    cap = cv2.VideoCapture(PATH)
    frames = [cap.read()[1] for _ in range(437)]
    cap.release()

    ns = list(range(start, end + 1))
    Z = [z(frames[n - 1]) for n in ns]
    print("n   mean   std   corr_prev  class")
    for i, n in enumerate(ns):
        g = cv2.cvtColor(frames[n - 1], cv2.COLOR_BGR2GRAY)
        corr = float((Z[i] * Z[i - 1]).mean()) if i else None
        cls = classify(corr, float(g.std()))
        cs = "   n/a" if corr is None else f"{corr:8.2f}"
        print(f"{n:3d} {g.mean():6.1f} {g.std():5.1f} {cs}  {cls}")


if __name__ == "__main__":
    main()
