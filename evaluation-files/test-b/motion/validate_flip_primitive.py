#!/usr/bin/env python3
"""Validate the flip primitive before it is called transferable.

PRE-REGISTERED (commit BEFORE the first run):

Sites (bright -> dark), the same three used by the flip gate:
  130 -> 131, 132 -> 133, 141 -> 142
Bar per site = 1.25 x that pair's own affine MAE (18.4875 / 13.025 / 33.125),
read from dna/flip-gate-params.json and re-derived here. The affine MAE is
recomputed and must match the committed value within 0.05 or the script aborts.

1. Positive-slope null.
   Best non-inverted linear levels map: y = clip(a*x + b), a >= 0.
   This is the strongest same-polarity darkening available from brightness and
   contrast. It must MISS the bar on all three sites. If it does not, inversion
   is doing no work.
   Gate: nullMae > bar at every site.

2. Leave-one-site-out transfer.
   Fit model B on the pooled subsample of two sites, score the third at full
   resolution:
       d = 255 - b
       y = clip((d * (1 + brightnessPercent/100) - 127.5) * contrast + 127.5)
   The generator has no reference to fit against, so this is the parameter set
   it would actually use.
   Gate: heldOutMae <= bar at every site. Any miss means the *operation* is
   validated but a fixed parameter set is not transferable; the generator must
   calibrate per plate instead of reading reference-fitted params.

3. Reference-vs-render strip.
   Frames 130-133 and 141-142, reference on top, the committed route-B export
   render below, amplified absolute difference at the bottom. No pass/fail; the
   per-frame MAE/SSIM/luma numbers are written next to it.

Outputs (gitignored):
  out/flip-validation/report.json
  out/flip-validation/ref-vs-render-130-133-141-142.png
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import cv2
import numpy as np
from scipy.optimize import differential_evolution

from gate_provenance import gate_provenance, write_report

ROOT = Path(__file__).resolve().parents[3]
NATIVE = ROOT / "evaluation-files/test-b/motion/out/native"
GATE = ROOT / "evaluation-files/test-b/motion/out/flip-gate"
PARAMS = ROOT / "evaluation-files/test-b/motion/dna/flip-gate-params.json"
OUT = ROOT / "evaluation-files/test-b/motion/out/flip-validation"
REPORT = OUT / "report.json"
STRIP = OUT / "ref-vs-render-130-133-141-142.png"
SITES = [(130, 131, 14.79), (132, 133, 10.42), (141, 142, 26.50)]
BAR_FACTOR = 1.25
STRIDE = 4
W, H = 1024, 576
REFERENCE = ROOT / "reference_videos_to_select/magazine edit, motion graphics.MP4"


def load_source_frames() -> dict[int, np.ndarray]:
    """Decode the reference exactly as fit_flip_stack.py did.

    The fitted parameters (and therefore the bars) were produced from this
    decode. The native PNGs come from a separate ffmpeg extraction and are used
    only for the render strip.
    """
    cap = cv2.VideoCapture(str(REFERENCE))
    if not cap.isOpened():
        raise SystemExit(f"cannot open {REFERENCE}")
    gray: list[np.ndarray] = []
    for _ in range(437):
        ok, frame = cap.read()
        if not ok:
            break
        gray.append(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY).astype(np.float64))
    cap.release()
    if len(gray) != 437:
        raise SystemExit(f"decoded {len(gray)} frames, expected 437")
    needed = {frame for pair in SITES for frame in pair[:2]}
    return {frame: gray[frame - 1] for frame in needed}


def load_gray_ffmpeg(path: Path) -> np.ndarray:
    """Decode to gray exactly as the gate and strip render path do."""
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path),
        "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ])
    if len(raw) != W * H:
        raise SystemExit(f"{path}: {len(raw)} gray bytes, expected {W * H}")
    return np.frombuffer(raw, dtype=np.uint8).reshape(H, W).astype(np.float64)


def affine_mae(b: np.ndarray, c: np.ndarray) -> tuple[float, float]:
    x = b.ravel()
    y = c.ravel()
    design = np.vstack([x, np.ones_like(x)]).T
    slope, intercept = np.linalg.lstsq(design, y, rcond=None)[0]
    return float(np.abs(slope * x + intercept - y).mean()), float(slope)


def null_model(b: np.ndarray, slope: float, intercept: float) -> np.ndarray:
    return np.clip(slope * b + intercept, 0.0, 255.0)


def model_b(b: np.ndarray, brightness_pct: float, contrast: float) -> np.ndarray:
    d = 255.0 - b
    y = d * (1.0 + brightness_pct / 100.0)
    y = (y - 127.5) * contrast + 127.5
    return np.clip(y, 0.0, 255.0)


def ssim(a: np.ndarray, b: np.ndarray) -> float:
    c1 = (0.01 * 255.0) ** 2
    c2 = (0.03 * 255.0) ** 2
    mu_a = cv2.GaussianBlur(a, (11, 11), 1.5)
    mu_b = cv2.GaussianBlur(b, (11, 11), 1.5)
    va = cv2.GaussianBlur(a * a, (11, 11), 1.5) - mu_a * mu_a
    vb = cv2.GaussianBlur(b * b, (11, 11), 1.5) - mu_b * mu_b
    cov = cv2.GaussianBlur(a * b, (11, 11), 1.5) - mu_a * mu_b
    num = (2 * mu_a * mu_b + c1) * (2 * cov + c2)
    den = (mu_a * mu_a + mu_b * mu_b + c1) * (va + vb + c2)
    return float(np.mean(num / den))


def load_render(tag: str, route: str) -> np.ndarray:
    raw = np.fromfile(GATE / f"{route}-{tag}.gray", dtype=np.uint8)
    if raw.size != W * H:
        raise SystemExit(f"{route}-{tag}.gray: {raw.size} bytes, expected {W * H}")
    return raw.reshape(H, W).astype(np.float64)


def make_strip(frames: dict[int, np.ndarray], renders: dict[int, np.ndarray], rows: list[int]) -> None:
    panel_w, panel_h = 400, 225
    label_w, header_h = 74, 40
    cols = len(rows)
    canvas = np.full((header_h + 3 * panel_h, label_w + cols * panel_w, 3), 24, np.uint8)

    def small(img: np.ndarray) -> np.ndarray:
        if img.ndim == 2:
            img = cv2.cvtColor(img.astype(np.uint8), cv2.COLOR_GRAY2BGR)
        return cv2.resize(img, (panel_w, panel_h), interpolation=cv2.INTER_AREA)

    def put(img: np.ndarray, text: str, xy: tuple[int, int], scale: float = 0.52) -> None:
        cv2.putText(img, text, xy, cv2.FONT_HERSHEY_SIMPLEX, scale, (235, 235, 235), 1, cv2.LINE_AA)

    put(canvas, "REF (top)   ROUTE-B RENDER (middle)   |diff| x4 (bottom)", (10, 26), 0.62)
    row_labels = ["REF", "RENDER", "DIFF x4"]
    for r, label in enumerate(row_labels):
        put(canvas, label, (8, header_h + r * panel_h + 22), 0.5)

    for c, frame in enumerate(rows):
        x = label_w + c * panel_w
        ref = frames[frame]
        render = renders[frame]
        diff = np.abs(ref - render) * 4.0
        diff = np.clip(diff, 0, 255).astype(np.uint8)
        panels = [ref.astype(np.uint8), render.astype(np.uint8), cv2.applyColorMap(diff, cv2.COLORMAP_INFERNO)]
        for r, panel in enumerate(panels):
            y = header_h + r * panel_h
            canvas[y:y + panel_h, x:x + panel_w] = small(panel)
            put(canvas, f"f{frame}", (x + 6, y + 18), 0.48)
        cv2.line(canvas, (x, header_h), (x, header_h + 3 * panel_h), (70, 70, 70), 1)

    OUT.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(STRIP), canvas)


def main() -> None:
    provenance = gate_provenance(__file__)
    params = json.loads(PARAMS.read_text())
    if params.get("schema") != "kove.test-b.flip-gate-params/1":
        raise SystemExit(f"unexpected params schema: {params.get('schema')}")

    frames = load_source_frames()
    report = {
        "schema": "kove.test-b.flip-validation/1",
        **provenance,
        "paramsFile": "evaluation-files/test-b/motion/dna/flip-gate-params.json",
        "modelFrameSource": "reference video, cv2 BGR2GRAY (same decode as fit_flip_stack.py)",
        "stripFrameSource": "native PNGs in out/native (same files as the export gate)",
        "sites": [],
        "null": {"gate": "nullMae > bar at every site", "pass": None},
        "loso": {"gate": "heldOutMae <= bar at every site", "pass": None},
    }

    # 1. Positive-slope null and affine drift check.
    null_rows = []
    for source, target, committed in SITES:
        b, c = frames[source], frames[target]
        measured, slope = affine_mae(b, c)
        if abs(measured - committed) > 0.05:
            raise SystemExit(
                f"affine drift {source}->{target}: committed {committed:.2f}, measured {measured:.2f}"
            )
        bs, cs = b[::STRIDE, ::STRIDE], c[::STRIDE, ::STRIDE]
        res = differential_evolution(
            lambda p: float(np.abs(null_model(bs, p[0], p[1]) - cs).mean()),
            bounds=[(0.0, 4.0), (-255.0, 255.0)],
            seed=0, popsize=20, maxiter=250, tol=1e-7, polish=True,
        )
        slope_fit, intercept_fit = (float(v) for v in res.x)
        full = float(np.abs(null_model(b, slope_fit, intercept_fit) - c).mean())
        bar = BAR_FACTOR * committed
        null_rows.append({
            "sourceFrame": source,
            "targetFrame": target,
            "affineMae": round(measured, 4),
            "affineSlope": round(slope, 4),
            "bar": round(bar, 4),
            "nullMae": round(full, 4),
            "nullSlope": round(slope_fit, 4),
            "nullPassesBar": full <= bar,
        })
    report["null"]["rows"] = null_rows
    report["null"]["pass"] = all(not row["nullPassesBar"] for row in null_rows)

    # 2. Leave-one-site-out transfer of model B.
    loso_rows = []
    for held in range(len(SITES)):
        train = [row for i, row in enumerate(SITES) if i != held]
        train_bs = np.concatenate([frames[row[0]][::STRIDE, ::STRIDE].ravel() for row in train])
        train_cs = np.concatenate([frames[row[1]][::STRIDE, ::STRIDE].ravel() for row in train])

        res = differential_evolution(
            lambda p: float(np.abs(model_b(train_bs, p[0], p[1]) - train_cs).mean()),
            bounds=[(-100.0, 100.0), (0.05, 3.0)],
            seed=0, popsize=20, maxiter=250, tol=1e-7, polish=True,
        )
        brightness, contrast = (float(v) for v in res.x)
        # Re-score the chosen parameters with the per-site mean objective.
        source, target, committed = SITES[held]
        held_mae = float(np.abs(model_b(frames[source], brightness, contrast) - frames[target]).mean())
        bar = BAR_FACTOR * committed
        loso_rows.append({
            "sourceFrame": source,
            "targetFrame": target,
            "trainSites": [f"{s}->{t}" for s, t, _ in train],
            "brightnessPercent": round(brightness, 4),
            "contrast": round(contrast, 4),
            "heldOutMae": round(held_mae, 4),
            "bar": round(bar, 4),
            "pass": held_mae <= bar,
        })
    report["loso"]["rows"] = loso_rows
    report["loso"]["pass"] = all(row["pass"] for row in loso_rows)

    # 3. In-sample global fit, reported as the generator's alternate candidate.
    all_bs = np.concatenate([frames[s][::STRIDE, ::STRIDE].ravel() for s, _, _ in SITES])
    all_cs = np.concatenate([frames[t][::STRIDE, ::STRIDE].ravel() for _, t, _ in SITES])
    res = differential_evolution(
        lambda p: float(np.abs(model_b(all_bs, p[0], p[1]) - all_cs).mean()),
        bounds=[(-100.0, 100.0), (0.05, 3.0)],
        seed=0, popsize=20, maxiter=250, tol=1e-7, polish=True,
    )
    global_brightness, global_contrast = (float(v) for v in res.x)
    global_rows = []
    for source, target, committed in SITES:
        mae = float(np.abs(model_b(frames[source], global_brightness, global_contrast) - frames[target]).mean())
        bar = BAR_FACTOR * committed
        global_rows.append({
            "sourceFrame": source,
            "targetFrame": target,
            "mae": round(mae, 4),
            "bar": round(bar, 4),
            "pass": mae <= bar,
        })
    report["globalFit"] = {
        "brightnessPercent": round(global_brightness, 4),
        "contrast": round(global_contrast, 4),
        "sites": global_rows,
        "pass": all(row["pass"] for row in global_rows),
    }

    # 4. Reference-vs-render strip using the committed route-B exports.
    native = {frame: load_gray_ffmpeg(NATIVE / f"{frame:04d}.png") for frame in [130, 131, 132, 133, 141, 142]}
    strip_rows = [130, 131, 132, 133, 141, 142]
    renders: dict[int, np.ndarray] = {}
    metrics = []
    for frame in strip_rows:
        if frame in (130, 141):
            renders[frame] = load_render("130-131" if frame == 130 else "141-142", "base")
        elif frame == 132:
            renders[frame] = load_render("132-133", "base")
        else:
            pair = {131: "130-131", 133: "132-133", 142: "141-142"}[frame]
            renders[frame] = load_render(pair, "routeB")
        ref = native[frame]
        render = renders[frame]
        metrics.append({
            "frame": frame,
            "role": "return/base" if frame in (130, 132, 141) else "plate/flip",
            "mae": round(float(np.abs(ref - render).mean()), 4),
            "ssim": round(ssim(ref, render), 5),
            "refMean": round(float(ref.mean()), 2),
            "refStd": round(float(ref.std()), 2),
            "renderMean": round(float(render.mean()), 2),
            "renderStd": round(float(render.std()), 2),
        })
    make_strip(native, renders, strip_rows)
    report["strip"] = {
        "file": STRIP.relative_to(ROOT).as_posix(),
        "source": "out/flip-gate route-B/base exports from commit f31bc879",
        "frames": strip_rows,
        "metrics": metrics,
    }

    write_report(REPORT, report)

    print("\n=== POSITIVE-SLOPE NULL (non-inverted levels) ===")
    print("site       affine  slope  bar    null   nullSlope  null<=bar")
    for row in null_rows:
        print(
            f"{row['sourceFrame']}->{row['targetFrame']}  {row['affineMae']:6.2f}  {row['affineSlope']:+5.2f}  "
            f"{row['bar']:6.2f}  {row['nullMae']:6.2f}  {row['nullSlope']:+8.3f}  {str(row['nullPassesBar']):>5}"
        )
    print(f"null gate: {'PASS' if report['null']['pass'] else 'FAIL'} (every null must miss its bar)")

    print("\n=== LEAVE-ONE-SITE-OUT (model B fitted on the other two) ===")
    print("held-out   train          brightness  contrast  heldOut  bar    pass")
    for row in loso_rows:
        print(
            f"{row['sourceFrame']}->{row['targetFrame']}  {','.join(row['trainSites']):<12}  "
            f"{row['brightnessPercent']:+10.2f}  {row['contrast']:8.4f}  {row['heldOutMae']:7.2f}  "
            f"{row['bar']:6.2f}  {str(row['pass']):>5}"
        )
    print(f"LOSO gate: {'PASS' if report['loso']['pass'] else 'FAIL'}")

    print("\n=== IN-SAMPLE GLOBAL FIT (candidate for the generator) ===")
    print(f"brightness {global_brightness:+.3f}%  contrast {global_contrast:.4f}")
    for row in global_rows:
        print(f"  {row['sourceFrame']}->{row['targetFrame']}  MAE {row['mae']:.2f}  bar {row['bar']:.2f}  {'PASS' if row['pass'] else 'FAIL'}")

    print("\n=== REF vs ROUTE-B RENDER ===")
    for row in metrics:
        print(
            f"  f{row['frame']} {row['role']:<11} MAE {row['mae']:6.2f}  SSIM {row['ssim']:.4f}  "
            f"mean {row['refMean']:5.1f}->{row['renderMean']:5.1f}  std {row['refStd']:4.1f}->{row['renderStd']:4.1f}"
        )
    print(f"\nwrote {REPORT.relative_to(ROOT)}")
    print(f"wrote {STRIP.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
