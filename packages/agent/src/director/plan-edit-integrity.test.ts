import { beforeEach, describe, expect, it } from "vitest";
import type { Project } from "@kove-advanced/core/types/project";
import { TRANSITION_TYPES } from "@kove-advanced/core/types/effects";
import {
  SUPPORTED_TRANSITION_TYPES,
  pacingMatches,
} from "@kove-advanced/creation-schema";
import type { SegmentMap } from "@kove-advanced/creation-schema";
import type { EditingHost, TextOverlayOptions, OverlayRef } from "../host";
import type { ToolResult } from "../types";
import { HeadlessHost } from "../headless-host";
import { executeTool } from "../executor";
import {
  createTurnContext,
  recordExtractionOutcome,
  type DirectorFrameImage,
  type PlanEditArtifacts,
  type TurnContextOptions,
} from "../turn-context";
import { parseCreativeDecision } from "./creative-planning";
import type { CreativeDecision } from "./creative-planning";
import { setPlanEditCreativeEnabled, setPlanEditRankingEnabled } from "../registry";
import { MockLLMClient, type LLMClient, type LLMResponse, type LLMTurnInput } from "../llm";
import { getDirectorPlanState } from "./plan-state";
import { fixture as referenceFixture } from "./mirror/mirror-fixture";

beforeEach(() => {
  setPlanEditRankingEnabled(false);
  setPlanEditCreativeEnabled(true);
});

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const END: LLMResponse = { text: "Done.", stopReason: "end_turn", toolUses: [] };

function planResponse(input: Record<string, unknown>): LLMResponse {
  return {
    text: "",
    stopReason: "tool_use",
    toolUses: [{ id: `plan-${Math.random().toString(36).slice(2)}`, name: "submit_edit_plan", input }],
  };
}

/** Counts complete() calls so tests can assert bounded LLM usage. */
class CountingLLM implements LLMClient {
  calls = 0;
  /** System prompt of every call, in order — used to assert what the model was told. */
  readonly systems: string[] = [];
  /** User messages of every call, in order — the repair payload is asserted here. */
  readonly users: string[] = [];
  readonly inputs: LLMTurnInput[] = [];
  private readonly inner: MockLLMClient;
  constructor(script: LLMResponse[]) {
    this.inner = new MockLLMClient([...script, END]);
  }
  async complete(input: LLMTurnInput): Promise<LLMResponse> {
    this.calls += 1;
    this.inputs.push(input);
    if (input.system) this.systems.push(input.system);
    for (const message of input.messages ?? []) {
      if ("content" in message && typeof message.content === "string") {
        this.users.push(message.content);
      }
    }
    return this.inner.complete();
  }
}

function makeProject(): Project {
  return {
    id: "integrity-project",
    name: "Integrity",
    createdAt: 0,
    modifiedAt: 0,
    settings: { width: 1920, height: 1080, frameRate: 30, sampleRate: 48000, channels: 2 },
    timeline: { duration: 0, tracks: [], subtitles: [], markers: [] },
    mediaLibrary: {
      items: [
        {
          id: "video-1",
          name: "footage.mp4",
          type: "video",
          metadata: { duration: 10 },
        },
        {
          id: "audio-1",
          name: "track.mp3",
          type: "audio",
          metadata: { duration: 30 },
        },
      ],
    },
  } as unknown as Project;
}

type HarnessHost = HeadlessHost &
  { llm: NonNullable<EditingHost["llm"]> } &
  Pick<EditingHost, "createTextOverlay" | "removeOverlay">;

interface Harness {
  host: HarnessHost;
  project: Project;
  llm: CountingLLM;
  createdTextOverlays: TextOverlayOptions[];
  setLlm: (...responses: LLMResponse[]) => CountingLLM;
  failNextTextCreation: () => void;
}

function harness(script: LLMResponse[] = [], project: Project = makeProject()): Harness {
  const host = new HeadlessHost(project) as HarnessHost;
  const createdTextOverlays: TextOverlayOptions[] = [];
  let textShouldFail = false;
  let textSeq = 0;

  // Headless hosts have no overlay APIs — stub the engine-aware surface the
  // materializer uses, capturing what the director asked for.
  host.createTextOverlay = async (options: TextOverlayOptions): Promise<OverlayRef> => {
    if (textShouldFail) throw new Error("text engine unavailable (simulated interruption)");
    createdTextOverlays.push(options);
    textSeq += 1;
    return { id: `text-${textSeq}`, trackId: "text-track" };
  };
  host.removeOverlay = async (): Promise<boolean> => true;

  const state: Harness = {
    host,
    project,
    llm: new CountingLLM(script),
    createdTextOverlays,
    setLlm: (...responses: LLMResponse[]) => {
      state.llm = new CountingLLM(responses);
      host.llm = { client: state.llm, provider: "openai" };
      return state.llm;
    },
    failNextTextCreation: () => {
      textShouldFail = true;
    },
  };
  host.llm = { client: state.llm, provider: "openai" };
  return state;
}

function snapshotEdl(project: Project): string {
  return JSON.stringify({
    tracks: project.timeline.tracks,
    textClips: project.textClips ?? [],
    motionCompositions: project.motionCompositions ?? [],
    motionInstances: project.motionInstances ?? [],
  });
}

function timelineClips(project: Project): ReturnType<() => Project["timeline"]["tracks"][number]["clips"]> {
  return project.timeline.tracks.flatMap((track) => track.clips);
}

/** A well-formed plan against the harness project (video_0 resolves to video-1). */
function validPlan(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    segments: [
      {
        sourceVideoId: "video_0",
        sourceStartTime: 0,
        sourceEndTime: 4,
        trackIndex: 0,
        targetPosition: 0,
        effects: [],
        rationale: "hook",
      },
      {
        sourceVideoId: "video_0",
        sourceStartTime: 4,
        sourceEndTime: 8,
        trackIndex: 0,
        targetPosition: 4,
        effects: [],
        rationale: "payoff",
      },
    ],
    textElements: [],
    effects: [],
    transitions: [{ afterSegmentIndex: 0, type: "crossfade", duration: 0.25, rationale: "smooth cut" }],
    audioDecisions: [],
    metadata: {
      targetDuration: 8,
      targetPlatform: "social",
      genre: "test",
      pacing: "fast",
      rationale: "integrity fixture",
    },
    ...overrides,
  };
}

const creativeSegmentMap: SegmentMap = {
  videos: [{
    videoId: "video-1",
    duration: 10,
    segments: [
      {
        id: "reaction",
        startTime: 0,
        endTime: 5,
        description: "A teammate watches in silence.",
        sceneType: "talking",
        motionLevel: "low",
        hasDialogue: false,
        visualContent: "A teammate watches in silence.",
        confidence: 0.9,
      },
      {
        id: "action",
        startTime: 5,
        endTime: 10,
        description: "The player takes a shot.",
        sceneType: "action",
        motionLevel: "high",
        hasDialogue: false,
        visualContent: "The player takes a shot.",
        confidence: 0.9,
      },
    ],
  }],
};

const creativeSourceFrame: DirectorFrameImage = {
  videoId: "video-1",
  timestamp: 1,
  dataUrl: "data:image/jpeg;base64,ZmFrZQ==",
  width: 1,
  height: 1,
  role: "source",
};

function trustedCreativeContext(
  onPlanArtifacts?: (artifacts: PlanEditArtifacts) => void,
  options?: TurnContextOptions,
  images: readonly DirectorFrameImage[] = [creativeSourceFrame],
): ReturnType<typeof createTurnContext> {
  const context = createTurnContext(true, onPlanArtifacts, options);
  recordExtractionOutcome(context, {
    ok: true,
    data: { frameCount: images.length, segmentMap: creativeSegmentMap },
    images,
  });
  return context;
}

function creativeDecisionResponse(input: Record<string, unknown>): LLMResponse {
  return {
    text: "",
    stopReason: "tool_use",
    toolUses: [{ id: "creative-decision", name: "submit_creative_decision", input }],
  };
}

function reactionFirstDecision(): Record<string, unknown> {
  const reaction = {
    type: "segment",
    videoId: "video-1",
    segmentId: "reaction",
    startTime: 0,
    endTime: 5,
  };
  const action = {
    type: "segment",
    videoId: "video-1",
    segmentId: "action",
    startTime: 5,
    endTime: 10,
  };
  return {
    brief: {
      intent: {
        experience: "Create a question, then release the tension.",
        audienceExpectation: "A human moment, not a highlight reel.",
        emotionalTrajectory: [{ emotion: "curiosity" }, { emotion: "release" }],
      },
      premise: "The quiet reaction makes the later shot matter.",
      evidence: [reaction, action],
    },
    directions: [{
      id: "reaction-before-action",
      premise: "Open on the teammate watching, then reveal the shot.",
      sequence: [{
        momentIds: ["reaction", "action"],
        evidence: [reaction, action],
        interpretation: "The reaction creates a question the action resolves.",
      }],
      temporalIntent: [],
      tradeoffs: ["Sacrifice an immediate action hook for anticipation."],
      evidence: [reaction, action],
    }],
    selectedDirectionId: "reaction-before-action",
  };
}

function orderedPlan(sourceStarts: readonly [number, number]): Record<string, unknown> {
  return validPlan({
    segments: sourceStarts.map((sourceStartTime, index) => ({
      sourceVideoId: "video_0",
      sourceStartTime,
      sourceEndTime: sourceStartTime + 4,
      trackIndex: 0,
      targetPosition: index * 4,
      effects: [],
      rationale: index === 0 ? "opening moment" : "resolving moment",
    })),
  });
}

// ---------------------------------------------------------------------------
// The invariant: one accepted planning turn → one valid timeline revision;
// repeating or retrying cannot change the result.
// ---------------------------------------------------------------------------

describe("plan_edit integrity", () => {
  it("uses the validated creative direction as upstream input to EditPlan generation", async () => {
    const decision = reactionFirstDecision();
    const artifacts: PlanEditArtifacts[] = [];
    const h = harness([
      END,
      creativeDecisionResponse(decision),
      planResponse(validPlan()),
    ]);
    const context = trustedCreativeContext((emitted) => { artifacts.push(emitted); });

    const result = await executeTool(
      "plan_edit",
      { prompt: "Make an 8 second clip opening with the quiet reaction before the shot." },
      h.host,
      context,
    );

    expect(result.ok, result.error?.message ?? "creative plan accepted").toBe(true);
    expect(h.llm.inputs).toHaveLength(3);
    const compilerCall = h.llm.inputs[2];
    expect(compilerCall?.system).toContain("Selected CreativeDirection");
    expect(compilerCall?.system).toContain("reaction-before-action");
    expect(compilerCall?.system).toContain("Sacrifice an immediate action hook for anticipation.");
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toHaveProperty("creativeDecision", decision);
  });

  it("gives the creative decision direct visual evidence without exceeding the eight-image limit", async () => {
    const images = Array.from({ length: 12 }, (_, index) => ({
      ...creativeSourceFrame,
      timestamp: 0.25 + index * 0.8,
    }));
    const h = harness([
      {
        text: "Observed source-frame-1 through source-frame-8: wide court, player sets feet, defender closes.",
        stopReason: "end_turn",
        toolUses: [],
      },
      {
        text: "Observed source-frame-9 through source-frame-12: release, ball flight, net, celebration.",
        stopReason: "end_turn",
        toolUses: [],
      },
      creativeDecisionResponse(reactionFirstDecision()),
      planResponse(validPlan()),
    ]);

    const result = await executeTool(
      "plan_edit",
      { prompt: "Make an 8 second clip opening with the quiet reaction before the shot." },
      h.host,
      trustedCreativeContext(undefined, undefined, images),
    );

    expect(result.ok, result.error?.message ?? "creative plan accepted").toBe(true);
    expect(h.llm.inputs).toHaveLength(4);

    const imageCount = (input: LLMTurnInput | undefined): number => {
      const user = input?.messages.find((message) => message.role === "user");
      if (!user || !Array.isArray(user.content)) return 0;
      return user.content.filter((block) => block.type === "image").length;
    };
    expect(imageCount(h.llm.inputs[0])).toBe(8);
    expect(imageCount(h.llm.inputs[1])).toBe(4);

    const creativeCall = h.llm.inputs[2];
    const creativeUser = creativeCall?.messages.find((message) => message.role === "user");
    expect(creativeUser && Array.isArray(creativeUser.content)).toBe(true);
    if (!creativeUser || !Array.isArray(creativeUser.content)) {
      throw new Error("Creative decision request did not contain structured user blocks.");
    }

    const imageBlocks = creativeUser.content.filter((block) => block.type === "image");
    const textBlock = creativeUser.content.find((block) => block.type === "text");
    expect(imageBlocks).toHaveLength(8);
    const decisionText = textBlock?.type === "text" ? textBlock.text : "";
    expect(decisionText).toContain("Representative source frames attached below");
    expect(decisionText).toContain("Batch 1 (8 frames)");
    expect(decisionText).toContain("Batch 2 (4 frames)");
    expect(decisionText).toContain("wide court, player sets feet, defender closes");
    expect(decisionText).toContain("release, ball flight, net, celebration");
    // All twelve frames remain citeable and represented in the observation text,
    // even though only eight evenly-spaced images are re-attached to the reducer.
    for (let index = 1; index <= 12; index += 1) {
      expect(decisionText).toContain(`source-frame-${index}:`);
    }
    expect(decisionText).toContain("source-frame-1: video-1/reaction at 0.250s");
    expect(decisionText).toContain("source-frame-12: video-1/action at 9.050s");
    for (const selectedIndex of [1, 3, 4, 6, 7, 9, 10, 12]) {
      expect(decisionText).toContain(`source-frame-${selectedIndex}: `);
    }

    const compilerCall = h.llm.inputs[3];
    expect(compilerCall?.system).toContain("Selected CreativeDirection");
    expect(compilerCall?.system).toContain("reaction-before-action");
  });

  it("reuses a validated creative override without a creative model call", async () => {
    const parsed = parseCreativeDecision(reactionFirstDecision(), creativeSegmentMap, []);
    expect(parsed.decision).not.toBeNull();
    const h = harness([planResponse(validPlan())]);
    const artifacts: PlanEditArtifacts[] = [];
    const context = trustedCreativeContext(
      (emitted) => { artifacts.push(emitted); },
      { creativeDecisionOverride: parsed.decision as CreativeDecision },
    );

    const result = await executeTool(
      "plan_edit",
      { prompt: "Make an 8 second clip opening with the quiet reaction before the shot." },
      h.host,
      context,
    );

    expect(result.ok, result.error?.message ?? "creative override accepted").toBe(true);
    expect(h.llm.calls).toBe(1);
    expect(h.llm.systems[0]).toContain("reaction-before-action");
    expect(artifacts[0]?.creativeDecision).toEqual(parsed.decision);
  });

  it("rejects an invalid creative override before any model call", async () => {
    const h = harness([planResponse(validPlan())]);
    const context = trustedCreativeContext(undefined, {
      creativeDecisionOverride: {
        brief: {},
        directions: [],
        selectedDirectionId: "missing",
      } as unknown as CreativeDecision,
    });

    const result = await executeTool(
      "plan_edit",
      { prompt: "Make an 8 second clip." },
      h.host,
      context,
    );

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("CREATIVE_DECISION_INVALID");
    expect(h.llm.calls).toBe(0);
  });

  it("rejects a creative override whose evidence falls outside the trusted map", async () => {
    const h = harness([planResponse(validPlan())]);
    const raw = reactionFirstDecision();
    const brief = raw.brief as { evidence: { startTime: number }[] };
    brief.evidence[0]!.startTime = 40;
    const context = trustedCreativeContext(undefined, {
      creativeDecisionOverride: raw as unknown as CreativeDecision,
    });

    const result = await executeTool(
      "plan_edit",
      { prompt: "Make an 8 second clip." },
      h.host,
      context,
    );

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("CREATIVE_DECISION_INVALID");
    expect(h.llm.calls).toBe(0);
  });

  it("ablates one brief field in the director prompt without mutating the decision", async () => {
    const h = harness([
      END,
      creativeDecisionResponse(reactionFirstDecision()),
      planResponse(validPlan()),
    ]);
    const artifacts: PlanEditArtifacts[] = [];
    const context = trustedCreativeContext(
      (emitted) => { artifacts.push(emitted); },
      { creativeBriefOverrides: { "intent.emotionalTrajectory": [] } },
    );

    const result = await executeTool(
      "plan_edit",
      { prompt: "Make an 8 second clip opening with the quiet reaction before the shot." },
      h.host,
      context,
    );

    expect(result.ok, result.error?.message ?? "ablation plan accepted").toBe(true);
    const compilerSystem = h.llm.systems[2] ?? "";
    expect(compilerSystem).toContain('"emotionalTrajectory":[]');
    expect(compilerSystem).not.toContain("curiosity");
    expect(artifacts[0]?.creativeDecision?.brief.intent.emotionalTrajectory).toEqual([
      { emotion: "curiosity" },
      { emotion: "release" },
    ]);
  });

  it("changes shot order against the existing director with identical trusted inputs", async () => {
    const prompt = "Make an 8 second clip opening with the quiet reaction before the shot.";
    const baseline = harness([planResponse(orderedPlan([5, 0]))]);
    const creative = harness([
      END,
      creativeDecisionResponse(reactionFirstDecision()),
      planResponse(orderedPlan([0, 5])),
    ]);
    const artifacts: PlanEditArtifacts[] = [];

    setPlanEditCreativeEnabled(false);
    const baselineResult = await executeTool(
      "plan_edit",
      { prompt, segmentMap: creativeSegmentMap },
      baseline.host,
      trustedCreativeContext(),
    );
    setPlanEditCreativeEnabled(true);
    const creativeResult = await executeTool(
      "plan_edit",
      { prompt },
      creative.host,
      trustedCreativeContext((planArtifacts) => artifacts.push(planArtifacts)),
    );

    expect(baselineResult.ok).toBe(true);
    expect(creativeResult.ok, creativeResult.error?.message ?? "creative plan accepted").toBe(true);
    const baselinePlan = (baselineResult.data as { editPlan: { segments: Array<{ sourceStartTime: number }> } }).editPlan;
    const creativePlan = (creativeResult.data as { editPlan: { segments: Array<{ sourceStartTime: number }> } }).editPlan;
    expect(baselinePlan.segments.map((segment) => segment.sourceStartTime)).toEqual([5, 0]);
    expect(creativePlan.segments.map((segment) => segment.sourceStartTime)).toEqual([0, 5]);
    expect(timelineClips(baseline.project).map((clip) => clip.inPoint)).toEqual([5, 0]);
    expect(timelineClips(creative.project).map((clip) => clip.inPoint)).toEqual([0, 5]);

    const decision = artifacts[0]?.creativeDecision;
    expect(decision?.selectedDirectionId).toBe("reaction-before-action");
    const selectedDirection = decision?.directions.find(
      (direction) => direction.id === decision.selectedDirectionId,
    );
    for (const reference of selectedDirection?.evidence ?? []) {
      const segment = creativeSegmentMap.videos
        .find((video) => video.videoId === reference.videoId)
        ?.segments.find((candidate) => candidate.id === reference.segmentId);
      expect(segment).toBeDefined();
      if (!segment) throw new Error("Creative decision evidence must resolve to a trusted segment.");
      expect(reference.startTime).toBeGreaterThanOrEqual(segment.startTime);
      expect(reference.endTime).toBeLessThanOrEqual(segment.endTime);
    }

    const baselineInput = baseline.llm.inputs[0]?.messages.find((message) => message.role === "user")?.content;
    const creativeInput = creative.llm.inputs[2]?.messages.find((message) => message.role === "user")?.content;
    expect(baselineInput).toEqual(creativeInput);
    expect(creative.llm.inputs[2]?.system).toContain("reaction-before-action");
    expect(creative.llm.inputs[2]?.system).toContain("A teammate watches in silence.");
  });

  it("leaves the previous timeline intact when a creative decision is rejected", async () => {
    const h = harness([planResponse(validPlan())]);
    const first = await executeTool("plan_edit", { prompt: "first pass" }, h.host);
    expect(first.ok).toBe(true);
    const before = snapshotEdl(h.project);

    h.setLlm(END, creativeDecisionResponse({
      brief: {},
      directions: [],
      selectedDirectionId: "missing",
    }));
    const result = await executeTool(
      "plan_edit",
      { prompt: "second pass" },
      h.host,
      trustedCreativeContext(),
    );

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("CREATIVE_DECISION_INVALID");
    expect(h.llm.calls).toBe(2);
    expect(snapshotEdl(h.project)).toBe(before);
  });

  it("injects the attached reference profile into Monet without sending its OCR wording or reference footage", async () => {
    const project: Project = {
      ...makeProject(),
      mirrorProfile: {
        ...referenceFixture,
        styleEvidence: {
          ...referenceFixture.styleEvidence!,
          transitions: [{
            source: "local-pixel-analysis",
            confidence: 0.9,
            startFrame: 29,
            endFrame: 31,
            type: "hard-cut",
          }],
          textOverlays: [{
            source: "local-ocr",
            confidence: 0.55,
            startFrame: 0,
            endFrame: 20,
            bounds: { x: 0.2, y: 0.7, width: 0.5, height: 0.1 },
            text: "PRIVATE_REFERENCE_WORDING",
          }],
        },
      },
    };
    project.mediaLibrary.items.push({
      id: "reference-video",
      name: "reference-only.mp4",
      type: "video",
      analysisRole: "reference",
      metadata: { duration: 3 },
    } as Project["mediaLibrary"]["items"][number]);
    const h = harness([planResponse(validPlan())], project);

    const result = await executeTool("plan_edit", { prompt: "match the reference pacing" }, h.host);

    expect(result.ok).toBe(true);
    expect(h.llm.systems.length).toBeGreaterThan(0);
    for (const system of h.llm.systems) {
      expect(system).toContain("Style profile target from reference footage");
      expect(system).toContain('"type": "hard-cut"');
      expect(system).toContain('"bounds"');
      expect(system).not.toContain("PRIVATE_REFERENCE_WORDING");
      expect(system).not.toContain("reference-only.mp4");
      expect(system).toContain("footage.mp4");
    }
    expect(timelineClips(project).every((clip) => clip.mediaId === "video-1")).toBe(true);
  });

  it("accepts a valid plan as revision 1 and reports quality as unavailable, never a synthetic score", async () => {
    const h = harness([planResponse(validPlan())]);
    const result = await executeTool("plan_edit", { prompt: "make a highlight" }, h.host);

    expect(result.ok).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data.revision).toBe(1);
    expect(data.idempotentReplay).toBe(false);
    // Fake quality signal is gone: unavailable status, no percentage anywhere.
    expect((data.quality as { status: string }).status).toBe("unavailable");
    expect(data.combinedScore).toBeUndefined();
    expect(data.qualityPipeline).toBeUndefined();
    expect(result.summary).not.toMatch(/Quality:\s*\d+%/);
    expect(timelineClips(h.project)).toHaveLength(2);
    expect(getDirectorPlanState(h.project).revision).toBe(1);
  });

  it("replays the same turn idempotently: second submit changes nothing and skips the LLM", async () => {
    const h = harness([planResponse(validPlan())]);
    const first = await executeTool("plan_edit", { prompt: "make a highlight" }, h.host);
    expect(first.ok).toBe(true);
    const edlAfterFirst = snapshotEdl(h.project);
    expect(h.llm.calls).toBe(1);

    const second = await executeTool("plan_edit", { prompt: "make a highlight" }, h.host);
    expect(second.ok).toBe(true);
    const data = second.data as Record<string, unknown>;
    expect(data.idempotentReplay).toBe(true);
    expect(data.revision).toBe(1);
    // Exact persisted EDL — byte-identical.
    expect(snapshotEdl(h.project)).toBe(edlAfterFirst);
    // No second planning call: the repeat was free.
    expect(h.llm.calls).toBe(1);
  });

  it("rejects a stale base revision and leaves the committed EDL untouched", async () => {
    const h = harness([planResponse(validPlan())]);
    expect((await executeTool("plan_edit", { prompt: "first pass" }, h.host)).ok).toBe(true);
    const edl = snapshotEdl(h.project);

    h.setLlm(planResponse(validPlan()));
    const stale = await executeTool(
      "plan_edit",
      { prompt: "second pass", baseRevision: 99 },
      h.host,
    );
    expect(stale.ok).toBe(false);
    expect(stale.error?.code).toBe("STALE_REVISION");
    expect((stale.data as { currentRevision: number }).currentRevision).toBe(1);
    expect(snapshotEdl(h.project)).toBe(edl);
    expect(h.llm.calls).toBe(0); // rejected before spending a plan call
  });

  it("replaces rather than stacks: a second plan leaves exactly one plan's content", async () => {
    const h = harness([planResponse(validPlan())]);
    expect((await executeTool("plan_edit", { prompt: "plan A" }, h.host)).ok).toBe(true);
    const clipsAfterA = timelineClips(h.project);
    expect(clipsAfterA).toHaveLength(2);

    // B differs structurally from A (extra outro text). An identical plan
    // fingerprints equal and is a deliberate no-op, which would bypass the
    // replace path this test exists to cover.
    h.setLlm(
      planResponse(
        validPlan({
          textElements: [
            { content: "OUTRO", style: "title", startTime: 6, duration: 2, position: { x: 0.5, y: 0.8 }, rationale: "outro" },
          ],
        }),
      ),
    );
    const second = await executeTool(
      "plan_edit",
      { prompt: "plan B", baseRevision: 1 },
      h.host,
    );
    expect(second.ok).toBe(true);
    const data = second.data as Record<string, unknown>;
    expect(data.revision).toBe(2);
    expect((data.replacedPrevious as { revision: number }).revision).toBe(1);

    // Exactly one plan's clips — B's, not A's, not both.
    const clips = timelineClips(h.project);
    expect(clips).toHaveLength(2);
    const idsAfterA = new Set(clipsAfterA.map((clip) => clip.id));
    expect(clips.some((clip) => idsAfterA.has(clip.id))).toBe(false);
    expect(getDirectorPlanState(h.project).revision).toBe(2);
  });

  it("replaces audio ownership: a second music decision leaves exactly one music clip, none of plan A's", async () => {
    const withMusic = (volume: number): Record<string, unknown> =>
      validPlan({
        audioDecisions: [
          { type: "music", sourceVideoId: "audio-1", sourceStartTime: 0, sourceEndTime: 4, startTime: 0, duration: 4, volume, rationale: "bed under speech" },
        ],
      });
    const h = harness([planResponse(withMusic(0.4))]);
    const audioClips = () =>
      h.project.timeline.tracks.filter((track) => track.type === "audio").flatMap((track) => track.clips);
    expect((await executeTool("plan_edit", { prompt: "music A" }, h.host)).ok).toBe(true);
    const audioIdsAfterA = audioClips().map((clip) => clip.id);
    expect(audioIdsAfterA).toHaveLength(1);

    // Structurally different from A (louder bed) so this exercises replace, not
    // the fingerprint no-op that an identical plan would take.
    h.setLlm(planResponse(withMusic(0.7)));
    const second = await executeTool("plan_edit", { prompt: "music B", baseRevision: 1 }, h.host);
    expect(second.ok).toBe(true);

    const afterB = audioClips();
    expect(afterB).toHaveLength(1);
    expect(afterB.some((clip) => audioIdsAfterA.includes(clip.id))).toBe(false);
  });

  it("keeps intentional overlays legal: music and text over video commit fine", async () => {
    const plan = validPlan({
      textElements: [
        { content: "BIG HOOK", style: "title", startTime: 0, duration: 2, position: { x: 0.5, y: 0.2 }, rationale: "hook" },
      ],
      audioDecisions: [
        {
          type: "music",
          sourceVideoId: "audio-1",
          sourceStartTime: 0,
          sourceEndTime: 4,
          startTime: 0,
          duration: 4,
          volume: 0.4,
          rationale: "bed under speech",
        },
      ],
    });
    const h = harness([planResponse(plan)]);
    const result = await executeTool("plan_edit", { prompt: "hook with music" }, h.host);
    expect(result.ok).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(data.audioCount).toBe(1);
    expect(data.textIds).toHaveLength(1);
    expect(h.createdTextOverlays[0]?.position).toEqual({ x: 0.5, y: 0.2 });
    // Position passed normalized — NOT pre-multiplied into pixels.
    expect(h.createdTextOverlays[0]?.position?.x).toBeLessThanOrEqual(1);
  });

  it("returns structured validation errors for an unsupported effect and leaves the timeline untouched", async () => {
    const bad = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          trackIndex: 0,
          targetPosition: 0,
          effects: [],
          effectSpecs: [{ type: "shake", params: {}, startOffset: 0.1, duration: 0.3, rationale: "energy" }],
          rationale: "hook",
        },
        {
          sourceVideoId: "video_0",
          sourceStartTime: 4,
          sourceEndTime: 8,
          trackIndex: 0,
          targetPosition: 4,
          effects: [],
          rationale: "payoff",
        },
      ],
    });
    // First attempt invalid; the bounded repair attempt is also invalid.
    const h = harness([planResponse(bad), planResponse(bad)]);
    const result = await executeTool("plan_edit", { prompt: "shake it" }, h.host);

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("INVALID_EDIT_PLAN");
    const data = result.data as { issues: Array<{ code: string; message: string }> };
    expect(data.issues.some((issue) => issue.code === "unsupported_effect")).toBe(true);
    expect(data.issues.some((issue) => issue.message.includes("shake"))).toBe(true);
    expect(data.issues.some((issue) => issue.message.includes("chromatic-aberration"))).toBe(true);
    expect(timelineClips(h.project)).toHaveLength(0);
    expect(getDirectorPlanState(h.project).revision).toBe(0);
    expect(h.llm.calls).toBe(2); // plan + exactly one repair attempt
  });

  it("repairs a rejected plan when the second attempt is valid", async () => {
    const bad = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          trackIndex: 0,
          targetPosition: 0,
          effects: ["not-a-real-effect"],
          rationale: "hook",
        },
      ],
      transitions: [],
      metadata: { targetDuration: 4, targetPlatform: "social", genre: "test", pacing: "fast", rationale: "x" },
    });
    const h = harness([planResponse(bad), planResponse(validPlan())]);
    const result = await executeTool("plan_edit", { prompt: "repair me" }, h.host);

    expect(result.ok).toBe(true);
    expect(timelineClips(h.project)).toHaveLength(2);
    expect(h.llm.calls).toBe(2); // plan + one repair
    expect(getDirectorPlanState(h.project).revision).toBe(1);
  });

  it("rejects a text position outside the normalized 0-1 range", async () => {
    const bad = validPlan({
      textElements: [
        { content: "corner?", style: "caption", startTime: 0, duration: 2, position: { x: 960, y: 540 }, rationale: "pixels" },
      ],
    });
    const h = harness([planResponse(bad), planResponse(bad)]);
    const result = await executeTool("plan_edit", { prompt: "positioned caption" }, h.host);

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("INVALID_EDIT_PLAN");
    const data = result.data as { issues: Array<{ code: string }> };
    expect(data.issues.some((issue) => issue.code === "invalid_text_position")).toBe(true);
    expect(timelineClips(h.project)).toHaveLength(0);
  });

  it("treats hardCut as a cut: no transition object is committed", async () => {
    const plan = validPlan({
      transitions: [{ afterSegmentIndex: 0, type: "hardCut", duration: 0, rationale: "smash cut" }],
    });
    const h = harness([planResponse(plan)]);
    const result = await executeTool("plan_edit", { prompt: "hard cuts only" }, h.host);

    expect(result.ok).toBe(true);
    expect(h.project.timeline.tracks.flatMap((track) => track.transitions ?? [])).toHaveLength(0);
    const data = result.data as { editPlan: { transitions: unknown[] } };
    expect(data.editPlan.transitions).toHaveLength(0);
  });

  it("rejects an unsupported transition name with a structured error", async () => {
    const plan = validPlan({
      transitions: [{ afterSegmentIndex: 0, type: "star-wipe-9000", duration: 0.3, rationale: "flashy" }],
    });
    const h = harness([planResponse(plan), planResponse(plan)]);
    const result = await executeTool("plan_edit", { prompt: "fancy transition" }, h.host);

    expect(result.ok).toBe(false);
    const data = result.data as { issues: Array<{ code: string }> };
    expect(data.issues.some((issue) => issue.code === "unsupported_transition")).toBe(true);
    expect(timelineClips(h.project)).toHaveLength(0);
  });

  it("relays stacked same-track shots and commits the corrected layout — no repair round-trip", async () => {
    // GAP 4 (audit): shots stacked at one timestamp used to die with a
    // re-stated rule. The fix is arithmetic, so the plan is re-laid and
    // committed directly — the model's repair turn is never spent on it.
    const plan = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          trackIndex: 0,
          targetPosition: 0,
          effects: [],
          rationale: "one",
        },
        {
          sourceVideoId: "video_0",
          sourceStartTime: 4,
          sourceEndTime: 8,
          trackIndex: 0,
          targetPosition: 2, // overlaps segment 1
          effects: [],
          rationale: "two",
        },
      ],
      transitions: [],
      metadata: { targetDuration: 8, targetPlatform: "social", genre: "test", pacing: "fast", rationale: "x" },
    });
    const h = harness([planResponse(plan)]);
    const result = await executeTool("plan_edit", { prompt: "make a 8s edit" }, h.host);

    expect(result.ok).toBe(true);
    const data = result.data as {
      placementRepairs: Array<{ segmentIndex: number; from: number; to: number }>;
      editPlan: { segments: Array<{ targetPosition: number }> };
    };
    expect(data.placementRepairs).toEqual([{ segmentIndex: 1, from: 2, to: 4 }]);
    // The committed plan carries the corrected layout, written explicitly.
    expect(data.editPlan.segments.map((segment) => segment.targetPosition)).toEqual([0, 4]);
    const clips = timelineClips(h.project);
    expect(clips).toHaveLength(2);
    expect(clips.map((clip) => clip.startTime)).toEqual([0, 4]);
    // No repair or revision call — placement was deterministic.
    expect(h.llm.calls).toBe(1);
  });

  it("shows the repair the relayed plan when stacking is not the only error", async () => {
    const stacked = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          trackIndex: 0,
          targetPosition: 0,
          effects: ["not-a-real-effect"],
          rationale: "one",
        },
        {
          sourceVideoId: "video_0",
          sourceStartTime: 4,
          sourceEndTime: 8,
          trackIndex: 0,
          targetPosition: 2, // overlaps segment 1
          effects: [],
          rationale: "two",
        },
      ],
      transitions: [],
      metadata: { targetDuration: 8, targetPlatform: "social", genre: "test", pacing: "fast", rationale: "x" },
    });
    const fixed = validPlan({
      metadata: { targetDuration: 8, targetPlatform: "social", genre: "test", pacing: "fast", rationale: "x" },
    });
    const h = harness([planResponse(stacked), planResponse(fixed)]);
    const result = await executeTool("plan_edit", { prompt: "make a 8s edit" }, h.host);

    expect(result.ok).toBe(true);
    // The repair turn saw the plan with placement already corrected: the
    // overlapping shot sits at 4, not 2.
    const repairUser = h.llm.users.find((text) => text.includes("rejected for these reasons"));
    expect(repairUser).toBeDefined();
    expect(repairUser).toContain("Corrected plan:");
    expect(repairUser).toContain('"targetPosition":4');
    expect(repairUser).toContain("unsupported_effect");
    // And the system note is still the bounded repair contract.
    const repairSystem = h.llm.systems.find((text) => text.includes("Plan rejected"));
    expect(repairSystem).toContain("repair once");
  });

  it("rejects a stacked plan that still fails after relay + repair, with the corrected plan in the payload", async () => {
    const stacked = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          trackIndex: 0,
          targetPosition: 0,
          effects: ["not-a-real-effect"],
          rationale: "one",
        },
        {
          sourceVideoId: "video_0",
          sourceStartTime: 4,
          sourceEndTime: 8,
          trackIndex: 0,
          targetPosition: 2,
          effects: [],
          rationale: "two",
        },
      ],
      transitions: [],
      metadata: { targetDuration: 8, targetPlatform: "social", genre: "test", pacing: "fast", rationale: "x" },
    });
    const h = harness([planResponse(stacked), planResponse(stacked)]);
    const result = await executeTool("plan_edit", { prompt: "make a 8s edit" }, h.host);

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("INVALID_EDIT_PLAN");
    const data = result.data as {
      issues: Array<{ code: string }>;
      placementRepairs: Array<{ segmentIndex: number }>;
    };
    // The remaining error is the effect vocabulary, not the overlap — the
    // stacking was already repaired deterministically before the model ran.
    expect(data.issues.some((issue) => issue.code === "unsupported_effect")).toBe(true);
    expect(data.issues.some((issue) => issue.code === "overlapping_timeline_segments")).toBe(false);
    expect(data.placementRepairs).toHaveLength(1);
    expect(timelineClips(h.project)).toHaveLength(0);
  });

  // -----------------------------------------------------------------------
  // C3: length is contract-checked, never model-claimed
  // -----------------------------------------------------------------------

  it("caps a runaway over-length plan to the contract target instead of rejecting it", async () => {
    // The audited drift (GAP 3): a model claimed 220s of segments for a 30s
    // request and the code shipped it because metadata.targetDuration was the
    // only thing checked. The target comes from the request now — and length
    // being arithmetic, the relay enforces it in code (trim tail, drop shots
    // that start past the target) rather than gambling the rejection on a
    // repair round-trip the model has been observed to lose. metadata.
    // targetDuration agreeing with the model still does not set the target.
    const overshoot = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          trackIndex: 0,
          targetPosition: 0,
          effects: [],
          rationale: "one",
        },
        {
          sourceVideoId: "video_0",
          sourceStartTime: 4,
          sourceEndTime: 8,
          trackIndex: 0,
          targetPosition: 200,
          effects: [],
          rationale: "two",
        },
      ],
      transitions: [],
      metadata: { targetDuration: 204, targetPlatform: "tiktok", genre: "social-reel", pacing: "fast", rationale: "the model agrees with itself" },
    });
    const h = harness([planResponse(overshoot), planResponse(overshoot)]);
    const result = await executeTool("plan_edit", { prompt: "make a 30s tiktok edit" }, h.host);

    expect(result.ok).toBe(true);
    // The shot starting at 200s (past the 30s target) is gone; the kept shot
    // landed on the timeline.
    const clips = timelineClips(h.project);
    expect(clips.length).toBeGreaterThanOrEqual(1);
    expect(clips.every((clip) => clip.startTime + clip.duration <= 30 + 1e-6)).toBe(true);
  });

  it("rejects an under-length plan when the footage could cover the target", async () => {
    // "Expects 30s, gets 12s" — with 60s of material in the bin, a 12s plan
    // is the model under-delivering, and the length gate says so before repair.
    const project = makeProject();
    (project.mediaLibrary.items[0] as { metadata: { duration: number } }).metadata.duration = 60;
    const thin = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          trackIndex: 0,
          targetPosition: 0,
          effects: [],
          rationale: "one",
        },
        {
          sourceVideoId: "video_0",
          sourceStartTime: 4,
          sourceEndTime: 8,
          trackIndex: 0,
          targetPosition: 4,
          effects: [],
          rationale: "two",
        },
        {
          sourceVideoId: "video_0",
          sourceStartTime: 8,
          sourceEndTime: 12,
          trackIndex: 0,
          targetPosition: 8,
          effects: [],
          rationale: "three",
        },
      ],
      transitions: [],
      metadata: { targetDuration: 12, targetPlatform: "tiktok", genre: "social-reel", pacing: "fast", rationale: "under-delivered" },
    });
    const h = harness([planResponse(thin), planResponse(thin)], project);
    const result = await executeTool("plan_edit", { prompt: "make a 30s tiktok edit" }, h.host);

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("INVALID_EDIT_PLAN");
    const data = result.data as {
      issues: Array<{ code: string }>;
      durationCheck: { targetSeconds: number; planSeconds: number; availableVideoSeconds: number };
    };
    expect(data.issues.some((issue) => issue.code === "plan_length_out_of_tolerance")).toBe(true);
    expect(data.durationCheck.targetSeconds).toBe(30);
    expect(data.durationCheck.planSeconds).toBeCloseTo(12, 5);
    expect(data.durationCheck.availableVideoSeconds).toBe(60);
    expect(timelineClips(h.project)).toHaveLength(0);
  });

  it("lets an under-length plan commit when the footage is genuinely short", async () => {
    // 10s of footage for a 30s request: the plan cannot be longer than the
    // material, so the footage-short exemption stands the gate down.
    const h = harness([
      planResponse(
        validPlan({
          metadata: { targetDuration: 8, targetPlatform: "social", genre: "test", pacing: "fast", rationale: "all the footage there is" },
        }),
      ),
    ]);
    const result = await executeTool("plan_edit", { prompt: "make a 30s tiktok edit" }, h.host);

    expect(result.ok).toBe(true);
    expect(timelineClips(h.project)).toHaveLength(2);
    const data = result.data as { editPlan: { segments: unknown[] } };
    expect(data.editPlan.segments).toHaveLength(2);
  });

  it("retries a truncated plan call once instead of failing", async () => {
    const truncated: LLMResponse = { text: "partial", stopReason: "max_tokens", toolUses: [] };
    const h = harness([truncated, planResponse(validPlan())]);
    const result = await executeTool("plan_edit", { prompt: "long plan" }, h.host);

    expect(result.ok).toBe(true);
    expect(h.llm.calls).toBe(2); // truncated plan + retry
    expect(getDirectorPlanState(h.project).revision).toBe(1);
  });

  it("corrects only the named style issue when a revision is requested", async () => {
    const first = validPlan();
    const revised = validPlan({ transitions: [] }); // hard cuts match the genre
    const h = harness([planResponse(first), planResponse(revised)]);
    const artifacts: PlanEditArtifacts[] = [];
    const result = await executeTool(
      "plan_edit",
      { prompt: "make a sports highlight", genreId: "sports-highlight" },
      h.host,
      createTurnContext(false, (emitted) => { artifacts.push(emitted); }),
    );

    expect(result.ok).toBe(true);
    expect(h.llm.calls).toBe(2); // plan + one style revision

    const revisionSystem = h.llm.systems[1] ?? "";
    expect(revisionSystem).toContain("Internal plan review");
    expect(revisionSystem).toContain("cutStyle soft does not match hard");
    expect(revisionSystem).not.toContain("Density score");

    const revisionUser = h.llm.users[1] ?? "";
    expect(revisionUser).toContain("fix only the issues named in the review");
    expect(revisionUser).toContain("Do not add effects, text or camera moves to satisfy a quota");

    // Only the named issue changed: the cut list, effects and text were left alone.
    const data = result.data as {
      editPlan: { segments: unknown[]; effects: unknown[]; textElements: unknown[]; transitions: unknown[] };
    };
    // Both plans go out-of-band, never back into the outer LLM context.
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.firstPassPlan?.transitions).toHaveLength(1);
    expect(result.data).not.toHaveProperty("firstPassPlan");
    expect(data.editPlan.segments).toHaveLength(2);
    expect(data.editPlan.effects).toEqual([]);
    expect(data.editPlan.textElements).toEqual([]);
    expect(data.editPlan.transitions).toEqual([]);
  });

  it("commits camera moves as real clip keyframes without a density revision", async () => {
    // A populated 8s short-form plan: shots inside the first 2s, camera motion
    // on every shot, varied effect hits, text choreography and SFX. Durations
    // sum to exactly 8s — the length gate holds plans to the contract target.
    const durations = [0.6, 0.6, 0.8, 1.6, 0.8, 1.8, 0.9, 0.9];
    const moves = ["snap-zoom", "slow-push", "handheld", "drift-left", "whip-shake", "breathe", "punch-in", "sway"];
    const effects = ["chromatic-aberration", "glow", "motion-blur", "grain"];
    let cursor = 0;
    const denseSegments = durations.map((duration, index) => {
      const start = cursor;
      cursor += duration;
      const late = index >= 6;
      return {
        sourceVideoId: "video_0",
        sourceStartTime: start,
        sourceEndTime: cursor,
        trackIndex: 0,
        targetPosition: index === 0 ? 0 : undefined,
        effects: [],
        cameraMoves: [{ move: moves[index], intensity: late ? 0.9 : 0.7 }],
        effectSpecs: Array.from({ length: late ? 2 : 1 }, (_, hit) => ({
          type: effects[(index + hit) % effects.length],
          params: { amount: 20 },
          intensity: 0.8,
          startOffset: 0,
          duration: 0.3,
          rationale: "hit on the cut",
        })),
        ...(index % 3 === 0 ? { speedRamp: { keyframes: [{ time: 0, speed: 1 }, { time: 0.3, speed: 0.4 }] } } : {}),
        rationale: `shot ${index}`,
      };
    });
    const densePlan = validPlan({
      segments: denseSegments,
      textElements: [0, 2.5, 5, 7].map((startTime, index) => ({
        content: `TEXT ${index}`,
        style: "caption",
        startTime,
        duration: 1,
        position: { x: 0.5, y: 0.8 },
        animation: ["pop", "slide-up", "typewriter", "cascade"][index % 4],
        rationale: "text beat",
      })),
      transitions: [
        { afterSegmentIndex: 2, type: "flash", duration: 0.2, rationale: "chapter" },
        { afterSegmentIndex: 5, type: "whipPan", duration: 0.2, rationale: "chapter" },
      ],
      audioDecisions: [
        { type: "music", sourceVideoId: "audio-1", startTime: 0, duration: 8, volume: 0.7, rationale: "bed" },
        ...[0, 2.5, 6, 7.4].map((startTime) => ({
          type: "sfx",
          sourceVideoId: "audio-1",
          startTime,
          duration: 0.25,
          volume: 1,
          rationale: "impact",
        })),
      ],
      metadata: { targetDuration: 8, targetPlatform: "tiktok", genre: "social-reel", pacing: "fast", rationale: "dense" },
    });

    const h = harness([planResponse(densePlan)]);
    const result = await executeTool("plan_edit", { prompt: "make a 8s tiktok edit" }, h.host);

    expect(result.ok).toBe(true);
    // No second call: density is reported, not a reason to revise.
    expect(h.llm.calls).toBe(1);

    const data = result.data as {
      density: { score: number; cameraMoveCount: number };
      editPlan: { segments: unknown[] };
    };
    expect(data.density.score).toBeGreaterThan(0.6);
    expect(data.editPlan.segments).toHaveLength(8);

    // The camera moves reached the timeline as real clip keyframes on the
    // video track (the audio decisions land on their own tracks).
    const videoClips = h.project.timeline.tracks
      .filter((track) => track.type === "video")
      .flatMap((track) => track.clips);
    expect(videoClips).toHaveLength(8);
    const keyframed = videoClips.filter((clip) => (clip.keyframes ?? []).length > 0);
    expect(keyframed.length).toBeGreaterThanOrEqual(6);
    const animatable = new Set(["scale.x", "scale.y", "position.x", "position.y", "rotation", "opacity"]);
    expect(
      keyframed.every((clip) =>
        clip.keyframes.every((keyframe) => animatable.has(keyframe.property)),
      ),
    ).toBe(true);
    expect(data.density.cameraMoveCount).toBeGreaterThanOrEqual(6);
  });

  it("materializes a named signature effect as a shader layer with real params", async () => {
    const h = harness([
      planResponse(validPlan({
        segments: [
          {
            sourceVideoId: "video_0",
            sourceStartTime: 0,
            sourceEndTime: 4,
            trackIndex: 0,
            targetPosition: 0,
            effects: [],
            effectSpecs: [
              {
                type: "vhs",
                params: {},
                intensity: 0.8,
                startOffset: 0,
                duration: 1.2,
                rationale: "tape the hook",
              },
              {
                type: "comic-book", // alias → halftone
                params: { dotSize: 6 },
                startOffset: 0.2,
                duration: 0.3,
                rationale: "punched-in gag frame",
              },
            ],
            rationale: "hook",
          },
        ],
        transitions: [],
        metadata: { targetDuration: 4, targetPlatform: "tiktok", genre: "meme-compilation", pacing: "fast", rationale: "x" },
      })),
    ]);

    const result = await executeTool("plan_edit", { prompt: "make it look like a vhs tape" }, h.host);
    expect(result.ok).toBe(true);

    const clip = timelineClips(h.project)[0]!;
    const effects = (clip.effects ?? []) as Array<{ type: string; params: Record<string, unknown> }>;
    expect(effects).toHaveLength(2);

    const [vhs, halftone] = effects;
    // The plan said "vhs"; the timeline stores a shader the renderer can draw.
    expect(vhs!.type).toBe("shader");
    expect(vhs!.params.shaderId).toBe("vhs");
    expect(vhs!.params.intensity).toBeCloseTo(0.8, 5);
    expect(vhs!.params.jitter).toBeCloseTo(0.48, 5);
    expect(vhs!.params.duration).toBeCloseTo(1.2, 5);

    // Aliases canonicalize on the way in, and explicit params survive.
    expect(halftone!.type).toBe("shader");
    expect(halftone!.params.shaderId).toBe("halftone");
    expect(halftone!.params.dotSize).toBe(6);
  });

  it("materializes second-wave transitions (crossZoom, lightLeak) onto the track", async () => {
    // Durations sum to exactly 8s to satisfy the contract length gate.
    const durations = [0.7, 0.6, 1.8, 0.7, 0.6, 2.0, 0.8, 0.8];
    let cursor = 0;
    const segments = durations.map((duration, index) => {
      const start = cursor;
      cursor += duration;
      return {
        sourceVideoId: "video_0",
        sourceStartTime: start,
        sourceEndTime: cursor,
        trackIndex: 0,
        targetPosition: index === 0 ? 0 : undefined,
        effects: [],
        cameraMoves: [{ move: ["snap-zoom", "slow-push", "handheld", "punch-in"][index % 4] }],
        effectSpecs: [{ type: "vhs", params: {}, intensity: 0.8, startOffset: 0, duration: 0.2, rationale: "tape hit" }],
        rationale: `shot ${index}`,
      };
    });
    const plan = validPlan({
      segments,
      transitions: [
        { afterSegmentIndex: 1, type: "crossZoom", duration: 0.3, rationale: "whip into the drop" },
        { afterSegmentIndex: 5, type: "lightLeak", duration: 0.25, rationale: "leak into the payoff" },
      ],
      metadata: { targetDuration: 8, targetPlatform: "tiktok", genre: "social-reel", pacing: "fast", rationale: "x" },
    });
    const h = harness([planResponse(plan), planResponse(plan)]);
    const result = await executeTool("plan_edit", { prompt: "make a 8s tiktok edit" }, h.host);
    expect(result.ok).toBe(true);

    const transitions = h.project.timeline.tracks
      .filter((track) => track.type === "video")
      .flatMap((track) => track.transitions);
    expect(transitions.map((transition) => transition.type).sort()).toEqual(["crossZoom", "lightLeak"]);
  });

  it("rejects an unknown signature effect name instead of shipping a silent no-op", async () => {
    const bad = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          trackIndex: 0,
          effects: [],
          effectSpecs: [{ type: "instagram-filter", params: {}, startOffset: 0, duration: 0.2, rationale: "made up" }],
          rationale: "shot",
        },
      ],
      transitions: [],
      metadata: { targetDuration: 4, targetPlatform: "tiktok", genre: "social-reel", pacing: "fast", rationale: "x" },
    });
    const h = harness([planResponse(bad), planResponse(bad)]);
    const result = await executeTool("plan_edit", { prompt: "filter it" }, h.host);

    expect(result.ok).toBe(false);
    const data = result.data as { issues: Array<{ code: string; message: string }> };
    expect(data.issues.some((issue) => issue.code === "unsupported_effect")).toBe(true);
    // The rejection advertises the signature vocabulary so the repair pass can fix it.
    const message = data.issues.find((issue) => issue.code === "unsupported_effect")!.message;
    expect(message).toContain("vhs");
    expect(message).toContain("halftone");
    expect(timelineClips(h.project)).toHaveLength(0);
  });

  it("flags a raw shader spec with no shaderId before it can render nothing", async () => {
    const bad = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          trackIndex: 0,
          effects: [],
          effectSpecs: [{ type: "shader", params: {}, startOffset: 0, duration: 0.2, rationale: "shader with no id" }],
          rationale: "shot",
        },
      ],
      transitions: [],
      metadata: { targetDuration: 4, targetPlatform: "tiktok", genre: "social-reel", pacing: "fast", rationale: "x" },
    });
    const h = harness([planResponse(bad), planResponse(bad)]);
    const result = await executeTool("plan_edit", { prompt: "shader it" }, h.host);

    expect(result.ok).toBe(false);
    const data = result.data as { issues: Array<{ code: string }> };
    expect(data.issues.some((issue) => issue.code === "shader_effect_missing_id")).toBe(true);
    expect(timelineClips(h.project)).toHaveLength(0);
  });

  it("treats unknown camera moves as a repairable validation error, not a silent drop", async () => {
    const bad = validPlan({
      segments: [
        {
          sourceVideoId: "video_0",
          sourceStartTime: 0,
          sourceEndTime: 4,
          effects: [],
          cameraMoves: [{ move: "cinematic-drone-orbit" }],
          rationale: "invented move",
        },
      ],
      transitions: [],
      metadata: { targetDuration: 4, targetPlatform: "social", genre: "test", pacing: "fast", rationale: "x" },
    });
    const h = harness([planResponse(bad), planResponse(bad)]);
    const result = await executeTool("plan_edit", { prompt: "orbit it" }, h.host);

    expect(result.ok).toBe(false);
    const data = result.data as { issues: Array<{ code: string; message: string }> };
    expect(data.issues.some((issue) => issue.code === "unsupported_camera_move")).toBe(true);
    expect(data.issues.some((issue) => issue.message.includes("slow-push"))).toBe(true);
    expect(timelineClips(h.project)).toHaveLength(0);
  });

  it("interrupted mid-apply leaves the previous revision untouched; the retry commits exactly once", async () => {
    const h = harness([planResponse(validPlan())]);
    h.failNextTextCreation(); // text engine throws after clips were added

    const planWithText = validPlan({
      textElements: [{ content: "boom", style: "title", startTime: 0, duration: 1, rationale: "x" }],
    });
    h.setLlm(planResponse(planWithText));
    const failed = await executeTool("plan_edit", { prompt: "gets interrupted" }, h.host);
    expect(failed.ok).toBe(false);
    expect(failed.error?.code).toBe("EDIT_PLAN_APPLY_FAILED");
    // Compensating cleanup: nothing from the partial apply remains.
    expect(timelineClips(h.project)).toHaveLength(0);
    expect(h.project.timeline.tracks.flatMap((track) => track.transitions ?? [])).toHaveLength(0);
    expect(getDirectorPlanState(h.project).revision).toBe(0);
    expect(getDirectorPlanState(h.project).lastReplay).toBeUndefined();

    // Recovery: engine back, retry the turn.
    const h2 = h;
    h2.host.createTextOverlay = async (options: TextOverlayOptions) => {
      h2.createdTextOverlays.push(options);
      return { id: "text-recovered", trackId: "text-track" };
    };
    h2.setLlm(planResponse(planWithText));
    const retried = await executeTool("plan_edit", { prompt: "gets interrupted" }, h2.host);
    expect(retried.ok).toBe(true);
    // Exactly one plan's worth of content after the retry — not doubled.
    expect(timelineClips(h2.project)).toHaveLength(2);
    expect(getDirectorPlanState(h2.project).revision).toBe(1);
  });

  it("supports only replace_plan mode", async () => {
    const h = harness([planResponse(validPlan())]);
    const result = await executeTool(
      "plan_edit",
      { prompt: "patch please", mode: "patch" },
      h.host,
    );
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("PATCH_UNSUPPORTED");
    expect(h.llm.calls).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Renderer-backed vocabulary boundary tools + sync with core
// ---------------------------------------------------------------------------

describe("renderer-backed vocabulary boundary", () => {
  it("keeps the creation-schema transition list in sync with the core renderer list", () => {
    expect([...SUPPORTED_TRANSITION_TYPES].sort()).toEqual([...TRANSITION_TYPES].sort());
  });

  it("rejects unsupported effect types at the effect/add boundary", async () => {
    const project = makeProject();
    const host = new HeadlessHost(project);
    // Seed a clip to attach the effect to.
    await host.applyAction({
      type: "track/add",
      id: "t1",
      timestamp: Date.now(),
      params: { trackType: "video" },
    });
    const track = host.getProject().timeline.tracks[0];
    await host.applyAction({
      type: "clip/add",
      id: "c1",
      timestamp: Date.now(),
      params: { trackId: track.id, mediaId: "video-1", startTime: 0, duration: 4 },
    });
    const clipId = host.getProject().timeline.tracks[0]!.clips[0]!.id;

    const rejected = await executeTool("add_video_effect", { clipId, effectType: "zoom-punch" }, host);
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe("UNSUPPORTED_EFFECT");

    const accepted = await executeTool(
      "add_video_effect",
      { clipId, effectType: "chromatic-aberration" },
      host,
    );
    expect(accepted.ok).toBe(true);

    // A named signature effect is accepted and stored as a shader layer.
    const signature = await executeTool(
      "add_video_effect",
      { clipId, effectType: "neon-outline", params: { intensity: 0.6 } },
      host,
    );
    expect(signature.ok).toBe(true);
    expect((signature.data as { shaderId?: string }).shaderId).toBe("edge-glow");
    const stored = host.getProject().timeline.tracks[0]!.clips[0]!.effects.at(-1)!;
    expect(stored.type).toBe("shader");
    expect(stored.params.shaderId).toBe("edge-glow");
    expect(stored.params.strength).toBeCloseTo(5.4, 5);

    // Second-wave looks go through the same path, aliases included.
    const secondWave = await executeTool(
      "add_video_effect",
      { clipId, effectType: "vortex", params: { intensity: 0.75 } },
      host,
    );
    expect(secondWave.ok).toBe(true);
    expect((secondWave.data as { shaderId?: string }).shaderId).toBe("swirl");
    const swirl = host.getProject().timeline.tracks[0]!.clips[0]!.effects.at(-1)!;
    expect(swirl.type).toBe("shader");
    expect(swirl.params.shaderId).toBe("swirl");
    expect(swirl.params.amount as number).toBeCloseTo(0.5 + 0.75 * 4, 5);
  });

  it("rejects unsupported transition types at the add_transition boundary", async () => {
    const project = makeProject();
    const host = new HeadlessHost(project);
    await host.applyAction({
      type: "track/add",
      id: "t1",
      timestamp: Date.now(),
      params: { trackType: "video" },
    });
    const trackId = host.getProject().timeline.tracks[0]!.id;
    for (const [index, startTime] of [0, 4].entries()) {
      await host.applyAction({
        type: "clip/add",
        id: `c${index}`,
        timestamp: Date.now(),
        params: { trackId, mediaId: "video-1", startTime, duration: 4 },
      });
    }
    const [clipA, clipB] = host.getProject().timeline.tracks[0]!.clips;

    const rejected = await executeTool(
      "add_transition",
      { clipAId: clipA!.id, clipBId: clipB!.id, transitionType: "match-cut-fancy", duration: 0.3 },
      host,
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe("UNSUPPORTED_TRANSITION");

    const accepted = await executeTool(
      "add_transition",
      { clipAId: clipA!.id, clipBId: clipB!.id, transitionType: "crossfade", duration: 0.3 },
      host,
    );
    expect(accepted.ok).toBe(true);

    // A model spelling (alias) must resolve, not be rejected — the prompt
    // promises aliases work, so the tool boundary has to honor that.
    const aliased = await executeTool(
      "add_transition",
      { clipAId: clipA!.id, clipBId: clipB!.id, transitionType: "whip-zoom", duration: 0.3 },
      host,
    );
    expect(aliased.ok).toBe(true);
    const stored = host
      .getProject()
      .timeline.tracks.flatMap((track) => track.transitions)
      .map((transition) => transition.type);
    expect(stored).toContain("crossZoom");
    expect(stored).not.toContain("whip-zoom");

    // Second-wave types are accepted verbatim too.
    const secondWave = await executeTool(
      "add_transition",
      { clipAId: clipA!.id, clipBId: clipB!.id, transitionType: "paperBurn", duration: 0.3 },
      host,
    );
    expect(secondWave.ok).toBe(true);

    // A hard cut is not a transition — say so instead of storing a no-op.
    const hardCut = await executeTool(
      "add_transition",
      { clipAId: clipA!.id, clipBId: clipB!.id, transitionType: "hardCut", duration: 0.3 },
      host,
    );
    expect(hardCut.ok).toBe(false);
    expect(hardCut.summary).toContain("hard cut");
  });
});

// ---------------------------------------------------------------------------
// medium / moderate pacing equivalence
// ---------------------------------------------------------------------------

describe("style review pacing equivalence", () => {
  it("treats medium and moderate as the same pacing band", () => {
    expect(pacingMatches("moderate", "medium")).toBe(true);
    expect(pacingMatches("medium", "medium")).toBe(true);
    expect(pacingMatches("fast", "slow")).toBe(false);
    expect(pacingMatches("unknown", "slow")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Failure payloads carry the plan for the eval harness, but never for the model.
// `editPlan` is non-enumerable on the plan_edit fail() payloads: JSON.stringify
// (which is what buildToolResultContent sends back to the model) skips it, while
// direct property access keeps it readable for the baseline runner's sidecars.
// ---------------------------------------------------------------------------

describe("failure editPlan is programmatic-only", () => {
  /** Byte-for-byte what buildToolResultContent serializes into the tool_result. */
  const modelView = (result: ToolResult): string =>
    JSON.stringify({
      ok: result.ok,
      summary: result.summary,
      data: result.data,
      error: result.error,
      ...(result.warnings && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
    });

  it("INVALID_EDIT_PLAN: readable directly, invisible to the model", async () => {
    const bad = validPlan({
      transitions: [{ afterSegmentIndex: 0, type: "star-wipe-9000", duration: 0.3, rationale: "flashy" }],
    });
    const h = harness([planResponse(bad), planResponse(bad)]);
    const result = await executeTool("plan_edit", { prompt: "fancy transition" }, h.host);

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("INVALID_EDIT_PLAN");
    const data = result.data as { editPlan?: { segments: unknown[] }; issues: unknown[] };
    expect(data.editPlan).toBeDefined();
    expect(data.editPlan?.segments.length).toBeGreaterThan(0);
    expect(Array.isArray(data.issues)).toBe(true);
    expect(modelView(result)).not.toContain('"editPlan"');
    // The enumerable half of the payload still reaches the model.
    expect(modelView(result)).toContain('"issues"');
  });

  it("EDIT_PLAN_APPLY_FAILED: readable directly, invisible to the model", async () => {
    const h = harness([planResponse(validPlan())]);
    h.failNextTextCreation(); // text engine throws after clips were added
    const planWithText = validPlan({
      textElements: [{ content: "boom", style: "title", startTime: 0, duration: 1, rationale: "x" }],
    });
    h.setLlm(planResponse(planWithText));
    const result = await executeTool("plan_edit", { prompt: "gets interrupted" }, h.host);

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("EDIT_PLAN_APPLY_FAILED");
    const data = result.data as { editPlan?: { segments: unknown[] }; compensation?: unknown };
    expect(data.editPlan).toBeDefined();
    expect(data.editPlan?.segments.length).toBeGreaterThan(0);
    expect(data.compensation).toBeDefined();
    expect(modelView(result)).not.toContain('"editPlan"');
    expect(modelView(result)).toContain('"compensation"');
  });
});
