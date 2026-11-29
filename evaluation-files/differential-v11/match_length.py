#!/usr/bin/env python3
"""Length-constrained matcher diagnostic for the curry-hero reference.

Re-runs shot->slot matching with the missing constraint:
    shot_length >= slot_duration

Reports, for the requested slots, every candidate shot that satisfies the
constraint, ranked by the same cosine distance the real matcher uses.

Usage:
    python3 match_length.py [--rebuild]
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile

import numpy as np

sys.path.insert(0, "packages/python-engine/src")
from kove_engine.shot_matching import (  # noqa: E402
    PoolStats,
    cosine_distance,
    shot_signature,
)

REFERENCE = "reference_videos_to_select/steph curry.MP4"
REFERENCE_CUTS_S = [
    7.107107, 7.807808, 8.975642, 9.042376, 12.579246, 12.612613, 12.679346,
    13.713714, 14.347681, 16.149483, 16.18285,
]
REFERENCE_END_S = 19.152486
SOURCE_POOL = [
    "curry56_scrapbook.mp4",
    "scrapbook_test/High Quality Steph Curry Clips for Edits! (2024-25).mp4",
    "scrapbook_test/Steph Curry IGNITES For 56 PTS In Orlando | February 27, 2025.mp4",
]
CACHE = "evaluation-files/differential-v11/shots_cache.json"
SCENE_THRESHOLD = 0.3
FRAME_PAD_S = 0.2


def duration_of(video: str) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", video],
        capture_output=True, text=True,
    ).stdout.strip()
    return float(out)


def scene_cuts(video: str) -> list[float]:
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "info", "-i", video,
           "-vf", f"select='gt(scene\\,{SCENE_THRESHOLD})',showinfo",
           "-an", "-f", "null", "-"]
    err = subprocess.run(cmd, capture_output=True, text=True).stderr
    times = []
    for line in err.splitlines():
        if "pts_time:" in line:
            m = re.search(r"pts_time:([0-9.]+)", line)
            if m:
                times.append(float(m.group(1)))
    return sorted(times)


def extract_frames(video: str, times: list[float], tmpdir: str) -> dict:
    out = {}
    for i, t in enumerate(times):
        p = os.path.join(tmpdir, f"f{i}.png")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.6f}",
                        "-i", video, "-frames:v", "1", p], check=True)
        import cv2
        img = cv2.imread(p)
        if img is not None:
            out[round(t, 6)] = img
        os.remove(p)
    return out


def build_shots() -> list[dict]:
    tmpdir = tempfile.mkdtemp(prefix="kove-match-")
    shots = []
    for src in SOURCE_POOL:
        if not os.path.exists(src):
            print(f"[warn] missing {src}")
            continue
        dur = duration_of(src)
        cuts = scene_cuts(src)
        bounds = [0.0] + cuts + [dur]
        spans = [(bounds[i], bounds[i + 1]) for i in range(len(bounds) - 1)]
        spans = [(a, b) for a, b in spans if b - a >= 0.15]
        print(f"[scan] {os.path.basename(src)[:50]}: {dur:.2f}s, "
              f"{len(cuts)} cuts, {len(spans)} shots")
        for a, b in spans:
            b_eff = min(b, dur)
            times = [a + FRAME_PAD_S, max(a + FRAME_PAD_S, b_eff - FRAME_PAD_S)]
            frames = extract_frames(src, times, tmpdir)
            ordered = [frames[round(t, 6)] for t in times if round(t, 6) in frames]
            if len(ordered) < 2:
                continue
            sig = shot_signature(ordered)
            shots.append({
                "source": src,
                "start": round(a, 6),
                "end": round(b_eff, 6),
                "length": round(b_eff - a, 6),
                "raw": sig.raw_vector().tolist(),
            })
    return shots


def slot_signatures() -> list[dict]:
    tmpdir = tempfile.mkdtemp(prefix="kove-slot-")
    from kove_engine.shot_matching import ShotSignature
    out = []
    for cut in REFERENCE_CUTS_S:
        dur = duration_of(REFERENCE)
        times = [max(0.0, cut - FRAME_PAD_S), min(dur, cut + FRAME_PAD_S)]
        frames = extract_frames(REFERENCE, times, tmpdir)
        ordered = [frames[round(t, 6)] for t in times if round(t, 6) in frames]
        sig = shot_signature(ordered)
        out.append({"cut": cut, "raw": sig.raw_vector().tolist()})
    return out


def main() -> int:
    rebuild = "--rebuild" in sys.argv
    if os.path.exists(CACHE) and not rebuild:
        data = json.load(open(CACHE))
        shots, slots = data["shots"], data["slots"]
        print(f"[cache] {len(shots)} shots, {len(slots)} slots from {CACHE}")
    else:
        shots = build_shots()
        slots = slot_signatures()
        json.dump({"shots": shots, "slots": slots}, open(CACHE, "w"), indent=2)
        print(f"[cache] wrote {CACHE}")

    from kove_engine.shot_matching import ShotSignature

    def mk(raw):
        return ShotSignature(raw[0], raw[1], raw[2], raw[3], raw[4])

    all_raw = [s.raw_vector() for s in [mk(x["raw"]) for x in shots]] + \
              [s.raw_vector() for s in [mk(x["raw"]) for x in slots]]
    stats = PoolStats.from_raw_vectors(all_raw)
    shot_vecs = [mk(x["raw"]).normalized_vector(stats) for x in shots]
    slot_vecs = [mk(x["raw"]).normalized_vector(stats) for x in slots]

    # slot durations: cut i -> cut i+1, last slot runs to reference end
    bounds = REFERENCE_CUTS_S + [REFERENCE_END_S]
    slot_dur = [bounds[i + 1] - bounds[i] for i in range(len(REFERENCE_CUTS_S))]

    targets = [1, 3]  # user-facing slot numbers == matcher slot index
    for si in targets:
        need = slot_dur[si]
        print("\n" + "=" * 96)
        print(f"SLOT {si}  cut @{REFERENCE_CUTS_S[si]:.6f}s   "
              f"needs shot length >= {need:.6f}s")
        print("=" * 96)
        rows = []
        for j, s in enumerate(shots):
            if s["length"] + 1e-9 < need:
                continue
            d = cosine_distance(shot_vecs[j], slot_vecs[si])
            rows.append((d, j, s))
        rows.sort(key=lambda r: r[0])
        print(f"{len(rows)} of {len(shots)} shots satisfy the constraint\n")
        print(f"{'rank':>4} {'dist':>7} {'length':>8} {'slack':>8}  {'source':<44} window")
        for rank, (d, j, s) in enumerate(rows[:12], 1):
            name = os.path.basename(s["source"])
            if len(name) > 42:
                name = name[:39] + "..."
            print(f"{rank:4d} {d:7.4f} {s['length']:8.3f} "
                  f"{s['length'] - need:8.3f}  {name:<44} "
                  f"{s['start']:.2f}-{s['end']:.2f}")
        if not rows:
            print("  NO shot in the pool is long enough for this slot.")

    # What did the unconstrained matcher pick?  Show the best overall
    # (ignoring length) so the cost of the constraint is visible.
    print("\n" + "=" * 96)
    print("UNCONSTRAINED BEST (what the current matcher would pick)")
    print("=" * 96)
    for si in targets:
        best = min(range(len(shots)),
                   key=lambda j: cosine_distance(shot_vecs[j], slot_vecs[si]))
        s = shots[best]
        print(f"slot {si}: dist={cosine_distance(shot_vecs[best], slot_vecs[si]):.4f} "
              f"length={s['length']:.3f}s  {os.path.basename(s['source'])[:40]} "
              f"{s['start']:.2f}-{s['end']:.2f}  "
              f"({'OK' if s['length'] + 1e-9 >= slot_dur[si] else 'TOO SHORT'})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
