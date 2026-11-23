"""Phase 1 Gate 1b — Render-vs-matcher cost comparison.

Builds the same 7-dim normalized cost matrix used by match_shots_to_slots.
For each of the 11 reference slots, looks up:
  - cost of the shot the RENDER actually used at that slot (from inPoint)
  - cost of the shot the MATCHER chose (linear_sum_assignment)

Interpretation:
  ratio = sum(render_costs) / sum(matcher_costs)
  - ratio >= 1.5x : matcher is doing real work → wire Phase 2
  - ratio 1.1–1.5x: matcher mildly better → Fix A.5 (add discriminating dim)
  - ratio < 1.1x  : matcher not better → diagnose signature first
"""

from __future__ import annotations

import json
import math
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np

from .shot_matching import (
    PoolStats,
    ShotSignature,
    cosine_distance,
    expand_to_7dim,
    match_shots_to_slots,
    shot_signature,
)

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
RENDER_SOURCE = "scrapbook_test/High Quality Steph Curry Clips for Edits! (2024-25).mp4"
RENDER_PROJECT = "evaluation-files/wow-reviews/curry-hero-montage/curry-project-v2.json"
SCENE_THRESHOLD = 0.3
FRAME_PAD_S = 0.2


@dataclass
class Shot:
    source_file: str
    start_s: float
    end_s: float
    signature: ShotSignature


def scene_cuts(video: str, threshold: float = SCENE_THRESHOLD) -> List[float]:
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "info", "-i", video,
        "-vf", f"select='gt(scene\\,{threshold})',showinfo", "-an", "-f", "null", "-",
    ]
    out = subprocess.run(cmd, capture_output=True, text=True).stderr
    times: List[float] = []
    import re
    for line in out.splitlines():
        if "pts_time:" in line:
            m = re.search(r"pts_time:([0-9.]+)", line)
            if m:
                times.append(float(m.group(1)))
    return sorted(times)


def duration_of(video: str) -> float:
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", video],
        capture_output=True, text=True,
    )
    return float(probe.stdout.strip())


def shots_from_cuts(video: str, duration: float, cuts: List[float]) -> List[Tuple[float, float]]:
    bounds = [0.0] + cuts + [duration]
    return [(bounds[i], bounds[i + 1]) for i in range(len(bounds) - 1)]


_extract_counter = [0]


def extract_frames(video: str, times: List[float], tmpdir: str) -> dict:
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
    times = [max(0.0, cut_s - FRAME_PAD_S), cut_s + FRAME_PAD_S]
    frames_map = extract_frames(video, times, tmpdir)
    ordered = [frames_map[t] for t in sorted(times) if t in frames_map]
    if len(ordered) < 2:
        raise RuntimeError(f"could not extract slot frames at {cut_s}s from {video}")
    return shot_signature(ordered)


def signature_for_shot(video: str, start_s: float, end_s: float, tmpdir: str) -> ShotSignature:
    dur = duration_of(video)
    end_eff = max(start_s + 0.05, min(end_s - 0.05, dur - 0.1))
    if end_eff <= start_s:
        end_eff = min(start_s + 0.1, dur - 0.05)
    frames_map = extract_frames(video, [start_s, end_eff], tmpdir)
    if start_s not in frames_map or end_eff not in frames_map:
        raise RuntimeError(f"could not extract shot frames {start_s}-{end_eff}s from {video}")
    return shot_signature([frames_map[start_s], frames_map[end_eff]])


def load_render_clips() -> List[dict]:
    """Read actual clip inPoints from curry-project-v2.json (curry-source clips only)."""
    with open(RENDER_PROJECT) as f:
        proj = json.load(f)
    clips = []
    for track in proj["project"]["timeline"]["tracks"]:
        if track.get("type") != "video":
            continue
        for clip in track.get("clips", []):
            if clip.get("mediaId") == "curry-source":
                clips.append({
                    "start": float(clip.get("startTime", 0)),
                    "inPoint": float(clip.get("inPoint", 0)),
                    "outPoint": float(clip.get("outPoint", clip.get("inPoint", 0) + 1)),
                })
    clips.sort(key=lambda c: c["start"])
    return clips


def render_inpoint_at(timeline_s: float, clips: List[dict]) -> Optional[float]:
    """Return the render clip's inPoint covering timeline_s, else None."""
    covering = None
    for clip in clips:
        if clip["start"] <= timeline_s:
            covering = clip
    if covering is None:
        return None
    return covering["inPoint"]


def find_shot_index_for_inpoint(
    shots: List[Shot], inpoint: float, source_file: str = RENDER_SOURCE
) -> Optional[int]:
    """Find which source shot index contains inpoint seconds within source_file."""
    for i, shot in enumerate(shots):
        if shot.source_file == source_file and shot.start_s <= inpoint < shot.end_s:
            return i
    return None


def build_cost_matrix(
    shots: List[Shot], slot_sigs: List[ShotSignature]
) -> Tuple[np.ndarray, PoolStats]:
    """Return normalized 7-dim cost matrix C[shot_idx, slot_idx]."""
    all_raw = [s.signature.raw_vector() for s in shots] + [
        s.raw_vector() for s in slot_sigs
    ]
    stats = PoolStats.from_raw_vectors(all_raw)
    shot_vecs = [s.signature.normalized_vector(stats) for s in shots]
    slot_vecs = [s.normalized_vector(stats) for s in slot_sigs]
    C = np.zeros((len(shots), len(slot_sigs)), dtype=np.float64)
    for i in range(len(shots)):
        for j in range(len(slot_sigs)):
            C[i, j] = cosine_distance(shot_vecs[i], slot_vecs[j])
    return C, stats


def main() -> int:
    tmpdir = tempfile.mkdtemp(prefix="kove-gate1b-")
    render_clips = load_render_clips()

    # --- build shots ---
    shots: List[Shot] = []
    for src in SOURCE_POOL:
        if not os.path.exists(src):
            print(f"[gate1b] WARNING: source not found, skipping: {src}")
            continue
        dur = duration_of(src)
        cuts = scene_cuts(src)
        shot_list = shots_from_cuts(src, dur, cuts)
        for start_s, end_s in shot_list:
            if end_s - start_s < 0.15:
                continue
            sig = signature_for_shot(src, start_s, end_s, tmpdir)
            shots.append(Shot(src, start_s, end_s, sig))

    # --- build slot signatures ---
    slot_sigs: List[ShotSignature] = []
    for t in REFERENCE_CUTS_S:
        slot_sigs.append(signature_for_slot(REFERENCE, t, tmpdir))

    # --- cost matrix ---
    C, stats = build_cost_matrix(shots, slot_sigs)

    # --- matcher assignments ---
    raw = match_shots_to_slots([s.signature for s in shots], slot_sigs)
    matcher_by_slot: Dict[int, Tuple[int, float]] = {}
    for shot_idx, slot_idx, dist in raw:
        matcher_by_slot[slot_idx] = (shot_idx, dist)

    # --- render's actual shot per slot ---
    print(f"\n{'Slot':>4} {'RefTime':>9} {'RenderInPt':>11} {'RenderShotIdx':>13} "
          f"{'RenderCost':>10} {'MatcherShotIdx':>14} {'MatcherCost':>11} {'Delta':>8}")
    print("-" * 90)

    render_costs: List[float] = []
    matcher_costs: List[float] = []
    render_shot_indices: List[Optional[int]] = []

    for slot_idx, t in enumerate(REFERENCE_CUTS_S):
        # render shot at this slot
        inpt = render_inpoint_at(t, render_clips)
        if inpt is None:
            render_shot_idx = None
            render_cost = float("nan")
            render_shot_desc = "<no render clip>"
        else:
            render_shot_idx = find_shot_index_for_inpoint(shots, inpt)
            if render_shot_idx is None:
                render_cost = float("nan")
                render_shot_desc = f"inpt={inpt:.2f}s (no pool shot)"
            else:
                render_cost = float(C[render_shot_idx, slot_idx])
                shot = shots[render_shot_idx]
                render_shot_desc = (
                    f"{os.path.basename(shot.source_file)} "
                    f"[{shot.start_s:.1f}-{shot.end_s:.1f}]"
                )
        render_shot_indices.append(render_shot_idx)
        render_costs.append(render_cost if render_shot_idx is not None else float("nan"))

        # matcher shot at this slot
        matcher_shot_idx, matcher_cost = matcher_by_slot[slot_idx]
        matcher_costs.append(matcher_cost)

        delta = (
            render_cost - matcher_cost
            if render_shot_idx is not None
            else float("nan")
        )
        print(
            f"{slot_idx + 1:>4} {t:>9.3f} "
            f"{str(round(inpt, 2)) if inpt is not None else '<none>':>11} "
            f"{str(render_shot_idx) if render_shot_idx is not None else '<none>':>13} "
            f"{render_cost if render_shot_idx is not None else float('nan'):>10.4f} "
            f"{matcher_shot_idx:>14} {matcher_cost:>11.4f} "
            f"{delta if render_shot_idx is not None else float('nan'):>8.4f}    "
            f"| render: {render_shot_desc}"
        )

    # --- summary ---
    render_sum = sum(c for c in render_costs if not math.isnan(c))
    matcher_sum = sum(matcher_costs)
    render_mean = render_sum / len([c for c in render_costs if not math.isnan(c)])
    matcher_mean = matcher_sum / len(matcher_costs)
    ratio = render_sum / matcher_sum

    print("\n" + "=" * 90)
    print("PHASE 1 GATE 1b — SUMMARY")
    print("=" * 90)
    print(f"render  sum: {render_sum:.4f}  mean: {render_mean:.4f}  "
          f"({sum(1 for c in render_costs if not math.isnan(c))}/11 slots)")
    print(f"matcher sum: {matcher_sum:.4f}  mean: {matcher_mean:.4f}  (11/11 slots)")
    print(f"ratio:     {ratio:.2f}x  (render / matcher)")
    print(f"slots where matcher beat render: "
          f"{sum(1 for i in range(11) if not math.isnan(render_costs[i]) and matcher_costs[i] < render_costs[i])}/11")

    if ratio >= 1.5:
        verdict = "WIRE PHASE 2 — matcher is doing real work"
    elif ratio >= 1.1:
        verdict = "FIX A.5 — matcher mildly better, add discriminating dimension"
    else:
        verdict = "DO NOT WIRE — matcher not better, diagnose signature"
    print(f"\n{verdict}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
