/**
 * Orphan cut suppression for reference-directed editing.
 *
 * TypeScript port of packages/python-engine/src/kove_engine/orphan_suppression.py.
 *
 * Drops render cuts that have no anchor: no reference cut within ±anchor_tolerance_s
 * and no musical onset within ±anchor_tolerance_s. Dropped cuts are returned
 * separately for evidence, never reclassified.
 *
 * A cut is kept iff:
 *   - nearest reference cut is within ±anchor_tolerance_s, OR
 *   - nearest musical onset is within ±anchor_tolerance_s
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

/**
 * Return { kept, dropped, droppedCount }.
 *
 * A cut is kept iff its nearest reference cut is within ±anchor_tolerance_s
 * OR its nearest musical onset is within ±anchor_tolerance_s. Dropped cuts
 * are never reclassified.
 */
export function suppressOrphans(
  cuts: ReadonlyArray<OrphanCut>,
  referenceCuts: ReadonlyArray<{ readonly time_s: number }>,
  musicalOnsets: ReadonlyArray<number> = [],
  anchorToleranceS: number = 0.4,
): SuppressionResult {
  const refTimes = referenceCuts.map((c) => c.time_s);
  const kept: OrphanCut[] = [];
  const dropped: OrphanCut[] = [];

  for (const cut of cuts) {
    const refOffset = nearestOffset(cut.time_s, refTimes);
    const onsetOffset = nearestOffset(cut.time_s, musicalOnsets);
    const anchored =
      refOffset !== null && refOffset <= anchorToleranceS
        ? true
        : onsetOffset !== null && onsetOffset <= anchorToleranceS
          ? true
          : false;

    if (anchored) {
      kept.push(cut);
    } else {
      dropped.push(cut);
    }
  }

  return { kept, dropped, droppedCount: dropped.length };
}
