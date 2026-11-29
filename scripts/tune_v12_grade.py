#!/usr/bin/env python3
"""Pick a B&W grade for curry v12 by simulating the renderer's CSS filters.

The v11 clip grade is mostly dead weight: `colorGrade` and `duotone` are not
implemented by VideoEffectsEngine, so they are silently dropped, while
`temperature: -14` is real and is what pushes the render blue.

This script models the effects the engine actually applies
(grayscale / contrast / brightness) on the exact source frames v12 will show
at each L6 sample point, then scores candidates against the reference's
per-shot stats. It avoids spending a 10-minute browser export per guess.
"""
import json
import subprocess
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
REF = ROOT / "reference_videos_to_select/steph curry.MP4"
SRC = ROOT / "evaluation-files/Steph Curry IGNITES For 56 PTS In Orlando | February 27, 2025.mp4"
REF_END = 19.155011

CUTS = [7.107107, 7.807808, 9.042376, 12.679346, 13.713714, 14.347681, 16.18285]

SHOTS = [
    (0.0, 7.107107, 32.33),
    (7.107107, 0.700701, 344.91),
    (7.807808, 1.234568, 115.22),
    (9.042376, 3.636970, 60.17),
    (12.679346, 1.034368, 319.62),
    (13.713714, 0.633967, 103.77),
    (14.347681, 1.835169, 350.88),
    (16.182850, 2.972161, 136.97),
]


def grab(path, t):
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", f"{t:.4f}", "-i", str(path),
         "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
        capture_output=True, check=True,
    )
    return cv2.imdecode(np.frombuffer(out.stdout, np.uint8), cv2.IMREAD_COLOR)


def cover_crop(frame):
    h, w = frame.shape[:2]
    scale = max(576 / w, 576 / h)
    nw, nh = int(round(w * scale)), int(round(h * scale))
    resized = cv2.resize(frame, (nw, nh), interpolation=cv2.INTER_AREA)
    x0 = (nw - 576) // 2
    y0 = (nh - 576) // 2
    return resized[y0:y0 + 576, x0:x0 + 576]


def to_rgb_small(bgr):
    small = cv2.resize(bgr, (240, 240), interpolation=cv2.INTER_AREA)
    return cv2.cvtColor(small, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0


def stats_from_rgb(x):
    r, g, b = x[..., 0], x[..., 1], x[..., 2]
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    gray = np.clip(lum * 255.0, 0, 255)
    mx = x.max(axis=2)
    mn = x.min(axis=2)
    sat = np.where(mx > 1e-6, (mx - mn) / np.maximum(mx, 1e-6), 0.0)
    return {
        "luma": float(gray.mean()),
        "saturation": float(sat.mean() * 255.0 / 255.0),
        "near_black": float((gray < 16).mean()),
        "teal_skew_b_minus_r": float(((b - r) * 255.0).mean()),
    }


def reference_targets():
    bounds = [0.0] + CUTS + [REF_END]
    rows = []
    for i in range(len(bounds) - 1):
        mid = (bounds[i] + bounds[i + 1]) / 2
        rows.append((mid, stats_from_rgb(to_rgb_small(grab(REF, mid)))))
    return rows


def main():
    targets = reference_targets()
    print("reference targets (v12 bounds):")
    for mid, s in targets:
        print(f"  {mid:6.3f}  luma {s['luma']:6.2f}  sat {s['saturation']:.3f}  "
              f"nearblack {s['near_black']:.3f}  b-r {s['teal_skew_b_minus_r']:+.2f}")
    matched = targets[1:]
    tgt = {k: np.array([s[k] for _, s in matched]) for k in matched[0][1]}

    bounds = [0.0] + CUTS + [REF_END]
    samples = []
    for i, (start, dur, src_in) in enumerate(SHOTS):
        mid = (bounds[i] + bounds[i + 1]) / 2
        src_t = src_in + (mid - start)
        samples.append(to_rgb_small(cover_crop(grab(SRC, src_t))))
        print(f"  shot {i}: timeline {mid:6.3f}s -> source {src_t:7.3f}s")

    # grayscale is a blend toward the luminance, so precompute both ends once.
    def score_g(contrast, brightness, gamma):
        got = {k: [] for k in tgt}
        for x in samples[1:]:
            lum = 0.2126 * x[..., 0] + 0.7152 * x[..., 1] + 0.0722 * x[..., 2]
            xg = lum[..., None] * np.ones(3, dtype=np.float32)
            y = np.clip((xg - 0.5) * contrast + 0.5, 0, 1)
            y = np.clip(y * (1 + brightness / 100.0), 0, 1)
            y = np.clip(y ** gamma, 0, 1)
            s = stats_from_rgb(y)
            for k in got:
                got[k].append(s[k])
        got = {k: np.array(v) for k, v in got.items()}
        err = 0.0
        err += ((got["luma"] - tgt["luma"]) ** 2).mean() / 400.0
        err += ((got["near_black"] - tgt["near_black"]) ** 2).mean() * 4.0
        err += ((got["saturation"] - tgt["saturation"]) ** 2).mean()
        err += ((got["teal_skew_b_minus_r"] - tgt["teal_skew_b_minus_r"]) ** 2).mean() / 200.0
        return err, got

    best = None
    for c in np.arange(0.9, 3.21, 0.1):
        for b in np.arange(-70, 6.1, 5):
            for gamma in (1.0, 1.05, 1.1):
                err, got = score_g(float(c), float(b), float(gamma))
                if best is None or err < best[0]:
                    best = (err, float(c), float(b), float(gamma), got)

    err, c, b, got = best
    print(f"\nbest: grayscale 1.0  contrast {c:.2f}  brightness {b:+.1f}%   score {err:.5f}")
    print("  render means:", {k: round(float(v.mean()), 3) for k, v in got.items()})
    print("  target means:", {k: round(float(v.mean()), 3) for k, v in tgt.items()})
    print("  per-shot luma render:", [round(v, 1) for v in got["luma"]])
    print("  per-shot luma target:", [round(v, 1) for v in tgt["luma"]])
    print("  per-shot nearblack render:", [round(v, 2) for v in got["near_black"]])
    print("  per-shot nearblack target:", [round(v, 2) for v in tgt["near_black"]])

    # A gentler variant that keeps a little tonal range instead of clipping hard.
    print("\nalternatives (contrast, brightness, gamma) -> luma / nearblack:")
    for c2, b2, g2 in [(1.6, -20, 1.0), (1.8, -30, 1.0), (2.0, -40, 1.0),
                       (2.2, -50, 1.05), (2.4, -60, 1.1)]:
        e2, g2got = score_g(c2, b2, g2)
        print(f"  {c2:.1f}, {b2:+4d}%, g{g2}  ->  luma {g2got['luma'].mean():6.2f}  "
              f"nearblack {g2got['near_black'].mean():.3f}  score {e2:.4f}")


if __name__ == "__main__":
    main()
