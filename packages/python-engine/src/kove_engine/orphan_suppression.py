"""Orphan cut suppression for reference-directed editing.

Drops render cuts that have no anchor: no reference cut within ±anchor_tolerance_s
and no musical onset within ±anchor_tolerance_s. Dropped cuts are returned
separately for evidence, never reclassified. This is Phase 3 of the cut-placement
track.

Interface:

    kept, dropped = suppress_orphans(
        cuts, reference_cuts, musical_onsets=None, anchor_tolerance_s=0.4
    )

A cut is kept iff:
  - nearest reference cut is within ±anchor_tolerance_s, AND that reference cut
    has not already accepted K cuts (K = number of reference cuts within
    ±anchor_tolerance_s of that reference cut's own timestamp, min 1), OR
  - nearest musical onset is within ±anchor_tolerance_s

Processing is greedy by closest offset: cuts closest to their reference anchor
win the limited K slots first. Excess anchors are dropped, never reclassified.

This density cap prevents N render cuts from anchoring to a single reference
cut — the manufactured-burst failure mode where a render cuts four times at
one reference anchor while the reference cuts once.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class Cut:
    time_s: float
    type: str
    confidence: Optional[float] = None


def _nearest_offset(target: float, anchors: list[float]) -> Optional[float]:
    if not anchors:
        return None
    return min(abs(target - a) for a in anchors)


def _k_for_ref(ref_time: float, ref_times: list[float], tolerance: float) -> int:
    """Number of reference cuts this reference cut may anchor (min 1)."""
    nearby = sum(1 for other in ref_times if other != ref_time and abs(other - ref_time) <= tolerance)
    return max(1, nearby + 1)


def suppress_orphans(
    cuts: list[dict],
    reference_cuts: list[dict],
    musical_onsets: Optional[list[float]] = None,
    anchor_tolerance_s: float = 0.4,
) -> tuple[list[dict], list[dict]]:
    """Return (kept_cuts, dropped_cuts).

    A cut is kept iff its nearest reference cut is within ±anchor_tolerance_s
    AND that reference cut has not already accepted K cuts, OR its nearest
    musical onset is within ±anchor_tolerance_s. Dropped cuts are returned
    separately for evidence; they are never reclassified.

    Greedy by closest offset to the reference anchor: closest wins first.
    """
    onsets = list(musical_onsets or [])
    ref_times = [float(c["time_s"]) for c in reference_cuts if "time_s" in c]

    # Pre-compute K per reference cut index.
    k_per_ref = [_k_for_ref(rt, ref_times, anchor_tolerance_s) for rt in ref_times]
    ref_usage = [0] * len(ref_times)

    # Build per-cut anchor info.
    cut_info: list[dict] = []
    for cut in cuts:
        cut_time = float(cut.get("time_s", cut.get("time", 0.0)))

        nearest_ref_idx: Optional[int] = None
        nearest_ref_offset: Optional[float] = None
        for i, rt in enumerate(ref_times):
            offset = abs(cut_time - rt)
            if offset <= anchor_tolerance_s:
                if nearest_ref_offset is None or offset < nearest_ref_offset:
                    nearest_ref_offset = offset
                    nearest_ref_idx = i

        nearest_onset_offset = _nearest_offset(cut_time, onsets)

        cut_info.append(
            {
                "cut": cut,
                "time": cut_time,
                "nearest_ref_idx": nearest_ref_idx,
                "nearest_ref_offset": nearest_ref_offset,
                "nearest_onset_offset": nearest_onset_offset,
            }
        )

    # Greedy: cuts anchored to a reference cut (sorted by closest offset first)
    # get priority for the limited K slots. Onset-only and unanchored cuts
    # are processed last.
    def sort_key(info: dict) -> tuple[int, float]:
        if info["nearest_ref_offset"] is not None:
            return (0, info["nearest_ref_offset"])
        if info["nearest_onset_offset"] is not None:
            return (1, info["nearest_onset_offset"])
        return (2, float("inf"))

    cut_info.sort(key=sort_key)

    kept: list[dict] = []
    dropped: list[dict] = []

    for info in cut_info:
        cut = info["cut"]

        # Try reference anchor first (subject to K density cap).
        if info["nearest_ref_idx"] is not None:
            ref_idx = info["nearest_ref_idx"]
            if ref_usage[ref_idx] < k_per_ref[ref_idx]:
                ref_usage[ref_idx] += 1
                kept.append(cut)
                continue

        # Fall back to onset anchor (independent of K cap).
        if (
            info["nearest_onset_offset"] is not None
            and info["nearest_onset_offset"] <= anchor_tolerance_s
        ):
            kept.append(cut)
            continue

        dropped.append(cut)

    return kept, dropped
