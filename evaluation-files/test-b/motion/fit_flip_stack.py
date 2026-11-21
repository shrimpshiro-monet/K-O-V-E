#!/usr/bin/env python3
"""Fit the two existing-primitive flip models per site, before any render.

PRE-REGISTERED (commit BEFORE first run):

Sites (bright -> dark flip pairs from the committed classify_flips run):
  130 -> 131, 132 -> 133, 141 -> 142
Pass bar per site = 1.25 x that pair's own affine MAE:
  18.49, 13.03, 33.13

Model B — hard flip plate, existing clip effects at opacity 1:
  d = 255 - b
  y = clip((d * (1 + brightnessPercent/100) - 127.5) * contrast + 127.5)
  two fitted parameters: brightnessPercent, contrast.

Model C — blend-equivalent, existing adjustment layers:
  d = (1 - 2*alpha) * b + 255*alpha        # invert at opacity alpha
  y = clip((d * (1 + brightnessPercent/100) - 127.5) * contrast + 127.5)
  three fitted parameters: alpha, brightnessPercent, contrast.
  This is the same equation as a white solid under `difference` at opacity
  alpha, followed by brightness/contrast. It is the fallback if the requested
  clip-level difference stack is not wired into the export path.

Both models fit on a stride-4 subsample, then report full-resolution MAE.
The affine MAE is recomputed here and must match the committed values within
0.05, otherwise the script aborts rather than silently using a drifted bar.

Writes dna/flip-gate-params.json.
"""
import json

import cv2
import numpy as np
from scipy.optimize import differential_evolution

PATH = "reference_videos_to_select/magazine edit, motion graphics.MP4"
OUT = "evaluation-files/test-b/motion/dna/flip-gate-params.json"

# (source, target, committed affine MAE)
SITES = [(130, 131, 14.79), (132, 133, 10.42), (141, 142, 26.50)]
BAR_FACTOR = 1.25
STRIDE = 4


def load_frames():
    cap = cv2.VideoCapture(PATH)
    frames = [cap.read()[1] for _ in range(437)]
    cap.release()
    return [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY).astype(np.float64) for f in frames]


def affine_mae(b, c):
    x = b.ravel()
    y = c.ravel()
    design = np.vstack([x, np.ones_like(x)]).T
    slope, intercept = np.linalg.lstsq(design, y, rcond=None)[0]
    return float(np.abs(slope * x + intercept - y).mean())


def model_b(b, brightness_pct, contrast):
    d = 255.0 - b
    y = d * (1.0 + brightness_pct / 100.0)
    y = (y - 127.5) * contrast + 127.5
    return np.clip(y, 0.0, 255.0)


def model_c(b, alpha, brightness_pct, contrast):
    d = (1.0 - 2.0 * alpha) * b + 255.0 * alpha
    y = d * (1.0 + brightness_pct / 100.0)
    y = (y - 127.5) * contrast + 127.5
    return np.clip(y, 0.0, 255.0)


def main():
    gray = load_frames()
    report = {"schema": "kove.test-b.flip-gate-params/1", "barFactor": BAR_FACTOR, "sites": []}

    for source, target, committed in SITES:
        b = gray[source - 1]
        c = gray[target - 1]
        measured = affine_mae(b, c)
        if abs(measured - committed) > 0.05:
            raise SystemExit(
                f"affine drift for {source}->{target}: committed {committed:.2f}, measured {measured:.2f}"
            )

        bs = b[::STRIDE, ::STRIDE]
        cs = c[::STRIDE, ::STRIDE]

        res_b = differential_evolution(
            lambda p: float(np.abs(model_b(bs, p[0], p[1]) - cs).mean()),
            bounds=[(-100.0, 100.0), (0.05, 3.0)],
            seed=0,
            popsize=20,
            maxiter=250,
            tol=1e-7,
            polish=True,
        )
        res_c = differential_evolution(
            lambda p: float(np.abs(model_c(bs, p[0], p[1], p[2]) - cs).mean()),
            bounds=[(0.0, 1.0), (-100.0, 100.0), (0.05, 3.0)],
            seed=0,
            popsize=20,
            maxiter=250,
            tol=1e-7,
            polish=True,
        )

        bright_b, contrast_b = (float(v) for v in res_b.x)
        alpha_c, bright_c, contrast_c = (float(v) for v in res_c.x)
        full_b = float(np.abs(model_b(b, bright_b, contrast_b) - c).mean())
        full_c = float(np.abs(model_c(b, alpha_c, bright_c, contrast_c) - c).mean())
        bar = BAR_FACTOR * committed

        row = {
            "sourceFrame": source,
            "targetFrame": target,
            "affineMae": round(committed, 4),
            "bar": round(bar, 4),
            "modelB": {
                "brightnessPercent": round(bright_b, 4),
                "contrast": round(contrast_b, 4),
                "modelMae": round(full_b, 4),
                "pass": full_b <= bar,
            },
            "modelC": {
                "alpha": round(alpha_c, 4),
                "brightnessPercent": round(bright_c, 4),
                "contrast": round(contrast_c, 4),
                "modelMae": round(full_c, 4),
                "pass": full_c <= bar,
            },
        }
        report["sites"].append(row)

        print(f"\n=== {source} -> {target} ===")
        print(f"affine MAE {measured:.3f}  bar {bar:.3f}")
        print(f"B hard plate: brightness {bright_b:+.3f}%  contrast {contrast_b:.4f}  MAE {full_b:.3f}  {'PASS' if full_b <= bar else 'FAIL'}")
        print(f"C blend-eq:   alpha {alpha_c:.4f}  brightness {bright_c:+.3f}%  contrast {contrast_c:.4f}  MAE {full_c:.3f}  {'PASS' if full_c <= bar else 'FAIL'}")

    with open(OUT, "w") as f:
        json.dump(report, f, indent=2)
    print(f"\nwrote {OUT}")


if __name__ == "__main__":
    main()
