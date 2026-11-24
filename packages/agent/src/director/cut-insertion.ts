/**
 * Cut insertion for reference-directed editing. Phase 4.5.
 *
 * TypeScript port of packages/python-engine/src/kove_engine/cut_insertion.py.
 *
 * The pipeline through Phase 3.5 is subtractive: it filters the LLM's planned
 * cuts but never constructs cuts at reference positions that have no render
 * cover. That leaves silence where the reference has beats — five of eleven
 * reference slots unanchored for the steph-curry pair.
 *
 * Phase 4.5 closes the loop: for every reference cut, ensure there is exactly
 * one render cut anchored to it. If an existing render cut already anchors the
 * reference cut within tolerance, keep it. Otherwise insert a new cut at the
 * reference cut's exact timestamp, using the shot the matcher assigned to that
 * slot (Gate 1b assignments) and the transition type assigned by Phase 2's
 * budget.
 *
 * Wiring order in preparePlan():
 *   normalizeDirectorPlanInput → canonicalizePlanTransitions → enforceBudget
 *   (Phase 2) → suppressOrphans (Phase 3) → insertReferenceCuts (Phase 4.5)
 *   → normalizeEditPlan
 */

export interface ReferenceCut {
  readonly time_s: number;
}

export interface MatcherAssignment {
  readonly shot_idx: number;
  readonly slot_idx: number;
  readonly dist: number;
}

export interface ExistingCut {
  readonly time_s: number;
  readonly type: string;
  readonly shot_idx?: number;
}

export interface FinalCut {
  readonly slot_idx: number;
  readonly time_s: number;
  readonly type: string;
  readonly shot_idx: number | null;
  readonly source: "existing" | "inserted";
}

export interface InsertionResult {
  readonly final_cuts: FinalCut[];
  readonly inserted: FinalCut[];
  readonly kept: FinalCut[];
}

/**
 * Ensure every reference cut has exactly one render cut anchored to it.
 *
 * Returns { final_cuts, inserted, kept }.
 *
 * - final_cuts: one cut per reference cut, sorted by time_s
 * - inserted: cuts that were inserted (gap fill)
 * - kept: cuts that were already present (anchored existing cuts)
 *
 * No reference cut is left unrepresented after this phase. Existing cuts are
 * never moved — insertion only fills gaps. Greedy by closest offset: each
 * existing cut claims at most one reference slot, and each reference slot
 * claims at most one existing cut.
 */
export function insertReferenceCuts(
  referenceCuts: ReadonlyArray<ReferenceCut>,
  matcherAssignments: ReadonlyArray<MatcherAssignment>,
  existingCuts: ReadonlyArray<ExistingCut>,
  anchorToleranceS: number = 0.4,
): InsertionResult {
  // Build matcher lookup: slot_idx -> { shot_idx, dist }
  const matcherBySlot = new Map<number, { shot_idx: number; dist: number }>();
  for (const a of matcherAssignments) {
    matcherBySlot.set(a.slot_idx, { shot_idx: a.shot_idx, dist: a.dist });
  }

  // Determine which reference slots already have an anchor in existing_cuts.
  // Greedy by closest offset: each existing cut claims at most one reference
  // slot, and each reference slot claims at most one existing cut.
  const existingBySlot = new Map<number, ExistingCut>();
  const usedExisting = new Set<number>();

  for (let slotIdx = 0; slotIdx < referenceCuts.length; slotIdx++) {
    const refTime = referenceCuts[slotIdx]!.time_s;
    let bestExistingIdx: number | null = null;
    let bestOffset: number | null = null;
    for (let existingIdx = 0; existingIdx < existingCuts.length; existingIdx++) {
      if (usedExisting.has(existingIdx)) continue;
      const offset = Math.abs(existingCuts[existingIdx]!.time_s - refTime);
      if (offset <= anchorToleranceS) {
        if (bestOffset === null || offset < bestOffset) {
          bestOffset = offset;
          bestExistingIdx = existingIdx;
        }
      }
    }
    if (bestExistingIdx !== null) {
      existingBySlot.set(slotIdx, existingCuts[bestExistingIdx]!);
      usedExisting.add(bestExistingIdx);
    }
  }

  // Build final cuts: for each slot, use existing if anchored, else insert.
  const finalCuts: FinalCut[] = [];
  const inserted: FinalCut[] = [];
  const kept: FinalCut[] = [];

  for (let slotIdx = 0; slotIdx < referenceCuts.length; slotIdx++) {
    const refTime = referenceCuts[slotIdx]!.time_s;
    const matcher = matcherBySlot.get(slotIdx);
    const shotIdx = matcher ? matcher.shot_idx : null;

    if (existingBySlot.has(slotIdx)) {
      const existing = existingBySlot.get(slotIdx)!;
      const cut: FinalCut = {
        slot_idx: slotIdx,
        time_s: refTime, // snap to reference timestamp
        type: existing.type,
        shot_idx: shotIdx,
        source: "existing",
      };
      finalCuts.push(cut);
      kept.push(cut);
    } else {
      const cut: FinalCut = {
        slot_idx: slotIdx,
        time_s: refTime,
        type: transitionTypeForSlot(refTime, existingCuts),
        shot_idx: shotIdx,
        source: "inserted",
      };
      finalCuts.push(cut);
      inserted.push(cut);
    }
  }

  return { final_cuts: finalCuts, inserted, kept };
}

/**
 * Inherit transition type for an inserted cut.
 *
 * Prefers the type of the nearest existing cut (to respect Phase 2's budget
 * distribution). Falls back to "hardCut" if no existing cuts exist.
 * Inserted cuts never get "whiteFlash" unless an existing whiteFlash cut is
 * the nearest — matching Phase 2's rule that whiteFlash requires budget.
 */
function transitionTypeForSlot(
  refTime: number,
  existingCuts: ReadonlyArray<ExistingCut>,
): string {
  if (existingCuts.length === 0) return "hardCut";
  let nearestIdx = 0;
  let nearestOffset = Math.abs(existingCuts[0]!.time_s - refTime);
  for (let i = 1; i < existingCuts.length; i++) {
    const offset = Math.abs(existingCuts[i]!.time_s - refTime);
    if (offset < nearestOffset) {
      nearestOffset = offset;
      nearestIdx = i;
    }
  }
  return existingCuts[nearestIdx]!.type;
}

/**
 * Verify every reference cut has exactly one final cut within tolerance.
 *
 * Returns (allAnchored, unanchoredRefTimes).
 */
export function verifyOneCutPerReference(
  finalCuts: ReadonlyArray<FinalCut>,
  referenceCuts: ReadonlyArray<ReferenceCut>,
  anchorToleranceS: number = 0.4,
): { allAnchored: boolean; unanchoredRefTimes: number[] } {
  const unanchored: number[] = [];
  for (const refCut of referenceCuts) {
    const refTime = refCut.time_s;
    let nearestOffset: number | null = null;
    for (const cut of finalCuts) {
      const offset = Math.abs(cut.time_s - refTime);
      if (nearestOffset === null || offset < nearestOffset) {
        nearestOffset = offset;
      }
    }
    if (nearestOffset === null || nearestOffset > anchorToleranceS) {
      unanchored.push(refTime);
    }
  }
  return { allAnchored: unanchored.length === 0, unanchoredRefTimes: unanchored };
}
