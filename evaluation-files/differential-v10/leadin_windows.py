#!/usr/bin/env python3
"""Score concrete 7.107s lead-in windows against the reference lead-in slot."""
from __future__ import annotations

import os
import sys
import tempfile

sys.path.insert(0, "/Users/hamza/Desktop/k.o.v.e/packages/python-engine/src")
sys.path.insert(0, "/Users/hamza/Desktop/k.o.v.e/evaluation-files/differential-v10")

import numpy as np

from leadin_match import (  # noqa: E402
    CUTS, LEAD_IN_END, REFERENCE, SOURCE_POOL, duration_of, scene_cuts,
    signature_for_lead_in, signature_for_slot, signature_for_shot,
    Shot,
)
from kove_engine.shot_matching import PoolStats, cosine_distance  # noqa: E402


def main() -> int:
    tmpdir = tempfile.mkdtemp(prefix="kove-leadin-window-")
    shots: list[Shot] = []
    for src in SOURCE_POOL:
        dur = duration_of(src)
        cuts = scene_cuts(src)
        bounds = [0.0] + cuts + [dur]
        for a, b in zip(bounds, bounds[1:]):
            if b - a < 0.15:
                continue
            shots.append(Shot(src, a, b, signature_for_shot(src, a, b, tmpdir)))

    slot_sigs = [signature_for_slot(REFERENCE, t, tmpdir) for t in CUTS]
    lead_sig = signature_for_lead_in(REFERENCE, LEAD_IN_END, tmpdir)
    all_raw = [s.signature.raw_vector() for s in shots] + [
        s.raw_vector() for s in slot_sigs
    ] + [lead_sig.raw_vector()]
    stats = PoolStats.from_raw_vectors(all_raw)
    lead_vec = lead_sig.normalized_vector(stats)

    rows = []
    for s in shots:
        if s.duration >= LEAD_IN_END:
            end = s.start_s + LEAD_IN_END
            win = signature_for_shot(s.source_file, s.start_s, end, tmpdir)
            d = cosine_distance(win.normalized_vector(stats), lead_vec)
            rows.append((d, s, s.start_s, end, "window"))
        elif s.duration >= LEAD_IN_END - 1.0:
            d = cosine_distance(s.signature.normalized_vector(stats), lead_vec)
            rows.append((d, s, s.start_s, s.end_s, f"short {s.duration:.2f}s"))
    # also score the two best short raw matches in full
    for target in ((100.17, 103.70), (109.01, 109.61)):
        for s in shots:
            if abs(s.start_s - target[0]) < 0.01 and abs(s.end_s - target[1]) < 0.01:
                d = cosine_distance(s.signature.normalized_vector(stats), lead_vec)
                rows.append((d, s, s.start_s, s.end_s, f"short {s.duration:.2f}s"))

    rows.sort(key=lambda r: r[0])
    print(f"{'dist':>7}  {'source':12s} {'window':>17}  {'kind':>14}")
    print("-" * 60)
    for d, s, a, b, kind in rows:
        name = "High Quality" if "High Quality" in s.source_file else "IGNITES"
        print(f"{d:7.4f}  {name:12s} {a:8.2f}-{b:8.2f}  {kind:>14}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
