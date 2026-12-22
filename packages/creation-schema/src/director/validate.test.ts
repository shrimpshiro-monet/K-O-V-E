import { describe, expect, it } from "vitest";
import type { EditPlan, SegmentMap } from "./index";
import {
  canonicalizePlanTransitions,
  canonicalizeTransitionType,
  isSupportedTransitionType,
  normalizeEditPlan,
  relayPlanSegmentsSequentially,
  summarizeSegmentMap,
  validateEditPlan,
} from "./index";

const plan: EditPlan = {
  segments: [
    {
      sourceVideoId: "video-1",
      sourceStartTime: 4,
      sourceEndTime: 4,
      trackIndex: 0,
      targetPosition: 0,
      effects: [],
      rationale: "test",
    },
  ],
  textElements: [],
  effects: [],
  transitions: [],
  audioDecisions: [],
  metadata: {
    targetDuration: 4,
    targetPlatform: "social",
    genre: "test",
    pacing: "medium",
    rationale: "test",
  },
};

describe("director validation helpers", () => {
  it("repairs zero-length plan ranges to the source duration", () => {
    const map: SegmentMap = {
      videos: [{ videoId: "video-1", duration: 12, segments: [] }],
    };
    const normalized = normalizeEditPlan(plan, map);
    expect(normalized.segments[0].sourceStartTime).toBe(0);
    expect(normalized.segments[0].sourceEndTime).toBe(12);
  });

  it("relativizes absolute speed-ramp keyframes and leaves relative ones alone", () => {
    const map: SegmentMap = {
      videos: [{ videoId: "video-1", duration: 44, segments: [] }],
    };
    const withRamps: EditPlan = {
      ...plan,
      segments: [
        {
          ...plan.segments[0]!,
          sourceStartTime: 40,
          sourceEndTime: 44,
          speedRamp: {
            keyframes: [
              { time: 40, speed: 1 },
              { time: 41, speed: 3 },
              { time: 44, speed: 1 },
            ],
            freezeFrames: [{ sourceTime: 43, startTime: 2, duration: 0.5 }],
          },
        },
        {
          ...plan.segments[0]!,
          targetPosition: 4,
          sourceStartTime: 10,
          sourceEndTime: 14,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1 },
              { time: 2, speed: 0.5 },
            ],
          },
        },
      ],
    };
    const normalized = normalizeEditPlan(withRamps, map);
    expect(normalized.segments[0].speedRamp?.keyframes.map((k) => k.time)).toEqual([0, 1, 4]);
    expect(normalized.segments[0].speedRamp?.freezeFrames?.[0]?.sourceTime).toBe(3);
    expect(normalized.segments[1].speedRamp?.keyframes.map((k) => k.time)).toEqual([0, 2]);
    const issues = validateEditPlan(normalized, map).filter(
      (issue) => issue.code === "speed_keyframe_out_of_range",
    );
    expect(issues).toEqual([]);
  });

  it("rejects more than three composed camera moves on a single shot", () => {
    const map: SegmentMap = {
      videos: [{ videoId: "video-1", duration: 12, segments: [] }],
    };
    const cameraMoves = [
      { move: "slow-push" },
      { move: "drift-left" },
      { move: "tilt-up" },
      { move: "handheld" },
    ] as const;
    const issues = validateEditPlan({
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
      segments: [{
        ...plan.segments[0]!,
        sourceStartTime: 0,
        sourceEndTime: 4,
        cameraMoves,
      }],
    }, map).filter((issue) => issue.code === "too_many_camera_moves");

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      severity: "error",
      path: "segments.0.cameraMoves",
    });
    expect(issues[0]?.message).toContain("1-3 composed moves");
  });

  it("contracts effect intensity to 0..1 instead of rejecting cosmetic overdrive", () => {
    const map: SegmentMap = {
      videos: [{ videoId: "video-1", duration: 12, segments: [] }],
    };
    const withSpecs: EditPlan = {
      ...plan,
      segments: [
        {
          ...plan.segments[0]!,
          sourceStartTime: 0,
          sourceEndTime: 4,
          effectSpecs: [
            { type: "glow", params: { radius: 15 }, intensity: 1.5, rationale: "hit" },
            { type: "vignette", params: {}, intensity: -0.2, rationale: "mood" },
            { type: "contrast", params: {}, intensity: 0.6, rationale: "ok" },
          ],
        },
      ],
      effects: [{ type: "glow", params: {}, intensity: 2, rationale: "plan-level" }],
    };
    const normalized = normalizeEditPlan(withSpecs, map);
    expect(normalized.segments[0].effectSpecs?.map((e) => e.intensity)).toEqual([1, 0, 0.6]);
    expect(normalized.effects[0]?.intensity).toBe(1);
    const issues = validateEditPlan(normalized, map).filter(
      (issue) => issue.code === "effect_intensity_out_of_range",
    );
    expect(issues).toEqual([]);
  });

  it("summarizes malformed durations without throwing", () => {
    const map = { videos: [{ videoId: "video-1", duration: undefined, segments: [] }] } as unknown as SegmentMap;
    expect(summarizeSegmentMap(map)).toContain("0.0s total");
  });


  it("keeps every advertised transition name in sync with the renderer vocabulary", () => {
    // The prompt tells the model exactly these names; the validator must accept
    // each one or the model would be punished for following instructions.
    const advertised = [
      "crossZoom",
      "zoomBlur",
      "motionSmear",
      "strobeCut",
      "impactShake",
      "lumaWipe",
      "inkBleed",
      "tileFlip",
      "sliceSlide",
      "lightLeak",
      "vhsScan",
      "paperBurn",
      "pixelSort",
      "filmRoll",
    ];
    for (const type of advertised) {
      expect(isSupportedTransitionType(type), type).toBe(true);
      expect(canonicalizeTransitionType(type), type).toBe(type);
    }
    expect(advertised).toHaveLength(14);
  });

  it("canonicalizes second-wave transition aliases instead of rejecting them", () => {
    expect(canonicalizeTransitionType("whip-zoom")).toBe("crossZoom");
    expect(canonicalizeTransitionType("Whip Zoom")).toBe("crossZoom");
    expect(canonicalizeTransitionType("datamosh")).toBe("pixelSort");
    expect(canonicalizeTransitionType("luma-dissolve")).toBe("lumaWipe");
    expect(canonicalizeTransitionType("burn-through")).toBe("paperBurn");
    expect(canonicalizeTransitionType("tape-wipe")).toBe("vhsScan");
    expect(canonicalizeTransitionType("card-flip")).toBe("tileFlip");
    expect(canonicalizeTransitionType("film-roll")).toBe("filmRoll");
  });

  it("drops hard cuts but keeps rendered second-wave transitions", () => {
    const withTransitions: EditPlan = {
      ...plan,
      segments: [plan.segments[0]!, { ...plan.segments[0]!, targetPosition: 4 }],
      transitions: [
        { afterSegmentIndex: 0, type: "hardCut", duration: 0.2, rationale: "cut" },
        { afterSegmentIndex: 0, type: "impactShake", duration: 0.3, rationale: "hit" },
      ],
    };
    const canonical = canonicalizePlanTransitions(withTransitions);
    expect(canonical.transitions.map((transition) => transition.type)).toEqual(["impactShake"]);
  });

  it("accepts second-wave transitions through validation", () => {
    const map: SegmentMap = {
      videos: [{ videoId: "video-1", duration: 12, segments: [] }],
    };
    const result = validateEditPlan(
      {
        ...plan,
        segments: [plan.segments[0]!, { ...plan.segments[0]!, targetPosition: 4 }],
        transitions: [
          { afterSegmentIndex: 0, type: "zoomBlur", duration: 0.3, rationale: "whip" },
          { afterSegmentIndex: 0, type: "not-a-transition", duration: 0.3, rationale: "nope" },
        ],
      },
      map,
    );
    const unsupported = result.filter((issue) => issue.code === "unsupported_transition");
    // Exactly one rejection: zoomBlur is accepted, only the junk name is flagged.
    expect(unsupported).toHaveLength(1);
    expect(unsupported[0]!.message).toContain("not-a-transition");
  });

  it("repairs non-positive transition durations", () => {
    const planWithTransition: EditPlan = {
      ...plan,
      segments: [
        { ...plan.segments[0], sourceStartTime: 0, sourceEndTime: 4 },
        { ...plan.segments[0], sourceStartTime: 4, sourceEndTime: 8 },
      ],
      transitions: [{ afterSegmentIndex: 0, type: "glitch", duration: 0, rationale: "test" }],
    };
    const normalized = normalizeEditPlan(planWithTransition, {
      videos: [{ videoId: "video-1", duration: 12, segments: [] }],
    });

    expect(normalized.transitions[0].duration).toBe(0.25);
  });

  it("validates speed ramps against source duration and speed limits", () => {
    const issues = validateEditPlan({
      ...plan,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        speedRamp: {
          keyframes: [
            { time: 0, speed: 1 },
            { time: 2, speed: 3 },
          ],
          freezeFrames: [{ sourceTime: 1, startTime: 1, duration: 0.5 }],
        },
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(issues).toHaveLength(0);
  });

  it("warns about orphaned split layouts and rejects invalid custom rectangles", () => {
    const issues = validateEditPlan({
      ...plan,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        layout: { region: "split-left" },
      }],
      metadata: { ...plan.metadata, targetDuration: 4 },
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(issues.map((issue) => issue.code)).toContain("orphan_split_layout");

    const invalid = validateEditPlan({
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
      segments: [{ ...plan.segments[0], sourceStartTime: 0, sourceEndTime: 4, layout: { region: "custom", customRect: { x: 0.8, y: 0, width: 0.5, height: 1 } } }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(invalid.map((issue) => issue.code)).toContain("invalid_layout_rect");
  });

  it("validates motion moment segment references and timing", () => {
    const issues = validateEditPlan({
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
      motionMoments: [{ move: "3d-title-card", segmentIndex: 4, atTime: -1, duration: 0 }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      "invalid_motion_segment",
      "invalid_motion_time",
      "invalid_motion_duration",
    ]));
  });

  it("rejects invalid composable effect controls", () => {
    const issues = validateEditPlan({
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{
          type: "chromatic-aberration",
          params: {},
          intensity: 1.5,
          startOffset: -0.1,
          duration: 0,
          easing: "",
          rationale: "test",
        }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      "effect_intensity_out_of_range",
      "effect_offset_out_of_range",
      "effect_duration_invalid",
      "effect_easing_invalid",
    ]));
  });

  it("requires hit effects to be timed and keeps them inside their segment", () => {
    const base = {
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
    };
    const untimed = validateEditPlan({
      ...base,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{ type: "flash", params: {}, rationale: "beat hit" }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(untimed.map((issue) => issue.code)).toContain("effect_timing_required");

    const outsideSegment = validateEditPlan({
      ...base,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{
          type: "flash",
          params: {},
          startOffset: 3.8,
          duration: 0.3,
          rationale: "beat hit",
        }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(outsideSegment.map((issue) => issue.code)).toContain("effect_timing_exceeds_segment");
  });

  it("rejects hit effects with only startOffset or only duration", () => {
    const base = {
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
    };
    const offsetOnly = validateEditPlan({
      ...base,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{
          type: "flash",
          params: {},
          startOffset: 1.0,
          rationale: "beat hit",
        }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(offsetOnly.map((issue) => issue.code)).toContain("effect_timing_required");

    const durationOnly = validateEditPlan({
      ...base,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{
          type: "flash",
          params: {},
          duration: 1.0,
          rationale: "beat hit",
        }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(durationOnly.map((issue) => issue.code)).toContain("effect_timing_required");
  });

  it("accepts hit effects whose timing exactly fits the segment", () => {
    const base = {
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
    };
    const exactFit = validateEditPlan({
      ...base,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{
          type: "flash",
          params: {},
          startOffset: 1.0,
          duration: 3.0,
          rationale: "beat hit",
        }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(exactFit.map((issue) => issue.code)).not.toContain("effect_timing_required");
    expect(exactFit.map((issue) => issue.code)).not.toContain("effect_timing_exceeds_segment");
  });

  it("rejects hit effect starting exactly at segment end", () => {
    const base = {
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
    };
    const atEnd = validateEditPlan({
      ...base,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{
          type: "flash",
          params: {},
          startOffset: 4.0,
          duration: 0.5,
          rationale: "beat hit",
        }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(atEnd.map((issue) => issue.code)).toContain("effect_timing_exceeds_segment");
  });

  it("rejects mixed timed and untimed effects on the same segment", () => {
    const base = {
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
    };
    const mixed = validateEditPlan({
      ...base,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [
          { type: "flash", params: {}, startOffset: 1.0, duration: 1.0, rationale: "timed" },
          { type: "flash", params: {}, rationale: "untimed" },
        ],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(mixed.map((issue) => issue.code)).toContain("effect_timing_required");
  });

  it("rejects whole-clip hit effects but permits whole-clip color grades", () => {
    const base = {
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
    };
    const wholeClipHit = validateEditPlan({
      ...base,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effects: ["vignette"],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(wholeClipHit.map((issue) => issue.code)).toContain("whole_clip_hit_effect");

    const wholeClipGrade = validateEditPlan({
      ...base,
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{ type: "colorGrade", params: { brightness: 0.5 }, rationale: "base grade" }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(wholeClipGrade.map((issue) => issue.code)).not.toContain("effect_timing_required");
  });

  it("rejects colorGrade with empty params in seg.effectSpecs", () => {
    const issues = validateEditPlan({
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{
          type: "colorGrade",
          params: {},
          rationale: "test",
        }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(issues.map((i) => i.code)).toContain("empty_color_grade_params");
  });

  it("warns on non-colorGrade effect specs with no params and no intensity", () => {
    const segment = {
      ...plan.segments[0],
      sourceStartTime: 0,
      sourceEndTime: 4,
      effectSpecs: [{ type: "chromatic-aberration", rationale: "test" }],
    };
    const map = { videos: [{ videoId: "video-1", duration: 4, segments: [] }] };
    const missing = validateEditPlan(
      // Cast: PlannedEffectSpec marks `params` required, but LLM-supplied JSON
      // routinely omits it — that is exactly the case under test.
      { ...plan, metadata: { ...plan.metadata, targetDuration: 4 }, segments: [segment] } as unknown as EditPlan,
      map,
    ).filter((issue) => issue.code === "effect_spec_missing_params");
    expect(missing).toHaveLength(1);
    expect(missing[0]!.severity).toBe("warning");

    const withIntensity = validateEditPlan(
      {
        ...plan,
        metadata: { ...plan.metadata, targetDuration: 4 },
        segments: [
          { ...segment, effectSpecs: [{ type: "chromatic-aberration", intensity: 0.7, rationale: "test" }] },
        ],
      } as unknown as EditPlan,
      map,
    );
    expect(withIntensity.map((issue) => issue.code)).not.toContain("effect_spec_missing_params");
  });

  it("rejects colorGrade with empty params in plan.effects", () => {
    const issues = validateEditPlan({
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
      effects: [{
        type: "colorGrade",
        params: {},
        targetSegmentIndex: 0,
        rationale: "test",
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(issues.map((i) => i.code)).toContain("empty_color_grade_params");
  });

  it("warns about colorGrade in seg.effects string array (implicit empty params)", () => {
    const issues = validateEditPlan({
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effects: ["colorGrade"],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
    expect(issues.map((i) => i.code)).toContain("implicit_color_grade_params");
  });

  it("accepts colorGrade aliases via isColorGradeType", () => {
    const aliases = ["colorGrade", "color-grade", "color_grading", "colorgrading", "color-grading", "color_grade"];
    for (const alias of aliases) {
      const issues = validateEditPlan({
        ...plan,
        metadata: { ...plan.metadata, targetDuration: 4 },
        effects: [{
          type: alias,
          params: { brightness: 0.5 },
          targetSegmentIndex: 0,
          rationale: "test",
        }],
      }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });
      const typeErrors = issues.filter((i) => i.code === "unknown_effect_type");
      expect(typeErrors).toHaveLength(0);
    }
  });

  it("emits a misplaced-feature hint for speed-ramp in effectSpecs", () => {
    const issues = validateEditPlan({
      ...plan,
      metadata: { ...plan.metadata, targetDuration: 4 },
      segments: [{
        ...plan.segments[0],
        sourceStartTime: 0,
        sourceEndTime: 4,
        effectSpecs: [{
          type: "speed-ramp",
          params: {},
          rationale: "match reference energy",
        }],
      }],
    }, { videos: [{ videoId: "video-1", duration: 4, segments: [] }] });

    const speedRampIssue = issues.find((i) => i.path?.endsWith(".type"));
    expect(speedRampIssue).toBeDefined();
    expect(speedRampIssue!.code).toBe("misplaced_feature");
    expect(speedRampIssue!.message).toContain("segment.speedRamp");
  });
});

describe("relayPlanSegmentsSequentially", () => {
  type PlanSegment = EditPlan["segments"][number];

  const seg = (
    index: number,
    targetPosition: number | undefined,
    trackIndex = 0,
    dur = 4,
  ): PlanSegment => ({
    sourceVideoId: "video-1",
    sourceStartTime: index * dur,
    sourceEndTime: (index + 1) * dur,
    trackIndex,
    ...(targetPosition === undefined ? {} : { targetPosition }),
    effects: [],
    rationale: `shot ${index}`,
  });

  const withSegments = (
    segments: PlanSegment[],
    transitions: EditPlan["transitions"] = [],
  ): EditPlan => ({ ...plan, segments, transitions });

  it("pushes an overlapping shot to where the previous shot on its track ends", () => {
    const { plan: relayed, changes } = relayPlanSegmentsSequentially(
      withSegments([seg(0, 0), seg(1, 2)]),
    );
    expect(changes).toEqual([{ segmentIndex: 1, from: 2, to: 4 }]);
    expect(relayed.segments.map((segment) => segment.targetPosition)).toEqual([0, 4]);
  });

  it("keeps gaps the plan asked for — only overlaps move", () => {
    const original = withSegments([seg(0, 0), seg(1, 9)]);
    const { plan: relayed, changes } = relayPlanSegmentsSequentially(original);
    expect(changes).toEqual([]);
    expect(relayed).toBe(original);
    expect(relayed.segments[1].targetPosition).toBe(9);
  });

  it("leaves complementary overlay pairs on their own tracks alone", () => {
    const { changes } = relayPlanSegmentsSequentially(
      withSegments([seg(0, 0, 0), seg(1, 0, 1)]),
    );
    expect(changes).toEqual([]);
  });

  it("never moves a segment that follows a transition — the butt-join is the cut", () => {
    // Segment 1 is pinned to 4 by the transition after segment 0; the later
    // explicit 4 collides with it and must move, not the pinned shot.
    const { plan: relayed, changes } = relayPlanSegmentsSequentially(
      withSegments(
        [seg(0, 0), seg(1, undefined), seg(2, 4)],
        [{ afterSegmentIndex: 0, type: "crossfade", duration: 0.2, rationale: "smooth" }],
      ),
    );
    expect(changes).toEqual([{ segmentIndex: 2, from: 4, to: 8 }]);
    expect(relayed.segments.map((segment) => segment.targetPosition)).toEqual([0, 4, 8]);
  });

  it("writes explicit targetPosition on every segment of a corrected plan", () => {
    const { plan: relayed } = relayPlanSegmentsSequentially(
      withSegments([seg(0, 0), seg(1, 2), seg(2, undefined)]),
    );
    expect(relayed.segments.every((segment) => Number.isFinite(segment.targetPosition))).toBe(true);
  });

  it("caps the timeline at maxEndSeconds — trims the tail and drops shots past the cap", () => {
    // Three 4s shots (0-12) for a 6s target: the middle shot loses its tail,
    // the third starts past the cap and goes away. Length is arithmetic.
    const { plan: relayed, trimmed, dropped } = relayPlanSegmentsSequentially(
      withSegments([seg(0, 0), seg(1, undefined), seg(2, undefined)]),
      { maxEndSeconds: 6 },
    );
    expect(trimmed).toBe(1);
    expect(dropped).toEqual([2]);
    expect(relayed.segments).toHaveLength(2);
    expect(relayed.segments[0].targetPosition).toBe(0);
    expect(relayed.segments[1].targetPosition).toBe(4);
    expect(relayed.segments[1].sourceEndTime - relayed.segments[1].sourceStartTime).toBeCloseTo(2, 5);
    expect(relayed.segments[1].sourceStartTime).toBe(4);
  });

  it("remaps index references when cap drops segments and drops transitions into them", () => {
    const { plan: relayed, dropped } = relayPlanSegmentsSequentially(
      withSegments(
        [seg(0, 0), seg(1, undefined), seg(2, undefined)],
        [
          { afterSegmentIndex: 0, type: "crossfade", duration: 0.2, rationale: "smooth" },
          { afterSegmentIndex: 1, type: "crossfade", duration: 0.2, rationale: "smooth" },
        ],
      ),
      { maxEndSeconds: 6 },
    );
    expect(dropped).toEqual([2]);
    // Transition into the kept boundary survives at its remapped index; the
    // transition into the dropped shot points past the kept list and goes.
    expect(relayed.transitions).toHaveLength(1);
    expect(relayed.transitions[0].afterSegmentIndex).toBe(0);
  });

  it("leaves a plan that already fits untouched when a cap is supplied", () => {
    const original = withSegments([seg(0, 0), seg(1, undefined)]);
    const { plan: relayed, trimmed, dropped, changes } = relayPlanSegmentsSequentially(
      original,
      { maxEndSeconds: 60 },
    );
    expect(trimmed).toBe(0);
    expect(dropped).toEqual([]);
    expect(changes).toEqual([]);
    expect(relayed).toBe(original);
  });
});
