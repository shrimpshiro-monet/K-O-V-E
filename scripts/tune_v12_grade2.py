#!/usr/bin/env python3
"""Quick analytic re-tune of the v12 B&W grade on the exact source frames."""
import subprocess
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "evaluation-files/Steph Curry IGNITES For 56 PTS In Orlando | February 27, 2025.mp4"

# (timeline start, timeline mid, source inPoint) for v12 shots 1..7
SHOTS = [
    (7.107107, 7.457, 344.91),
    (7.807808, 8.425, 115.22),
    (9.042376, 10.861, 60.17),
    (12.679346, 13.197, 319.62),
    (13.713714, 14.031, 103.77),
    (14.347681, 15.265, 350.88),
]

# Reference targets (v12 shots 1+).
TGT_LUMA = np.array([59.94, 89.91, 34.20, 71.66, 106.13, 72.39])
TGT_NB = np.array([0.205, 0.436, 0.694, 0.374, 0.039, 0.534])


def grab(t):
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", f"{t:.4f}", "-i", str(SRC),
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


def stats(x):
    lum = 0.2126 * x[..., 0] + 0.7152 * x[..., 1] + 0.0722 * x[..., 2]
    gray = np.clip(lum * 255.0, 0, 255)
    mx = x.max(axis=2); mn = x.min(axis=2)
    sat = np.where(mx > 1e-6, (mx - mn) / np.maximum(mx, 1e-6), 0.0)
    r, b = x[..., 0], x[..., 2]
    return float(gray.mean()), float(sat.mean()), float((gray < 16).mean()), float(((b - r) * 255.0).mean())


samples = []
for start, mid, src_in in SHOTS:
    src_t = src_in + (mid - start)
    samples.append(cv2.cvtColor(cover_crop(grab(src_t)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0)


def apply(x, contrast, brightness):
    lum = 0.2126 * x[..., 0] + 0.7152 * x[..., 1] + 0.0722 * x[..., 2]
    y = np.clip((lum[..., None] - 0.5) * contrast + 0.5, 0, 1)
    y = np.clip(y * (1 + brightness / 100.0), 0, 1)
    y = np.repeat(y, 3, axis=2)
    return stats(y)


best = None
for c in (1.4, 1.6, 1.8, 2.0, 2.2, 2.5):
    for b in (-30, -40, -50, -60, -70):
        luma = np.array([apply(x, c, b)[0] for x in samples])
        nb = np.array([apply(x, c, b)[2] for x in samples])
        err = ((luma - TGT_LUMA) ** 2).mean() / 400.0 + ((nb - TGT_NB) ** 2).mean() * 4.0
        if best is None or err < best[0]:
            best = (err, c, b, luma, nb)

err, c, b, luma, nb = best
print(f"best: contrast {c} brightness {b:+d}%  err {err:.4f}")
print("luma render :", [round(v, 1) for v in luma])
print("luma target :", [round(v, 1) for v in TGT_LUMA])
print("nearblack render :", [round(v, 2) for v in nb])
print("nearblack target :", [round(v, 2) for v in TGT_NB])
print("means -> luma", round(float(luma.mean()), 1), "target", round(float(TGT_LUMA.mean()), 1),
      "nearblack", round(float(nb.mean()), 3), "target", round(float(TGT_NB.mean()), 3))
