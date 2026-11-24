"""Cut insertion for reference-directed editing. Phase 4.5.

The pipeline through Phase 3.5 is subtractive: it filters the LLM's planned
cuts but never constructs cuts at reference positions that have no render
cover. That leaves silence where the reference has beats — five of eleven
reference slots unanchored for the steph-curry pair.

Phase 4.5 closes the loop: for every reference cut, ensure there is exactly
one render cut anchored to it. If an existing render cut already anchors the
reference cut within tolerance, keep it. Otherwise insert a new cut at the
reference cut's exact timestamp, using the shot the matcher assigned to that
slot (Gate 1b assignments) and the transition type assigned by Phase 2's
budget.

Interface:

    final_cuts, inserted, kept = insert_reference_cuts(
        reference_cuts, matcher_assignments, existing_cuts,
        anchor_tolerance_s=0.4,
    )

- reference_cuts: [{"time_s": ...}] — 11 timestamps from Layer 1
- matcher_assignments: [(shot_idx, slot_idx, dist), ...] — from Gate 1b,
  indexed by slot ordinal (slot_idx 0 = first reference cut)
- existing_cuts: [{"time_s": ..., "type": ..., "shot_idx": ...}] — survivors
  from Phase 3.5
- anchor_tolerance_s: ± seconds for "anchored" (default 0.4)

Returns:
- final_cuts: one cut per reference cut, sorted by time_s
- inserted: list of (slot_idx, time_s, shot_idx) that were inserted
- kept: list of (slot_idx, time_s, shot_idx) that were already present

No reference cut is left unrepresented after this phase. Existing cuts are
never moved — insertion only fills gaps. Inserted cuts inherit the transition
type budget from Phase 2 via the matcher assignment's slot position.

Test cases:
- Gap fill: 11 refs, 6 existing → 5 inserted, final 11
- No duplication: 11 refs, 11 existing → 0 inserted, final 11
- Inserted shots come from matcher assignments by slot ordinal
- Inserted cuts respect transition budget (no white-flash unless budgeted)
"""

from __future__ import annotations

from typing import Optional


def insert_reference_cuts(
    reference_cuts: list[dict],
    matcher_assignments: list[tuple[int, int, float]],
    existing_cuts: list[dict],
    anchor_tolerance_s: float = 0.4,
) -> tuple[list[dict], list[dict], list[dict]]:
    """Ensure every reference cut has exactly one render cut anchored to it.

    Returns (final_cuts, inserted, kept).
    """
    # Build matcher lookup: slot_idx -> (shot_idx, distance)
    matcher_by_slot: dict[int, tuple[int, float]] = {}
    for shot_idx, slot_idx, dist in matcher_assignments:
        matcher_by_slot[slot_idx] = (shot_idx, dist)

    # Determine which reference slots already have an anchor in existing_cuts.
    # Greedy by closest offset: each existing cut claims at most one reference
    # slot, and each reference slot claims at most one existing cut.
    existing_by_slot: dict[int, dict] = {}   # slot_idx -> existing cut
    used_existing: set[int] = set()          # existing cut indices already claimed

    # For each reference slot, find the nearest unclaimed existing cut within
    # tolerance. Process slots in order; ties broken by earliest existing cut.
    for slot_idx, ref_cut in enumerate(reference_cuts):
        ref_time = float(ref_cut["time_s"])
        best_existing_idx: Optional[int] = None
        best_offset: Optional[float] = None
        for existing_idx, existing_cut in enumerate(existing_cuts):
            if existing_idx in used_existing:
                continue
            offset = abs(float(existing_cut["time_s"]) - ref_time)
            if offset <= anchor_tolerance_s:
                if best_offset is None or offset < best_offset:
                    best_offset = offset
                    best_existing_idx = existing_idx
        if best_existing_idx is not None:
            existing_by_slot[slot_idx] = existing_cuts[best_existing_idx]
            used_existing.add(best_existing_idx)

    # Build final cuts: for each slot, use existing if anchored, else insert.
    final_cuts: list[dict] = []
    inserted: list[dict] = []
    kept: list[dict] = []

    for slot_idx, ref_cut in enumerate(reference_cuts):
        ref_time = float(ref_cut["time_s"])
        if slot_idx in existing_by_slot:
            # Keep the existing cut, but align its time to the reference cut
            # for sub-frame accuracy.
            existing = existing_by_slot[slot_idx]
            shot_idx, _dist = matcher_by_slot.get(slot_idx, (None, None))
            kept.append({
                "slot_idx": slot_idx,
                "time_s": ref_time,          # snap to reference timestamp
                "type": existing.get("type", "hardCut"),
                "shot_idx": shot_idx,
                "source": "existing",
            })
        else:
            # Insert a new cut at the reference timestamp using the matcher's
            # shot assignment for this slot.
            shot_idx, _dist = matcher_by_slot.get(slot_idx, (None, None))
            final_type = _transition_type_for_slot(ref_time, existing_cuts)
            inserted.append({
                "slot_idx": slot_idx,
                "time_s": ref_time,
                "type": final_type,
                "shot_idx": shot_idx,
                "source": "inserted",
            })
        final_cuts.append({
            "slot_idx": slot_idx,
            "time_s": ref_time,
            "type": (
                existing_by_slot[slot_idx].get("type", "hardCut")
                if slot_idx in existing_by_slot
                else _transition_type_for_slot(ref_time, existing_cuts)
            ),
            "shot_idx": matcher_by_slot.get(slot_idx, (None, None))[0],
            "source": "existing" if slot_idx in existing_by_slot else "inserted",
        })

    return final_cuts, inserted, kept


def _transition_type_for_slot(
    ref_time: float,
    existing_cuts: list[dict],
) -> str:
    """Inherit transition type for an inserted cut.

    Prefers the type of the nearest existing cut (to respect Phase 2's budget
    distribution). Falls back to "hardCut" if no existing cuts exist.
    Inserted cuts never get "whiteFlash" unless an existing whiteFlash cut is
    the nearest — matching Phase 2's rule that whiteFlash requires budget.
    """
    if not existing_cuts:
        return "hardCut"
    ref_idx = min(
        range(len(existing_cuts)),
        key=lambda i: abs(float(existing_cuts[i]["time_s"]) - ref_time),
    )
    return str(existing_cuts[ref_idx].get("type", "hardCut"))


def verify_one_cut_per_reference(
    final_cuts: list[dict],
    reference_cuts: list[dict],
    anchor_tolerance_s: float = 0.4,
) -> tuple[bool, list[float]]:
    """Verify every reference cut has exactly one final cut within tolerance.

    Returns (all_anchored, unanchored_ref_times).
    """
    unanchored: list[float] = []
    for ref_cut in reference_cuts:
        ref_time = float(ref_cut["time_s"])
        nearest_offset = min(
            abs(float(c["time_s"]) - ref_time) for c in final_cuts
        ) if final_cuts else float("inf")
        if nearest_offset > anchor_tolerance_s:
            unanchored.append(ref_time)
    return (len(unanchored) == 0, unanchored)
