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
  - nearest reference cut is within ±anchor_tolerance_s, OR
  - nearest musical onset is within ±anchor_tolerance_s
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


def suppress_orphans(
    cuts: list[dict],
    reference_cuts: list[dict],
    musical_onsets: Optional[list[float]] = None,
    anchor_tolerance_s: float = 0.4,
) -> tuple[list[dict], list[dict]]:
    """Return (kept_cuts, dropped_cuts).

    A cut is kept iff its nearest reference cut is within ±anchor_tolerance_s
    OR its nearest musical onset is within ±anchor_tolerance_s. Dropped cuts
    are returned separately for evidence; they are never reclassified.
    """
    onsets = list(musical_onsets or [])
    ref_times = [float(c["time_s"]) for c in reference_cuts if "time_s" in c]

    kept: list[dict] = []
    dropped: list[dict] = []

    for cut in cuts:
        cut_time = float(cut.get("time_s", cut.get("time", 0.0)))
        ref_offset = _nearest_offset(cut_time, ref_times)
        onset_offset = _nearest_offset(cut_time, onsets)

        nearest = min(
            (o for o in (ref_offset, onset_offset) if o is not None),
            default=None,
        )
        if nearest is None or nearest <= anchor_tolerance_s:
            kept.append(cut)
        else:
            dropped.append(cut)

    return kept, dropped
