import { describe, expect, it } from "vitest";
import { suppressOrphans } from "./orphan-suppression";

describe("suppressOrphans", () => {
  const referenceCuts = [
    { time_s: 7.107 },
    { time_s: 7.808 },
    { time_s: 8.976 },
    { time_s: 9.042 },
    { time_s: 12.579 },
    { time_s: 12.613 },
    { time_s: 12.679 },
    { time_s: 13.714 },
    { time_s: 14.348 },
    { time_s: 16.149 },
    { time_s: 16.183 },
  ];

  it("drops orphans with no reference cut or onset within tolerance", () => {
    const cuts = [
      { time_s: 2.0, type: "hardCut" },        // nearest ref 5.1s away -> drop
      { time_s: 7.107, type: "hardCut" },      // exact match -> keep
      { time_s: 12.167, type: "hardCut" },     // nearest ref 0.412s > 0.4 -> drop
      { time_s: 14.333, type: "hardCut" },     // nearest ref 0.015s -> keep
      { time_s: 16.15, type: "dissolve" },     // nearest ref 0.001s -> keep
    ];
    const { kept, dropped } = suppressOrphans(cuts, referenceCuts, [], 0.4);
    expect(kept.map((c) => c.time_s).sort((a, b) => a - b)).toEqual([7.107, 14.333, 16.15]);
    expect(dropped.map((c) => c.time_s).sort((a, b) => a - b)).toEqual([2.0, 12.167]);
    expect(dropped.length).toBe(2);
  });

  it("keeps cuts anchored by musical onset even without reference cut", () => {
    const cuts = [
      { time_s: 3.0, type: "hardCut" },  // no ref near 3.0, but onset at 3.0
    ];
    const { kept, dropped } = suppressOrphans(
      cuts,
      referenceCuts,
      [3.0],
      0.4,
    );
    expect(kept.map((c) => c.time_s)).toEqual([3.0]);
    expect(dropped.length).toBe(0);
  });

  it("drops everything when no anchors at all", () => {
    const cuts = [{ time_s: 1.0, type: "hardCut" }];
    const { kept, dropped } = suppressOrphans(cuts, [], [], 0.4);
    expect(kept.length).toBe(0);
    expect(dropped.length).toBe(1);
  });

  it("boundary: within 0.4s is kept, beyond 0.4s is dropped", () => {
    // Gap between 7.808 and 8.976 is 1.168s.
    const cuts = [
      { time_s: 8.1, type: "hardCut" },   // 0.292s from 7.808 -> keep
      { time_s: 8.4, type: "hardCut" },   // 0.592s from 7.808, 0.576s from 8.976 -> drop
    ];
    const { kept, dropped } = suppressOrphans(cuts, referenceCuts, [], 0.4);
    expect(kept.map((c) => c.time_s).sort((a, b) => a - b)).toEqual([8.1]);
    expect(dropped.map((c) => c.time_s).sort((a, b) => a - b)).toEqual([8.4]);
  });

  it("N-to-1 collapse: 4 cuts anchor to 1 reference cut, K=1 keeps closest", () => {
    // Reference has a single cut at 14.348 (no other ref cuts within 0.4s -> K=1).
    // Four render cuts all anchor to it; closest (14.333 at 0.015s) wins.
    const cuts = [
      { time_s: 14.167, type: "hardCut" }, // 0.181s from 14.348 -> drop
      { time_s: 14.333, type: "hardCut" }, // 0.015s from 14.348 -> keep (closest)
      { time_s: 14.4, type: "hardCut" },   // 0.052s from 14.348 -> drop
      { time_s: 14.5, type: "hardCut" },   // 0.152s from 14.348 -> drop
    ];
    const { kept, dropped } = suppressOrphans(cuts, referenceCuts, [], 0.4);
    expect(kept.map((c) => c.time_s).sort((a, b) => a - b)).toEqual([14.333]);
    expect(dropped.map((c) => c.time_s).sort((a, b) => a - b)).toEqual([14.167, 14.4, 14.5]);
    expect(dropped.length).toBe(3);
  });

  it("legitimate burst preserved: 3 reference cuts in 0.2s -> K=3, all 3 render cuts kept", () => {
    // Reference cluster at 14.348, 14.448, 14.548 — each within 0.4s of the others -> K=3 each.
    const burstReference = [
      { time_s: 14.348 },
      { time_s: 14.448 },
      { time_s: 14.548 },
    ];
    const cuts = [
      { time_s: 14.34, type: "hardCut" },   // anchors to 14.348
      { time_s: 14.44, type: "hardCut" },   // anchors to 14.448
      { time_s: 14.54, type: "hardCut" },   // anchors to 14.548
    ];
    const { kept, dropped } = suppressOrphans(cuts, burstReference, [], 0.4);
    expect(kept.map((c) => c.time_s).sort((a, b) => a - b)).toEqual([14.34, 14.44, 14.54]);
    expect(dropped.length).toBe(0);
  });

  it("closest-offset tiebreak: 2 cuts anchor to 1 reference, closest kept", () => {
    // Single reference cut at 10.0 -> K=1.
    const singleRef = [{ time_s: 10.0 }];
    const cuts = [
      { time_s: 10.3, type: "hardCut" },  // 0.3s from 10.0 -> drop (farther)
      { time_s: 9.9, type: "hardCut" },   // 0.1s from 10.0 -> keep (closest)
    ];
    const { kept, dropped } = suppressOrphans(cuts, singleRef, [], 0.4);
    expect(kept.map((c) => c.time_s).sort((a, b) => a - b)).toEqual([9.9]);
    expect(dropped.map((c) => c.time_s).sort((a, b) => a - b)).toEqual([10.3]);
  });
});
