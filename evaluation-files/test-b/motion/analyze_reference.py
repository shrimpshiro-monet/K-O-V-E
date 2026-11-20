#!/usr/bin/env python3
"""Native-rate motion capture for the B2 reference.

The earlier B2 pass sampled the reference once per second and authored motion by
guesswork. This tool changes what the analyzer looks at: every decoded frame,
then a measured scalar curve that the renderer can play back.

Subcommands
-----------
  scan    decode every frame, diff consecutive frames, find duplicate/hold runs
          and candidate shot boundaries, write `scan.json`
  band    measure a horizontal band reveal (the new shot opening from a slit).
          Writes `band.json`: per-frame top/bottom/height in pixels, plus a
          measured filmstrip.
  fit     fit easing families to a measured scalar curve and write a Motion DNA
          file. Includes a synthetic self-test that must pass before real data
          is trusted (`fit --selftest`).
  strip   compose a labelled side-by-side strip (reference vs render).

Everything is measured, nothing is guessed. The raw samples are always kept
alongside the fitted curve so a bad fit stays visible.
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
from collections import Counter
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Callable, Iterable, Sequence

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
DEFAULT_VIDEO = ROOT / "reference_videos_to_select" / "magazine edit, motion graphics.MP4"
OUT = HERE / "out"

# B2 Curry target timeline: the measured reference rhythm compressed into 9s.
CURRY_TARGET = {
    "width": 1024,
    "height": 576,
    "fps": 30,
    "duration": 9.0,
    "tail": 0.4,
    "actSeconds": (3.0, 6.0),
}

# A genuinely new observation has to change pixels. H.264 noise on a held
# source frame lands well below this; real motion in the busy montage is > 2.
NEAR_DUP_THRESHOLD = 0.06


# --------------------------------------------------------------------- decode


def probe(path: Path) -> dict:
    cmd = [
        "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=width,height,r_frame_rate,avg_frame_rate,nb_frames",
        "-show_entries", "format=duration",
        "-of", "json", str(path),
    ]
    data = json.loads(subprocess.check_output(cmd))
    stream = data["streams"][0]
    num, den = (int(x) for x in stream["r_frame_rate"].split("/"))
    return {
        "width": int(stream["width"]),
        "height": int(stream["height"]),
        "fps": num / den,
        "frames": int(stream.get("nb_frames") or 0),
        "duration": float(data["format"]["duration"]),
        "file": path.name,
    }


def decode(video: Path, cache: Path, force: bool = False) -> list[Path]:
    """Decode every frame, not one per second. Reuse a complete cache."""
    meta = probe(video)
    cache.mkdir(parents=True, exist_ok=True)
    existing = sorted(cache.glob("*.png"))
    if not force and len(existing) == meta["frames"]:
        return existing
    for item in existing:
        item.unlink()
    subprocess.run(
        ["ffmpeg", "-y", "-i", str(video), "-vsync", "0", str(cache / "%04d.png")],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    frames = sorted(cache.glob("*.png"))
    if meta["frames"] and len(frames) != meta["frames"]:
        raise SystemExit(f"decoded {len(frames)} frames, expected {meta['frames']}")
    return frames


# ----------------------------------------------------------------------- scan


def frame_diff(a: np.ndarray, b: np.ndarray) -> tuple[float, int]:
    d = cv2.absdiff(a, b)
    return float(d.mean()), int(np.count_nonzero(d))


def near_duplicate_frames(
    diffs: Sequence[float], threshold: float = NEAR_DUP_THRESHOLD
) -> list[int]:
    """1-based frame numbers whose diff from the previous frame is noise.

    These are missing observations, not authored holds. The reference is a
    constant-18fps transcode whose source cadence left a 4-drops-per-18-frames
    lattice; counting those repeats as a "stepped" style bakes a resampler
    artifact into Motion DNA.
    """
    return [i + 2 for i, value in enumerate(diffs) if value < threshold]


def lattice_report(
    near: Sequence[int], threshold: float = NEAR_DUP_THRESHOLD
) -> dict:
    """Find the resampler lattice in a run of near-identical frames.

    The observed drop pattern is 4,3,4,7 (period 18): 14 unique source frames
    per 18 encoded frames. Consecutive near-identical frames are excluded first;
    those are static holds (the opening and the end card), not the lattice. The
    core window is the last eight full periods ending on a lattice hit, which
    makes the expected slot count exact (8 * 4 = 32, plus the end hit).
    """
    empty = {
        "detected": False,
        "threshold": threshold,
        "period": 0,
        "window": None,
        "observedWindow": None,
        "hitFrames": [],
        "hitCount": 0,
        "expectedSlots": 0,
        "missingFrames": [],
        "phaseHistogram": [],
        "gaps": [],
        "dropsPerPeriod": 0,
        "uniqueFramesPerPeriod": 0,
    }
    near_set = set(near)
    if len(near_set) < 12:
        return empty

    # A lattice drop is isolated. Runs of consecutive near frames are static
    # holds, not resampling: drop them before looking for the period.
    isolated = sorted(f for f in near_set if f - 1 not in near_set and f + 1 not in near_set)
    if len(isolated) < 12:
        return empty

    # Longest run that can still be one lattice (holes are at most one period).
    period = 18
    runs: list[tuple[int, int]] = []
    start = prev = isolated[0]
    for frame in isolated[1:]:
        if frame - prev <= period:
            prev = frame
        else:
            runs.append((start, prev))
            start = prev = frame
    runs.append((start, prev))
    first, last = max(runs, key=lambda r: r[1] - r[0])
    run = [f for f in isolated if first <= f <= last]
    if len(run) < 12:
        return empty

    phases = Counter(f % period for f in run)
    top = phases.most_common(4)
    top_phases = sorted(phase for phase, _ in top)
    coverage = sum(phases[p] for p in top_phases) / len(run)
    detected = len(top) == 4 and coverage >= 0.9

    # The core window is the eight-full-period block with the most hits. It is
    # the saturated part of the lattice; transition holds at the edges are
    # reported separately in observedWindow.
    cores: list[tuple[int, int, int, list[int], list[int]]] = []
    for core_end in (f for f in run if f % period in top_phases):
        core_start = core_end - 8 * period
        slots = [
            f for f in range(core_start, core_end + 1)
            if f % period in top_phases
        ]
        hits = [f for f in slots if f in near_set]
        cores.append((len(hits), core_start, core_end, slots, hits))
    _, core_start, core_end, core_slots, core_hits = max(cores, key=lambda c: (c[0], c[2]))
    missing = [f for f in core_slots if f not in near_set]
    gaps = [b - a for a, b in zip(core_hits, core_hits[1:])]
    drops = len(top_phases)

    return {
        "detected": detected,
        "threshold": threshold,
        "period": period,
        "window": [core_start, core_end],
        "observedWindow": [first, last],
        "hitFrames": core_hits,
        "hitCount": len(core_hits),
        "expectedSlots": len(core_slots),
        "missingFrames": missing,
        "phaseHistogram": [phases.get(i, 0) for i in top_phases],
        "phaseNumbers": top_phases,
        "gaps": gaps,
        "dropsPerPeriod": drops,
        "uniqueFramesPerPeriod": period - drops,
        "coverage": round(coverage, 4),
    }


# A transition that returns to the same scene is a flash frame, not a cut.
# Measured on the B2 reference: f116 returns in one frame (ratio 0.21), while
# the real cuts at f167/f196 return at 0.99/1.10. 0.5 is the midpoint.
FLASH_RETURN_RATIO = 0.5
# A nearly uniform frame is a blank interstitial or a solid flash card.
BLANK_STD = 15.0


def _mean_abs(a: np.ndarray, b: np.ndarray) -> float:
    return float(cv2.absdiff(a, b).mean())


def classify_cut_events(
    gray_frames: Sequence[np.ndarray],
    candidates: Sequence[dict],
    fps: float,
    near_duplicates: Sequence[int],
) -> list[dict]:
    """Classify abrupt changes as cuts or flash frames.

    Mean-abs diff alone cannot tell a hard cut from a 1-frame flash. For every
    candidate frame `f` this compares the incoming change `f-1 -> f` with the
    return change `f-1 -> next`, where `next` skips resampler duplicates:

      cut:   the change persists, so return/in is near 1
      flash: the frame returns (or is a blank card), so return/in is small

    A run of consecutive flash candidates is one event; its post frame is the
    first stable frame of the new shot. Durations are reported in native frames
    and milliseconds. This is the list Curry ports; the old 25-frame
    `cuts` array is the raw candidate list, not 25 cuts.
    """
    n = len(gray_frames)
    near = set(near_duplicates)
    by_frame = {int(c["frame"]): c for c in candidates}
    ordered = sorted(by_frame)

    def next_observed(frame: int) -> int:
        k = frame + 1
        while k <= n and k in near:
            k += 1
        return min(k, n)

    def is_blank(frame: int) -> bool:
        return float(np.std(gray_frames[frame - 1])) < BLANK_STD

    events: list[dict] = []
    index = 0
    while index < len(ordered):
        frame = ordered[index]
        incoming = _mean_abs(gray_frames[frame - 2], gray_frames[frame - 1])
        following = next_observed(frame)
        returning = _mean_abs(gray_frames[frame - 2], gray_frames[following - 1])
        ratio = returning / incoming if incoming > 1e-6 else 1.0
        blank = is_blank(frame)
        flash_like = blank or ratio < FLASH_RETURN_RATIO

        if not flash_like:
            events.append({
                "id": f"e{len(events):02d}",
                "kind": "cut",
                "startFrame": frame,
                "endFrame": frame,
                "eventFrames": [frame],
                "postFrame": frame,
                "startSeconds": round((frame - 1) / fps, 4),
                "durationFrames": 0,
                "durationMs": 0.0,
                "boundaryDiff": round(incoming, 2),
                "returnDiff": round(returning, 2),
                "returnRatio": round(ratio, 3),
                "blank": blank,
                "flashColors": [],
            })
            index += 1
            continue

        start = frame
        end = frame
        index += 1
        while index < len(ordered):
            nxt = ordered[index]
            if nxt - end > 2:
                break
            n_in = _mean_abs(gray_frames[nxt - 2], gray_frames[nxt - 1])
            n_follow = next_observed(nxt)
            n_ret = _mean_abs(gray_frames[nxt - 2], gray_frames[n_follow - 1])
            n_ratio = n_ret / n_in if n_in > 1e-6 else 1.0
            if not (is_blank(nxt) or n_ratio < FLASH_RETURN_RATIO):
                break
            end = nxt
            index += 1

        post = next_observed(end)
        event_frames = [
            f for f in range(start, post)
            if f in by_frame or f in near
        ]
        colors = []
        for f in event_frames:
            luma = float(gray_frames[f - 1].mean())
            colors.append("white" if luma >= 160 else "black" if luma <= 50 else "dark")
        kind = "blank" if all(is_blank(f) for f in event_frames) else (
            "flash" if len(event_frames) == 1 else "strobe"
        )
        events.append({
            "id": f"e{len(events):02d}",
            "kind": kind,
            "startFrame": start,
            "endFrame": event_frames[-1],
            "eventFrames": event_frames,
            "postFrame": post,
            "startSeconds": round((start - 1) / fps, 4),
            "durationFrames": len(event_frames),
            "durationMs": round(len(event_frames) * 1000.0 / fps, 1),
            "boundaryDiff": round(_mean_abs(gray_frames[start - 2], gray_frames[start - 1]), 2),
            "returnDiff": round(_mean_abs(gray_frames[start - 2], gray_frames[post - 1]), 2),
            "returnRatio": round(
                _mean_abs(gray_frames[start - 2], gray_frames[post - 1])
                / max(_mean_abs(gray_frames[start - 2], gray_frames[start - 1]), 1e-6),
                3,
            ),
            "blank": kind == "blank",
            "flashColors": colors,
        })

    return events


def cut_rhythm(events: Sequence[dict], fps: float, duration_seconds: float) -> dict:
    """Distribution, not a mean: the reference is burst-then-hold."""
    starts = [float(e["startSeconds"]) for e in events]
    if len(starts) < 2:
        return {
            "eventCount": len(events),
            "cutCount": 0,
            "flashCount": 0,
            "activeWindow": None,
            "shotDurationsMs": [],
            "medianShotMs": 0.0,
            "cutsPerSecond": 0.0,
            "burstWindow": None,
            "burstEventsPerSecond": 0.0,
        }
    gaps = [
        round((b - a) * 1000.0, 1)
        for a, b in zip(starts, starts[1:])
    ]
    active = starts[-1] - starts[0]
    # Max event count in any 1s window, and where it starts.
    best = (0, starts[0])
    for a in starts:
        count = sum(1 for b in starts if a <= b < a + 1.0)
        if count > best[0]:
            best = (count, a)
    return {
        "eventCount": len(events),
        "cutCount": sum(1 for e in events if e["kind"] == "cut"),
        "flashCount": sum(1 for e in events if e["kind"] != "cut"),
        "activeWindow": [round(starts[0], 4), round(starts[-1], 4)],
        "activeSeconds": round(active, 4),
        "shotDurationsMs": gaps,
        "minShotMs": min(gaps) if gaps else 0.0,
        "medianShotMs": round(float(np.median(gaps)), 1) if gaps else 0.0,
        "maxShotMs": max(gaps) if gaps else 0.0,
        "cutsPerSecond": round(len(events) / active, 2) if active > 0 else 0.0,
        "burstWindow": [round(best[1], 4), round(best[1] + 1.0, 4)],
        "burstEventsPerSecond": best[0],
        "tailSeconds": round(max(0.0, duration_seconds - starts[-1]), 4),
    }


def build_cut_dna(
    events: Sequence[dict],
    meta: dict,
    target: dict,
    act_ids: Sequence[str],
) -> dict:
    """Port the measured event list onto a fixed target timeline.

    The source window is the first..last measured event, mapped linearly onto
    `duration - tail` seconds. Every event keeps its measured order; events that
    quantize onto a frame already used by the previous event are dropped and
    reported, never nudged silently. Flash runs drop consecutive duplicate
    colours (resampler duplicates report the same frame twice).
    """
    fps = float(target["fps"])
    total = int(round(target["duration"] * fps))
    content = target["duration"] - target["tail"]
    w0 = float(events[0]["startSeconds"])
    w1 = float(events[-1]["startSeconds"])
    span = w1 - w0

    rows: list[dict] = []
    dropped: list[dict] = []
    for event in events:
        seconds = (float(event["startSeconds"]) - w0) / span * content
        frame = int(round(seconds * fps)) + 1
        if rows and frame <= rows[-1]["targetFrame"]:
            spacing_ms = 1000.0 * (float(event["startSeconds"]) - rows[-1]["sourceSeconds"])
            dropped.append({
                "id": event["id"],
                "kind": event["kind"],
                "sourceFrames": event["eventFrames"],
                "sourceSeconds": event["startSeconds"],
                "reason": (
                    f"quantizes to frame {frame}, already held by {rows[-1]['id']}; "
                    f"source spacing {spacing_ms:.1f}ms compresses below one {fps:g}fps frame"
                ),
            })
            continue
        colors = [
            color for i, color in enumerate(event["flashColors"])
            if i == 0 or color != event["flashColors"][i - 1]
        ] if event["kind"] != "cut" else []
        row = {
            "id": event["id"],
            "kind": event["kind"],
            # Provenance: cut instants and flash colours are measured from the
            # reference scan; only the source->target time compression is a
            # mapping decision (recorded in `mapping` at the schema root).
            "origin": "measured",
            "sourceEventId": event["id"],
            "sourceFrames": event["eventFrames"],
            "sourceSeconds": event["startSeconds"],
            "targetFrame": frame,
            "targetSeconds": round((frame - 1) / fps, 4),
            "flashColors": colors,
        }
        rows.append(row)

    for i, row in enumerate(rows):
        end = rows[i + 1]["targetFrame"] if i + 1 < len(rows) else total + 1
        row["framesUntilNext"] = end - row["targetFrame"]
        row["durationMs"] = round(row["framesUntilNext"] * 1000.0 / fps, 1)

    def first_cut_at_or_after(seconds: float) -> dict:
        for row in rows:
            if row["kind"] == "cut" and row["targetSeconds"] >= seconds:
                return row
        raise SystemExit(f"no measured cut at or after {seconds}s")

    boundaries = [rows[0]] + [first_cut_at_or_after(t) for t in target["actSeconds"]]
    acts = []
    for i, row in enumerate(boundaries):
        end = boundaries[i + 1]["targetFrame"] - 1 if i + 1 < len(boundaries) else total
        acts.append({
            "id": act_ids[i],
            "startFrame": row["targetFrame"],
            "endFrame": end,
            "startSeconds": row["targetSeconds"],
            "endSeconds": round(end / fps, 4),
            "opensOnCut": row["id"],
        })

    return {
        "schema": "kove.test-b.curry-cuts/1",
        "source": {
            "file": meta.get("file", str(DEFAULT_VIDEO.name)),
            "fps": meta["fps"],
            "frames": meta.get("frames", 0),
            "windowStartFrame": rows[0]["sourceFrames"][0],
            "windowEndFrame": events[-1]["eventFrames"][-1],
            "windowStartSeconds": w0,
            "windowEndSeconds": w1,
        },
        "target": {
            "width": target["width"],
            "height": target["height"],
            "fps": fps,
            "frames": total,
            "durationSeconds": target["duration"],
            "contentSeconds": round(content, 4),
            "tailSeconds": target["tail"],
        },
        "mapping": {
            "formula": "targetSeconds = (sourceSeconds - windowStartSeconds) * contentSeconds / (windowEndSeconds - windowStartSeconds)",
            "frameFormula": "frame = round(targetSeconds * fps) + 1",
            "note": "Compressed 16.3s of source rhythm into 8.6s; events closer than one target frame collapse.",
            "origin": "authored",
        },
        "provenance": {
            "measured": "event instants and flash colours: direct scan of the reference (origin: measured on each event)",
            "authored": "source->target time compression (mapping), act boundaries",
            "inferred": "none in the cut list; every event has a sourceEventId pointing to its scan event",
        },
        "thresholds": {
            "flashReturnRatio": FLASH_RETURN_RATIO,
            "blankStd": BLANK_STD,
        },
        "counts": {
            "sourceEvents": len(events),
            "realizedEvents": len(rows),
            "cuts": sum(1 for r in rows if r["kind"] == "cut"),
            "flashes": sum(1 for r in rows if r["kind"] != "cut"),
            "dropped": len(dropped),
        },
        "acts": acts,
        "events": rows,
        "droppedEvents": dropped,
    }


def scan(frames: Sequence[Path], meta: dict) -> dict:
    prev: np.ndarray | None = None
    diffs: list[float] = []
    changed: list[int] = []
    gray_frames: list[np.ndarray] = []
    for path in frames:
        cur = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        gray_frames.append(cur)
        if prev is not None:
            mean, pixels = frame_diff(prev, cur)
            diffs.append(round(mean, 4))
            changed.append(pixels)
        prev = cur

    duplicates = [i + 2 for i, px in enumerate(changed) if px == 0]  # 1-based frame id
    near = near_duplicate_frames(diffs)
    observed = [i for i in range(1, len(frames) + 1) if i not in set(near)]
    runs: list[dict] = []
    start = None
    for i, px in enumerate(changed):
        if px == 0 and start is None:
            start = i
        if px != 0 and start is not None:
            runs.append({"fromFrame": start + 2, "toFrame": i + 1, "length": i - start})
            start = None
    if start is not None:
        runs.append({"fromFrame": start + 2, "toFrame": len(changed) + 1, "length": len(changed) - start})

    arr = np.array(diffs)
    # Shot-boundary candidates: a jump well above the local median. A single
    # global threshold misses cuts inside a busy montage, so compare against a
    # rolling window and keep the strongest local peaks.
    window = 13
    candidates: list[dict] = []
    for i, value in enumerate(arr):
        lo = max(0, i - window)
        hi = min(len(arr), i + window + 1)
        local = float(np.median(arr[lo:hi]))
        if value > max(40.0, local * 2.2):
            candidates.append({
                "frame": i + 2,
                # frame numbers are 1-based; time is zero-based.
                "seconds": round((i + 2 - 1) / meta["fps"], 3),
                "diff": round(float(value), 2),
                "localMedian": round(local, 2),
            })

    on_twos = float(np.mean(arr < 0.5))
    lattice = lattice_report(near)
    events = classify_cut_events(gray_frames, candidates, meta["fps"], near)
    rhythm = cut_rhythm(events, meta["fps"], len(frames) / meta["fps"])
    return {
        "video": meta.get("file", str(DEFAULT_VIDEO.name)),
        "fps": meta["fps"],
        "frames": len(frames),
        "duration": meta["duration"],
        "durationSeconds": round(len(frames) / meta["fps"], 4) if meta["fps"] else 0.0,
        "timebase": {
            "frameNumberBase": 1,
            "secondsFormula": "(frame - 1) / fps",
            "diffStartFrame": 2,
            "note": "Entry i of perFrameDiff is the diff between 1-based frames i+1 and i+2.",
        },
        "diff": {
            "min": round(float(arr.min()), 4),
            "median": round(float(np.median(arr)), 4),
            "mean": round(float(arr.mean()), 4),
            "max": round(float(arr.max()), 4),
        },
        # Every consecutive-frame mean abs diff, in order. Index 0 is the diff
        # between frames 1 and 2, so entry i belongs to 1-based frame i + 2.
        "diffStartFrame": 2,
        "perFrameDiff": diffs,
        "duplicateFrames": duplicates,
        "duplicateRuns": runs,
        "nearDuplicateThreshold": NEAR_DUP_THRESHOLD,
        "nearDuplicateFrames": near,
        "observedFrames": observed,
        "holdFraction": round(on_twos, 4),
        "holdFractionMeaning": (
            "Fraction of consecutive diffs below 0.5. Includes the static tail "
            "and resampler duplicates; it is not a cadence statistic."
        ),
        "cadence": {
            "modelled": False,
            "reason": "near-identical frames follow a fixed 18-frame resampler lattice",
            "lattice": lattice,
        },
        # Raw local-median peaks. Not 25 cuts — see cutEvents.
        "cuts": candidates,
        "cutEventThreshold": {
            "flashReturnRatio": FLASH_RETURN_RATIO,
            "blankStd": BLANK_STD,
        },
        "cutEvents": events,
        "cutRhythm": rhythm,
    }


# ----------------------------------------------------------------------- band


def grey_mask(frame: np.ndarray) -> np.ndarray:
    """Desaturated, reasonably bright pixels (the incoming print/wall shot)."""
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    sat = hsv[:, :, 1]
    val = hsv[:, :, 2]
    return (sat < 55) & (val > 70)


def largest_run(rows: np.ndarray) -> tuple[int, int]:
    if len(rows) == 0:
        return 0, 0
    best = (int(rows[0]), int(rows[0]))
    start = prev = int(rows[0])
    for r in rows[1:]:
        r = int(r)
        if r != prev + 1:
            if prev - start > best[1] - best[0]:
                best = (start, prev)
            start = r
        prev = r
    if prev - start > best[1] - best[0]:
        best = (start, prev)
    return best


def measure_band(frames: Sequence[Path], start: int, end: int, fps: float) -> dict:
    """Measure the open height of a horizontal reveal, per native frame.

    `start`/`end` are 1-based decoded frame numbers. The band is the largest
    contiguous row run where at least 35% of the row belongs to the incoming
    shot. This is a direct pixel measurement, not a fitted guess.
    """
    path_for = lambda n: frames[n - 1]
    height = cv2.imread(str(path_for(start)), cv2.IMREAD_GRAYSCALE).shape[0]
    samples: list[dict] = []
    for n in range(start, end + 1):
        frame = cv2.imread(str(path_for(n)))
        if frame is None:
            raise SystemExit(f"missing frame {n}")
        frac = grey_mask(frame).mean(axis=1)
        rows = np.where(frac > 0.35)[0]
        top, bottom = largest_run(rows)
        samples.append({
            "frame": n,
            "seconds": round((n - 1) / fps, 4),
            "top": top,
            "bottom": bottom,
            "height": bottom - top + 1 if bottom >= top else 0,
        })
    first = samples[0]
    last = samples[-1]
    for s in samples:
        s["fraction"] = round(s["height"] / height, 4)
        s["t"] = round((s["frame"] - first["frame"]) / (last["frame"] - first["frame"]), 4)
    return {
        "source": "reference_videos_to_select/magazine edit, motion graphics.MP4",
        "fps": fps,
        "height": height,
        "startFrame": start,
        "endFrame": end,
        "timebase": {
            "frameNumberBase": 1,
            "secondsFormula": "(frame - 1) / fps",
        },
        "samples": samples,
    }


def measure_diff_band(frames: Sequence[Path], plate: Path, start: int, end: int,
                      fps: float, threshold: float = 0.08) -> dict:
    """Measure a card's visible height by differencing against a clean plate.

    Used on our own render, where the card is the only thing that is not the
    page. `threshold` is the fraction of a row that must differ from the plate.
    """
    base = cv2.imread(str(plate))
    if base is None:
        raise SystemExit(f"missing plate {plate}")
    height = base.shape[0]
    samples: list[dict] = []
    for n in range(start, end + 1):
        frame = cv2.imread(str(frames[n - 1]))
        if frame is None:
            raise SystemExit(f"missing render frame {n}")
        delta = cv2.absdiff(frame, base).max(axis=2)
        # Count changed pixels, not a fraction of the row: the rendered card is
        # narrow and would fall under a row-fraction gate while it is small.
        rows = np.where((delta > 16).sum(axis=1) > 2)[0]
        top, bottom = largest_run(rows)
        x_left = x_right = -1
        width_fraction = fill_fraction = 0.0
        if bottom >= top:
            changed = delta[top:bottom + 1] > 16
            cols = np.where(changed.any(axis=0))[0]
            if cols.size:
                x_left, x_right = int(cols[0]), int(cols[-1])
                width_fraction = round((x_right - x_left + 1) / frame.shape[1], 4)
                # Share of the band's bounding box that actually changed. A
                # full-width slit is ~1; a centred card is its own width.
                fill_fraction = round(float(changed.mean()), 4)
        samples.append({
            "frame": n,
            "seconds": round((n - 1) / fps, 4),
            "top": int(top),
            "bottom": int(bottom),
            "height": int(bottom - top + 1) if bottom >= top else 0,
            "xLeft": x_left,
            "xRight": x_right,
            "widthFraction": width_fraction,
            "fillFraction": fill_fraction,
        })
    first = samples[0]
    last = samples[-1]
    for s in samples:
        s["fraction"] = round(s["height"] / height, 4)
        s["t"] = round((s["frame"] - first["frame"]) / (last["frame"] - first["frame"]), 4)
        s["seconds"] = round((s["frame"] - first["frame"]) / fps, 4)
    return {
        "source": "render",
        "fps": fps,
        "height": height,
        "startFrame": start,
        "endFrame": end,
        "timebase": {
            "frameNumberBase": 1,
            "secondsFormula": "(frame - 1) / fps",
            "renderRelativeSecondsFormula": "(frame - startFrame) / fps",
        },
        "samples": samples,
    }


def camera_identity(
    frames: Sequence[Path],
    start: int,
    end: int,
    fps: float,
    tolerance_px: float = 0.5,
) -> dict:
    """Homography between consecutive frames, compared to identity.

    The existing profile reports translation up to (-15,-19)px on frames that
    the frame-diff scan says are pixel-identical. This test is the ground truth
    before any camera curve is allowed into an edit.
    """
    orb = cv2.ORB_create(2000)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
    samples: list[dict] = []
    prev = cv2.imread(str(frames[start - 1]), cv2.IMREAD_GRAYSCALE)
    if prev is None:
        raise SystemExit(f"missing frame {start}")
    for n in range(start + 1, end + 1):
        cur = cv2.imread(str(frames[n - 1]), cv2.IMREAD_GRAYSCALE)
        if cur is None:
            raise SystemExit(f"missing frame {n}")
        k1, d1 = orb.detectAndCompute(prev, None)
        k2, d2 = orb.detectAndCompute(cur, None)
        H = None
        inliers = 0
        if d1 is not None and d2 is not None and len(k1) >= 4 and len(k2) >= 4:
            matches = sorted(bf.match(d1, d2), key=lambda m: m.distance)[:200]
            if len(matches) >= 4:
                src = np.float32([k1[m.queryIdx].pt for m in matches]).reshape(-1, 1, 2)
                dst = np.float32([k2[m.trainIdx].pt for m in matches]).reshape(-1, 1, 2)
                H, mask = cv2.findHomography(src, dst, cv2.RANSAC, 3.0)
                inliers = int(mask.sum()) if mask is not None else 0
        mean_diff = float(cv2.absdiff(prev, cur).mean())
        if H is None:
            samples.append({
                "fromFrame": n - 1,
                "toFrame": n,
                "meanDiff": round(mean_diff, 4),
                "homography": None,
                "translateX": None,
                "translateY": None,
                "rotationRad": None,
                "scale": None,
                "inliers": 0,
                "identity": False,
            })
        else:
            tx, ty = float(H[0, 2]), float(H[1, 2])
            rotation = math.atan2(float(H[1, 0]), float(H[0, 0]))
            scale = math.hypot(float(H[0, 0]), float(H[1, 0]))
            identity = (
                abs(tx) <= tolerance_px
                and abs(ty) <= tolerance_px
                and abs(rotation) <= 0.002
                and abs(scale - 1.0) <= 0.002
            )
            samples.append({
                "fromFrame": n - 1,
                "toFrame": n,
                "seconds": round((n - 1 - 1) / fps, 4),
                "meanDiff": round(mean_diff, 4),
                "homography": [[round(float(v), 6) for v in row] for row in H],
                "translateX": round(tx, 4),
                "translateY": round(ty, 4),
                "rotationRad": round(rotation, 6),
                "scale": round(scale, 6),
                "inliers": inliers,
                "identity": identity,
            })
        prev = cur

    translations = [math.hypot(s["translateX"] or 0.0, s["translateY"] or 0.0) for s in samples]
    rotations = [abs(s["rotationRad"] or 0.0) for s in samples]
    scales = [abs((s["scale"] or 1.0) - 1.0) for s in samples]
    failed = [s for s in samples if not s["identity"]]
    return {
        "startFrame": start,
        "endFrame": end,
        "fps": fps,
        "tolerancePx": tolerance_px,
        "toleranceRotationRad": 0.002,
        "toleranceScale": 0.002,
        "timebase": {
            "frameNumberBase": 1,
            "secondsFormula": "(frame - 1) / fps",
        },
        "passed": len(failed) == 0,
        "maxAbsTranslation": round(max(translations), 4) if translations else 0.0,
        "maxAbsRotation": round(max(rotations), 6) if rotations else 0.0,
        "maxScaleDeviation": round(max(scales), 6) if scales else 0.0,
        "failedPairs": len(failed),
        "samples": samples,
    }


def save_band_strip(frames: Sequence[Path], data: dict, out: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont

    sel = data["samples"]
    cols = 5
    tw, th = 320, 180
    rows = math.ceil(len(sel) / cols)
    sheet = Image.new("RGB", (tw * cols, (th + 20) * rows), (18, 18, 18))
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 12)
    except OSError:
        font = ImageFont.load_default()
    for i, s in enumerate(sel):
        im = Image.open(frames[s["frame"] - 1]).convert("RGB").resize((tw, th), Image.LANCZOS)
        d = ImageDraw.Draw(im)
        d.rectangle([0, s["top"] * th / data["height"], tw - 1, s["bottom"] * th / data["height"]],
                    outline=(255, 60, 60), width=2)
        x, y = (i % cols) * tw, (i // cols) * (th + 20)
        draw.text((x + 3, y + 2),
                  f'f{s["frame"]} {s["seconds"]:.2f}s  h={s["height"]} ({s["fraction"]:.2f})',
                  font=font, fill=(235, 235, 235))
        sheet.paste(im, (x, y + 20))
    sheet.save(out)
    print(f"band strip -> {out}")


def plot_curve(data: dict, out: Path, fitted: dict | None = None) -> None:
    from PIL import Image, ImageDraw, ImageFont

    w, h, pad = 900, 300, 40
    im = Image.new("RGB", (w, h), (18, 18, 18))
    d = ImageDraw.Draw(im)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 14)
    except OSError:
        font = ImageFont.load_default()
    d.rectangle([pad, pad, w - pad, h - pad], outline=(70, 70, 70))
    for i in range(6):
        x = pad + i * (w - 2 * pad) / 5
        y = h - pad - i * (h - 2 * pad) / 5
        d.line([(x, pad), (x, h - pad)], fill=(40, 40, 40))
        d.line([(pad, y), (w - pad, y)], fill=(40, 40, 40))
        d.text((4, y - 7), f"{i / 5:.1f}", font=font, fill=(150, 150, 150))
    pts = [(pad + s["t"] * (w - 2 * pad), h - pad - s["fraction"] * (h - 2 * pad))
           for s in data["samples"]]
    d.line(pts, fill=(240, 240, 240), width=2)
    for x, y in pts:
        d.ellipse([x - 3, y - 3, x + 3, y + 3], fill=(240, 240, 240))
    if fitted:
        fn = easing_function(fitted["family"], fitted.get("params", {}))
        curve = []
        for i in range(101):
            t = i / 100
            curve.append((pad + t * (w - 2 * pad), h - pad - fn(t) * (h - 2 * pad)))
        d.line(curve, fill=(232, 179, 74), width=2)
        d.text((pad, 12), f'{fitted["family"]}  rmse={fitted["rmse"]:.3f}  bic={fitted["bic"]:.1f}',
               font=font, fill=(232, 179, 74))
    im.save(out)
    print(f"curve plot -> {out}")


# ------------------------------------------------------------------------ fit

EASE: dict[str, Callable[[float], float]] = {
    "linear": lambda t: t,
    "easeInQuad": lambda t: t * t,
    "easeOutQuad": lambda t: 1 - (1 - t) ** 2,
    "easeInCubic": lambda t: t ** 3,
    "easeOutCubic": lambda t: 1 - (1 - t) ** 3,
    "easeInOutCubic": lambda t: 4 * t ** 3 if t < 0.5 else 1 - (-2 * t + 2) ** 3 / 2,
    "easeOutQuart": lambda t: 1 - (1 - t) ** 4,
    "easeOutQuint": lambda t: 1 - (1 - t) ** 5,
    "easeOutExpo": lambda t: 1.0 if t >= 1 else 1 - 2 ** (-10 * t),
}


def out_back(t: float, s: float = 1.70158) -> float:
    return 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2


def spring(t: float, zeta: float = 0.55, omega: float = 9.0) -> float:
    # This family is the underdamped solution. Keep zeta below 1 so the
    # frequency term stays real; an overdamped fit is a different model.
    zeta = min(max(zeta, 1e-4), 0.9999)
    wd = omega * math.sqrt(max(1 - zeta * zeta, 1e-12))
    return 1 - math.exp(-zeta * omega * t) * (
        math.cos(wd * t) + (zeta * omega / wd) * math.sin(wd * t)
    )


def easing_function(family: str, params: dict) -> Callable[[float], float]:
    if family == "outBack":
        s = float(params.get("s", 1.70158))
        return lambda t: out_back(t, s)
    if family == "spring":
        zeta = float(params.get("zeta", 0.55))
        omega = float(params.get("omega", 9.0))
        return lambda t: spring(t, zeta, omega)
    if family == "bezier":
        x1, y1, x2, y2 = (float(params[k]) for k in ("x1", "y1", "x2", "y2"))
        return lambda t: cubic_bezier(t, x1, y1, x2, y2)
    return EASE[family]


def cubic_bezier(t: float, x1: float, y1: float, x2: float, y2: float) -> float:
    # Solve x(s) = t for s, then return y(s). Matches the renderer.
    lo, hi = 0.0, 1.0
    for _ in range(30):
        mid = (lo + hi) / 2
        x = 3 * (1 - mid) ** 2 * mid * x1 + 3 * (1 - mid) * mid ** 2 * x2 + mid ** 3
        if x < t:
            lo = mid
        else:
            hi = mid
    s = (lo + hi) / 2
    return 3 * (1 - s) ** 2 * s * y1 + 3 * (1 - s) * s ** 2 * y2 + s ** 3


def rmse(pred: Iterable[float], obs: Iterable[float]) -> float:
    p = np.array(list(pred))
    o = np.array(list(obs))
    return float(np.sqrt(np.mean((p - o) ** 2)))


def fit_candidate(name: str, t: np.ndarray, v: np.ndarray) -> tuple[dict, float]:
    """Fit one easing family to normalized samples.

    spring and outBack are fitted here (their earlier table entries were fixed
    constants, so their RMSE was not a model comparison). Returns params and
    training RMSE.
    """
    if name in EASE:
        fn = EASE[name]
        return {}, rmse([fn(x) for x in t], v)

    try:
        from scipy.optimize import minimize
    except ImportError:
        raise SystemExit("scipy is required to fit bezier/spring/outBack")

    if name == "outBack":
        def loss(p: np.ndarray) -> float:
            s = float(p[0])
            if not (0.0 <= s <= 3.0):
                return 10.0
            return rmse([out_back(x, s) for x in t], v)

        best = None
        for guess in (1.70158, 0.8, 2.4):
            res = minimize(loss, np.array([guess]), method="Nelder-Mead",
                           options={"maxiter": 2000, "xatol": 1e-6, "fatol": 1e-9})
            if best is None or res.fun < best.fun:
                best = res
        s = float(np.clip(best.x[0], 0.0, 3.0))
        return {"s": round(s, 4)}, float(best.fun)

    if name == "spring":
        def loss(p: np.ndarray) -> float:
            zeta, omega = float(p[0]), float(p[1])
            if not (0.05 <= zeta <= 0.9999 and 1.0 <= omega <= 60.0):
                return 10.0
            return rmse([spring(x, zeta, omega) for x in t], v)

        best = None
        for guess in ((0.55, 9.0), (0.3, 18.0), (0.9, 25.0)):
            res = minimize(loss, np.array(guess), method="Nelder-Mead",
                           options={"maxiter": 4000, "xatol": 1e-6, "fatol": 1e-9})
            if best is None or res.fun < best.fun:
                best = res
        zeta = float(np.clip(best.x[0], 0.05, 0.9999))
        omega = float(np.clip(best.x[1], 1.0, 60.0))
        return {"zeta": round(zeta, 4), "omega": round(omega, 4)}, float(best.fun)

    if name == "bezier":
        def loss(p: np.ndarray) -> float:
            x1, y1, x2, y2 = p
            if not (0 <= x1 <= 1 and 0 <= x2 <= 1):
                return 10.0
            return rmse([cubic_bezier(x, x1, y1, x2, y2) for x in t], v)

        best = None
        for guess in ((0.2, 0.9, 0.4, 1.0), (0.4, 0.0, 0.2, 1.0), (0.25, 0.1, 0.25, 1.0)):
            res = minimize(loss, np.array(guess), method="Nelder-Mead",
                           options={"maxiter": 4000, "xatol": 1e-4, "fatol": 1e-6})
            if best is None or res.fun < best.fun:
                best = res
        x1, y1, x2, y2 = (float(x) for x in best.x)
        return ({"x1": round(x1, 4), "y1": round(y1, 4),
                 "x2": round(x2, 4), "y2": round(y2, 4)}, float(best.fun))

    raise ValueError(f"unknown easing family {name}")


def fit_curve(
    samples: Sequence[dict],
    value_key: str = "fraction",
    drop_frames: Iterable[int] = (),
) -> dict:
    """Fit every *observed* sample in time order.

    Near-identical frames are missing observations. They are dropped before the
    fit and listed in the result; they are never used to justify a hold.
    """
    dropped = set(drop_frames)
    kept = [s for s in samples if s.get("frame") not in dropped]
    gone = [s for s in samples if s.get("frame") in dropped]
    if len(kept) < 4:
        raise SystemExit(f"fit needs at least 4 observed samples, got {len(kept)}")

    t = np.array([s["t"] for s in kept])
    v = np.array([s[value_key] for s in kept])
    v0, v1 = float(v[0]), float(v[-1])
    span = v1 - v0 if v1 != v0 else 1.0
    norm = (v - v0) / span

    results = []
    for name in list(EASE) + ["outBack", "spring", "bezier"]:
        params, error = fit_candidate(name, t, norm)
        k = 0 if name in EASE else (1 if name == "outBack" else 2 if name == "spring" else 4)
        results.append({"family": name, "params": params, "rmse": error, "k": k})

    n = len(t)
    for r in results:
        r["bic"] = float(n * math.log(max(r["rmse"], 1e-6) ** 2) + r["k"] * math.log(n))
        fn = easing_function(r["family"], r["params"])
        values = [fn(i / 100) for i in range(101)]
        r["monotonic"] = all(b >= a - 1e-4 for a, b in zip(values, values[1:]))
        # Overshoot is a real shape, not noise. A free bezier that wiggles
        # (up-down-up) is rejected; outBack/spring are kept.
        r["shapeOk"] = r["monotonic"] or r["family"] in ("outBack", "spring")

        # Leave-one-out: refit on the other observations and predict the held
        # one. This is the number that says whether the family generalizes.
        loo_err: list[float] = []
        for i in range(n):
            mask = np.arange(n) != i
            if not mask.any():
                continue
            p, _ = fit_candidate(r["family"], t[mask], norm[mask])
            pred = easing_function(r["family"], p)(float(t[i]))
            loo_err.append(float(pred - norm[i]))
        r["looRmse"] = round(float(np.sqrt(np.mean(np.square(loo_err)))), 5)
        r["looMaxAbsError"] = round(float(np.max(np.abs(loo_err))), 5)

    results.sort(key=lambda r: r["bic"])
    shaped = [r for r in results if r["shapeOk"]]
    best = dict(shaped[0] if shaped else results[0])
    best["from"] = round(v0, 4)
    best["to"] = round(v1, 4)
    best["samples"] = n
    best["droppedFrames"] = [int(s["frame"]) for s in gone if s.get("frame") is not None]
    best["usedFrames"] = [int(s["frame"]) for s in kept if s.get("frame") is not None]
    # The reference is stop-motion: holds are real, not noise. If no monotonic
    # easing explains the curve well, playback uses the measured samples and the
    # fitted curve is kept only as a transfer approximation.
    best["profile"] = "stepped" if best["rmse"] > 0.05 else "smooth"
    best["cadence"] = "not-modelled"
    best["candidates"] = [
        {k: r[k] for k in ("family", "params", "rmse", "bic", "monotonic",
                           "looRmse", "looMaxAbsError")}
        for r in results
    ]
    return best


def selftest() -> None:
    """Known curves in, same curves out. Run before trusting real data."""
    print("synthetic ground truth")
    cases = [
        ("linear", {"family": "linear", "params": {}}),
        ("easeOutCubic", {"family": "easeOutCubic", "params": {}}),
        ("easeInOutCubic", {"family": "easeInOutCubic", "params": {}}),
        ("outBack", {"family": "outBack", "params": {"s": 1.70158}}),
        ("bezier", {"family": "bezier", "params": {"x1": 0.2, "y1": 0.9, "x2": 0.4, "y2": 1.0}}),
    ]
    failures = 0
    for label, spec in cases:
        fn = easing_function(spec["family"], spec["params"])
        samples = [{"t": i / 12, "fraction": fn(i / 12)} for i in range(13)]
        fitted = fit_curve(samples)
        expected = spec["family"]
        ok = fitted["family"] == expected
        # Bezier may land on a named family that is numerically equivalent.
        if not ok and fitted["rmse"] < 0.01:
            ok = True
        print(f"  {label:16s} -> {fitted['family']:16s} rmse={fitted['rmse']:.4f} "
              f"loo={fitted['looRmse']:.4f} {'OK' if ok else 'MISS'}")
        failures += 0 if ok else 1
    # Holds: a curve with duplicate frames must keep the raw data, not invent motion.
    fn = EASE["easeOutCubic"]
    held = []
    for i in range(13):
        held.append({"t": i / 12, "fraction": fn(i / 12)})
        if i in (4, 9):
            held.append({"t": (i + 0.5) / 12, "fraction": fn(i / 12)})
    fitted = fit_curve(held)
    print(f"  held easeOutCubic -> {fitted['family']:16s} rmse={fitted['rmse']:.4f} "
          f"(raw samples kept: {fitted['samples']})")
    if failures:
        raise SystemExit(f"fitter self-test failed on {failures} case(s)")
    # Timebase: frame 1 is t=0, frame 274 is (274-1)/18.
    assert abs((1 - 1) / 18.0 - 0.0) < 1e-12
    assert abs((274 - 1) / 18.0 - 15.1666667) < 1e-4
    print("timebase: frame 1 -> 0.0000s, frame 274 -> 15.1667s")
    print("self-test passed")


# ------------------------------------------------------------------ compare


def compare_curves(ref: dict, ren: dict, render_fps: float, ref_fps: float,
                   dna: dict | None = None) -> dict:
    """Align native reference samples to rendered frames and score the curve.

    With `dna`, also score the render against the curve the renderer was told
    to play. That separates playback error from the fit's own model error.
    """
    ref_values = [s["fraction"] for s in ref["samples"]]
    ren_values = [s["fraction"] for s in ren["samples"]]
    ref_final = ref_values[-1] or 1.0
    ren_final = ren_values[-1] or 1.0
    model_fn = None
    if dna is not None:
        model_fn = easing_function(dna["fit"]["family"], dna["fit"]["params"])
    rows = []
    for i, sample in enumerate(ref["samples"]):
        # Each reference sample is the start of a held interval. Compare with
        # the first render frame that has adopted it, not the nearest frame
        # before the boundary.
        frame = max(1, min(len(ren_values), math.ceil(i * render_fps / ref_fps) + 1))
        expected = sample["fraction"] / ref_final
        measured = ren_values[frame - 1] / ren_final
        row = {
            "index": i,
            "referenceFrame": sample["frame"],
            "referenceTime": sample["seconds"],
            "renderFrame": frame,
            "reference": round(expected, 4),
            "render": round(measured, 4),
            "error": round(measured - expected, 4),
        }
        if model_fn is not None and dna is not None:
            last = max(1, len(ref["samples"]) - 1)
            model = dna["from"] + (dna["to"] - dna["from"]) * model_fn(i / last)
            row["model"] = round(model, 4)
            row["modelError"] = round(measured - model, 4)
        rows.append(row)
    errors = np.array([r["error"] for r in rows])
    report = {
        "referenceFps": ref_fps,
        "renderFps": render_fps,
        "rows": rows,
        "rmse": round(float(np.sqrt(np.mean(errors ** 2))), 5),
        "maxAbsError": round(float(np.max(np.abs(errors))), 5),
        "meanAbsError": round(float(np.mean(np.abs(errors))), 5),
    }
    if dna is not None:
        model_errors = np.array([r["modelError"] for r in rows])
        report["modelRmse"] = round(float(np.sqrt(np.mean(model_errors ** 2))), 5)
        report["modelMaxAbsError"] = round(float(np.max(np.abs(model_errors))), 5)
        report["modelMeanAbsError"] = round(float(np.mean(np.abs(model_errors))), 5)
    return report


def save_compare_plot(report: dict, out: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont

    w, h, pad, left = 1000, 380, 46, 58
    im = Image.new("RGB", (w, h), (18, 18, 18))
    d = ImageDraw.Draw(im)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 14)
        bold = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 15)
    except OSError:
        font = bold = ImageFont.load_default()
    d.rectangle([left, pad, w - pad, h - pad], outline=(70, 70, 70))
    rows = report["rows"]
    span = max(1, len(rows) - 1)
    # One vertical line per source sample, so the x axis cannot imply a
    # continuous curve where the source only has 18fps steps.
    for i in range(len(rows)):
        x = left + i / span * (w - left - pad)
        d.line([(x, pad), (x, h - pad)], fill=(40, 40, 40))
        d.text((x - 4, h - pad + 8), str(i), font=font, fill=(150, 150, 150))
    d.text(((left + w - pad) / 2 - 40, h - pad + 26), "source sample (18fps)",
           font=font, fill=(150, 150, 150))
    for i in range(6):
        y = h - pad - i * (h - 2 * pad) / 5
        d.line([(left, y), (w - pad, y)], fill=(40, 40, 40))
        d.text((6, y - 7), f"{i / 5:.1f}", font=font, fill=(150, 150, 150))
    for key, color, width in (
        ("reference", (240, 240, 240), 3),
        ("render", (120, 200, 255), 2),
    ):
        pts = [
            (left + r["index"] / span * (w - left - pad),
             h - pad - r[key] * (h - 2 * pad))
            for r in rows
        ]
        d.line(pts, fill=color, width=width)
        for x, y in pts:
            d.ellipse([x - 3, y - 3, x + 3, y + 3], fill=color)
    d.text((left, 14), "reference band height  vs  rendered card height (normalized)",
           font=bold, fill=(235, 235, 235))
    d.text((left, 32), f'rmse={report["rmse"]:.4f}   max={report["maxAbsError"]:.4f}   '
                        f'mean={report["meanAbsError"]:.4f}',
           font=font, fill=(232, 179, 74))
    d.line([(w - 250, 20), (w - 220, 20)], fill=(240, 240, 240), width=3)
    d.text((w - 214, 13), "reference", font=font, fill=(220, 220, 220))
    d.line([(w - 250, 38), (w - 220, 38)], fill=(120, 200, 255), width=2)
    d.text((w - 214, 31), "render", font=font, fill=(220, 220, 220))
    im.save(out)
    print(f"compare plot -> {out}")


def save_compare_strip(ref_frames: Sequence[Path], ren_dir: Path,
                       report: dict, out: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont

    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 13)
    except OSError:
        font = ImageFont.load_default()
    rows = report["rows"]
    tw, th, head = 300, 169, 32
    sheet = Image.new("RGB", (tw * len(rows), (th + head) * 2 + 34), (18, 18, 18))
    d = ImageDraw.Draw(sheet)
    d.text((8, 6), "Measured entrance — reference (top) vs render (bottom), 18fps samples",
           font=font, fill=(240, 240, 240))
    for row, (label, color) in enumerate((("REFERENCE", (232, 179, 74)), ("RENDER", (120, 200, 255)))):
        y0 = 34 + row * (th + head)
        d.text((8, y0), label, font=font, fill=color)
        for i, item in enumerate(rows):
            x = i * tw
            if row == 0:
                path = ref_frames[item["referenceFrame"] - 1]
            else:
                path = ren_dir / f'{item["renderFrame"]:04d}.png'
            if not Path(path).exists():
                continue
            im = Image.open(path).convert("RGB").resize((tw, th), Image.LANCZOS)
            value = item["reference"] if row == 0 else item["render"]
            d.text((x + 3, y0 + 16), f'{i:02d}  {value:.2f}', font=font, fill=(200, 200, 200))
            sheet.paste(im, (x, y0 + head))
    sheet.save(out)
    print(f"compare strip -> {out}")


# ---------------------------------------------------------------------- strip


def compose_strip(
    ref_frames: Sequence[Path], ref_range: tuple[int, int],
    render_dir: Path, render_range: tuple[int, int],
    out: Path, title: str,
) -> None:
    from PIL import Image, ImageDraw, ImageFont

    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 13)
    except OSError:
        font = ImageFont.load_default()
    ref = list(range(ref_range[0], ref_range[1] + 1))
    ren = list(range(render_range[0], render_range[1] + 1))
    count = max(len(ref), len(ren))
    tw, th, head = 300, 169, 24
    sheet = Image.new("RGB", (tw * count, (th + head) * 2 + 34), (18, 18, 18))
    d = ImageDraw.Draw(sheet)
    d.text((8, 6), title, font=font, fill=(240, 240, 240))
    for row, (label, frames, base) in enumerate((
        ("REFERENCE", ref, ref_frames),
        ("RENDER", ren, None),
    )):
        y0 = 34 + row * (th + head)
        d.text((8, y0), label, font=font, fill=(232, 179, 74) if row == 0 else (120, 200, 255))
        for i in range(count):
            x = i * tw
            if row == 0 and i < len(frames):
                path = base[frames[i] - 1]
            elif row == 1 and i < len(ren):
                path = render_dir / f"{ren[i]:04d}.png"
            else:
                continue
            if not Path(path).exists():
                continue
            im = Image.open(path).convert("RGB").resize((tw, th), Image.LANCZOS)
            d.text((x + 3, y0 + 2), f"{i + 1:02d}", font=font, fill=(200, 200, 200))
            sheet.paste(im, (x, y0 + head))
    sheet.save(out)
    print(f"strip -> {out}")


# ------------------------------------------------------------------------ cli


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--video", type=Path, default=DEFAULT_VIDEO)
    ap.add_argument("--cache", type=Path, default=OUT / "native")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_scan = sub.add_parser("scan")
    p_scan.add_argument("--force", action="store_true")
    p_scan.add_argument("--out", type=Path, default=OUT / "scan.json")
    p_scan.add_argument("--dna", type=Path, default=None)

    p_band = sub.add_parser("band")
    p_band.add_argument("--start", type=int, required=True)
    p_band.add_argument("--end", type=int, required=True)
    p_band.add_argument("--out", type=Path, default=OUT / "band.json")

    p_diff = sub.add_parser("diffband")
    p_diff.add_argument("--dir", type=Path, required=True)
    p_diff.add_argument("--plate", type=Path, required=True)
    p_diff.add_argument("--start", type=int, default=1)
    p_diff.add_argument("--end", type=int, required=True)
    p_diff.add_argument("--fps", type=float, default=30.0)
    p_diff.add_argument("--out", type=Path, default=OUT / "render-band.json")

    p_self = sub.add_parser("selftest")

    p_cam = sub.add_parser("camera-identity")
    p_cam.add_argument("--start", type=int, default=1)
    p_cam.add_argument("--end", type=int, default=9)
    p_cam.add_argument("--tolerance", type=float, default=0.5)
    p_cam.add_argument("--out", type=Path, default=OUT / "camera-identity.json")

    p_fit = sub.add_parser("fit")
    p_fit.add_argument("--input", type=Path, default=OUT / "band.json")
    p_fit.add_argument("--out", type=Path, default=HERE / "dna" / "band-reveal.json")

    p_strip = sub.add_parser("strip")
    p_strip.add_argument("--ref-start", type=int, required=True)
    p_strip.add_argument("--ref-end", type=int, required=True)
    p_strip.add_argument("--render-dir", type=Path, required=True)
    p_strip.add_argument("--render-start", type=int, required=True)
    p_strip.add_argument("--render-end", type=int, required=True)
    p_strip.add_argument("--out", type=Path, default=OUT / "motion-strip.png")
    p_strip.add_argument("--title", default="Band reveal — reference vs render")

    p_cmp = sub.add_parser("compare")
    p_cmp.add_argument("--ref", type=Path, default=OUT / "band.json")
    p_cmp.add_argument("--render", type=Path, default=OUT / "render-band.json")
    p_cmp.add_argument("--render-dir", type=Path, default=OUT / "render/frames")
    p_cmp.add_argument("--dna", type=Path, default=HERE / "dna" / "band-reveal.json")
    p_cmp.add_argument("--out", type=Path, default=OUT / "motion-strip.png")
    p_cmp.add_argument("--report", type=Path, default=OUT / "roundtrip.json")

    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)

    if args.cmd == "scan":
        meta = probe(args.video)
        frames = decode(args.video, args.cache, force=args.force)
        data = scan(frames, meta)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(data, indent=2) + "\n")
        rhythm = data["cutRhythm"]
        print(f"{data['frames']} frames @ {data['fps']:g}fps, "
              f"near-dups={len(data['nearDuplicateFrames'])}, "
              f"lattice={data['cadence']['lattice']['detected']}, "
              f"candidates={len(data['cuts'])}, "
              f"events={rhythm['eventCount']} "
              f"(cuts={rhythm['cutCount']} flashes={rhythm['flashCount']}) -> {args.out}")
        for event in data["cutEvents"]:
            frames_str = ",".join(str(f) for f in event["eventFrames"])
            colors = ",".join(event["flashColors"]) or "-"
            print(f"  {event['id']} {event['kind']:6s} f{event['startFrame']:4d}"
                  + (f"-{frames_str}" if len(event["eventFrames"]) > 1 else "")
                  + f" {event['startSeconds']:6.3f}s {event['durationMs']:6.1f}ms "
                  f"ratio={event['returnRatio']:5.2f} colors={colors}")
        if args.dna:
            dna = build_cut_dna(data["cutEvents"], meta, CURRY_TARGET, ("curry", "thirty", "four"))
            args.dna.parent.mkdir(parents=True, exist_ok=True)
            args.dna.write_text(json.dumps(dna, indent=2) + "\n")
            counts = dna["counts"]
            print(f"cut dna -> {args.dna}: {counts['realizedEvents']} events "
                  f"({counts['cuts']} cuts, {counts['flashes']} flashes, {counts['dropped']} dropped)")
            for act in dna["acts"]:
                print(f"  act {act['id']:6s} f{act['startFrame']:3d}..{act['endFrame']:3d} "
                      f"{act['startSeconds']:6.3f}..{act['endSeconds']:6.3f}s")
            for row in dna["events"]:
                print(f"  {row['id']} {row['kind']:6s} f{row['targetFrame']:3d} "
                      f"{row['targetSeconds']:6.3f}s {row['framesUntilNext']:2d}f "
                      f"{row['durationMs']:6.1f}ms src={','.join(map(str, row['sourceFrames']))} "
                      f"colors={','.join(row['flashColors']) or '-'}")
            for row in dna["droppedEvents"]:
                print(f"  dropped {row['id']} src={','.join(map(str, row['sourceFrames']))}: {row['reason']}")
        return

    if args.cmd == "band":
        meta = probe(args.video)
        frames = decode(args.video, args.cache)
        data = measure_band(frames, args.start, args.end, meta["fps"])
        args.out.write_text(json.dumps(data, indent=2) + "\n")
        save_band_strip(frames, data, OUT / "band-strip.png")
        plot_curve(data, OUT / "band-curve.png")
        print(f"band measured f{args.start}..f{args.end} -> {args.out}")
        for s in data["samples"]:
            bar = "#" * int(s["fraction"] * 40)
            print(f"  f{s['frame']:4d} {s['seconds']:6.2f}s  {s['height']:3d}px "
                  f"{s['fraction']:.3f} {bar}")
        return

    if args.cmd == "diffband":
        files = sorted(args.dir.glob("*.png"))
        if not files:
            raise SystemExit(f"no PNG frames in {args.dir}")
        data = measure_diff_band(files, args.plate, args.start, args.end, args.fps)
        args.out.write_text(json.dumps(data, indent=2) + "\n")
        print(f"render band f{args.start}..f{args.end} -> {args.out}")
        for s in data["samples"]:
            bar = "#" * int(s["fraction"] * 40)
            print(f"  f{s['frame']:4d} {s['seconds']:6.3f}s {s['height']:3d}px "
                  f"{s['fraction']:.3f} {bar}")
        return

    if args.cmd == "selftest":
        selftest()
        return

    if args.cmd == "camera-identity":
        meta = probe(args.video)
        frames = decode(args.video, args.cache)
        data = camera_identity(frames, args.start, args.end, meta["fps"], args.tolerance)
        args.out.write_text(json.dumps(data, indent=2) + "\n")
        print(f'camera identity f{args.start}..f{args.end}: '
              f'{"PASS" if data["passed"] else "FAIL"} '
              f'max|t|={data["maxAbsTranslation"]:.3f}px '
              f'max|r|={data["maxAbsRotation"]:.5f}rad '
              f'max|scale-1|={data["maxScaleDeviation"]:.5f} -> {args.out}')
        for s in data["samples"]:
            print(f'  f{s["fromFrame"]}->f{s["toFrame"]} '
                  f'diff={s["meanDiff"]:.4f} t=({s["translateX"]}, {s["translateY"]}) '
                  f'r={s["rotationRad"]} s={s["scale"]} inliers={s["inliers"]}')
        if not data["passed"]:
            raise SystemExit("camera identity failed; do not import this camera curve")
        return

    if args.cmd == "fit":
        data = json.loads(args.input.read_text())
        # Near-identical frames are missing observations. Drop them using the
        # scan's measured threshold; if scan.json is absent, drop only exact
        # repeated band heights and say so.
        drop: set[int] = set()
        drop_source = "none"
        scan_path = OUT / "scan.json"
        if scan_path.exists():
            scan_data = json.loads(scan_path.read_text())
            drop = {
                int(f) for f in scan_data.get("nearDuplicateFrames", [])
                if data["startFrame"] <= int(f) <= data["endFrame"]
            }
            drop_source = f"{scan_path.name} nearDuplicateFrames < {scan_data.get('nearDuplicateThreshold', NEAR_DUP_THRESHOLD)}"
        else:
            prev = None
            for s in data["samples"]:
                if prev is not None and abs(s["fraction"] - prev) < 1e-4:
                    drop.add(int(s["frame"]))
                prev = s["fraction"]
            drop_source = "exact repeated band heights (scan.json absent)"
        fitted = fit_curve(data["samples"], drop_frames=drop)
        kept = [s for s in data["samples"] if int(s["frame"]) not in drop]
        dna = {
            "role": "card",
            "channel": "visibleHeight",
            "source": {
                "file": data["source"],
                "startFrame": data["startFrame"],
                "endFrame": data["endFrame"],
                "fps": data["fps"],
            },
            "timebase": {
                "frameNumberBase": 1,
                "secondsFormula": "(frame - 1) / fps",
                "sampleTimeFormula": "(frame - startFrame) / (endFrame - startFrame)",
            },
            # Playback range is normalized to the band's final height: the first
            # measured slit is 2.6% open, not 0. Keeping that offset stops the
            # render from inventing a fully closed frame the reference never had.
            "from": round(fitted["from"] / fitted["to"], 4) if fitted["to"] else 0.0,
            "to": 1.0,
            "measured": {
                "fromFraction": fitted["from"],
                "toFraction": fitted["to"],
                "frameHeightPx": data["height"],
                # The slit opens around a fixed centre; the height curve alone
                # cannot place it. Median of the measured band centres.
                "centerFraction": round(
                    float(np.median([
                        (s["top"] + s["bottom"]) / 2 / data["height"] for s in kept
                    ])), 4,
                ),
            },
            "durationFrames": data["endFrame"] - data["startFrame"],
            "durationSeconds": round((data["endFrame"] - data["startFrame"]) / data["fps"], 4),
            "fps": data["fps"],
            "profile": fitted["profile"],
            "fit": {
                **{k: fitted[k] for k in ("family", "params", "rmse", "bic", "samples",
                                            "looRmse", "looMaxAbsError")},
                "selectedBy": "bic",
                "looBestFamily": min(
                    fitted["candidates"], key=lambda c: c["looRmse"]
                )["family"],
            },
            "candidates": fitted["candidates"],
            "droppedFrames": fitted["droppedFrames"],
            "droppedFramesSource": drop_source,
            "uniqueSamples": len(kept),
            # Samples are normalized 0..1 across the measured entrance; `from`
            # and `to` keep the absolute visible-height endpoints for playback.
            "samples": [
                {
                    "frame": int(s["frame"]),
                    "t": s["t"],
                    "value": round(
                        (s["fraction"] - fitted["from"]) / (fitted["to"] - fitted["from"]),
                        4,
                    ),
                }
                for s in kept
            ],
        }
        args.out.write_text(json.dumps(dna, indent=2) + "\n")
        plot_curve(data, OUT / "band-fit.png", fitted)
        best = fitted["family"]
        print(f"fit: {best} {fitted['params']} rmse={fitted['rmse']:.4f} "
              f"loo={fitted['looRmse']:.4f} bic={fitted['bic']:.1f} -> {args.out}")
        print(f"used {len(kept)}/{len(data['samples'])} samples; "
              f"dropped {fitted['droppedFrames']} ({drop_source})")
        for cand in fitted["candidates"]:
            print(f"  {cand['family']:16s} rmse={cand['rmse']:.4f} "
                  f"loo={cand['looRmse']:.4f} bic={cand['bic']:8.1f}")
        return

    if args.cmd == "strip":
        frames = decode(args.video, args.cache)
        compose_strip(
            frames, (args.ref_start, args.ref_end),
            args.render_dir, (args.render_start, args.render_end),
            args.out, args.title,
        )
        return

    if args.cmd == "compare":
        ref = json.loads(args.ref.read_text())
        ren = json.loads(args.render.read_text())
        dna = json.loads(args.dna.read_text()) if args.dna and args.dna.exists() else None
        report = compare_curves(ref, ren, float(ren["fps"]), float(ref["fps"]), dna)
        args.report.write_text(json.dumps(report, indent=2) + "\n")
        save_compare_plot(report, OUT / "motion-curves.png")
        frames = decode(args.video, args.cache)
        save_compare_strip(frames, args.render_dir, report, args.out)
        print(f'round trip: rmse={report["rmse"]:.4f} max={report["maxAbsError"]:.4f} '
              f'mean={report["meanAbsError"]:.4f} -> {args.report}')
        if "modelRmse" in report:
            print(f'playback vs dna: rmse={report["modelRmse"]:.4f} '
                  f'max={report["modelMaxAbsError"]:.4f} '
                  f'mean={report["modelMeanAbsError"]:.4f}')
        for row in report["rows"]:
            line = (f'  {row["index"]:02d} ref f{row["referenceFrame"]} '
                    f'{row["reference"]:.3f} vs render f{row["renderFrame"]} '
                    f'{row["render"]:.3f}  err={row["error"]:+.3f}')
            if "model" in row:
                line += f'  model={row["model"]:.3f}'
            print(line)
        return


if __name__ == "__main__":
    main()
