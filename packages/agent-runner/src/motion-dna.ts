/**
 * Motion DNA — a measured motion curve, played back by the renderer.
 *
 * The analyzer (`evaluation-files/test-b/motion/analyze_reference.py`) writes a
 * JSON file with the raw per-frame samples and the best parametric fit. This
 * module is deliberately small: it validates that file and turns samples into
 * engine keyframes. No timing is invented here — every keyframe time comes from
 * the measured sample.
 *
 * Playback adapters:
 * - `fittedCardKeyframes`: the fitted curve, played continuously. A bezier fit
 *   is two keyframes with the fit's control points; other families are baked at
 *   the render frame rate. The source's duplicate lattice is not reproduced.
 * - `steppedCardKeyframes`: the raw observed samples, one keyframe each. Used
 *   to verify the fit against the source, or when a DNA is marked `stepped`.
 *
 * Neither adapter invents timing. The fitted adapter uses the measured span;
 * the stepped adapter uses each sample's measured time, including gaps left by
 * dropped near-duplicate frames.
 */
import { readFile } from "node:fs/promises";
import {
  EASING_FUNCTIONS,
  cubicBezier,
  type EasingName,
} from "@kove-advanced/core/animation/easing-functions";
import type { EasingType, Keyframe } from "@kove-advanced/core/types/timeline";
import type { BezierPath, Mask, MaskKeyframe } from "@kove-advanced/core/video/mask-engine";

export interface MotionDnaSample {
  /** 1-based source frame number, when the analyzer recorded it. */
  readonly frame?: number;
  /** Normalized time in 0..1 across the measured entrance. */
  readonly t: number;
  /** Normalized value in 0..1. */
  readonly value: number;
}

export interface MotionDnaFit {
  readonly family: string;
  readonly params: Readonly<Record<string, number>>;
  readonly rmse: number;
  readonly bic: number;
  readonly samples: number;
  readonly looRmse?: number;
  readonly looMaxAbsError?: number;
  readonly selectedBy?: string;
  readonly looBestFamily?: string;
}

/**
 * Direct measurements that place the normalized curve on a frame. `fromFraction`
 * and `toFraction` are the band's first and last height as a fraction of the
 * source frame; `centerFraction` is the measured band centre.
 */
export interface MotionDnaMeasured {
  readonly fromFraction: number;
  readonly toFraction: number;
  readonly frameHeightPx: number;
  readonly centerFraction: number;
}

export interface MotionDna {
  readonly role: string;
  readonly channel: string;
  readonly from: number;
  readonly to: number;
  readonly durationFrames: number;
  readonly durationSeconds: number;
  /** Native source frame rate the samples were taken at. */
  readonly fps: number;
  readonly profile: "stepped" | "smooth";
  readonly fit: MotionDnaFit;
  readonly samples: readonly MotionDnaSample[];
  readonly droppedFrames: readonly number[];
  readonly uniqueSamples: number;
  readonly measured?: MotionDnaMeasured;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberField(source: Record<string, unknown>, key: string, where: string): number {
  const value = source[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`motion dna: ${where}.${key} must be a finite number`);
  }
  return value;
}

function stringField(source: Record<string, unknown>, key: string, where: string): string {
  const value = source[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`motion dna: ${where}.${key} must be a non-empty string`);
  }
  return value;
}

/** Validate the analyzer's JSON. Throws rather than guessing defaults. */
export function parseMotionDna(raw: unknown): MotionDna {
  if (!isRecord(raw)) throw new Error("motion dna: root must be an object");
  const samplesRaw = raw.samples;
  if (!Array.isArray(samplesRaw) || samplesRaw.length < 2) {
    throw new Error("motion dna: samples must contain at least two points");
  }
  const samples = samplesRaw.map((item, index): MotionDnaSample => {
    if (!isRecord(item)) throw new Error(`motion dna: samples[${index}] must be an object`);
    const t = numberField(item, "t", `samples[${index}]`);
    const value = numberField(item, "value", `samples[${index}]`);
    if (t < 0 || t > 1) throw new Error(`motion dna: samples[${index}].t outside 0..1`);
    const frameRaw = item.frame;
    if (frameRaw !== undefined && (typeof frameRaw !== "number" || !Number.isInteger(frameRaw))) {
      throw new Error(`motion dna: samples[${index}].frame must be an integer`);
    }
    return frameRaw === undefined ? { t, value } : { frame: frameRaw, t, value };
  });
  for (let i = 1; i < samples.length; i++) {
    if (samples[i]!.t <= samples[i - 1]!.t) {
      throw new Error("motion dna: samples must be strictly increasing in time");
    }
  }

  const fitRaw = raw.fit;
  if (!isRecord(fitRaw)) throw new Error("motion dna: fit must be an object");
  const paramsRaw = fitRaw.params;
  if (!isRecord(paramsRaw)) throw new Error("motion dna: fit.params must be an object");
  const params: Record<string, number> = {};
  for (const [key, value] of Object.entries(paramsRaw)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`motion dna: fit.params.${key} must be a finite number`);
    }
    params[key] = value;
  }

  const profile = stringField(raw, "profile", "root");
  if (profile !== "stepped" && profile !== "smooth") {
    throw new Error(`motion dna: unknown profile "${profile}"`);
  }
  const durationFrames = numberField(raw, "durationFrames", "root");
  if (durationFrames <= 0) throw new Error("motion dna: durationFrames must be positive");
  const fps = numberField(raw, "fps", "root");
  if (fps <= 0) throw new Error("motion dna: fps must be positive");

  const droppedRaw = raw.droppedFrames;
  if (droppedRaw !== undefined && !Array.isArray(droppedRaw)) {
    throw new Error("motion dna: droppedFrames must be an array");
  }
  const droppedFrames = (droppedRaw ?? []).map((frame, index) => {
    if (typeof frame !== "number" || !Number.isInteger(frame)) {
      throw new Error(`motion dna: droppedFrames[${index}] must be an integer`);
    }
    return frame;
  });

  return {
    role: stringField(raw, "role", "root"),
    channel: stringField(raw, "channel", "root"),
    from: numberField(raw, "from", "root"),
    to: numberField(raw, "to", "root"),
    durationFrames,
    durationSeconds: numberField(raw, "durationSeconds", "root"),
    fps,
    profile,
    fit: {
      family: stringField(fitRaw, "family", "fit"),
      params,
      rmse: numberField(fitRaw, "rmse", "fit"),
      bic: numberField(fitRaw, "bic", "fit"),
      samples: numberField(fitRaw, "samples", "fit"),
      ...(typeof fitRaw.looRmse === "number" ? { looRmse: fitRaw.looRmse } : {}),
      ...(typeof fitRaw.looMaxAbsError === "number" ? { looMaxAbsError: fitRaw.looMaxAbsError } : {}),
      ...(typeof fitRaw.selectedBy === "string" ? { selectedBy: fitRaw.selectedBy } : {}),
      ...(typeof fitRaw.looBestFamily === "string" ? { looBestFamily: fitRaw.looBestFamily } : {}),
    },
    samples,
    droppedFrames,
    uniqueSamples: typeof raw.uniqueSamples === "number" ? raw.uniqueSamples : samples.length,
    ...(raw.measured === undefined ? {} : { measured: parseMeasured(raw.measured) }),
  };
}

function parseMeasured(raw: unknown): MotionDnaMeasured {
  if (!isRecord(raw)) throw new Error("motion dna: measured must be an object");
  return {
    fromFraction: numberField(raw, "fromFraction", "measured"),
    toFraction: numberField(raw, "toFraction", "measured"),
    frameHeightPx: numberField(raw, "frameHeightPx", "measured"),
    centerFraction: numberField(raw, "centerFraction", "measured"),
  };
}

export async function loadMotionDna(path: string): Promise<MotionDna> {
  return parseMotionDna(JSON.parse(await readFile(path, "utf8")) as unknown);
}

export interface ScalePlaybackSpec {
  readonly idPrefix: string;
  /** Timeline time (seconds) of the first sample. */
  readonly startTime?: number;
  /** Final base scale the card must land on. */
  readonly baseScale: number;
  /** Optional override of the sample span, for a new duration. */
  readonly durationSeconds?: number;
  /** Keep the card on screen after the entrance. */
  readonly holdUntil?: number;
  /** Output frame rate for baked non-bezier families. Defaults to 30. */
  readonly renderFps?: number;
}

function keyframe(
  id: string,
  time: number,
  property: string,
  value: number,
  easing: EasingType,
): Keyframe {
  return { id, time, property, value, easing };
}

/**
 * Play the measured observations with `hold` easing.
 *
 * This is only honest when the source cadence is deliberate. The B2 reference
 * is not: its near-identical frames sit on an 18-frame resampler lattice, so
 * the analyzer drops them and marks the cadence `not-modelled`. Use this
 * adapter to verify the fit against raw samples, not as the default playback.
 */
export function steppedCardKeyframes(dna: MotionDna, spec: ScalePlaybackSpec): Keyframe[] {
  if (dna.channel !== "visibleHeight") {
    throw new Error(`motion dna: ${dna.channel} cannot drive a card reveal`);
  }
  const start = spec.startTime ?? 0;
  const span = spec.durationSeconds ?? dna.durationFrames / dna.fps;
  const scale = spec.baseScale;
  const frames: Keyframe[] = [];
  dna.samples.forEach((sample, index) => {
    const value = dna.from + (dna.to - dna.from) * sample.value;
    // The sample time is the measured time, not index/(n-1): dropped
    // duplicates leave real gaps in the observation grid.
    const time = start + sample.t * span;
    for (const axis of ["x", "y"] as const) {
      frames.push(
        keyframe(
          `${spec.idPrefix}-scale-${axis}-${index}`,
          time,
          `scale.${axis}`,
          scale * value,
          "hold",
        ),
      );
    }
  });
  // `hold` jumps at the end of a segment, so the last sample is already final.
  // Add an explicit tail only when the caller keeps the card alive afterwards.
  if (spec.holdUntil !== undefined && spec.holdUntil > start + span) {
    for (const axis of ["x", "y"] as const) {
      frames.push(
        keyframe(
          `${spec.idPrefix}-scale-${axis}-tail`,
          spec.holdUntil,
          `scale.${axis}`,
          scale * dna.to,
          "linear",
        ),
      );
    }
  }
  return frames;
}

const NAMED_FIT: Readonly<Record<string, EasingName>> = {
  linear: "linear",
  easeInQuad: "easeInQuad",
  easeOutQuad: "easeOutQuad",
  easeInCubic: "easeInCubic",
  easeOutCubic: "easeOutCubic",
  easeInOutCubic: "easeInOutCubic",
  easeOutQuart: "easeOutQuart",
  easeOutQuint: "easeOutQuint",
  easeOutExpo: "easeOutExpo",
  outBack: "easeOutBack",
};

/** The fitted easing as a pure function, matching the analyzer's families. */
export function fittedEasing(dna: MotionDna): (t: number) => number {
  const family = dna.fit.family;
  if (family === "bezier") {
    const x1 = dna.fit.params.x1 ?? 0.25;
    const y1 = dna.fit.params.y1 ?? 0.1;
    const x2 = dna.fit.params.x2 ?? 0.25;
    const y2 = dna.fit.params.y2 ?? 1;
    return cubicBezier(x1, y1, x2, y2);
  }
  if (family === "spring") {
    const zeta = dna.fit.params.zeta ?? 0.55;
    const omega = dna.fit.params.omega ?? 9;
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    return (t) =>
      1 -
      Math.exp(-zeta * omega * t) *
        (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
  }
  const name = NAMED_FIT[family];
  return name ? EASING_FUNCTIONS[name] : (t) => t;
}

/**
 * Play the fitted curve as a continuous entrance.
 *
 * A bezier fit becomes two keyframes with the fit's control points, so the
 * renderer evaluates the same cubic the analyzer fitted — no 18fps hold grid.
 * Other families are baked at the render frame rate and interpolated linearly.
 * The source's duplicate lattice is deliberately not reproduced.
 */
export function fittedCardKeyframes(dna: MotionDna, spec: ScalePlaybackSpec): Keyframe[] {
  if (dna.channel !== "visibleHeight") {
    throw new Error(`motion dna: ${dna.channel} cannot drive a card reveal`);
  }
  const start = spec.startTime ?? 0;
  const span = spec.durationSeconds ?? dna.durationFrames / dna.fps;
  const from = spec.baseScale * dna.from;
  const to = spec.baseScale * dna.to;
  const frames: Keyframe[] = [];

  if (dna.fit.family === "bezier") {
    const {
      x1 = 0.25,
      y1 = 0.1,
      x2 = 0.25,
      y2 = 1,
    } = dna.fit.params;
    for (const axis of ["x", "y"] as const) {
      frames.push({
        id: `${spec.idPrefix}-scale-${axis}-start`,
        time: start,
        property: `scale.${axis}`,
        value: from,
        easing: "bezier",
        bezierHandles: { in: { x: x1, y: y1 }, out: { x: x2, y: y2 } },
      });
      frames.push(
        keyframe(
          `${spec.idPrefix}-scale-${axis}-end`,
          start + span,
          `scale.${axis}`,
          to,
          "linear",
        ),
      );
    }
  } else {
    const fps = spec.renderFps ?? 30;
    const steps = Math.max(1, Math.round(span * fps));
    const ease = fittedEasing(dna);
    for (const axis of ["x", "y"] as const) {
      for (let i = 0; i <= steps; i++) {
        frames.push(
          keyframe(
            `${spec.idPrefix}-scale-${axis}-${i}`,
            start + (i / steps) * span,
            `scale.${axis}`,
            from + (to - from) * ease(i / steps),
            "linear",
          ),
        );
      }
    }
  }

  if (spec.holdUntil !== undefined && spec.holdUntil > start + span) {
    for (const axis of ["x", "y"] as const) {
      frames.push(
        keyframe(
          `${spec.idPrefix}-scale-${axis}-tail`,
          spec.holdUntil,
          `scale.${axis}`,
          to,
          "linear",
        ),
      );
    }
  }
  return frames;
}

export interface RevealMaskSpec {
  readonly id: string;
  readonly clipId: string;
  /** Canvas width the mask path is expressed in. */
  readonly width: number;
  /** Canvas height the measured fractions are re-applied to. */
  readonly height: number;
  readonly startTime?: number;
  readonly durationSeconds?: number;
  /** Bakery rate for the path keyframes. Defaults to 30. */
  readonly renderFps?: number;
}

export interface RevealMask {
  readonly mask: Mask;
  /** Band height in canvas pixels at the first and last keyframe. */
  readonly bandPx: { readonly from: number; readonly to: number };
  readonly keyframes: number;
}

/**
 * Turn the measured visible-height curve into a rectangular slit mask.
 *
 * The reference does not scale a card: it opens a full-width horizontal slit
 * around a fixed centre, revealing a full-size print. The mask path is that
 * slit — x pinned to the canvas edges, y from the centre ± half the measured
 * band height. Mask keyframes only support named easings, so the fitted bezier
 * is baked at the render rate; the values still come from the fit, not from an
 * authored curve.
 */
export function revealMask(dna: MotionDna, spec: RevealMaskSpec): RevealMask {
  if (dna.channel !== "visibleHeight") {
    throw new Error(`motion dna: ${dna.channel} cannot drive a reveal mask`);
  }
  const measured = dna.measured;
  if (!measured) {
    throw new Error("motion dna: reveal mask needs measured centre and end height");
  }
  const start = spec.startTime ?? 0;
  const span = spec.durationSeconds ?? dna.durationFrames / dna.fps;
  const fps = spec.renderFps ?? 30;
  const fullHeight = measured.toFraction * spec.height;
  const centerY = measured.centerFraction * spec.height;
  const ease = fittedEasing(dna);
  const valueAt = (t: number): number => dna.from + (dna.to - dna.from) * ease(t);
  const rectangle = (value: number): BezierPath => {
    // Mask paths are normalised 0..1 (see drawBezierPath / createDefaultMask);
    // the renderer scales them to the canvas. Express the slit as full-width
    // (x 0→1) with y from the measured band, normalised by canvas height.
    const height = Math.max(1, fullHeight * value);
    const top = centerY - height / 2;
    const bottom = centerY + height / 2;
    return {
      points: [
        { x: 0, y: top / spec.height },
        { x: 1, y: top / spec.height },
        { x: 1, y: bottom / spec.height },
        { x: 0, y: bottom / spec.height },
      ],
      closed: true,
    };
  };

  const keyframes: MaskKeyframe[] = [];
  // Bake on the render grid, not on a normalized 0..steps split: the last
  // measured instant (8/18s) sits between render frames, so it gets its own
  // keyframe instead of being stretched onto frame 13.
  const renderSteps = Math.max(1, Math.ceil(span * fps));
  for (let i = 0; i <= renderSteps; i += 1) {
    const time = start + i / fps;
    if (time > start + span - 1e-9) break;
    const t = (time - start) / span;
    keyframes.push({
      id: `${spec.id}-kf-${i}`,
      time,
      path: rectangle(valueAt(t)),
      easing: "linear",
    });
  }
  // `renderSteps` rounds up, so the measured end lands between two render
  // frames and needs an explicit final keyframe.
  if (keyframes[keyframes.length - 1]!.time < start + span - 1e-9) {
    keyframes.push({
      id: `${spec.id}-kf-end`,
      time: start + span,
      path: rectangle(dna.to),
      easing: "linear",
    });
  }

  return {
    mask: {
      id: spec.id,
      clipId: spec.clipId,
      type: "shape",
      path: rectangle(dna.to),
      feathering: 0,
      inverted: false,
      expansion: 0,
      opacity: 1,
      keyframes,
    },
    bandPx: {
      from: Math.max(1, fullHeight * valueAt(0)),
      to: fullHeight * dna.to,
    },
    keyframes: keyframes.length,
  };
}
