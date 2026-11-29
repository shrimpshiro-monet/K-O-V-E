#!/usr/bin/env python3
"""Differential validation for curry v12 against the Steph Curry reference.

Reuses the L2 (motion), L4 (audio onset rhythm) and L6 (rendered style)
logic from evaluation-files/differential-v11, parameterized for v12:
  - render = curry-hero-v12.mp4 (576x576, 30fps)
  - cuts   = the 7 v12 segment boundaries
  - shots  = the 8 v12 shots (lead + 7 segments)
"""
import json
import subprocess
import sys
from pathlib import Path

import cv2
import librosa
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
REF = ROOT / "reference_videos_to_select/steph curry.MP4"
REN = ROOT / "evaluation-files/wow-reviews/curry-hero-montage/curry-hero-v12.mp4"
OUT = ROOT / "evaluation-files/differential-v12"
OUT.mkdir(exist_ok=True)

# v12 segment boundaries (lead ends at 7.107107, then 7 surviving segments).
CUTS = [7.107107, 7.807808, 9.042376, 12.679346, 13.713714, 14.347681, 16.182850]
BOUNDS = [0.0] + CUTS + [19.152486]  # 8 shots


def extract_audio(path, dst):
    subprocess.run([
        "ffmpeg", "-v", "error", "-y", "-i", str(path), "-vn",
        "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", str(dst),
    ], check=True)
    return dst


def audio_layer():
    ref_wav = extract_audio(REF, OUT / "ref.wav")
    ren_wav = extract_audio(REN, OUT / "ren.wav")
    y_ref, sr = librosa.load(ref_wav, sr=48000, mono=True)
    y_ren, _ = librosa.load(ren_wav, sr=48000, mono=True)
    n = min(len(y_ref), len(y_ren))
    y_ref, y_ren = y_ref[:n], y_ren[:n]
    hop = 512
    env_ref = librosa.onset.onset_strength(y=y_ref, sr=sr, hop_length=hop)
    env_ren = librosa.onset.onset_strength(y=y_ren, sr=sr, hop_length=hop)
    m = min(len(env_ref), len(env_ren))
    env_ref, env_ren = env_ref[:m], env_ren[:m]
    times = librosa.frames_to_time(np.arange(m), sr=sr, hop_length=hop)
    r = float(np.corrcoef(env_ref, env_ren)[0, 1])
    on_ref = librosa.onset.onset_detect(onset_envelope=env_ref, sr=sr,
                                        hop_length=hop, backtrack=True, units="time")
    on_ren = librosa.onset.onset_detect(onset_envelope=env_ren, sr=sr,
                                        hop_length=hop, backtrack=True, units="time")

    def nearest(values, target):
        return float(np.min(np.abs(values - target))) if len(values) else float("inf")

    cut_deltas = [nearest(on_ren, c) for c in CUTS]
    return {
        "ref_onsets": int(len(on_ref)),
        "render_onsets": int(len(on_ren)),
        "onset_envelope_pearson": round(r, 4),
        "render_onsets_within_0.12s_of_cut": int(sum(d <= 0.12 for d in cut_deltas)),
        "cut_count": len(CUTS),
        "render_cut_onset_deltas_s": [round(d, 4) for d in cut_deltas],
    }


def frame_stats(cap, t):
    cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
    ok, bgr = cap.read()
    if not ok:
        return None
    small = cv2.resize(bgr, (240, 240), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV).astype(np.float32)
    b, g, r = (small[..., i].astype(np.float32) for i in range(3))
    return {
        "luma": float(gray.mean()),
        "saturation": float(hsv[..., 1].mean() / 255.0),
        "near_black": float((gray < 16).mean()),
        "teal_skew_b_minus_r": float((b - r).mean()),
    }


def style_layer():
    ref_cap = cv2.VideoCapture(str(REF))
    ren_cap = cv2.VideoCapture(str(REN))
    rows = []
    for i in range(len(BOUNDS) - 1):
        mid = (BOUNDS[i] + BOUNDS[i + 1]) / 2
        a = frame_stats(ref_cap, mid)
        b = frame_stats(ren_cap, mid)
        if a is None or b is None:
            continue
        rows.append({
            "shot": i, "time_s": round(mid, 4),
            "duration_s": round(BOUNDS[i + 1] - BOUNDS[i], 4),
            "ref": {k: round(v, 4) for k, v in a.items()},
            "render": {k: round(v, 4) for k, v in b.items()},
        })
    ref_cap.release()
    ren_cap.release()
    matched = [r for r in rows if r["shot"] >= 1]

    def corr(key):
        x = np.array([r["ref"][key] for r in matched], dtype=float)
        y = np.array([r["render"][key] for r in matched], dtype=float)
        if x.std() == 0 or y.std() == 0:
            return float("nan")
        return float(np.corrcoef(x, y)[0, 1])

    summary = {}
    for key in ("luma", "saturation", "near_black", "teal_skew_b_minus_r"):
        diffs = [abs(r["render"][key] - r["ref"][key]) for r in matched]
        summary[key] = {
            "mean_abs_delta": round(float(np.mean(diffs)), 4),
            "pearson_r": round(corr(key), 4),
            "ref_mean": round(float(np.mean([r["ref"][key] for r in matched])), 4),
            "render_mean": round(float(np.mean([r["render"][key] for r in matched])), 4),
        }
    return {"shots": rows, "summary": summary}


def motion_layer():
    """Inline L2 (Farneback motion magnitude + direction) for ref vs v12 render."""
    grid_dt = 0.125  # 8 Hz sampling

    def pearson(x, y):
        x = np.asarray(x, dtype=np.float64); y = np.asarray(y, dtype=np.float64)
        if len(x) < 2:
            return float("nan")
        xc = x - x.mean(); yc = y - y.mean()
        denom = np.sqrt(np.sum(xc**2) * np.sum(yc**2))
        return float(np.sum(xc * yc) / denom) if denom else float("nan")

    def analyze(path):
        cap = cv2.VideoCapture(path)
        fps = cap.get(cv2.CAP_PROP_FPS)
        frames = []
        while True:
            ok, im = cap.read()
            if not ok:
                break
            small = cv2.resize(im, (240, 240))
            gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)
            frames.append(gray)
        cap.release()
        flow_times, flow_mags, flow_ang = [], [], []
        for i in range(len(frames) - 1):
            flow = cv2.calcOpticalFlowFarneback(
                frames[i], frames[i + 1], None,
                pyr_scale=0.5, levels=3, winsize=15, iterations=3,
                poly_n=5, poly_sigma=1.2, flags=0,
            )
            mag, ang = cv2.cartToPolar(flow[..., 0], flow[..., 1])
            w = mag
            sin_sum = float(np.sum(w * np.sin(ang)))
            cos_sum = float(np.sum(w * np.cos(ang)))
            mean_ang = float(np.arctan2(sin_sum, cos_sum))
            if mean_ang < 0:
                mean_ang += 2 * np.pi
            flow_times.append(i / fps)
            flow_mags.append(float(mag.mean()))
            flow_ang.append(mean_ang)
        duration = len(frames) / fps
        n_grid = int(duration / grid_dt)
        grid_times = np.array([i * grid_dt for i in range(n_grid)])
        return {
            "duration": float(duration), "fps": float(fps),
            "grid_times": grid_times,
            "mag_grid": np.interp(grid_times, flow_times, flow_mags),
            "ang_grid": np.interp(grid_times, flow_times, flow_ang),
        }

    results = {name: analyze(p) for name, p in {"ref": REF, "ren": REN}.items()}
    min_dur = min(results["ref"]["duration"], results["ren"]["duration"])
    common_n = int(min_dur / grid_dt)
    common_times = np.array([i * grid_dt for i in range(common_n)])

    def interp(gt, gv):
        return np.interp(common_times, gt, gv)

    ref_mag_c = interp(results["ref"]["grid_times"], results["ref"]["mag_grid"])
    ren_mag_c = interp(results["ren"]["grid_times"], results["ren"]["mag_grid"])
    ref_ang_c = interp(results["ref"]["grid_times"], results["ref"]["ang_grid"])
    ren_ang_c = interp(results["ren"]["grid_times"], results["ren"]["ang_grid"])

    ref_mag_n = (ref_mag_c - ref_mag_c.min()) / (ref_mag_c.max() - ref_mag_c.min() + 1e-12)
    ren_mag_n = (ren_mag_c - ren_mag_c.min()) / (ren_mag_c.max() - ren_mag_c.min() + 1e-12)
    ref_ang_n = ref_ang_c / (2 * np.pi)
    ren_ang_n = ren_ang_c / (2 * np.pi)

    r_mag = pearson(ref_mag_n, ren_mag_n)

    def dtw_circular(a, b):
        n, m = len(a), len(b)
        INF = float("inf")
        D = np.full((n + 1, m + 1), INF)
        D[0, 0] = 0.0
        for i in range(1, n + 1):
            for j in range(1, m + 1):
                da = abs(a[i - 1] - b[j - 1])
                da = min(da, 2 * np.pi - da)
                D[i, j] = da + min(D[i - 1, j], D[i, j - 1], D[i - 1, j - 1])
        return float(D[n, m] / (n + m))

    dtw_dir = dtw_circular(ref_ang_c, ren_ang_c)
    mag_diff = np.abs(ref_mag_n - ren_mag_n)
    mag_max_idx = int(np.argmax(mag_diff))
    return {
        "pearson_r_magnitude": round(r_mag, 4),
        "dtw_direction_normalized_s_per_step": round(dtw_dir, 4),
        "min_common_duration_s": round(float(min_dur), 4),
        "max_magnitude_divergence": {
            "time_s": round(float(common_times[mag_max_idx]), 4),
            "value": round(float(mag_diff[mag_max_idx]), 4),
        },
    }


def main():
    report = {
        "project": "curry-project-v12.json",
        "render": str(REN.relative_to(ROOT)),
        "reference": str(REF.relative_to(ROOT)),
        "L2_motion": motion_layer(),
        "L4_audio": audio_layer(),
        "L6_style": style_layer(),
    }
    (OUT / "layers_2_4_6.json").write_text(json.dumps(report, indent=2) + "\n")
    print("=== L2 MOTION ==="); print(json.dumps(report["L2_motion"], indent=2))
    print("\n=== L4 AUDIO ==="); print(json.dumps(report["L4_audio"], indent=2))
    print("\n=== L6 STYLE SUMMARY ==="); print(json.dumps(report["L6_style"]["summary"], indent=2))
    print(f"\nwrote {OUT / 'layers_2_4_6.json'}")


if __name__ == "__main__":
    main()
