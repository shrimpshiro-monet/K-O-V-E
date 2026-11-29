#!/usr/bin/env python3
"""Render-based differential layers for curry v10.

L2: motion (reads layer2.json produced by layer2.py)
L4: audio onset rhythm vs reference
L6: rendered visual style + cut-boundary visibility vs reference

Usage: python3 layers_2_4_6.py <out_dir>
"""
import json
import subprocess
import sys
from pathlib import Path

import cv2
import librosa
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
REF = ROOT / "reference_videos_to_select/steph curry.MP4"
REN = ROOT / "evaluation-files/wow-reviews/curry-hero-montage/curry-hero-v10.mp4"
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "evaluation-files/differential-v10"
CUTS = [7.107107, 7.807808, 8.975642, 9.042376, 12.579246, 12.612613,
        12.679346, 13.713714, 14.347681, 16.149483, 16.18285]
REF_END = 19.155011


def extract_audio(path: Path, dst: Path) -> Path:
    subprocess.run([
        "ffmpeg", "-v", "error", "-y", "-i", str(path), "-vn",
        "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", str(dst),
    ], check=True)
    return dst


def audio_layer() -> dict:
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
    r = float(np.corrcoef(env_ref, env_ren)[0, 1]) if np.std(env_ref) > 0 and np.std(env_ren) > 0 else float("nan")
    on_ref = librosa.onset.onset_detect(onset_envelope=env_ref, sr=sr, hop_length=hop, backtrack=True, units="time")
    on_ren = librosa.onset.onset_detect(onset_envelope=env_ren, sr=sr, hop_length=hop, backtrack=True, units="time")

    def nearest(values, target):
        return float(np.min(np.abs(values - target))) if len(values) else float("inf")

    cut_deltas = [nearest(on_ren, c) for c in CUTS]
    ref_cut_deltas = [nearest(on_ref, c) for c in CUTS]
    db_ref = librosa.amplitude_to_db(np.abs(y_ref), ref=1.0)
    db_ren = librosa.amplitude_to_db(np.abs(y_ren), ref=1.0)
    lead = int(7.107107 * sr)
    return {
        "sample_rate": sr,
        "ref_onsets": len(on_ref),
        "render_onsets": len(on_ren),
        "onset_envelope_pearson": round(r, 4),
        "mean_abs_envelope_diff": round(float(np.mean(np.abs(env_ref - env_ren))), 4),
        "render_onsets_within_0.12s_of_cut": int(sum(d <= 0.12 for d in cut_deltas)),
        "cut_count": len(CUTS),
        "render_cut_onset_deltas_s": [round(d, 4) for d in cut_deltas],
        "ref_cut_onset_deltas_s": [round(d, 4) for d in ref_cut_deltas],
        "ref_peak_dbfs": round(float(db_ref.max()), 2),
        "render_peak_dbfs": round(float(db_ren.max()), 2),
        "ref_rms_db_pre_drop": round(float(np.sqrt(np.mean(y_ref[:lead] ** 2))), 6),
        "render_rms_db_pre_drop": round(float(np.sqrt(np.mean(y_ren[:lead] ** 2))), 6),
        "ref_rms_db_post_drop": round(float(np.sqrt(np.mean(y_ref[lead:] ** 2))), 6),
        "render_rms_db_post_drop": round(float(np.sqrt(np.mean(y_ren[lead:] ** 2))), 6),
    }


def frame_stats(cap, t: float):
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
        "g_minus_r": float((g - r).mean()),
    }


def style_layer() -> dict:
    ref_cap = cv2.VideoCapture(str(REF))
    ren_cap = cv2.VideoCapture(str(REN))
    bounds = [0.0] + CUTS + [REF_END]
    rows = []
    for i in range(len(bounds) - 1):
        mid = (bounds[i] + bounds[i + 1]) / 2
        a = frame_stats(ref_cap, mid)
        b = frame_stats(ren_cap, mid)
        if a is None or b is None:
            continue
        rows.append({
            "shot": i,
            "time_s": round(mid, 4),
            "duration_s": round(bounds[i + 1] - bounds[i], 4),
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

    # Cut-boundary visibility in the render: luma jump across each cut.
    cap = cv2.VideoCapture(str(REN))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    jumps = []
    for c in CUTS:
        before = frame_stats(cap, max(0.0, c - 1.0 / fps))
        after = frame_stats(cap, c + 1.0 / fps)
        if before and after:
            jumps.append({"cut_s": c, "abs_luma_jump": round(abs(after["luma"] - before["luma"]), 4)})
    cap.release()
    return {
        "shots": rows,
        "summary": summary,
        "cut_visibility": {
            "cuts_measured": len(jumps),
            "visible_cuts_gt_5_luma": int(sum(j["abs_luma_jump"] > 5 for j in jumps)),
            "mean_abs_luma_jump": round(float(np.mean([j["abs_luma_jump"] for j in jumps])), 4) if jumps else None,
            "rows": jumps,
        },
    }


def main() -> None:
    l2 = json.load(open(OUT / "layer2.json"))
    report = {
        "project": "curry-project-v10.json",
        "render": str(REN.relative_to(ROOT)),
        "reference": str(REF.relative_to(ROOT)),
        "L2_motion": {
            "pearson_r_magnitude": round(l2["pearson_r_magnitude"], 4),
            "dtw_direction_normalized_s_per_step": round(l2["dtw_direction_normalized_s_per_step"], 4),
            "common_duration_s": round(l2["min_common_duration_s"], 4),
            "max_magnitude_divergence": l2["max_magnitude_divergence"],
            "max_direction_divergence": l2["max_direction_divergence"],
        },
        "L4_audio": audio_layer(),
        "L6_style": style_layer(),
    }
    (OUT / "layers_2_4_6.json").write_text(json.dumps(report, indent=2) + "\n")

    print("=== L2 MOTION ===")
    print(json.dumps(report["L2_motion"], indent=2))
    print("\n=== L4 AUDIO ===")
    print(json.dumps(report["L4_audio"], indent=2))
    print("\n=== L6 STYLE SUMMARY ===")
    print(json.dumps(report["L6_style"]["summary"], indent=2))
    print(json.dumps(report["L6_style"]["cut_visibility"], indent=2))
    print(f"\nwrote {OUT / 'layers_2_4_6.json'}")


if __name__ == "__main__":
    main()
