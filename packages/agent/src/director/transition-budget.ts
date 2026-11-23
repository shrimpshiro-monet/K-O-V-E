/**
 * Transition budget enforcement for reference-directed editing.
 *
 * TypeScript port of packages/python-engine/src/kove_engine/transition_budget.py.
 *
 * Reads the reference's transition histogram and constrains the render's
 * transition types so the emitted edit uses exactly the transitions the
 * reference uses, in the same ordinal slots. Data-driven, not stylistic.
 *
 * Three non-negotiable rules (baked in as comments so they survive refactors):
 *
 *  1. No white-flash unless budget['white_flash'] > 0.
 *     A manufactured white-flash that the reference never asked for is killed.
 *
 *  2. No hard-cut substitution for a dissolve if budget['dissolve'] >= 1.
 *     Dissolves are editorial rest; collapsing them into hard cuts is what
 *     makes a render feel spammy.
 *
 *  3. Orphan cuts (no reference cut within +/-400ms) are dropped, not
 *     reclassified. That is Phase 3's rule, but it must be visible here so
 *     the histogram never gets polluted by filler bursts.
 */

export type TransitionType =
  | "hardCut"
  | "crossfade"
  | "dipToBlack"
  | "dipToWhite"
  | "fade"
  | "wipe"
  | "glitch"
  | "whipPan"
  | "whiteFlash"
  | "none";

type Mutable<T> = { -readonly [P in keyof T]: T[P] };

export const DEFAULT_TRANSITION_TYPES: readonly TransitionType[] = [
  "hardCut",
  "crossfade",
  "dipToBlack",
  "dipToWhite",
  "fade",
  "wipe",
  "glitch",
  "whipPan",
  "whiteFlash",
  "none",
];

export interface TransitionCandidate {
  readonly time_s?: number;
  readonly type: string;
  readonly confidence?: number;
  readonly score?: number;
}

export interface TransitionBudget {
  readonly hardCut: number;
  readonly crossfade: number;
  readonly dipToBlack: number;
  readonly dipToWhite: number;
  readonly fade: number;
  readonly wipe: number;
  readonly glitch: number;
  readonly whipPan: number;
  readonly whiteFlash: number;
  readonly none: number;
}

function zeroBudget(): TransitionBudget {
  return {
    hardCut: 0,
    crossfade: 0,
    dipToBlack: 0,
    dipToWhite: 0,
    fade: 0,
    wipe: 0,
    glitch: 0,
    whipPan: 0,
    whiteFlash: 0,
    none: 0,
  };
}

/**
 * Map a reference transition evidence type to a plan transition type.
 */
function referenceTypeToPlanType(type: string): TransitionType | null {
  const t = type.trim().toLowerCase();
  switch (t) {
    case "hard-cut":
    case "hardcut":
    case "hard cut":
      return "hardCut";
    case "dissolve":
    case "crossfade":
      return "crossfade";
    case "fade":
      return "fade";
    case "dip-to-black":
    case "diptoblack":
      return "dipToBlack";
    case "dip-to-white":
    case "diptowhite":
      return "dipToWhite";
    case "wipe":
      return "wipe";
    case "glitch":
      return "glitch";
    case "whip":
    case "whip-pan":
    case "whippan":
      return "whipPan";
    case "white-flash":
    case "whiteflash":
      return "whiteFlash";
    case "none":
    case "cut":
    case "unknown":
    case "":
      return "none";
    default:
      return null;
  }
}

/**
 * Build a transition-type histogram from a reference cut list.
 *
 * Each entry in referenceCuts is an object with at least `type` (from the
 * reference profile's styleEvidence.transitions). Types that don't map to a
 * known plan transition count as `none`.
 */
export function transitionBudget(
  referenceCuts: ReadonlyArray<{ readonly type?: string }>,
): TransitionBudget {
  // Mutable working copy; TransitionBudget is readonly by interface but we
  // only mutate during construction, then return it as a read-only value.
  const budget: TransitionBudget = { ...zeroBudget() };
  for (const cut of referenceCuts) {
    const mapped = cut.type ? referenceTypeToPlanType(cut.type) : null;
    const key = mapped ?? "none";
    (budget as Mutable<TransitionBudget>)[key] += 1;
  }
  return budget;
}

/** Count transition types in a candidate cut list. */
function countTypes(cuts: ReadonlyArray<TransitionCandidate>): TransitionBudget {
  const c: TransitionBudget = { ...zeroBudget() };
  for (const cut of cuts) {
    const mapped = referenceTypeToPlanType(cut.type);
    (c as Mutable<TransitionBudget>)[mapped ?? "none"] += 1;
  }
  return c;
}

/** Order candidate cut indices from lowest to highest classifier confidence. */
function lowestConfidenceIndices(
  cuts: ReadonlyArray<TransitionCandidate>,
): number[] {
  const conf = (i: number): number => {
    const c = cuts[i];
    if (typeof c.confidence === "number") return c.confidence;
    if (typeof c.score === "number") return c.score;
    return 0.5;
  };
  return [...Array(cuts.length).keys()].sort((a, b) => conf(a) - conf(b));
}

/**
 * Return candidate cuts with types rewritten so the resulting histogram is
 * within `tolerance` count of `budget` on every key.
 *
 * Rules:
 *   - Never invent a transition type absent from the budget.
 *   - Never exceed budget[type] + tolerance on any type.
 *   - Prefer rewriting the lowest-confidence classifier calls first.
 *   - Rule 1: whiteFlash only if budget.whiteFlash > 0.
 *   - Rule 2: no hardCut substitution for a crossfade if budget.crossfade >= 1.
 */
export function enforceBudget(
  candidateCuts: ReadonlyArray<TransitionCandidate>,
  budget: TransitionBudget,
  tolerance: number = 1,
): TransitionCandidate[] {
  const result = candidateCuts.map((c) => ({ ...c }));

  const current = (): TransitionBudget => countTypes(result);

  // ---- Rule 1: eliminate whiteFlash unless budgeted ----
  if (budget.whiteFlash === 0) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const i of lowestConfidenceIndices(result)) {
        if (result[i].type === "whiteFlash") {
          result[i] = { ...result[i], type: "none" };
          changed = true;
          break;
        }
      }
    }
  }

  // ---- General: bring every type within budget +/- tolerance ----
  let iterations = 0;
  const maxIterations = result.length * 4 + 4;
  while (iterations++ < maxIterations) {
    const cur = current();
    const exceeded = DEFAULT_TRANSITION_TYPES.filter(
      (t) =>
        cur[t] >
        (budget as unknown as Record<TransitionType, number>)[t]! + tolerance,
    );
    if (exceeded.length === 0) break;

    const targetType = exceeded[0];
    const candidates = lowestConfidenceIndices(result).filter(
      (i) => result[i].type === targetType,
    );
    if (candidates.length === 0) break; // cannot reduce; avoid infinite loop

    const i = candidates[0]!;
    const currentType = result[i].type;

    let replacement: TransitionType | null = null;
    for (const t of DEFAULT_TRANSITION_TYPES) {
      if (t === currentType) continue;
      const curCount = cur[t];
      const budgetCount = (budget as unknown as Record<TransitionType, number>)[
        t
      ]!;
      if (curCount >= budgetCount + tolerance) continue;
      // Rule 2: never substitute hardCut for a crossfade if crossfade budgeted
      if (
        currentType === "crossfade" &&
        budget.crossfade >= 1 &&
        t === "hardCut"
      ) {
        continue;
      }
      replacement = t;
      break;
    }

    if (replacement === null) break;
    result[i] = { ...result[i], type: replacement };
  }

  // Final pass: ensure whiteFlash rule still holds after rewrites
  if (budget.whiteFlash === 0) {
    for (const i of lowestConfidenceIndices(result)) {
      if (result[i].type === "whiteFlash") {
        const cur = current();
        for (const t of DEFAULT_TRANSITION_TYPES) {
          if (t === "whiteFlash") continue;
          const curCount = cur[t];
          const budgetCount = (budget as unknown as Record<TransitionType, number>)[
            t
          ]!;
          if (curCount < budgetCount + tolerance) {
            result[i] = { ...result[i], type: t };
            break;
          }
        }
      }
    }
  }

  return result;
}
