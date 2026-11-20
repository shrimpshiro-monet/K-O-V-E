import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cubicBezier } from "@kove-advanced/core/animation/easing-functions";
import { resolveMaskEdgeAtTime } from "@kove-advanced/core/video/mask-engine";
import {
  fittedCardKeyframes,
  fittedEasing,
  loadMotionDna,
  parseMotionDna,
  revealMask,
  steppedCardKeyframes,
} from "./motion-dna";

const DNA = resolve("../../evaluation-files/test-b/motion/dna/band-reveal.json");

const minimal = {
  role: "card",
  channel: "visibleHeight",
  from: 0,
  to: 1,
  durationFrames: 8,
  durationSeconds: 0.4444,
  fps: 18,
  profile: "smooth",
  fit: { family: "linear", params: {}, rmse: 0, bic: 0, samples: 2 },
  samples: [
    { t: 0, value: 0 },
    { t: 1, value: 1 },
  ],
} as const;

describe("motion dna", () => {
  it("rejects malformed dna instead of guessing defaults", () => {
    expect(parseMotionDna(minimal).samples).toHaveLength(2);
    expect(() => parseMotionDna({})).toThrow();
    expect(() => parseMotionDna({ ...minimal, samples: [{ t: 0, value: 0 }] })).toThrow();
    expect(() =>
      parseMotionDna({
        ...minimal,
        samples: [
          { t: 0.5, value: 0 },
          { t: 0.25, value: 1 },
        ],
      }),
    ).toThrow();
    expect(() => parseMotionDna({ ...minimal, profile: "ease" })).toThrow();
    expect(() => parseMotionDna({ ...minimal, fps: "18" })).toThrow();
    expect(() => parseMotionDna({ ...minimal, fps: 0 })).toThrow();
    // Non-uniform observation times are valid: near-identical source frames
    // are dropped, leaving real gaps in the measured grid.
    expect(
      parseMotionDna({
        ...minimal,
        samples: [
          { t: 0, value: 0 },
          { t: 0.4, value: 0.5 },
          { t: 1, value: 1 },
        ],
      }).samples,
    ).toHaveLength(3);
    // Duplicate times are not.
    expect(() =>
      parseMotionDna({
        ...minimal,
        samples: [
          { t: 0, value: 0 },
          { t: 0, value: 1 },
        ],
      }),
    ).toThrow();
  });

  it("loads the measured band reveal and exposes its fit", async () => {
    const dna = await loadMotionDna(DNA);
    expect(dna.channel).toBe("visibleHeight");
    expect(dna.samples).toHaveLength(8);
    expect(dna.droppedFrames).toEqual([276]);
    expect(dna.uniqueSamples).toBe(8);
    expect(dna.durationFrames).toBe(8);
    expect(dna.fps).toBe(18);
    expect(dna.from).toBeCloseTo(0.0255, 4);
    expect(dna.to).toBe(1);
    expect(dna.profile).toBe("smooth");
    expect(dna.fit.family).toBe("bezier");
    expect(dna.fit.params).toEqual({ x1: 0.8862, y1: 0.6276, x2: 0, y2: 0.6769 });
    expect(dna.fit.looRmse).toBeGreaterThan(dna.fit.rmse);
    expect(dna.fit.looBestFamily).toBe("spring");
  });

  it("plays the fitted bezier as two keyframes, not the 18fps lattice", async () => {
    const dna = await loadMotionDna(DNA);
    const ease = fittedEasing(dna);
    const { x1 = 0, y1 = 0, x2 = 0, y2 = 0 } = dna.fit.params;
    const expected = cubicBezier(x1, y1, x2, y2);
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      expect(ease(t)).toBeCloseTo(expected(t), 10);
    }

    const baseScale = 2;
    const span = dna.durationFrames / dna.fps;
    const keyframes = fittedCardKeyframes(dna, { idPrefix: "t", baseScale, holdUntil: 2 });
    expect(keyframes).toHaveLength(6);
    for (const axis of ["x", "y"] as const) {
      const axisFrames = keyframes.filter((kf) => kf.property === `scale.${axis}`);
      expect(axisFrames).toHaveLength(3);
      expect(axisFrames[0]!.time).toBe(0);
      expect(axisFrames[0]!.easing).toBe("bezier");
      expect(axisFrames[0]!.bezierHandles).toEqual({
        in: { x: x1, y: y1 },
        out: { x: x2, y: y2 },
      });
      expect(axisFrames[0]!.value).toBeCloseTo(baseScale * dna.from, 10);
      expect(axisFrames[1]!.time).toBeCloseTo(span, 10);
      expect(axisFrames[1]!.easing).toBe("linear");
      expect(axisFrames[1]!.value).toBeCloseTo(baseScale, 10);
      expect(axisFrames[2]!.time).toBe(2);
      expect(axisFrames[2]!.value).toBe(baseScale);
      expect(axisFrames[2]!.easing).toBe("linear");
    }
  });

  it("plays the raw samples exactly when asked", async () => {
    const dna = await loadMotionDna(DNA);
    const baseScale = 2;
    const span = dna.durationFrames / dna.fps;
    const keyframes = steppedCardKeyframes(dna, { idPrefix: "raw", baseScale });
    expect(keyframes).toHaveLength(16);
    const axisFrames = keyframes.filter((kf) => kf.property === "scale.y");
    expect(axisFrames).toHaveLength(8);
    dna.samples.forEach((sample, i) => {
      expect(axisFrames[i]!.time).toBeCloseTo(sample.t * span, 10);
      expect(axisFrames[i]!.value).toBeCloseTo(
        baseScale * (dna.from + (dna.to - dna.from) * sample.value),
        10,
      );
      expect(axisFrames[i]!.easing).toBe("hold");
    });
  });

  it("opens a full-width slit around the measured centre", async () => {
    const dna = await loadMotionDna(DNA);
    expect(dna.measured).toEqual({
      fromFraction: 0.0156,
      toFraction: 0.6111,
      frameHeightPx: 576,
      centerFraction: 0.4974,
    });

    const reveal = revealMask(dna, {
      id: "slit",
      clipId: "print",
      width: 1024,
      height: 576,
    });
    // 14 render frames of curve (0..13) plus the measured end between frames.
    expect(reveal.keyframes).toBe(15);
    // The DNA's from/to are normalized to the final band height (9/352), so the
    // start pixel is the measured 9px, not 0.0156 x 576 exactly.
    expect(reveal.bandPx.from).toBeCloseTo(9, 0);
    expect(reveal.bandPx.to).toBeCloseTo(0.6111 * 576, 6);

    const first = reveal.mask.keyframes[0]!;
    const last = reveal.mask.keyframes[reveal.mask.keyframes.length - 1]!;
    expect(first.time).toBe(0);
    expect(last.time).toBeCloseTo(dna.durationFrames / dna.fps, 10);
    expect(reveal.mask.keyframes.map((kf) => kf.easing)).toEqual(
      Array.from({ length: reveal.keyframes }, () => "linear"),
    );
    for (const keyframe of [first, last]) {
      expect(keyframe.path.closed).toBe(true);
      expect(keyframe.path.points.map((point) => point.x)).toEqual([0, 1, 1, 0]);
    }
    // Paths are normalised 0..1; convert back to pixels via canvas height.
    expect(first.path.points[2]!.y - first.path.points[0]!.y).toBeCloseTo(
      reveal.bandPx.from / 576,
      4,
    );
    expect(last.path.points[2]!.y - last.path.points[0]!.y).toBeCloseTo(
      reveal.bandPx.to / 576,
      4,
    );
    const centre = (last.path.points[0]!.y + last.path.points[2]!.y) / 2;
    expect(centre).toBeCloseTo(0.4974, 4);

    // Heights rise monotonically and hold after the last measured frame.
    let previous = 0;
    for (const keyframe of reveal.mask.keyframes) {
      const height = keyframe.path.points[2]!.y - keyframe.path.points[0]!.y;
      expect(height).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = height;
    }
    expect(resolveMaskEdgeAtTime(reveal.mask, 1.2).path).toEqual(last.path);
  });

  it("refuses a reveal mask when the DNA has no measured placement", async () => {
    expect(() =>
      revealMask(parseMotionDna(minimal), {
        id: "slit",
        clipId: "print",
        width: 1024,
        height: 576,
      }),
    ).toThrow(/measured/);
  });
});
