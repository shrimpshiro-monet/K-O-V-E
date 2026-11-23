/**
 * Orphan cut suppression for reference-directed editing.
 *
 * TypeScript port of packages/python-engine/src/kove_engine/orphan_suppression.py.
 *
 * Drops render cuts that have no anchor: no reference cut within ±anchor_tolerance_s
 * and no musical onset within ±anchor_tolerance_s. Dropped cuts are returned
 * separately for evidence, never reclassified. This is Phase 3 of the cut-placement
 * track.
 *
 * Interface:
 *
 *   const { kept, dropped, droppedCount } = suppressOrphans(
 *     cuts, referenceCuts, musicalOnsets, anchorToleranceS
 *   );
 *
 * A cut is kept iff:
 *   - nearest reference cut is within ±anchor_tolerance_s, AND that reference
 *     cut has not already accepted K cuts (K = number of reference cuts within
 *     ±anchor_tolerance_s of that reference cut's own timestamp, min 1), OR
 *   - nearest musical onset is within ±anchor_tolerance_s
 *
 * Processing is greedy by closest offset: cuts closest to their reference anchor
 * win the limited K slots first. Excess anchors are dropped, never reclassified.
 *
 * This density cap prevents N render cuts from anchoring to a single reference
 * cut — the manufactured-burst failure mode where a render cuts four times at
 * one reference anchor while the reference cuts once.
 */

export interface OrphanCut {
  readonly time_s: number;
  readonly type: string;
  readonly confidence?: number;
}

export interface SuppressionResult {
  readonly kept: OrphanCut[];
  readonly dropped: OrphanCut[];
  readonly droppedCount: number;
}

function nearestOffset(target: number, anchors: ReadonlyArray<number>): number | null {
  if (anchors.length === 0) return null;
  return Math.min(...anchors.map((a) => Math.abs(target - a)));
}

function kForRef(
  refTime: number,
  refTimes: ReadonlyArray<number>,
  tolerance: number,
): number {
  const nearby = refTimes.filter(
    (other) => other !== refTime && Math.abs(other - refTime) <= tolerance,
  ).length;
  return Math.max(1, nearby + 1);
}

/**
 * Return { kept, dropped, droppedCount }.
 *
 * A cut is kept iff its nearest reference cut is within ±anchor_tolerance_s
 * AND that reference cut has not already accepted K cuts, OR its nearest
 * musical onset is within ±anchor_tolerance_s. Dropped cuts are returned
 * separately for evidence; they are never reclassified.
 *
 * Greedy by closest offset to the reference anchor: closest wins first.
 */
export function suppressOrphans(
  cuts: ReadonlyArray<OrphanCut>,
  referenceCuts: ReadonlyArray<{ readonly time_s: number }>,
  musicalOnsets: ReadonlyArray<number> = [],
  anchorToleranceS: number = 0.4,
): SuppressionResult {
  const refTimes = referenceCuts.map((c) => c.time_s);

  // Pre-compute K per reference cut index.
  const kPerRef = refTimes.map((rt) => kForRef(rt, refTimes, anchorToleranceS));
  const refUsage = new Array(refTimes.length).fill(0);

  // Build per-cut anchor info.
  interface CutInfo {
    cut: OrphanCut;
    time: number;
    nearestRefIdx: number | null;
    nearestRefOffset: number | null;
    nearestOnsetOffset: number | null;
  }

  const cutInfo: CutInfo[] = cuts.map((cut) => {
    const cutTime = cut.time_s;

    let nearestRefIdx: number | null = null;
    let nearestRefOffset: number | null = null;
    for (let i = 0; i < refTimes.length; i++) {
      const offset = Math.abs(cutTime - refTimes[i]);
      if (offset <= anchorToleranceS) {
        if (nearestRefOffset === null || offset < nearestRefOffset) {
          nearestRefOffset = offset;
          nearestRefIdx = i;
        }
      }
    }

    const nearestOnsetOffset = nearestOffset(cutTime, musicalOnsets);

    return {
      cut,
      time: cutTime,
      nearestRefIdx,
      nearestRefOffset,
      nearestOnsetOffset,
    };
  });

  // Greedy: cuts anchored to a reference cut (sorted by closest offset first)
  // get priority for the limited K slots. Onset-only and unanchored cuts
  // are processed last.
  cutInfo.sort((a, b) => {
    const aKey: [number, number] =
      a.nearestRefOffset !== null
        ? [0, a.nearestRefOffset]
        : a.nearestOnsetOffset !== null
          ? [1, a.nearestOnsetOffset]
          : [2, Infinity];
    const bKey: [number, number] =
      b.nearestRefOffset !== null
        ? [0, b.nearestRefOffset]
        : b.nearestOnsetOffset !== null
          ? [1, b.nearestOnsetOffset]
          : [2, Infinity];
    if (aKey[0] !== bKey[0]) return aKey[0] - bKey[0];
    return aKey[1] - bKey[1];
  });

  const kept: OrphanCut[] = [];
  const dropped: OrphanCut[] = [];

  for (const info of cutInfo) {
    // Try reference anchor first (subject to K density cap).
    if (info.nearestRefIdx !== null) {
      const refIdx = info.nearestRefIdx;
      if (refUsage[refIdx] < kPerRef[refIdx]) {
        refUsage[refIdx] += 1;
        kept.push(info.cut);
        continue;
      }
    }

    // Fall back to onset anchor (independent of K cap).
    if (
      info.nearestOnsetOffset !== null &&
      info.nearestOnsetOffset <= anchorToleranceS
    ) {
      kept.push(info.cut);
      continue;
    }

    dropped.push(info.cut);
  }

  return { kept, dropped, droppedCount: dropped.length };
}
