import { describe, expect, it } from "vitest";
import type {
  CreativeDirection,
  EditPlan,
  RenderedFrameObservation,
} from "@kove-advanced/creation-schema";
import { buildPlanTimeline, reviewCreativeQuality } from "./creative-quality";

/**
 * Regression tests for the creative-quality review.
 *
 * These cover the gap exposed by the Curry showcase and the corrections
 * requested in PR #24 review: the reviewer must be intent-aware (not duration
 * alone), must not equate treatment density with narrative arc, must credit
 * purposeful camera/text as payoff emphasis, must have severity semantics that
 * match revision behaviour, and must interpret the timeline with real placement
 * semantics.
 */

function segment(
  index: number,
  start: number,
  end: number,
  extra: Partial<EditPlan["segments"][number]> = {},
) {
  return {
    sourceVideoId: "video-1",
    sourceStartTime: start,
    sourceEndTime: end,
    targetPosition: index,
    trackIndex: 0,
    effects: [],
    rationale: `shot ${index}`,
    ...extra,
  };
}

function basePlan(overrides: Partial<EditPlan> = {}): EditPlan {
  return {
    segments: [],
    textElements: [],
    effects: [],
    transitions: [],
    audioDecisions: [],
    metadata: {
      targetDuration: 45,
      targetPlatform: "tiktok",
      genre: "sports",
      pacing: "fast",
      rationale: "test",
    },
    ...overrides,
  };
}

/** The committed Curry-style plan: valid, but creatively underdeveloped. */
function curryPlan(): EditPlan {
  return basePlan({
    segments: [
      segment(0, 6, 18),
      segment(1, 23, 36.5),
      segment(2, 41, 60.5, {
        cameraMoves: [{ move: "slow-push" }],
        rationale: "closing push",
      }),
    ],
    textElements: [
      { content: "hook", style: "caption", startTime: 1, duration: 2, rationale: "hook" },
      { content: "mid", style: "caption", startTime: 24, duration: 2, rationale: "mid" },
      { content: "payoff", style: "caption", startTime: 42, duration: 2, rationale: "payoff" },
    ],
    transitions: [],
    audioDecisions: [],
  });
}

const CURRY_PROMPT =
  "Curry sports showcase for TikTok. Use hard cuts and no transitions. No music — keep the natural source audio.";

describe("creative quality review", () => {
  it("1 — a deliberate long sports opening is not automatically penalized", () => {
    // A 12s opening that the brief asked for (gather → release → swish) is a
    // chosen hold, not a weak hook. The rationale articulates the intent.
    const plan = basePlan({
      segments: [
        segment(0, 0, 12, { rationale: "Hold the gather, release and full swish for impact." }),
        segment(1, 12, 18, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 18, 24, { cameraMoves: [{ move: "punch-in" }], rationale: "payoff" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 24 },
    });
    const review = reviewCreativeQuality({ plan, prompt: "Curry sports showcase, start on the gather and hold the release and swish." });

    expect(review.deviations.map((d) => d.code)).not.toContain("weak_hook");
    expect(review.needsRevision).toBe(false);
  });

  it("2 — a long opening without supporting intent is still flagged", () => {
    // A 12s opening with a generic rationale on a hook-critical brief has no
    // articulated reason for the hold, so it is a weak hook.
    const plan = curryPlan();
    const review = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });

    const codes = review.deviations.map((d) => d.code);
    expect(codes).toContain("weak_hook");
    expect(review.needsRevision).toBe(true);
  });

  it("3 — falling treatment density does not automatically mean a falling arc", () => {
    // Early shots are heavily treated, late shots are not (falling treatment
    // density), but the narrative is coherent: a clean opening and an earned
    // payoff. The reviewer must not flag a narrative-arc problem from the
    // treatment distribution.
    const plan = basePlan({
      segments: [
        segment(0, 0, 2, {
          cameraMoves: [{ move: "punch-in" }],
          effectSpecs: [{ type: "chromatic-aberration", params: {}, rationale: "hit" }],
          rationale: "hook",
        }),
        segment(1, 2, 4, {
          cameraMoves: [{ move: "slow-push" }],
          effectSpecs: [{ type: "glow", params: {}, rationale: "hit" }],
          rationale: "build",
        }),
        segment(2, 4, 6, { cameraMoves: [{ move: "pull-back" }], rationale: "payoff" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 6 },
    });
    const review = reviewCreativeQuality({ plan, prompt: "Sports highlight with a building arc." });

    const codes = review.deviations.map((d) => d.code);
    expect(codes).not.toContain("falling_arc");
    expect(codes).not.toContain("flat_arc");
    expect(review.needsRevision).toBe(false);
  });

  it("4 — a restrained final payoff with purposeful camera movement is accepted", () => {
    // The final shot is untreated in effects but carries a deliberate camera
    // move — authored emphasis — so the payoff is earned.
    const plan = basePlan({
      segments: [
        segment(0, 0, 3, { cameraMoves: [{ move: "punch-in" }], rationale: "hook" }),
        segment(1, 3, 6, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 6, 9, { cameraMoves: [{ move: "pull-back" }], rationale: "resolve the shot" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 9 },
    });
    const review = reviewCreativeQuality({ plan, prompt: "Sports showcase with a restrained, deliberate ending." });

    expect(review.deviations.map((d) => d.code)).not.toContain("unearned_payoff");
    expect(review.needsRevision).toBe(false);
  });

  it("5 — a genuinely weak payoff is detectable", () => {
    // The final shot carries no authored emphasis and the plan does not
    // articulate a resolution, so the payoff is unearned — even though the
    // plan is structurally valid.
    const plan = basePlan({
      segments: [
        segment(0, 0, 3, { cameraMoves: [{ move: "punch-in" }], rationale: "hook" }),
        segment(1, 3, 6, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 6, 11, { rationale: "shot 2" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 11 },
    });
    const review = reviewCreativeQuality({ plan, prompt: "Sports showcase with a clear payoff." });

    expect(review.deviations.map((d) => d.code)).toContain("unearned_payoff");
  });

  it("6 — a single major deviation triggers revision", () => {
    // One major finding (weak_hook) must be revision-worthy on its own. With a
    // 0.35 penalty the score is 0.65, below the 0.7 threshold.
    const plan = curryPlan();
    const review = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });

    expect(review.deviations).toHaveLength(1);
    expect(review.deviations[0]!.severity).toBe("major");
    expect(review.score).toBeLessThan(0.7);
    expect(review.needsRevision).toBe(true);
  });

  it("6b — a single moderate or minor deviation does not trigger revision alone", () => {
    // A single moderate (unearned_payoff, 0.75) or minor (thin_opening, 0.9)
    // finding is advisory; it does not force a revision on its own.
    const moderateOnly = basePlan({
      segments: [
        segment(0, 0, 2, { cameraMoves: [{ move: "punch-in" }], rationale: "hook" }),
        segment(1, 2, 5, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 5, 10, { rationale: "shot 2" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 10 },
    });
    const moderate = reviewCreativeQuality({ plan: moderateOnly, prompt: "Sports showcase with a clear payoff." });
    expect(moderate.deviations.map((d) => d.severity)).toEqual(["moderate"]);
    expect(moderate.needsRevision).toBe(false);

    const minorOnly = basePlan({
      segments: [
        segment(0, 0, 3, { rationale: "shot 0" }),
        segment(1, 3, 5, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 5, 7, { cameraMoves: [{ move: "punch-in" }], rationale: "payoff" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 7 },
    });
    const minor = reviewCreativeQuality({ plan: minorOnly, prompt: "Sports highlight." });
    expect(minor.deviations.map((d) => d.severity)).toEqual(["minor"]);
    expect(minor.needsRevision).toBe(false);
  });

  it("7 — timeline gaps and overlaps are interpreted correctly", () => {
    // Explicit targetPosition creates a gap; a second track creates an
    // overlap. The timeline must use real placement, not a sequential cursor.
    const plan = basePlan({
      segments: [
        { ...segment(0, 0, 4), targetPosition: 0, trackIndex: 0 },
        { ...segment(1, 0, 4), targetPosition: 10, trackIndex: 0 },
        { ...segment(2, 0, 4), targetPosition: 2, trackIndex: 1 },
      ],
      textElements: [
        { content: "in shot 0", style: "caption", startTime: 1, duration: 1, rationale: "caption" },
        { content: "in the gap", style: "caption", startTime: 7, duration: 1, rationale: "caption" },
      ],
      metadata: { ...basePlan().metadata, targetDuration: 14 },
    });
    const timeline = buildPlanTimeline(plan);

    // Shots are sorted by real timeline position, not by array order.
    // Segment 0 starts at 0; segment 2 (track 1) starts at 2; segment 1
    // starts at its explicit targetPosition of 10.
    expect(timeline.shots[0]!.start).toBe(0);
    expect(timeline.shots[0]!.end).toBe(4);
    expect(timeline.shots[0]!.segmentIndex).toBe(0);
    expect(timeline.shots[1]!.start).toBe(2);
    expect(timeline.shots[1]!.segmentIndex).toBe(2);
    expect(timeline.shots[2]!.start).toBe(10);
    expect(timeline.shots[2]!.segmentIndex).toBe(1);
    expect(timeline.totalDuration).toBe(14);
    // Text association uses the same coordinates: the caption at 1s lands on
    // the chronologically-first shot (segment 0, which spans 0–4); the caption
    // at 7s is in the gap and associates with no shot.
    expect(timeline.shots[0]!.hasText).toBe(true);
    expect(timeline.shots.filter((shot) => shot.hasText)).toHaveLength(1);
  });

  it("7b — opening and ending follow real timeline position, not array order", () => {
    // Segments deliberately out of chronological order: the array's first
    // element starts at t=10, the array's last starts at t=2. The opening
    // hook must judge the chronologically-first shot (t=2), not shots[0].
    const plan = basePlan({
      segments: [
        { ...segment(0, 0, 6), targetPosition: 10, trackIndex: 0, rationale: "late shot" },
        { ...segment(1, 0, 6), targetPosition: 2, trackIndex: 0, rationale: "early shot" },
        { ...segment(2, 0, 6), targetPosition: 16, trackIndex: 0, rationale: "final shot" },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 22 },
    });
    const review = reviewCreativeQuality({ plan, prompt: "sports highlight" });

    // The chronologically-first shot is a 6s hold — the brief expects a hook
    // (sports, fast pacing) and nothing articulates a deliberate hold, so
    // weak_hook still fires despite the array-order reversal.
    expect(review.deviations.some((d) => d.code === "weak_hook")).toBe(true);
  });

  it("7c — text associates to a shot by interval overlap", () => {
    // A caption that starts just before the shot but is visible during its
    // ending must count. A caption that starts after the shot has ended must
    // not. Start-time-only matching would miss the straddling caption.
    const plan = basePlan({
      segments: [{ ...segment(0, 0, 4), targetPosition: 0, trackIndex: 0 }],
      textElements: [
        // Starts before the shot (t=-0.5), visible through t=1.5 — overlaps.
        { content: "before+inside", style: "caption", startTime: -0.5, duration: 2, rationale: "caption" },
        // Starts exactly at the shot start — overlaps.
        { content: "at start", style: "caption", startTime: 0, duration: 1, rationale: "caption" },
        // Starts after the shot ends (t=5) — no overlap.
        { content: "after", style: "caption", startTime: 5, duration: 1, rationale: "caption" },
      ],
      metadata: { ...basePlan().metadata, targetDuration: 4 },
    });
    const timeline = buildPlanTimeline(plan);
    expect(timeline.shots[0]!.hasText).toBe(true);
    // Only the shot gets text; the "after" caption associates with nothing.
    expect(timeline.shots.filter((shot) => shot.hasText)).toHaveLength(1);
  });

  it("7d — a speed-adjusted segment occupies its timeline duration", () => {
    // A 2x segment has 6s of source span but only 3s of timeline duration.
    // The timeline must reconstruct the effective duration, not the source span.
    const plan = basePlan({
      segments: [
        { ...segment(0, 0, 6), targetPosition: 0, trackIndex: 0, speed: 2 },
        { ...segment(1, 0, 2), targetPosition: 3, trackIndex: 0 },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 5 },
    });
    const timeline = buildPlanTimeline(plan);
    expect(timeline.shots[0]!.duration).toBe(3);
    expect(timeline.shots[0]!.end).toBe(3);
    // A 3s opening with no cut in the hook window (2s) and no deliberate hold —
    // the brief expects a hook, so the minor note fires (not weak_hook, which
    // requires a duration beyond 2x the hook window).
    const review = reviewCreativeQuality({ plan, prompt: "sports highlight" });
    expect(review.deviations.some((d) => d.code === "thin_opening")).toBe(true);
    expect(review.deviations.some((d) => d.code === "weak_hook")).toBe(false);
  });

  it("7e — a speed ramp's timeline duration integrates 1/speed over source time", () => {
    // 1x → 0.5x over an 8s source span: the timeline duration is
    // ∫ 1/s dt = (8 / (0.5 - 1)) * ln(0.5/1) ≈ 11.09s, longer than the
    // 8s source span because the slow tail stretches playback.
    const plan = basePlan({
      segments: [
        {
          ...segment(0, 0, 8),
          targetPosition: 0,
          trackIndex: 0,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1 },
              { time: 8, speed: 0.5 },
            ],
          },
        },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 12 },
    });
    const timeline = buildPlanTimeline(plan);
    // 8 / (0.5 - 1) * ln(0.5 / 1) = -16 * -0.6931 ≈ 11.09
    expect(timeline.shots[0]!.duration).toBeCloseTo(11.09, 1);
    expect(timeline.shots[0]!.duration).toBeGreaterThan(8);
  });

  it("7f — speed-ramp keyframe times are segment-relative, not absolute source timestamps", () => {
    // A segment cut from source 20–28s (source span 8s) with keyframes at
    // relative times 0 and 8 must produce the SAME playback duration as the
    // equivalent segment starting at source 0. Before the coordinate fix, the
    // integration cursor started at sourceStartTime (20) and clamped the
    // relative keyframe times (0, 8) against [20, 28], collapsing the ramp
    // to a near-zero interval and producing a wrong duration.
    const plan = basePlan({
      segments: [
        {
          ...segment(0, 20, 28),
          targetPosition: 0,
          trackIndex: 0,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1 },
              { time: 8, speed: 0.5 },
            ],
          },
        },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 12 },
    });
    const timeline = buildPlanTimeline(plan);
    // Same integral as test 7e: ∫ 1/s over the 8s relative span ≈ 11.09.
    expect(timeline.shots[0]!.duration).toBeCloseTo(11.09, 1);
    expect(timeline.shots[0]!.duration).toBeGreaterThan(8);
  });

  it("7g — a ramp's easing changes the playback duration (not assumed linear)", () => {
    // The same 1x → 0.5x ramp, but with easeInQuad on the leading keyframe.
    // easeInQuad makes the speed drop slower then faster, so the speed is
    // higher through the middle than a linear ramp → 1/speed is lower there
    // → the integral (playback duration) is SHORTER than the linear case.
    // This verifies the integration honours the easing rather than collapsing
    // every ramp to a linear curve.
    const linear = basePlan({
      segments: [
        {
          ...segment(0, 0, 8),
          targetPosition: 0,
          trackIndex: 0,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1 },
              { time: 8, speed: 0.5 },
            ],
          },
        },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 12 },
    });
    const eased = basePlan({
      segments: [
        {
          ...segment(0, 0, 8),
          targetPosition: 0,
          trackIndex: 0,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1, easing: "easeInQuad" },
              { time: 8, speed: 0.5 },
            ],
          },
        },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 12 },
    });
    const linearDuration = buildPlanTimeline(linear).shots[0]!.duration;
    const easedDuration = buildPlanTimeline(eased).shots[0]!.duration;

    // The eased ramp is measurably different from the linear ramp.
    expect(easedDuration).not.toBeCloseTo(linearDuration, 2);
    // And directionally shorter: speed is held higher through the middle.
    expect(easedDuration).toBeLessThan(linearDuration);
    // Still longer than the raw source span (the slow tail still stretches it).
    expect(easedDuration).toBeGreaterThan(8);
  });

  it("7h — a freeze at output time zero extends the shot's timeline end", () => {
    // The renderer's getEffectiveDuration (source-playback integral) excludes
    // freeze frames, but the ACTUAL timeline extent includes them: a freeze
    // holds a source frame for its own duration at an output-time startTime,
    // and getSourceTimeAtPlaybackTime inserts that hold into the playback
    // timeline. So an 8s ramp (~11.09s source playback) with a 2s freeze at
    // output time 0 plays to ~13.09s, and the reviewer's shot.end must reflect
    // that — not the 11.09 source-playback integral alone.
    const plan = basePlan({
      segments: [
        {
          ...segment(0, 0, 8),
          targetPosition: 0,
          trackIndex: 0,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1 },
              { time: 8, speed: 0.5 },
            ],
            freezeFrames: [
              { sourceTime: 4, startTime: 0, duration: 2 },
            ],
          },
        },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 14 },
    });
    const timeline = buildPlanTimeline(plan);
    // Source-playback integral (11.09) + 2s freeze = 13.09 timeline extent.
    expect(timeline.shots[0]!.duration).toBeCloseTo(13.09, 1);
    expect(timeline.shots[0]!.end).toBeCloseTo(13.09, 1);
    expect(timeline.totalDuration).toBeCloseTo(13.09, 1);
  });

  it("7j — a freeze later in playback still extends the timeline end", () => {
    // A freeze positioned mid-playback (startTime=5, duration=2) inserts its
    // 2s hold into the timeline at that point. The total extent is still the
    // source-playback integral plus the freeze hold; the startTime positions
    // the hold but does not change the total. The reviewer must reflect the
    // extended end, not the bare source-playback integral.
    const plan = basePlan({
      segments: [
        {
          ...segment(0, 0, 8),
          targetPosition: 0,
          trackIndex: 0,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1 },
              { time: 8, speed: 0.5 },
            ],
            freezeFrames: [
              { sourceTime: 4, startTime: 5, duration: 2 },
            ],
          },
        },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 14 },
    });
    const timeline = buildPlanTimeline(plan);
    // 11.09 source playback + 2s freeze = 13.09, regardless of startTime.
    expect(timeline.shots[0]!.duration).toBeCloseTo(13.09, 1);
    expect(timeline.shots[0]!.end).toBeCloseTo(13.09, 1);
    expect(timeline.totalDuration).toBeCloseTo(13.09, 1);
  });

  it("7k — multiple freezes extend the timeline end by their combined holds", () => {
    // Two freezes (2s and 1s) insert their holds into the playback timeline,
    // so the extent is the source-playback integral plus the combined holds.
    const plan = basePlan({
      segments: [
        {
          ...segment(0, 0, 8),
          targetPosition: 0,
          trackIndex: 0,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1 },
              { time: 8, speed: 0.5 },
            ],
            freezeFrames: [
              { sourceTime: 2, startTime: 0, duration: 2 },
              { sourceTime: 6, startTime: 4, duration: 1 },
            ],
          },
        },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 15 },
    });
    const timeline = buildPlanTimeline(plan);
    // 11.09 source playback + 2s + 1s freezes = 14.09.
    expect(timeline.shots[0]!.duration).toBeCloseTo(14.09, 1);
    expect(timeline.shots[0]!.end).toBeCloseTo(14.09, 1);
    expect(timeline.totalDuration).toBeCloseTo(14.09, 1);
  });

  it("7l — a freeze beyond the natural playback end still sets the extent", () => {
    // A freeze positioned past where the variable-speed playback would
    // naturally end (startTime beyond the source-playback integral) adds a
    // tail hold: the source is clamped at sourceDuration until the freeze
    // starts, then the freeze holds. The extent is therefore at least the end
    // of the last freeze, not merely the source-playback integral plus the
    // freeze duration. This is why timelineExtent takes the max with the last
    // freeze's end, rather than blindly summing freeze durations.
    const plan = basePlan({
      segments: [
        {
          ...segment(0, 0, 8),
          targetPosition: 0,
          trackIndex: 0,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1 },
              { time: 8, speed: 0.5 },
            ],
            freezeFrames: [
              // startTime 15 is past the ~11.09s source-playback end.
              { sourceTime: 8, startTime: 15, duration: 2 },
            ],
          },
        },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 18 },
    });
    const timeline = buildPlanTimeline(plan);
    // Source-playback ends ~11.09, tail hold to 15, freeze 15–17 → extent 17.
    // (Blindly summing would give ~13.09, missing the tail hold.)
    expect(timeline.shots[0]!.duration).toBeCloseTo(17, 0);
    expect(timeline.shots[0]!.end).toBeCloseTo(17, 0);
    expect(timeline.totalDuration).toBeCloseTo(17, 0);
  });

  it("7i — implicit placement after a speed-adjusted segment uses source-span track ends", () => {
    // computePlanPlacement sizes track ends from the SOURCE SPAN, so an
    // implicitly-placed next segment starts at the previous segment's
    // source-span end — not its playback end. A slow ramp's playback
    // (11.09s) extends past that start, so the reviewer represents a real
    // overlap (the slow shot's playback end sits past the next shot's start)
    // rather than masking it. This keeps the reviewer's starts consistent
    // with the materializer's placement while playback ends stay accurate.
    const plan = basePlan({
      segments: [
        {
          ...segment(0, 0, 8),
          targetPosition: 0,
          trackIndex: 0,
          speedRamp: {
            keyframes: [
              { time: 0, speed: 1 },
              { time: 8, speed: 0.5 },
            ],
          },
        },
        // Implicit placement: omit targetPosition so computePlanPlacement
        // falls through to the source-span track end.
        { ...segment(1, 0, 4), trackIndex: 0, targetPosition: undefined },
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 16 },
    });
    const timeline = buildPlanTimeline(plan);
    // Shots are sorted chronologically: the slow ramp is first.
    const slow = timeline.shots[0]!;
    const next = timeline.shots[1]!;
    // The slow segment's playback duration is the ramp integral (~11.09),
    // longer than its 8s source span.
    expect(slow.duration).toBeCloseTo(11.09, 1);
    // The next segment starts at the slow segment's SOURCE-SPAN end (8),
    // which is what computePlanPlacement / the materializer use.
    expect(next.start).toBe(8);
    // The slow segment's playback end extends past the next segment's start,
    // representing the real overlap rather than forcing a source-span end.
    expect(slow.end).toBeGreaterThan(next.start);
    expect(slow.end).toBeCloseTo(11.09, 1);
  });

  it("explicit creative restraint is respected", () => {
    const plan = curryPlan();
    const review = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });

    expect(review.explicitConstraints).toContain("no transitions (hard cuts only)");
    expect(review.explicitConstraints).toContain("hard cuts");
    expect(review.explicitConstraints).toContain("no added music");
    expect(review.explicitConstraints).toContain("natural source audio");

    // No deviation may assert a transition or music deficiency.
    for (const deviation of review.deviations) {
      expect(deviation.rationale.toLowerCase()).not.toContain("transition");
      expect(deviation.rationale.toLowerCase()).not.toContain("music");
    }
    expect(review.revisionBrief).toContain("Preserve these explicit constraints");
    expect(review.revisionBrief).toContain("no transitions");
  });

  it("unavailable visual review is represented honestly", () => {
    const plan = curryPlan();
    const unavailable = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });
    expect(unavailable.visualReviewStatus).toBe("unavailable");

    const observations: RenderedFrameObservation[] = [
      { timestamp: 0, sharpness: 0.8, subjectVisibility: 0.7, textLegibility: 0.9 },
    ];
    const reviewed = reviewCreativeQuality({
      plan,
      prompt: CURRY_PROMPT,
      renderedObservations: observations,
    });
    expect(reviewed.visualReviewStatus).toBe("reviewed");
  });

  it("revision brief preserves intent and explicit constraints", () => {
    const plan = curryPlan();
    const review = reviewCreativeQuality({ plan, prompt: CURRY_PROMPT });
    expect(review.needsRevision).toBe(true);
    expect(review.revisionBrief).toContain("Preserve these explicit constraints");
    expect(review.revisionBrief).toContain("hard cuts");
    expect(review.revisionBrief).toContain("a strong opening");
    expect(review.revisionBrief).toContain("Do not add effects, transitions, text or camera moves to satisfy a quota");
    expect(review.revisionBrief).toContain("keeping every choice that already works");
  });

  it("no endless revision loops — pure and deterministic, never mutates the plan", () => {
    const plan = curryPlan();
    const input = { plan, prompt: CURRY_PROMPT };
    const first = reviewCreativeQuality(input);
    const second = reviewCreativeQuality(input);
    expect(second).toEqual(first);
    expect(first.needsRevision).toBe(true);

    const before = JSON.stringify(plan);
    reviewCreativeQuality(input);
    expect(JSON.stringify(plan)).toBe(before);
  });

  it("CreativeDirection sequence roles inform intent", () => {
    // A CreativeDirection that declares a payoff role makes the brief expect a
    // payoff even when the prompt wording is neutral.
    const plan = basePlan({
      segments: [
        segment(0, 0, 3, { cameraMoves: [{ move: "punch-in" }], rationale: "hook" }),
        segment(1, 3, 6, { cameraMoves: [{ move: "slow-push" }], rationale: "build" }),
        segment(2, 6, 11, { rationale: "shot 2" }),
      ],
      textElements: [],
      metadata: { ...basePlan().metadata, targetDuration: 11, genre: "documentary" },
    });
    const direction: CreativeDirection = {
      id: "dir-1",
      premise: "test",
      sequence: [
        { momentIds: ["m1"], role: "hook", evidence: [{ type: "segment", videoId: "video-1", segmentId: "s1", startTime: 0 }], interpretation: "open" },
        { momentIds: ["m2"], role: "payoff", evidence: [{ type: "segment", videoId: "video-1", segmentId: "s2", startTime: 6 }], interpretation: "final beat" },
      ],
      temporalIntent: [],
      tradeoffs: [],
      evidence: [{ type: "segment", videoId: "video-1", segmentId: "s1", startTime: 0 }],
    };
    const review = reviewCreativeQuality({ plan, prompt: "A calm edit.", creativeDirection: direction });
    expect(review.deviations.map((d) => d.code)).toContain("unearned_payoff");
  });
});
