import { describe, expect, it } from "vitest";
import {
  insertReferenceCuts,
  verifyOneCutPerReference,
} from "./cut-insertion";

describe("insertReferenceCuts", () => {
  const referenceCuts = [
    { time_s: 7.107107 },
    { time_s: 7.807808 },
    { time_s: 8.975642 },
    { time_s: 9.042376 },
    { time_s: 12.579246 },
    { time_s: 12.612613 },
    { time_s: 12.679346 },
    { time_s: 13.713714 },
    { time_s: 14.347681 },
    { time_s: 16.149483 },
    { time_s: 16.18285 },
  ];

  const matcherAssignments = [
    { shot_idx: 156, slot_idx: 0, dist: 0.1604 },
    { shot_idx: 96, slot_idx: 1, dist: 0.0820 },
    { shot_idx: 143, slot_idx: 2, dist: 0.1104 },
    { shot_idx: 52, slot_idx: 3, dist: 0.0906 },
    { shot_idx: 112, slot_idx: 4, dist: 0.0118 },
    { shot_idx: 81, slot_idx: 5, dist: 0.0549 },
    { shot_idx: 148, slot_idx: 6, dist: 0.0950 },
    { shot_idx: 93, slot_idx: 7, dist: 0.0986 },
    { shot_idx: 158, slot_idx: 8, dist: 0.0595 },
    { shot_idx: 104, slot_idx: 9, dist: 0.0831 },
    { shot_idx: 102, slot_idx: 10, dist: 0.0307 },
  ];

  const existingCuts = [
    { time_s: 12.600, type: "hardCut" },
    { time_s: 12.633, type: "hardCut" },
    { time_s: 12.667, type: "hardCut" },
    { time_s: 12.800, type: "hardCut" },
    { time_s: 13.500, type: "hardCut" },
    { time_s: 14.333, type: "hardCut" },
  ];

  it("gap fill: 11 refs, 6 existing → 5 kept, 6 inserted, final 11", () => {
    const { final_cuts, inserted, kept } = insertReferenceCuts(
      referenceCuts,
      matcherAssignments,
      existingCuts,
      0.4,
    );
    expect(final_cuts.length).toBe(11);
    expect(kept.length).toBe(5);
    expect(inserted.length).toBe(6);
  });

  it("one cut per reference cut — all anchored", () => {
    const { final_cuts } = insertReferenceCuts(
      referenceCuts,
      matcherAssignments,
      existingCuts,
      0.4,
    );
    const result = verifyOneCutPerReference(final_cuts, referenceCuts, 0.4);
    expect(result.allAnchored).toBe(true);
    expect(result.unanchoredRefTimes).toEqual([]);
  });

  it("no duplication: 11 refs, 11 existing → 0 inserted", () => {
    const elevenExisting = referenceCuts.map((rc) => ({
      time_s: rc.time_s,
      type: "hardCut" as const,
    }));
    const { final_cuts, inserted, kept } = insertReferenceCuts(
      referenceCuts,
      matcherAssignments,
      elevenExisting,
      0.4,
    );
    expect(final_cuts.length).toBe(11);
    expect(inserted.length).toBe(0);
    expect(kept.length).toBe(11);
  });

  it("inserted cuts use matcher shots by slot ordinal", () => {
    const { final_cuts } = insertReferenceCuts(
      referenceCuts,
      matcherAssignments,
      existingCuts,
      0.4,
    );
    // Slot 0 (7.107s) should use matcher shot 156
    const slot0 = final_cuts.find((c) => c.slot_idx === 0);
    expect(slot0?.shot_idx).toBe(156);
    // Slot 8 (14.348s) should use matcher shot 158
    const slot8 = final_cuts.find((c) => c.slot_idx === 8);
    expect(slot8?.shot_idx).toBe(158);
    // Slot 10 (16.183s) should use matcher shot 102
    const slot10 = final_cuts.find((c) => c.slot_idx === 10);
    expect(slot10?.shot_idx).toBe(102);
  });

  it("inserted cuts never get whiteFlash when no existing cut is whiteFlash", () => {
    const { final_cuts } = insertReferenceCuts(
      referenceCuts,
      matcherAssignments,
      existingCuts, // all hardCut, no whiteFlash
      0.4,
    );
    for (const cut of final_cuts) {
      if (cut.source === "inserted") {
        expect(cut.type).not.toBe("whiteFlash");
      }
    }
  });
});
