import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project } from "@kove-advanced/core/types/project";
import type { EditingHost, HostFeatures, TimelineFrame } from "../host";
import { HeadlessHost } from "../headless-host";
import { executeTool } from "../executor";
import { _resetPlanState, setPlanEditRankingEnabled } from "../registry";
import { makeEmptyProject } from "../test-fixtures";
import { installPixelShim, restorePixelShim, patternFrameDataUrl } from "../test-pixel-shim";
import { createTurnContext, type PlanEditArtifacts } from "../turn-context";
import { MockLLMClient, type LLMClient, type LLMResponse, type LLMToolUse, type LLMTurnInput } from "../llm";
import type { Action, ActionResult } from "@kove-advanced/core/types/actions";
import type { EditPlan } from "@kove-advanced/creation-schema";

/**
 * Integration tests for the creative-quality review wiring in `plan_edit`.
 *
 * These cover the PR #24 corrections that require the full tool flow:
 *   8. The returned creative-quality report describes the final committed plan
 *      after a rendered repair changes it.
 *   9. Creative-quality deviations appear in the out-of-band revision reasons.
 *   10. A revision can be reported as applied without falsely claiming its
 *       quality improved (before/after scores are exposed).
 */

beforeEach(() => {
  setPlanEditRankingEnabled(false);
});

afterEach(() => restorePixelShim());

// ---------------------------------------------------------------------------
// Harness for tests 9 & 10 (no rendering)
// ---------------------------------------------------------------------------

const END: LLMResponse = { text: "Done.", stopReason: "end_turn", toolUses: [] };

function planResponse(input: Record<string, unknown>): LLMResponse {
  return {
    text: "",
    stopReason: "tool_use",
    toolUses: [{ id: `plan-${Math.random().toString(36).slice(2)}`, name: "submit_edit_plan", input }],
  };
}

class ScriptedLLM implements LLMClient {
  calls = 0;
  readonly systems: string[] = [];
  readonly users: string[] = [];
  private readonly inner: MockLLMClient;
  constructor(script: LLMResponse[]) {
    this.inner = new MockLLMClient([...script, END]);
  }
  async complete(input: LLMTurnInput): Promise<LLMResponse> {
    this.calls += 1;
    if (input.system) this.systems.push(input.system);
    for (const message of input.messages ?? []) {
      if ("content" in message && typeof message.content === "string") {
        this.users.push(message.content);
      }
    }
    return this.inner.complete();
  }
}

function makeProject(id: string): Project {
  return {
    ...makeEmptyProject(),
    id,
    mediaLibrary: {
      items: [
        { id: "video-1", name: "footage.mp4", type: "video", metadata: { duration: 10 } },
        { id: "audio-1", name: "track.mp3", type: "audio", metadata: { duration: 10 } },
      ],
    },
  } as unknown as Project;
}

interface NoRenderHarness {
  host: EditingHost;
  project: Project;
  llm: ScriptedLLM;
}

function noRenderHarness(script: LLMResponse[], projectId = "cq-norender"): NoRenderHarness {
  _resetPlanState(projectId);
  const project = makeProject(projectId);
  const host = new HeadlessHost(project) as HeadlessHost & EditingHost;
  // Stub the overlay surface the materializer uses.
  let textSeq = 0;
  host.createTextOverlay = async () => ({ id: `text-${(textSeq += 1)}`, trackId: "text-track" });
  host.removeOverlay = async () => true;
  const llm = new ScriptedLLM(script);
  host.llm = { client: llm, provider: "openai" };
  return { host: host as unknown as EditingHost, project, llm };
}

/** A creatively weak plan: a 6s untreated opening on a hook-critical brief. */
function weakHookPlan(): Record<string, unknown> {
  return {
    segments: [
      {
        sourceVideoId: "video-1",
        sourceStartTime: 0,
        sourceEndTime: 6,
        trackIndex: 0,
        targetPosition: 0,
        effects: [],
        rationale: "shot 0",
      },
      {
        sourceVideoId: "video-1",
        sourceStartTime: 6,
        sourceEndTime: 8,
        trackIndex: 0,
        targetPosition: 6,
        effects: [],
        cameraMoves: [{ move: "slow-push" }],
        rationale: "payoff",
      },
    ],
    textElements: [],
    effects: [],
    transitions: [],
    audioDecisions: [],
    metadata: {
      targetDuration: 8,
      targetPlatform: "tiktok",
      genre: "sports",
      pacing: "fast",
      rationale: "test",
    },
  };
}

/** A structurally valid revised plan that still carries the weak hook. */
function stillWeakRevisedPlan(): Record<string, unknown> {
  return {
    ...weakHookPlan(),
    segments: [
      {
        sourceVideoId: "video-1",
        sourceStartTime: 0,
        sourceEndTime: 6,
        trackIndex: 0,
        targetPosition: 0,
        effects: [],
        rationale: "opening",
      },
      {
        sourceVideoId: "video-1",
        sourceStartTime: 6,
        sourceEndTime: 8,
        trackIndex: 0,
        targetPosition: 6,
        effects: [],
        cameraMoves: [{ move: "slow-push" }],
        rationale: "close",
      },
    ],
  };
}

/**
 * A revised plan where the opening is actually fixed: a short authored 2s
 * opening (with a cut landing inside the hook window) plus the payoff. Used to
 * verify that a successful revision still records why it was triggered.
 */
function fixedPlan(): Record<string, unknown> {
  return {
    ...weakHookPlan(),
    segments: [
      {
        sourceVideoId: "video-1",
        sourceStartTime: 0,
        sourceEndTime: 2,
        trackIndex: 0,
        targetPosition: 0,
        effects: [],
        cameraMoves: [{ move: "punch-in" }],
        rationale: "punchy opening beat",
      },
      {
        sourceVideoId: "video-1",
        sourceStartTime: 2,
        sourceEndTime: 4,
        trackIndex: 0,
        targetPosition: 2,
        effects: [],
        rationale: "mid shot",
      },
      {
        sourceVideoId: "video-1",
        sourceStartTime: 4,
        sourceEndTime: 6,
        trackIndex: 0,
        targetPosition: 4,
        effects: [],
        cameraMoves: [{ move: "slow-push" }],
        rationale: "close",
      },
    ],
    metadata: { targetDuration: 6, targetPlatform: "tiktok", genre: "sports", pacing: "fast", rationale: "test" },
  };
}

// ---------------------------------------------------------------------------
// Test 9 & 10
// ---------------------------------------------------------------------------

describe("creative-quality revision reporting", () => {
  it("9 — creative-quality deviations appear in evaluation telemetry", async () => {
    const h = noRenderHarness([
      planResponse(weakHookPlan()),
      planResponse(stillWeakRevisedPlan()),
    ]);
    const artifacts: PlanEditArtifacts[] = [];
    const result = await executeTool(
      "plan_edit",
      { prompt: "make a sports highlight", genreId: "sports-highlight" },
      h.host,
      createTurnContext(false, (emitted) => { artifacts.push(emitted); }),
    );

    expect(result.ok, result.error?.message ?? result.summary).toBe(true);
    expect(h.llm.calls).toBe(2); // plan + one revision

    expect(artifacts).toHaveLength(1);
    const reasons = artifacts[0]!.revisionReasons;
    expect(reasons.some((reason) => reason.includes("weak_hook"))).toBe(true);
    expect(artifacts[0]!.revisionApplied).toBe(true);
  });

  it("9b — a successful revision keeps its reason in telemetry", async () => {
    // When the revision actually fixes the weak hook, the final review no
    // longer contains weak_hook. The telemetry must still record weak_hook as
    // the reason the revision happened — the initial deviations, not the
    // final remaining ones.
    const h = noRenderHarness([
      planResponse(weakHookPlan()),
      planResponse(fixedPlan()),
    ]);
    const artifacts: PlanEditArtifacts[] = [];
    const result = await executeTool(
      "plan_edit",
      { prompt: "make a sports highlight", genreId: "sports-highlight" },
      h.host,
      createTurnContext(false, (emitted) => { artifacts.push(emitted); }),
    );

    expect(result.ok, result.error?.message ?? result.summary).toBe(true);
    expect(artifacts).toHaveLength(1);

    // The reason is preserved even though the final review is clean.
    const reasons = artifacts[0]!.revisionReasons;
    expect(reasons.some((reason) => reason.includes("weak_hook"))).toBe(true);

    const data = result.data as Record<string, unknown>;
    const cq = data.creativeQuality as {
      score: number;
      needsRevision: boolean;
      revisionAttempted?: boolean;
      previousScore?: number;
      revisionImproved?: boolean;
      deviations: Array<{ code: string }>;
    };
    // The final review is clean — the fix worked.
    expect(cq.needsRevision).toBe(false);
    expect(cq.deviations).toHaveLength(0);
    // But the before/after comparison proves the revision improved quality.
    expect(cq.revisionAttempted).toBe(true);
    expect(cq.revisionImproved).toBe(true);
    expect(cq.previousScore).toBeLessThan(cq.score);
  });

  it("10 — a revision can be applied without falsely claiming quality improved", async () => {
    const h = noRenderHarness([
      planResponse(weakHookPlan()),
      planResponse(stillWeakRevisedPlan()),
    ]);
    const result = await executeTool(
      "plan_edit",
      { prompt: "make a sports highlight", genreId: "sports-highlight" },
      h.host,
      createTurnContext(false),
    );

    expect(result.ok, result.error?.message ?? result.summary).toBe(true);
    const data = result.data as Record<string, unknown>;

    // The revision was applied (a revised plan passed validation).
    expect(data.planReview && (data.planReview as { revisionApplied?: boolean }).revisionApplied).toBe(true);

    const cq = data.creativeQuality as {
      score: number;
      revisionAttempted?: boolean;
      previousScore?: number;
      revisionImproved?: boolean;
    };
    // The revision was attempted and the before/after scores are exposed.
    expect(cq.revisionAttempted).toBe(true);
    expect(cq.previousScore).toBeCloseTo(0.65, 2);
    // The revised plan did not improve creative quality — the report does not
    // claim it did.
    expect(cq.revisionImproved).toBe(false);
    expect(cq.score).toBeCloseTo(0.65, 2);
  });
});

// ---------------------------------------------------------------------------
// Harness for test 8 (rendered repair)
// ---------------------------------------------------------------------------

function planToolUse(id: string, input: unknown): LLMToolUse {
  return { id, name: "submit_edit_plan", input } as LLMToolUse;
}

function blackFrame(): TimelineFrame & { width: number; height: number } {
  return {
    dataUrl: patternFrameDataUrl({ pattern: "black" }),
    mimeType: "image/jpeg" as const,
    width: 96,
    height: 64,
    renderer: "pixel-shim",
  };
}

function makeRenderHost(options: { projectId: string; llmScript: LLMResponse[] }): {
  host: EditingHost;
  project: Project;
  llmCalls: LLMTurnInput[];
} {
  _resetPlanState(options.projectId);
  const project = {
    ...makeEmptyProject(),
    id: options.projectId,
    mediaLibrary: {
      items: [{ id: "video-1", name: "test.mp4", type: "video", metadata: { duration: 8 } }],
    },
  } as unknown as ReturnType<typeof makeEmptyProject>;
  const baseHost = new HeadlessHost(project);
  const llmCalls: LLMTurnInput[] = [];
  let llmIndex = 0;
  const host = baseHost as HeadlessHost & EditingHost;
  const baseFeatures: HostFeatures = baseHost.features();
  host.features = () => ({ ...baseFeatures, renderTimelineFrame: true });
  host.renderTimelineFrame = async (): Promise<TimelineFrame> => blackFrame();
  host.llm = {
    provider: "openai",
    client: {
      complete: async (input: LLMTurnInput): Promise<LLMResponse> => {
        llmCalls.push(input);
        const next = options.llmScript[llmIndex];
        llmIndex += 1;
        if (!next) return { text: "script exhausted", toolUses: [], stopReason: "end_turn" as const };
        return next;
      },
    },
  };
  let textSeq = 0;
  host.createTextOverlay = async () => ({ id: `text-${(textSeq += 1)}`, trackId: "text-track" });
  host.removeOverlay = async () => true;
  const baseApplyAction = baseHost.applyAction.bind(baseHost);
  host.applyAction = async (action: Action): Promise<ActionResult> => baseApplyAction(action);
  return { host: host as unknown as EditingHost, project, llmCalls };
}

function lowConfidenceSegmentMap(): unknown {
  return {
    videos: [{
      videoId: "video-1",
      sourceFile: "test.mp4",
      duration: 8,
      resolution: { width: 1920, height: 1080 },
      fps: 30,
      totalFrames: 240,
      segments: [{
        id: "video-1-seg-0",
        startTime: 0,
        endTime: 8,
        sceneType: "b-roll",
        motionLevel: "medium",
        description: "sampled footage",
        hasDialogue: false,
        visualContent: "test content",
        confidence: 0.4,
      }],
    }],
  };
}

/** A creatively clean plan that still renders to black (triggers the repair). */
function cleanPlan(): unknown {
  return {
    segments: [
      { sourceVideoId: "video-1", sourceStartTime: 0, sourceEndTime: 2, trackIndex: 0, targetPosition: 0, effects: [], cameraMoves: [{ move: "punch-in" }], rationale: "hook" },
      { sourceVideoId: "video-1", sourceStartTime: 2, sourceEndTime: 4, trackIndex: 0, targetPosition: 2, effects: [], cameraMoves: [{ move: "slow-push" }], rationale: "payoff" },
    ],
    textElements: [],
    effects: [],
    transitions: [],
    audioDecisions: [],
    metadata: { targetDuration: 4, targetPlatform: "social", genre: "highlight", pacing: "fast", rationale: "test" },
  };
}

/** A repaired plan that is structurally valid but creatively weak (6s opening). */
function weakRepairedPlan(): unknown {
  return {
    segments: [
      { sourceVideoId: "video-1", sourceStartTime: 0, sourceEndTime: 6, trackIndex: 0, targetPosition: 0, effects: [], rationale: "shot 0" },
      { sourceVideoId: "video-1", sourceStartTime: 6, sourceEndTime: 8, trackIndex: 0, targetPosition: 6, effects: [], cameraMoves: [{ move: "slow-push" }], rationale: "payoff" },
    ],
    textElements: [],
    effects: [],
    transitions: [],
    audioDecisions: [],
    metadata: { targetDuration: 8, targetPlatform: "social", genre: "highlight", pacing: "fast", rationale: "test" },
  };
}

describe("creative-quality final-plan reporting", () => {
  it("8 — the creative-quality report describes the final committed plan after rendered repair", async () => {
    installPixelShim();
    const harness = makeRenderHost({
      projectId: "cq-rendered-repair",
      llmScript: [
        { text: "", stopReason: "tool_use", toolUses: [planToolUse("plan-1", cleanPlan())] },
        { text: "", stopReason: "tool_use", toolUses: [planToolUse("plan-repair", weakRepairedPlan())] },
      ],
    });

    const result = await executeTool(
      "plan_edit",
      { prompt: "make a highlight", segmentMap: lowConfidenceSegmentMap() },
      harness.host,
    );

    expect(result.ok, result.error?.message ?? result.summary).toBe(true);
    const data = result.data as Record<string, unknown>;

    // The rendered repair was applied and replaced the first plan.
    expect(data.quality && (data.quality as { repairApplied?: boolean }).repairApplied).toBe(true);

    // The committed plan is the repaired (creatively weak) plan.
    const editPlan = data.editPlan as EditPlan;
    expect(editPlan.segments).toHaveLength(2);
    expect(editPlan.segments[0]!.sourceEndTime - editPlan.segments[0]!.sourceStartTime).toBe(6);

    // The creative-quality report describes the FINAL plan, not the clean
    // pre-repair plan: it flags the weak hook on the repaired plan.
    const cq = data.creativeQuality as {
      needsRevision: boolean;
      score: number;
      deviations: Array<{ code: string }>;
    };
    expect(cq.needsRevision).toBe(true);
    expect(cq.score).toBeLessThan(0.7);
    expect(cq.deviations.map((d) => d.code)).toContain("weak_hook");
  });
});
