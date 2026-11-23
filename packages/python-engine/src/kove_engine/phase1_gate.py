"""Phase 1 gate: real end-to-end content-aware shot assignment.

Run:
    PYTHONPATH=src packages/python-engine/.venv/bin/python \
        -m kove_engine.phase1_gate

Outputs:
  - per-slot: assigned source shot (file + time range) + cosine distance
  - per-slot: what the CURRENT render used at that ordinal position
  - diff count: how many of the 11 slots got a different shot than the render

This validates shot_matching.py against real frames before Phase 2 begins.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from typing import List, Tuple

import cv2
import numpy as np

from .shot_matching import ShotSignature, cosine_distance, match_shots_to_slots, shot_signature

REFERENCE = "reference_videos_to_select/steph curry.MP4"
REFERENCE_CUTS_S = [
    7.107107, 7.807808, 8.975642, 9.042376, 12.579246, 12.612613, 12.679346,
    13.713714, 14.347681, 16.149483, 16.18285,
]
SOURCE_POOL = [
    "curry56_scrapbook.mp4",
    "scrapbook_test/High Quality Steph Curry Clips for Edits! (2024-25).mp4",
    "scrapbook_test/Steph Curry IGNITES For 56 PTS In Orlando | February 27, 2025.mp4",
]

# Current render (curry-hero-v2.mp4) clip timeline from curry-project-v2.json.
# Each entry: (timeline_start_s, media_id). endTime is null => abuts next clip.
RENDER_CLIPS = [
    (0.0, "curry-source"), (2.25, "curry-source"), (4.5, "curry-source"),
    (6.75, "curry-source"), (7.2, "curry-source"), (7.65, "curry-source"),
    (8.1, "curry-source"), (8.55, "curry-source"), (8.566666666666666, "black-card"),
    (9.0, "curry-source"), (9.45, "curry-source"), (9.45, "curry-source"),
    (9.9, "curry-source"), (10.35, "curry-source"), (10.8, "curry-source"),
    (10.8, "black-card"), (11.25, "curry-source"), (11.7, "curry-source"),
    (12.15, "curry-source"), (12.6, "curry-source"), (13.05, "curry-source"),
    (13.066666666666666, "black-card"), (13.5, "curry-source"), (13.95, "curry-source"),
    (14.4, "flash-white"), (14.5, "black-card"),
]
RENDER_SOURCE = "scrapbook_test/High Quality Steph Curry Clips for Edits! (2024-25).mp4"
SCENE_THRESHOLD = 0.3
FRAME_PAD_S = 0.2  # seconds before/after a cut for slot signature


@dataclass
class Shot:
    source_file: str
    start_s: float
    end_s: float
    signature: ShotSignature


def scene_cuts(video: str, threshold: float = SCENE_THRESHOLD) -> List[float]:
    """Return sorted cut timestamps (s) from ffmpeg scene filter."""
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "info", "-i", video,
        "-vf", f"select='gt(scene\\,{threshold})',showinfo", "-an", "-f", "null", "-",
    ]
    out = subprocess.run(cmd, capture_output=True, text=True).stderr
    times: List[float] = []
    for line in out.splitlines():
        if "pts_time:" in line:
            import re
            m = re.search(r"pts_time:([0-9.]+)", line)
            if m:
                times.append(float(m.group(1)))
    return sorted(times)


def shots_from_cuts(video: str, duration: float, cuts: List[float]) -> List[Tuple[float, float]]:
    bounds = [0.0] + cuts + [duration]
    return [(bounds[i], bounds[i + 1]) for i in range(len(bounds) - 1)]


def duration_of(video: str) -> float:
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", video],
        capture_output=True, text=True,
    )
    return float(probe.stdout.strip())


_extract_counter = [0]


def extract_frames(video: str, times: List[float], tmpdir: str) -> dict:
    """Extract frames at given seconds via ffmpeg -> PNG -> dict time->BGR ndarray."""
    result = {}
    for t in times:
        _extract_counter[0] += 1
        out_png = os.path.join(tmpdir, f"f_{_extract_counter[0]:06d}.png")
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", f"{t:.6f}",
             "-i", video, "-frames:v", "1", "-y", out_png],
            capture_output=True,
        )
        im = cv2.imread(out_png)
        if im is not None:
            result[t] = im
        try:
            os.remove(out_png)
        except OSError:
            pass
    return result


def signature_for_slot(video: str, cut_s: float, tmpdir: str) -> ShotSignature:
    """Signature of a reference slot: frames just before and after the cut."""
    times = [max(0.0, cut_s - FRAME_PAD_S), cut_s + FRAME_PAD_S]
    frames_map = extract_frames(video, times, tmpdir)
    ordered = [frames_map[t] for t in sorted(times) if t in frames_map]
    if len(ordered) < 2:
        raise RuntimeError(f"could not extract slot frames at {cut_s}s from {video}")
    return shot_signature(ordered)


def signature_for_shot(video: str, start_s: float, end_s: float, tmpdir: str) -> ShotSignature:
    """Signature of a source shot: first frame and last frame."""
    dur = duration_of(video)
    end_eff = max(start_s + 0.05, min(end_s - 0.05, dur - 0.1))
    if end_eff <= start_s:
        end_eff = min(start_s + 0.1, dur - 0.05)
    frames_map = extract_frames(video, [start_s, end_eff], tmpdir)
    if start_s not in frames_map or end_eff not in frames_map:
        raise RuntimeError(f"could not extract shot frames {start_s}-{end_eff}s from {video}")
    return shot_signature([frames_map[start_s], frames_map[end_eff]])


def render_source_at(clip_timeline_s: float) -> Tuple[str, float]:
    """Which render clip covers timeline T, and the estimated source time."""
    covering = None
    for start, media in RENDER_CLIPS:
        if start <= clip_timeline_s:
            covering = (start, media)
    if covering is None:
        return ("<none>", 0.0)
    start, media = covering
    if media != "curry-source":
        return (media, 0.0)
    source_time = clip_timeline_s - start
    return ("curry-source (High Quality Steph Curry Clips)", source_time)


def main() -> int:
    tmpdir = tempfile.mkdtemp(prefix="kove-phase1-gate-")
    print(f"[gate] workdir: {tmpdir}")
    print(f"[gate] reference: {REFERENCE}  ({len(REFERENCE_CUTS_S)} cuts)")
    print(f"[gate] source pool: {SOURCE_POOL}")

    # --- build reference slot signatures ---
    slot_sigs: List[ShotSignature] = []
    for t in REFERENCE_CUTS_S:
        sig = signature_for_slot(REFERENCE, t, tmpdir)
        slot_sigs.append(sig)
        print(f"[gate] slot @{t}s: pre_dir={sig.pre_motion_dir_rad:.3f} "
              f"post_dir={sig.post_motion_dir_rad:.3f} "
              f"pre_edge={sig.pre_edge_density:.2f} "
              f"post_edge={sig.post_edge_density:.2f} "
              f"post_hue={sig.post_dominant_hue_deg:.1f}deg")

    # --- build source shot signatures ---
    shots: List[Shot] = []
    for src in SOURCE_POOL:
        if not os.path.exists(src):
            print(f"[gate] WARNING: source not found, skipping: {src}")
            continue
        dur = duration_of(src)
        cuts = scene_cuts(src)
        shot_list = shots_from_cuts(src, dur, cuts)
        print(f"[gate] {src}: dur={dur:.2f}s cuts={len(cuts)} shots={len(shot_list)}")
        for start_s, end_s in shot_list:
            if end_s - start_s < 0.15:
                continue  # skip sub-frame slivers
            sig = signature_for_shot(src, start_s, end_s, tmpdir)
            shots.append(Shot(src, start_s, end_s, sig))

    print(f"[gate] total source shots: {len(shots)}")

    # --- signatures as matrices ---
    shot_vecs = [s.signature.vector() for s in shots]
    slot_vecs = [s.vector() for s in slot_sigs]

    # --- run the matcher ---
    raw = match_shots_to_slots(
        [ShotSignature(
            pre_motion_dir_rad=v[0], post_motion_dir_rad=v[1],
            pre_edge_density=v[2], post_edge_density=v[3],
            post_dominant_hue_deg=v[4],
        ) for v in shot_vecs],
        slot_sigs,
    )
    # raw is list of (shot_index, slot_index, distance), sorted by shot_index.
    # Re-key by actual slot index so reporting lines up with REFERENCE_CUTS_S.
    by_slot: dict[int, Tuple[int, float]] = {}
    for shot_idx, slot_idx, dist in raw:
        by_slot[slot_idx] = (shot_idx, dist)

    # --- report ---
    print("\n" + "=" * 100)
    print("PHASE 1 GATE — ASSIGNMENTS vs CURRENT RENDER")
    print("=" * 100)
    different = 0
    results = []
    for slot_idx in sorted(by_slot):
        shot_idx, dist = by_slot[slot_idx]
        shot = shots[shot_idx]
        t = REFERENCE_CUTS_S[slot_idx]
        render_media, render_source_time = render_source_at(t)
        same_source = shot.source_file == RENDER_SOURCE
        marker = "DIFFERENT-SOURCE" if not same_source else "same-source-file"
        if not same_source:
            different += 1
        results.append((slot_idx, shot, dist, t))
        print(
            f"slot {slot_idx + 1:2d} @{t:8.3f}s -> "
            f"{os.path.basename(shot.source_file):45s} "
            f"[{shot.start_s:7.2f}s-{shot.end_s:7.2f}s] "
            f"dist={dist:.4f}   | render uses: {render_media} @~{render_source_time:.2f}s  {marker}"
        )

    print(f"\n[gate] slots assigned a DIFFERENT source file than the render: {different} / {len(results)}")
    print(f"[gate] total unique source shots used: {len(set(s.source_file for _, s, _, _ in results))}")

    # also show worst (highest distance) assignments
    results_sorted = sorted(results, key=lambda x: -x[2])
    print("\n[gate] highest-distance (worst-match) assignments:")
    for slot_idx, shot, dist, _ in results_sorted[:5]:
        t = REFERENCE_CUTS_S[slot_idx]
        print(f"  slot {slot_idx + 1} @{t:.3f}s -> {os.path.basename(shot.source_file)} "
              f"[{shot.start_s:.2f}-{shot.end_s:.2f}] dist={dist:.4f}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
