#!/usr/bin/env python3
"""Matcher pass for the reference lead-in (0-7.107s).

Adds one extra slot (the 7.107s lead-in shot) to the committed 11-cut slot
set, rebuilds the same 7-dim normalized pool, and reports:
  - the lead-in assignment (source file, in/out, distance)
  - whether the 11 committed assignments change when the slot is added
  - top candidates, plus the best candidate whose scene shot can fill 7.107s
"""
from __future__ import annotations

import os
import sys
import tempfile
from dataclasses import dataclass

sys.path.insert(0, "/Users/hamza/Desktop/k.o.v.e/packages/python-engine/src")

import cv2
import numpy as np

from kove_engine.shot_matching import (
    PoolStats,
    ShotSignature,
    cosine_distance,
    match_shots_to_slots,
    shot_signature,
)

ROOT = "/Users/hamza/Desktop/k.o.v.e"
REFERENCE = f"{ROOT}/reference_videos_to_select/steph curry.MP4"
SOURCE_POOL = [
    f"{ROOT}/evaluation-files/High Quality Steph Curry Clips for Edits! (2024-25).mp4",
    f"{ROOT}/evaluation-files/Steph Curry IGNITES For 56 PTS In Orlando | February 27, 2025.mp4",
]
CUTS = [7.107107, 7.807808, 8.975642, 9.042376, 12.579246, 12.612613,
        12.679346, 13.713714, 14.347681, 16.149483, 16.18285]
LEAD_IN_END = 7.107107
SCENE_THRESHOLD = 0.3
FRAME_PAD_S = 0.2
COMMITTED = {
    0: ("IGNITES", 344.91, 348.68),
    1: ("IGNITES", 115.22, 115.82),
    2: ("IGNITES", 292.89, 296.43),
    3: ("High Quality", 60.17, 60.90),
    4: ("IGNITES", 176.61, 181.25),
    5: ("IGNITES", 31.43, 32.33),
    6: ("IGNITES", 319.62, 324.29),
    7: ("IGNITES", 103.77, 109.01),
    8: ("High Quality", 350.88, 355.82),
    9: ("IGNITES", 144.24, 149.02),
    10: ("IGNITES", 136.97, 140.17),
}


@dataclass
class Shot:
    source_file: str
    start_s: float
    end_s: float
    signature: ShotSignature

    @property
    def duration(self) -> float:
        return self.end_s - self.start_s


def duration_of(video: str) -> float:
    import subprocess
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", video],
        capture_output=True, text=True)
    return float(probe.stdout.strip())


def scene_cuts(video: str, threshold: float = SCENE_THRESHOLD):
    import re
    import subprocess
    out = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "info", "-i", video,
         "-vf", f"select='gt(scene\\,{threshold})',showinfo", "-an",
         "-f", "null", "-"],
        capture_output=True, text=True).stderr
    return sorted(float(m.group(1)) for m in re.finditer(r"pts_time:([0-9.]+)", out))


_counter = [0]


def extract_frames(video: str, times, tmpdir: str):
    import subprocess
    result = {}
    for t in times:
        _counter[0] += 1
        out_png = os.path.join(tmpdir, f"f_{_counter[0]:06d}.png")
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", f"{t:.6f}",
             "-i", video, "-frames:v", "1", "-y", out_png],
            capture_output=True)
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
    frames = extract_frames(video, times, tmpdir)
    ordered = [frames[t] for t in sorted(times) if t in frames]
    if len(ordered) < 2:
        raise RuntimeError(f"slot frames missing at {cut_s}s")
    return shot_signature(ordered)


def signature_for_lead_in(video: str, end_s: float, tmpdir: str) -> ShotSignature:
    times = [FRAME_PAD_S, end_s - FRAME_PAD_S]
    frames = extract_frames(video, times, tmpdir)
    ordered = [frames[t] for t in sorted(times) if t in frames]
    if len(ordered) < 2:
        raise RuntimeError("lead-in frames missing")
    return shot_signature(ordered)


def signature_for_shot(video: str, start_s: float, end_s: float, tmpdir: str) -> ShotSignature:
    dur = duration_of(video)
    end_eff = max(start_s + 0.05, min(end_s - 0.05, dur - 0.1))
    if end_eff <= start_s:
        end_eff = min(start_s + 0.1, dur - 0.05)
    frames = extract_frames(video, [start_s, end_eff], tmpdir)
    if start_s not in frames or end_eff not in frames:
        raise RuntimeError(f"shot frames missing {start_s}-{end_eff}s")
    return shot_signature([frames[start_s], frames[end_eff]])


def main() -> int:
    tmpdir = tempfile.mkdtemp(prefix="kove-leadin-match-")

    shots: list[Shot] = []
    for src in SOURCE_POOL:
        if not os.path.exists(src):
            print(f"WARNING missing source: {src}")
            continue
        dur = duration_of(src)
        cuts = scene_cuts(src)
        bounds = [0.0] + cuts + [dur]
        kept = 0
        for start_s, end_s in zip(bounds, bounds[1:]):
            if end_s - start_s < 0.15:
                continue
            sig = signature_for_shot(src, start_s, end_s, tmpdir)
            shots.append(Shot(src, start_s, end_s, sig))
            kept += 1
        print(f"{os.path.basename(src)}: dur={dur:.2f}s cuts={len(cuts)} shots={kept}")

    slot_sigs = [signature_for_slot(REFERENCE, t, tmpdir) for t in CUTS]
    lead_sig = signature_for_lead_in(REFERENCE, LEAD_IN_END, tmpdir)

    # Pool stats over shots + all 12 slots (11 committed + lead-in), matching
    # the gate's normalization scope as closely as possible.
    all_raw = [s.signature.raw_vector() for s in shots] + [
        s.raw_vector() for s in slot_sigs
    ] + [lead_sig.raw_vector()]
    stats = PoolStats.from_raw_vectors(all_raw)
    shot_vecs = [s.signature.normalized_vector(stats) for s in shots]
    slot_vecs = [s.normalized_vector(stats) for s in slot_sigs]
    lead_vec = lead_sig.normalized_vector(stats)

    lead_costs = np.array([cosine_distance(v, lead_vec) for v in shot_vecs])
    order = np.argsort(lead_costs)

    print("\n=== LEAD-IN SLOT (0-7.107s) TOP CANDIDATES ===")
    for rank, i in enumerate(order[:12], 1):
        s = shots[i]
        print(f"{rank:2d}. dist={lead_costs[i]:.4f}  {os.path.basename(s.source_file)[:28]:28s} "
              f"[{s.start_s:8.2f}-{s.end_s:8.2f}] dur={s.duration:6.2f}s")

    long_enough = [i for i in order if shots[i].duration >= LEAD_IN_END]
    print(f"\nshots >= {LEAD_IN_END:.3f}s: {len(long_enough)}")
    if long_enough:
        i = long_enough[0]
        s = shots[i]
        print(f"best long shot: dist={lead_costs[i]:.4f} {os.path.basename(s.source_file)} "
              f"[{s.start_s:.2f}-{s.end_s:.2f}] dur={s.duration:.2f}s")

    # Full assignment with 12 slots: does adding the lead-in disturb the 11?
    raw = match_shots_to_slots([s.signature for s in shots], slot_sigs + [lead_sig])
    by_slot = {slot: (shot, dist) for shot, slot, dist in raw}
    lead_shot_idx, lead_dist = by_slot[11]
    lead_shot = shots[lead_shot_idx]

    print("\n=== 12-SLOT ASSIGNMENT ===")
    changed = 0
    for slot in range(11):
        shot_idx, dist = by_slot[slot]
        s = shots[shot_idx]
        name = "High Quality" if "High Quality" in s.source_file else "IGNITES"
        committed = COMMITTED[slot]
        same = (name == committed[0]
                and abs(s.start_s - committed[1]) < 0.35
                and abs(s.end_s - committed[2]) < 0.35)
        if not same:
            changed += 1
        print(f"slot {slot:2d} @{CUTS[slot]:8.3f}s -> {name:12s} "
              f"[{s.start_s:7.2f}-{s.end_s:7.2f}] dist={dist:.4f} "
              f"{'SAME' if same else 'CHANGED (committed ' + committed[0] + ' ' + str(committed[1]) + ')'}")
    print(f"committed slots changed: {changed}/11")
    print(f"lead-in -> {os.path.basename(lead_shot.source_file)} "
          f"[{lead_shot.start_s:.2f}-{lead_shot.end_s:.2f}] "
          f"dur={lead_shot.duration:.2f}s dist={lead_dist:.4f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
