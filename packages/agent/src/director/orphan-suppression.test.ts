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
    expect(kept.map((c) => c.time_s)).toEqual([7.107, 14.333, 16.15]);
    expect(dropped.map((c) => c.time_s)).toEqual([2.0, 12.167]);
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
    expect(kept.map((c) => c.time_s)).toEqual([8.1]);
    expect(dropped.map((c) => c.time_s)).toEqual([8.4]);
  });
});
