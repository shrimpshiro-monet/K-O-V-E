import { describe, it, expect } from "vitest";
import type { Project } from "../types/project";
import type { MediaItem } from "../types/project";
import type { FrameRate } from "../mirror/timebase";
import type { LayeredEditDNA, SlotRole } from "../mirror/layered-editdna";
import {
  compileLayeredEditDNAToMotion,
  buildReferenceSlotAssignmentPrompt,
  type SlotAssignment,
} from "./motion-reference-compiler";
import { magazineScene } from "./magazine-scene.fixture";
import { validateLayeredEditDNA } from "../mirror/layered-editdna";
const FPS: FrameRate = { num: 30, den: 1 };

const videoItem = (id: string, name: string): MediaItem => ({
  id,
  name,
  type: "video",
  analysisRole: undefined,
  fileHandle: null,
  blob: null,
  metadata: {
    duration: 60,
    width: 1920,
    height: 1080,
    frameRate: 30,
    codec: "h264",
    sampleRate: 48000,
    channels: 2,
    fileSize: 1000,
    hasVideo: true,
    hasAudio: true,
  },
  thumbnailUrl: null,
  waveformData: null,
});

const baseProject = (media: MediaItem[]): Project => ({
  id: "proj",
  name: "Test",
  createdAt: 1,
  modifiedAt: 1,
  settings: { width: 1920, height: 1080, frameRate: 30, sampleRate: 48000, channels: 2 },
  mediaLibrary: { items: media },
  timeline: { tracks: [], duration: 0, subtitles: [], markers: [] },
});

const layer = (overrides: Partial<import("../mirror/layered-editdna").StyleLayer> = {}): import("../mirror/layered-editdna").StyleLayer => ({
  id: "layer-1",
  kind: "footage",
  zIndex: 0,
  startFrame: 0,
  endFrame: 90,
  transform: {
    base: { x: 0.5, y: 0.5, scaleX: 1, scaleY: 1, rotationDegrees: 0, opacity: 1, anchorX: 0.5, anchorY: 0.5 },
    keyframes: [],
  },
  ...overrides,
});

const slot = (overrides: Partial<import("../mirror/layered-editdna").ContentSlot> = {}): import("../mirror/layered-editdna").ContentSlot => ({
  id: "slot-1",
  layerId: "layer-1",
  role: "hero",
  startFrame: 0,
  endFrame: 90,
  ...overrides,
});

const scene = (overrides: Partial<import("../mirror/layered-editdna").LayeredScene> & { layers?: import("../mirror/layered-editdna").StyleLayer[]; slots?: import("../mirror/layered-editdna").ContentSlot[] }): import("../mirror/layered-editdna").LayeredScene => ({
  id: "scene-1",
  revision: 1,
  startFrame: 0,
  endFrame: 90,
  layers: [layer()],
  slots: [slot()],
  ...overrides,
});

const layered = (scenes: import("../mirror/layered-editdna").LayeredScene[]): LayeredEditDNA => ({
  version: "kove.mirror.v4" as const,
  scenes,
  coverage: {},
  fps: FPS,
  fpsSource: "ffprobe",
  durationFrames: 180,
  aspectRatio: { width: 1920, height: 1080 },
  shots: [],
  rhythmCurve: [],
  beatGridMs: [],
  styleEvidence: { transitions: [], textOverlays: [], effects: [] },
});

describe("compileLayeredEditDNAToMotion", () => {
  it("compiles two filled scenes into compositions and sequential timeline instances", () => {
    const media = [videoItem("vid-1", "Clip A"), videoItem("vid-2", "Clip B")];
    const project = baseProject(media);
    const dna = layered([
      scene({ id: "scene-1", slots: [slot({ id: "slot-1", layerId: "layer-1" })] }),
      scene({ id: "scene-2", startFrame: 90, endFrame: 180, layers: [layer({ id: "layer-2", startFrame: 90, endFrame: 180 })], slots: [slot({ id: "slot-2", layerId: "layer-2", startFrame: 90, endFrame: 180 })] }),
    ]);
    const assignments: SlotAssignment[] = [
      { slotId: "slot-1", mediaId: "vid-1" },
      { slotId: "slot-2", mediaId: "vid-2" },
    ];

    const result = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    expect(result.unfilled).toEqual([]);
    expect(result.compositions).toHaveLength(2);
    expect(result.compositions[0]!.width).toBe(1920);
    expect(result.compositions[0]!.height).toBe(1080);
    expect(result.compositions[0]!.frameRate).toBe(30);
    expect(result.compositions[0]!.duration).toBe(3);
    expect(result.compositions[1]!.duration).toBe(3);
    // footage layer created and references the assigned asset
    const footageLayer = result.compositions[0]!.layers.find((l) => l.type === "video");
    expect(footageLayer).toBeDefined();
    expect((footageLayer as any).assetId).toBe("motion-asset-vid-1");
    expect(result.compositions[0]!.assets.find((a) => a.id === "motion-asset-vid-1")).toBeDefined();
    // two sequential instances on the timeline
    expect(result.instances).toHaveLength(2);
    expect(result.instances[0]!.startTime).toBe(0);
    expect(result.instances[1]!.startTime).toBe(3);
    expect(result.project.timeline.duration).toBe(6);
    const motionClips = result.project.timeline.tracks.flatMap((t) => t.clips);
    expect(motionClips).toHaveLength(2);
    expect(result.project.motionCompositions).toHaveLength(2);
    expect(result.project.motionInstances).toHaveLength(2);
  });

  it("records unfilled slots instead of substituting missing assets", () => {
    const media = [videoItem("vid-1", "Clip A")];
    const project = baseProject(media);
    const dna = layered([
      scene({ id: "scene-1", slots: [slot({ id: "slot-1", layerId: "layer-1" })] }),
      scene({ id: "scene-2", startFrame: 90, endFrame: 180, layers: [layer({ id: "layer-2", startFrame: 90, endFrame: 180 })], slots: [slot({ id: "slot-2", layerId: "layer-2", startFrame: 90, endFrame: 180 })] }),
    ]);
    const assignments: SlotAssignment[] = [{ slotId: "slot-1", mediaId: "vid-1" }];

    const result = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    expect(result.unfilled).toHaveLength(1);
    expect(result.unfilled[0]!.slotId).toBe("slot-2");
    expect(result.unfilled[0]!.role).toBe("hero");
    expect(result.unfilled[0]!.sceneId).toBe("scene-2");
    // scene-1 has a footage layer; scene-2 has none (no asset)
    expect(result.compositions[0]!.layers.length).toBe(1);
    expect(result.compositions[1]!.layers.length).toBe(0);
  });

  it("converts a non-default base transform and keyframes into motion pixels/keyframes", () => {
    const media = [videoItem("vid-1", "Clip A")];
    const project = baseProject(media);
    const dna = layered([
      scene({
        id: "scene-1",
        layers: [
          layer({
            id: "layer-1",
            transform: {
              base: { x: 0.25, y: 0.75, scaleX: 1.5, scaleY: 0.8, rotationDegrees: 5, opacity: 0.7, anchorX: 0.5, anchorY: 0.5 },
              keyframes: [
                { frame: 30, easing: "ease-in-out" as const, transform: { scaleX: 2 } },
              ],
            },
          }),
        ],
        slots: [slot({ id: "slot-1", layerId: "layer-1" })],
      }),
    ]);
    const assignments: SlotAssignment[] = [{ slotId: "slot-1", mediaId: "vid-1" }];

    const result = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    const videoLayer = result.compositions[0]!.layers.find((l) => l.type === "video") as any;
    expect(videoLayer.transform.position.x).toBe(0.25 * 1920);
    expect(videoLayer.transform.position.y).toBe(0.75 * 1080);
    expect(videoLayer.transform.scale.x).toBe(1.5);
    expect(videoLayer.transform.scale.y).toBe(0.8);
    expect(videoLayer.transform.rotation).toBe(5);
    expect(videoLayer.transform.opacity).toBe(0.7);
    expect(videoLayer.transform.anchor.x).toBe(0.5);
    expect(videoLayer.transform.anchor.y).toBe(0.5);
    // one keyframe at frame 30 = 1s, property transform.scale.x, value 2
    const kfs = videoLayer.keyframes;
    expect(kfs.length).toBe(1);
    expect(kfs[0]!.time).toBe(1);
    expect(kfs[0]!.property).toBe("transform.scale.x");
    expect(kfs[0]!.value).toBe(2);
    expect(kfs[0]!.easing).toBe("ease-in-out");
  });

  it("produces independent output per call (caller owns idempotency via plan state)", () => {
    const media = [videoItem("vid-1", "Clip A")];
    const project = baseProject(media);
    const dna = layered([
      scene({ id: "scene-1", slots: [slot({ id: "slot-1", layerId: "layer-1" })] }),
    ]);
    const assignments: SlotAssignment[] = [{ slotId: "slot-1", mediaId: "vid-1" }];

    const first = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });
    const second = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    // Each call is a pure compile; the agent's director plan state owns
    // idempotent replace (removeOwnedEntities) before re-applying.
    expect(first.project.motionCompositions).toHaveLength(1);
    expect(first.project.motionInstances).toHaveLength(1);
    expect(second.project.motionCompositions).toHaveLength(1);
    expect(second.project.motionInstances).toHaveLength(1);
    expect(first.project.timeline.tracks.flatMap((t) => t.clips)).toHaveLength(1);
  });

  it("reports a slot as unfilled when the assigned asset has the wrong type", () => {
    const media = [videoItem("vid-1", "Clip A")];
    const project = baseProject(media);
    const dna = layered([
      scene({
        id: "scene-1",
        layers: [layer({ id: "layer-1", kind: "still", startFrame: 0, endFrame: 90 })],
        slots: [slot({ id: "slot-1", layerId: "layer-1", role: "hero" })],
      }),
    ]);
    // still slot requires an image but a video is assigned -> buildMotionLayer rejects it
    const assignments: SlotAssignment[] = [{ slotId: "slot-1", mediaId: "vid-1" }];

    const result = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    expect(result.unfilled).toHaveLength(1);
    expect(result.unfilled[0]!.slotId).toBe("slot-1");
    expect(result.compositions[0]!.layers).toHaveLength(0);
    // no asset should be tracked since no layer was created
    expect(result.compositions[0]!.assets).toHaveLength(0);
  });

  it("carries each referenced asset in its own composition (per-scene dedup)", () => {
    const media = [videoItem("vid-1", "Clip A")];
    const project = baseProject(media);
    const dna = layered([
      scene({ id: "scene-1", slots: [slot({ id: "slot-1", layerId: "layer-1" })] }),
      scene({ id: "scene-2", startFrame: 90, endFrame: 180, layers: [layer({ id: "layer-2", startFrame: 90, endFrame: 180 })], slots: [slot({ id: "slot-2", layerId: "layer-2" })] }),
    ]);
    const assignments: SlotAssignment[] = [
      { slotId: "slot-1", mediaId: "vid-1" },
      { slotId: "slot-2", mediaId: "vid-1" },
    ];

    const result = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    expect(result.unfilled).toEqual([]);
    // both compositions reference the same asset; each must carry it
    expect(result.compositions[0]!.assets.map((a) => a.id)).toContain("motion-asset-vid-1");
    expect(result.compositions[1]!.assets.map((a) => a.id)).toContain("motion-asset-vid-1");
  });

  it("renders a text layer with content from DNA", () => {
    const media = [videoItem("vid-1", "Clip A")];
    const project = baseProject(media);
    const dna = layered([
      scene({
        id: "scene-1",
        startFrame: 0,
        endFrame: 90,
        layers: [
          layer({ id: "bg-1", kind: "footage", startFrame: 0, endFrame: 90 }),
          layer({
            id: "headline-1",
            kind: "text",
            startFrame: 0,
            endFrame: 90,
            textContent: "HEADLINE",
            textStyle: { fontFamily: "Inter", fontSizeRatio: 0.08, fontWeight: 800, color: "#ffffff", align: "center" },
          }),
        ],
        slots: [
          slot({ id: "slot-bg", layerId: "bg-1", role: "hero" }),
          slot({ id: "slot-text", layerId: "headline-1", role: "text" as SlotRole }),
        ],
      }),
    ]);
    const assignments: SlotAssignment[] = [{ slotId: "slot-bg", mediaId: "vid-1" }];

    const result = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    expect(result.unfilled).toEqual([]);
    const textLayer = result.compositions[0]!.layers.find((l) => l.type === "text");
    expect(textLayer).toBeDefined();
    expect((textLayer as any).text).toBe("HEADLINE");
    expect((textLayer as any).style.fontSize).toBe(Math.round(0.08 * 1080)); // 86px
    expect((textLayer as any).style.fontWeight).toBe(800);
    expect((textLayer as any).style.color).toBe("#ffffff");
  });

  it("renders a shape layer with geometry from DNA", () => {
    const media = [videoItem("vid-1", "Clip A")];
    const project = baseProject(media);
    const dna = layered([
      scene({
        id: "scene-1",
        startFrame: 0,
        endFrame: 90,
        layers: [
          layer({ id: "bg-1", kind: "footage", startFrame: 0, endFrame: 90 }),
          layer({
            id: "accent-1",
            kind: "shape",
            startFrame: 0,
            endFrame: 90,
            shapeStyle: { shapeType: "rectangle", widthRatio: 0.15, heightRatio: 0.03, fillColor: "#14b8a6" },
          }),
        ],
        slots: [
          slot({ id: "slot-bg", layerId: "bg-1", role: "hero" }),
          slot({ id: "slot-accent", layerId: "accent-1", role: "unknown" }),
        ],
      }),
    ]);
    const assignments: SlotAssignment[] = [{ slotId: "slot-bg", mediaId: "vid-1" }];

    const result = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    expect(result.unfilled).toEqual([]);
    const shapeLayer = result.compositions[0]!.layers.find((l) => l.type === "shape");
    expect(shapeLayer).toBeDefined();
    expect((shapeLayer as any).shapeType).toBe("rectangle");
    expect((shapeLayer as any).width).toBe(0.15 * 1920); // 288px
    expect((shapeLayer as any).height).toBe(Math.round(0.03 * 1080)); // 32px
    expect((shapeLayer as any).style.fill.color).toBe("#14b8a6");
  });

  it("magazine slice: reference DNA with design compiles to editable compositions", () => {
    // Magazine reference: two scenes, each with footage hero + headline text + accent shape
    const media = [videoItem("vid-1", "Clip A"), videoItem("vid-2", "Clip B")];
    const project = baseProject(media);
    const dna = layered([
      scene({
        id: "scene-1",
        startFrame: 0,
        endFrame: 90,
        layers: [
          layer({ id: "bg-1", kind: "footage", startFrame: 0, endFrame: 90 }),
          layer({
            id: "headline-1",
            kind: "text",
            startFrame: 0,
            endFrame: 90,
            textContent: "FEATURE STORY",
            textStyle: { fontFamily: "Inter", fontSizeRatio: 0.08, fontWeight: 800, color: "#ffffff", align: "center" },
          }),
          layer({
            id: "accent-1",
            kind: "shape",
            startFrame: 0,
            endFrame: 90,
            shapeStyle: { shapeType: "rectangle", widthRatio: 0.15, heightRatio: 0.03, fillColor: "#14b8a6" },
          }),
        ],
        slots: [
          slot({ id: "slot-bg-1", layerId: "bg-1", role: "hero" }),
          slot({ id: "slot-text-1", layerId: "headline-1", role: "text" as SlotRole }),
          slot({ id: "slot-accent-1", layerId: "accent-1", role: "unknown" }),
        ],
      }),
      scene({
        id: "scene-2",
        startFrame: 90,
        endFrame: 180,
        layers: [
          layer({ id: "bg-2", kind: "footage", startFrame: 90, endFrame: 180 }),
          layer({
            id: "headline-2",
            kind: "text",
            startFrame: 90,
            endFrame: 180,
            textContent: "DEVELOPMENT",
            textStyle: { fontFamily: "Inter", fontSizeRatio: 0.06, fontWeight: 600, color: "#e2e8f0", align: "left" },
          }),
          layer({
            id: "accent-2",
            kind: "shape",
            startFrame: 90,
            endFrame: 180,
            shapeStyle: { shapeType: "rectangle", widthRatio: 0.1, heightRatio: 0.04, fillColor: "#f59e0b" },
          }),
        ],
        slots: [
          slot({ id: "slot-bg-2", layerId: "bg-2", role: "hero" }),
          slot({ id: "slot-text-2", layerId: "headline-2", role: "text" as SlotRole }),
          slot({ id: "slot-accent-2", layerId: "accent-2", role: "unknown" }),
        ],
      }),
    ]);
    const assignments: SlotAssignment[] = [
      { slotId: "slot-bg-1", mediaId: "vid-1" },
      { slotId: "slot-bg-2", mediaId: "vid-2" },
    ];

    const result = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    expect(result.unfilled).toEqual([]);
    expect(result.compositions).toHaveLength(2);
    expect(result.instances).toHaveLength(2);

    // Scene 1: footage + headline text + accent shape
    const c1 = result.compositions[0]!;
    expect(c1.width).toBe(1920);
    expect(c1.height).toBe(1080);
    expect(c1.duration).toBe(3);
    expect(c1.layers).toHaveLength(3);
    const c1Text = c1.layers.find((l) => l.type === "text");
    expect((c1Text as any).text).toBe("FEATURE STORY");
    const c1Shape = c1.layers.find((l) => l.type === "shape");
    expect((c1Shape as any).style.fill.color).toBe("#14b8a6");

    // Scene 2: footage + different headline text + different accent shape
    const c2 = result.compositions[1]!;
    expect(c2.duration).toBe(3);
    expect(c2.layers).toHaveLength(3);
    const c2Text = c2.layers.find((l) => l.type === "text");
    expect((c2Text as any).text).toBe("DEVELOPMENT");
    expect((c2Text as any).style.fontSize).toBe(Math.round(0.06 * 1080)); // 64px
    const c2Shape = c2.layers.find((l) => l.type === "shape");
    expect((c2Shape as any).style.fill.color).toBe("#f59e0b");

    // Sequential timeline instances
    expect(result.instances[0]!.startTime).toBe(0);
    expect(result.instances[0]!.duration).toBe(3);
    expect(result.instances[1]!.startTime).toBe(3);
    expect(result.instances[1]!.duration).toBe(3);
    expect(result.project.timeline.duration).toBe(6);
  });

  it("generalizes: Captain Price reference compiles to different design", () => {
    // Different reference: different font, color, layout, accent color
    const media = [videoItem("vid-1", "Clip A")];
    const project = baseProject(media);
    const dna = layered([
      scene({
        id: "scene-1",
        startFrame: 0,
        endFrame: 90,
        layers: [
          layer({ id: "bg-1", kind: "footage", startFrame: 0, endFrame: 90 }),
          layer({
            id: "headline-1",
            kind: "text",
            startFrame: 0,
            endFrame: 90,
            textContent: "CAPTAIN PRICE",
            textStyle: { fontFamily: "Impact", fontSizeRatio: 0.1, fontWeight: 900, color: "#ff0000", align: "left" },
          }),
          layer({
            id: "accent-1",
            kind: "shape",
            startFrame: 0,
            endFrame: 90,
            shapeStyle: { shapeType: "rectangle", widthRatio: 0.1, heightRatio: 0.04, fillColor: "#ff0000" },
          }),
        ],
        slots: [
          slot({ id: "slot-bg", layerId: "bg-1", role: "hero" }),
          slot({ id: "slot-text", layerId: "headline-1", role: "text" as SlotRole }),
          slot({ id: "slot-accent", layerId: "accent-1", role: "unknown" }),
        ],
      }),
    ]);
    const assignments: SlotAssignment[] = [{ slotId: "slot-bg", mediaId: "vid-1" }];

    const result = compileLayeredEditDNAToMotion(project, { layered: dna, assignments });

    expect(result.unfilled).toEqual([]);
    expect(result.compositions).toHaveLength(1);
    const c1 = result.compositions[0]!;
    expect(c1.layers).toHaveLength(3);
    const textLayer = c1.layers.find((l) => l.type === "text");
    expect((textLayer as any).text).toBe("CAPTAIN PRICE");
    expect((textLayer as any).style.fontFamily).toBe("Impact");
    expect((textLayer as any).style.fontWeight).toBe(900);
    expect((textLayer as any).style.color).toBe("#ff0000");
    expect((textLayer as any).style.fontSize).toBe(Math.round(0.1 * 1080)); // 108px
    const shapeLayer = c1.layers.find((l) => l.type === "shape");
    expect((shapeLayer as any).style.fill.color).toBe("#ff0000");
    expect(result.instances).toHaveLength(1);
    expect(result.instances[0]!.startTime).toBe(0);
    expect(result.instances[0]!.duration).toBe(3);
  });
});

describe("buildReferenceSlotAssignmentPrompt", () => {
  const dna = layered([
    scene({
      id: "scene-1",
      startFrame: 0,
      endFrame: 90,
      layers: [layer({ id: "layer-1", kind: "footage", startFrame: 0, endFrame: 90 })],
      slots: [slot({ id: "slot-hero", layerId: "layer-1", role: "hero" })],
    }),
  ]);
  const media = [
    { mediaId: "vid-1", name: "Clip A", type: "video" as const, durationSec: 60 },
    { mediaId: "img-1", name: "Photo B", type: "image" as const, durationSec: 0 },
  ];

  it("includes the user request, slots, media, and JSON-only instructions", () => {
    const prompt = buildReferenceSlotAssignmentPrompt({
      layered: dna,
      media,
      prompt: "Make a magazine-style editorial from my footage.",
    });
    expect(prompt).toContain("Make a magazine-style editorial from my footage.");
    expect(prompt).toContain("slot-hero");
    expect(prompt).toContain("vid-1");
    expect(prompt).toContain("img-1");
    expect(prompt).toContain("Respond ONLY with JSON");
    expect(prompt).toContain("Never silently substitute a generic clip");
    // The listed slot carries the computed duration (90 frames @30fps = 3s)
    expect(prompt).toContain("durationSec");
    expect(prompt).toContain("3");
  });

  it("does not invent media and flags unsuitable slots as omittable", () => {
    const prompt = buildReferenceSlotAssignmentPrompt({
      layered: dna,
      media: [],
      prompt: "Use my footage.",
    });
    expect(prompt).toContain("omit it");
    expect(prompt).toContain("ask you for the missing asset");
  });

  it("instructs LLM to leave text/shape design layers unassigned", () => {
    const designDna = layered([
      scene({
        id: "scene-1",
        startFrame: 0,
        endFrame: 90,
        layers: [
          layer({ id: "bg-1", kind: "footage", startFrame: 0, endFrame: 90 }),
          layer({
            id: "headline-1",
            kind: "text",
            startFrame: 0,
            endFrame: 90,
            textContent: "HEADLINE",
            textStyle: { fontSizeRatio: 0.08, fontWeight: 800 },
          }),
          layer({
            id: "accent-1",
            kind: "shape",
            startFrame: 0,
            endFrame: 90,
            shapeStyle: { shapeType: "rectangle", widthRatio: 0.15, heightRatio: 0.03, fillColor: "#14b8a6" },
          }),
        ],
        slots: [
          slot({ id: "slot-bg", layerId: "bg-1", role: "hero" }),
          slot({ id: "slot-headline", layerId: "headline-1", role: "headline" as SlotRole }),
          slot({ id: "slot-accent", layerId: "accent-1", role: "accent" as SlotRole }),
        ],
      }),
    ]);
    const prompt = buildReferenceSlotAssignmentPrompt({
      layered: designDna,
      media: [{ mediaId: "vid-1", name: "Clip", type: "video" as const, durationSec: 60 }],
      prompt: "magazine style",
    });
    // Text/shape design layers should NOT get media assignments
    expect(prompt).toContain("headline");
    expect(prompt).toContain("accent");
    expect(prompt).toContain("leave unassigned");
    expect(prompt).toContain("design");
    // Hero slot still expects media
    expect(prompt).toContain("slot-bg");
    expect(prompt).toContain("vid-1");
  });
});

describe("magazine scene fixture", () => {
  it("is valid, paints in zIndex order, scales keyframes and hides matte sources", () => {
    const dna = magazineScene();
    validateLayeredEditDNA(dna);
    const [composition] = compileLayeredEditDNAToMotion(baseProject([]), { layered: dna, assignments: [] }).compositions;
    const ids = composition!.layers.map((l) => l.id);
    expect(ids.indexOf("headline")).toBeGreaterThan(ids.indexOf("red-block"));
    const block = composition!.layers.find((l) => l.id === "red-block")!;
    expect(block.keyframes.find((k) => k.property === "transform.position.x")!.value).toBeCloseTo(1.4 * 1080);
    expect(composition!.layers.find((l) => l.id === "strip-wipe")!.visible).toBe(false);
    expect(composition!.layers.find((l) => l.id === "strip")!.trackMatte?.sourceLayerId).toBe("strip-wipe");
  });
});
