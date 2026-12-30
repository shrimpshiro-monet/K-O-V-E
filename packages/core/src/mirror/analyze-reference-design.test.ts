import { describe, expect, it } from "vitest";
import type { FrameRate } from "./timebase";
import type { StyleLayer } from "./layered-editdna";
import { validateLayeredEditDNA } from "./layered-editdna";
import { analyzeReferenceDesign } from "./analyze-reference-design";
import type { VisionFrameDescription } from "./analyze-reference-design";

const FPS: FrameRate = { num: 30, den: 1 };

function description(
  timestamp: number,
  editSignals: Record<string, unknown> = {},
): VisionFrameDescription {
  return {
    timestamp,
    sceneType: "b-roll",
    editSignals: {
      shotType: "wide",
      transition: "unknown",
      overlayText: null,
      effects: [],
      colorTreatment: null,
      usedFor: [],
      ...editSignals,
    },
  };
}

describe("analyzeReferenceDesign", () => {
  it("builds a multi-layer magazine scene from vision descriptions", () => {
    const descriptions = [
      description(0, {
        overlayText: "HEADLINE",
        typography: [{ role: "headline", fontSizeRatio: 0.08, fontWeight: 800, align: "left", xRatio: 0.05, yRatio: 0.15 }],
        graphicElements: [{ type: "accent-bar", widthRatio: 0.15, heightRatio: 0.03, fillColor: "#14b8a6", xRatio: 0.05, yRatio: 0.25 }],
        semanticRoles: ["headline", "hero-image", "background"],
        layout: { grid: "2-column", margins: { top: 0.05, bottom: 0.05, left: 0.05, right: 0.05 }, alignment: "left" },
      }),
      description(1, {
        overlayText: "HEADLINE",
        typography: [{ role: "headline", fontSizeRatio: 0.08, fontWeight: 800, align: "left", xRatio: 0.05, yRatio: 0.15 }],
        graphicElements: [{ type: "accent-bar", widthRatio: 0.15, heightRatio: 0.03, fillColor: "#14b8a6", xRatio: 0.05, yRatio: 0.25 }],
        semanticRoles: ["headline", "hero-image", "background"],
      }),
    ];

    const dna = analyzeReferenceDesign({
      descriptions,
      duration: 3,
      fps: FPS,
      aspectRatio: { width: 1080, height: 1920 },
    });

    expect(dna.scenes.length).toBeGreaterThan(0);
    const scene = dna.scenes[0]!;
    // Should have footage + text + shape layers
    expect(scene.layers.length).toBeGreaterThanOrEqual(3);
    const footageLayer = scene.layers.find((l) => l.kind === "footage");
    expect(footageLayer).toBeDefined();
    const textLayer = scene.layers.find((l) => l.kind === "text") as StyleLayer & { textContent?: string; textStyle?: unknown };
    expect(textLayer).toBeDefined();
    expect(textLayer.textContent).toBe("HEADLINE");
    expect(textLayer.textStyle?.fontSizeRatio).toBe(0.08);
    const shapeLayer = scene.layers.find((l) => l.kind === "shape") as StyleLayer & { shapeStyle?: unknown };
    expect(shapeLayer).toBeDefined();
    expect(shapeLayer.shapeStyle?.fillColor).toBe("#14b8a6");
    // Slots should exist for each layer
    expect(scene.slots.length).toBeGreaterThan(0);
    expect(dna.durationFrames).toBe(90); // 3 seconds * 30 fps
  });

  it("creates one scene per distinct time segment", () => {
    const descriptions = [
      description(0, { overlayText: "FIRST" }),
      description(1, { overlayText: "FIRST" }),
      description(5, { overlayText: "SECOND" }),
      description(6, { overlayText: "SECOND" }),
    ];

    const dna = analyzeReferenceDesign({
      descriptions,
      duration: 10,
      fps: FPS,
      aspectRatio: { width: 1920, height: 1080 },
    });

    expect(dna.scenes.length).toBeGreaterThanOrEqual(1);
    // Each scene should have a footage layer
    for (const scene of dna.scenes) {
      const footage = scene.layers.find((l) => l.kind === "footage");
      expect(footage).toBeDefined();
    }
  });

  it("produces valid LayeredEditDNA that passes validation", () => {
    const descriptions = [
      description(0, {
        overlayText: "TEST",
        typography: [{ role: "headline", fontSizeRatio: 0.08, fontWeight: 800, align: "center", xRatio: 0.5, yRatio: 0.2 }],
        graphicElements: [{ type: "accent-bar", widthRatio: 0.2, heightRatio: 0.05, fillColor: "#ff0000", xRatio: 0.1, yRatio: 0.3 }],
      }),
    ];

    const dna = analyzeReferenceDesign({
      descriptions,
      duration: 2,
      fps: FPS,
      aspectRatio: { width: 1080, height: 1920 },
    });

    // Should not throw
    expect(() => validateLayeredEditDNA(dna)).not.toThrow();
  });
});

describe("scene timing", () => {
  it("tiles the whole duration with no gaps", () => {
    const dna = analyzeReferenceDesign({
      descriptions: [0, 1, 2, 3].map((t) => ({ timestamp: t, sceneType: t < 2 ? "a" : "b" })),
      duration: 6, fps: { num: 30, den: 1 }, aspectRatio: { width: 1080, height: 1920 },
    });
    expect(dna.scenes.map((s) => [s.startFrame, s.endFrame])).toEqual([[0, 60], [60, 180]]);
  });
});
