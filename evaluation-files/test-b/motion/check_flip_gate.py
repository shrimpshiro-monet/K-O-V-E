#!/usr/bin/env python3
"""Diagnose which operation the export path actually performed at each flip site.

Reads the raw gray frames written by test-b2-flip-gate.tmp.test.ts and compares
them against three predictions built from the fitted parameters:

  source-over  d = (1-alpha)*b + alpha*255          # blend mode ignored
  difference   d = (1-2*alpha)*b + 255*alpha        # requested stack
  hard plate   d = 255 - b                          # route B input

then applies the site's brightness/contrast. Reports MAE prediction-vs-render
and prediction-vs-target. No pass/fail thresholds; diagnostic only.
"""
import json

import cv2
import numpy as np

PARAMS = "evaluation-files/test-b/motion/dna/flip-gate-params.json"
NATIVE = "evaluation-files/test-b/motion/out/native"
GATE = "evaluation-files/test-b/motion/out/flip-gate"
W, H = 1024, 576


def levels(x, brightness_pct, contrast):
    y = x * (1.0 + brightness_pct / 100.0)
    y = (y - 127.5) * contrast + 127.5
    return np.clip(y, 0.0, 255.0)


def load_gray(path):
    raw = np.fromfile(path, dtype=np.uint8)
    if raw.size != W * H:
        raise SystemExit(f"{path}: {raw.size} bytes, expected {W * H}")
    return raw.reshape(H, W).astype(np.float64)


def main():
    params = json.load(open(PARAMS))
    print("site      render vs its own predicted operation (MAE); target vs predictions (MAE)")
    for site in params["sites"]:
        s, t = site["sourceFrame"], site["targetFrame"]
        tag = f"{s}-{t}"
        b = cv2.imread(f"{NATIVE}/{s:04d}.png", cv2.IMREAD_GRAYSCALE).astype(np.float64)
        target = cv2.imread(f"{NATIVE}/{t:04d}.png", cv2.IMREAD_GRAYSCALE).astype(np.float64)

        alpha = site["modelC"]["alpha"]
        vb, cb = site["modelB"]["brightnessPercent"], site["modelB"]["contrast"]
        vc, cc = site["modelC"]["brightnessPercent"], site["modelC"]["contrast"]

        pred_so = levels((1.0 - alpha) * b + alpha * 255.0, vc, cc)
        pred_diff = levels((1.0 - 2.0 * alpha) * b + 255.0 * alpha, vc, cc)
        pred_plate = levels(255.0 - b, vb, cb)

        a_render = load_gray(f"{GATE}/routeA-{tag}.gray")
        b_render = load_gray(f"{GATE}/routeB-{tag}.gray")
        c_render = load_gray(f"{GATE}/routeC-{tag}.gray")

        def mae(x, y):
            return float(np.abs(x - y).mean())

        print(
            f"{s}->{t}  "
            f"A~sourceover:{mae(a_render, pred_so):5.2f}  A~difference:{mae(a_render, pred_diff):6.2f}  "
            f"B~plate:{mae(b_render, pred_plate):5.2f}  C~blend:{mae(c_render, pred_diff):5.2f}   "
            f"target~sourceover/difference/plate: "
            f"{mae(pred_so, target):6.2f}/{mae(pred_diff, target):6.2f}/{mae(pred_plate, target):6.2f}   "
            f"(routeA mean {a_render.mean():.1f})"
        )


if __name__ == "__main__":
    main()
