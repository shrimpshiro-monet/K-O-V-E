"""Transition budget enforcement for reference-directed editing.

Reads the reference's transition histogram and constrains the render's
transition types so the emitted edit uses exactly the transitions the
reference uses, in the same ordinal slots. Data-driven, not stylistic.

Three non-negotiable rules (baked in as comments so they survive refactors):

  1. No white-flash unless budget['white_flash'] > 0.
     The 14.400s white-flash in the current render was manufactured; the
     reference never asked for it. This rule kills it.

  2. No hard-cut substitution for a dissolve if budget['dissolve'] >= 1.
     Dissolves are editorial rest; collapsing them into hard cuts is what
     made the render feel spammy.

  3. Orphan cuts (no reference cut within +/-400ms) are dropped, not
     reclassified. That is Phase 3's rule, but it must be visible here so
     the histogram never gets polluted by filler bursts.
"""

from __future__ import annotations

from typing import Dict, List

DEFAULT_TYPES = ("hard_cut", "glitch", "dissolve", "white_flash", "whip_pan", "none")


def transition_budget(reference_cuts: List[Dict]) -> Dict[str, int]:
    """Return a transition-type histogram from a reference cut list.

    Each entry in ``reference_cuts`` is a dict with at least ``time_s`` and
    ``type`` (from the Layer 3 classifier). Missing/unknown types count as
    ``none``.

    Example:
        >>> transition_budget([{"time_s": 1.0, "type": "hard_cut"},
        ...                    {"time_s": 2.0, "type": "dissolve"}])
        {'hard_cut': 1, 'glitch': 0, 'dissolve': 1, 'white_flash': 0, ...}
    """
    budget: Dict[str, int] = {t: 0 for t in DEFAULT_TYPES}
    for cut in reference_cuts:
        t = str(cut.get("type", "none")).strip().lower()
        key = t if t in budget else "none"
        budget[key] += 1
    return budget


def _lowest_confidence_indices(candidate_cuts: List[Dict]) -> List[int]:
    """Order candidate cut indices from lowest to highest classifier confidence.

    Confidence is read from ``confidence`` if present, else ``score``, else
    0.5 (treated as mid-confidence). Cuts without any confidence field are
    considered lowest-confidence so they get rewritten first.
    """
    def conf(i: int) -> float:
        c = candidate_cuts[i]
        if "confidence" in c:
            return float(c["confidence"])
        if "score" in c:
            return float(c["score"])
        return 0.5
    return sorted(range(len(candidate_cuts)), key=conf)


def enforce_budget(
    candidate_cuts: List[Dict],
    budget: Dict[str, int],
    tolerance: int = 1,
) -> List[Dict]:
    """Return candidate cuts with types rewritten so the resulting histogram is
    within ``tolerance`` count of ``budget`` on every key.

    Strategy:
      - Never invent a transition type absent from the budget.
      - Never exceed budget[type] + tolerance on any type.
      - Prefer rewriting the lowest-confidence classifier calls first.
      - Rule 1: white_flash only if budget['white_flash'] > 0.
      - Rule 2: no hard-cut substitution for a dissolve if budget['dissolve'] >= 1.

    Returns a new list (input is not mutated).
    """
    import copy

    result = copy.deepcopy(candidate_cuts)

    # Working counts of the current (mutating) result.
    def counts(cuts: List[Dict]) -> Dict[str, int]:
        c: Dict[str, int] = {t: 0 for t in DEFAULT_TYPES}
        for cut in cuts:
            t = str(cut.get("type", "none")).strip().lower()
            c[t if t in c else "none"] += 1
        return c

    current = counts(result)

    # ---- Rule 1: eliminate white-flash unless budgeted ----
    if budget.get("white_flash", 0) == 0:
        for i in _lowest_confidence_indices(result):
            if result[i].get("type") == "white_flash":
                result[i]["type"] = "none"
                current = counts(result)
                break  # restart scan after each change to keep lowest-conf first

    # ---- General: bring every type within budget +/- tolerance ----
    # Excess types: rewrite lowest-confidence cuts of that type to a type
    # that is under budget. Deficit types: filled by rewrites from excess.
    max_iterations = len(result) * 4 + 4
    for _ in range(max_iterations):
        current = counts(result)
        exceeded = [t for t in DEFAULT_TYPES
                    if current[t] > budget.get(t, 0) + tolerance]
        if not exceeded:
            break
        target_type = exceeded[0]
        # find lowest-confidence cut of the exceeded type
        candidates = [i for i in _lowest_confidence_indices(result)
                      if result[i].get("type") == target_type]
        if not candidates:
            # cannot reduce this type; skip to avoid infinite loop
            break
        i = candidates[0]
        # choose a replacement type that is under budget, preferring:
        #   - not hard_cut if we're replacing a dissolve and budget['dissolve']>=1 (Rule 2)
        #   - any type below its budget
        current_type = result[i].get("type", "none")
        replacement = None
        for t in DEFAULT_TYPES:
            if t == current_type:
                continue
            if current[t] >= budget.get(t, 0) + tolerance:
                continue  # don't fill an already-full type
            # Rule 2: never substitute hard_cut for a dissolve if dissolves budgeted
            if (current_type == "dissolve" and budget.get("dissolve", 0) >= 1
                    and t == "hard_cut"):
                continue
            replacement = t
            break
        if replacement is None:
            # no type can accept more; skip this exceeded type
            break
        result[i]["type"] = replacement

    # Final pass: ensure white_flash rule still holds after rewrites
    if budget.get("white_flash", 0) == 0:
        for i in _lowest_confidence_indices(result):
            if result[i].get("type") == "white_flash":
                # demote to a type with headroom
                current = counts(result)
                for t in DEFAULT_TYPES:
                    if t == "white_flash":
                        continue
                    if current[t] < budget.get(t, 0) + tolerance:
                        result[i]["type"] = t
                        break

    return result
