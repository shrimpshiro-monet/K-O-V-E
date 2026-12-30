import type { FrameRate } from "./timebase";
import type {
  LayeredEditDNA,
  LayeredScene,
  StyleLayer,
  ContentSlot,
  StyleProvenance,
} from "./layered-editdna";
import { secondsToFrame } from "./timebase";

/** Minimal vision frame description shape consumed by the analyzer.
 * Matches @kove-advanced/frame-worker's VisionDescription editSignals
 * without creating a package dependency. */
export interface VisionFrameDescription {
  readonly timestamp: number;
  readonly sceneType: string;
  readonly editSignals?: {
    readonly shotType?: string;
    readonly transition?: string;
    readonly overlayText?: string | null;
    readonly effects?: readonly string[];
    readonly colorTreatment?: string | null;
    readonly usedFor?: readonly string[];
    readonly layout?: {
      readonly grid?: string;
      readonly columns?: number;
      readonly margins?: {
        readonly top: number;
        readonly bottom: number;
        readonly left: number;
        readonly right: number;
      };
      readonly alignment?: string;
    };
    readonly typography?: readonly {
      readonly role: string;
      readonly fontSizeRatio?: number;
      readonly fontWeight?: number;
      readonly align?: string;
      readonly xRatio?: number;
      readonly yRatio?: number;
    }[];
    readonly graphicElements?: readonly {
      readonly type: string;
      readonly widthRatio?: number;
      readonly heightRatio?: number;
      readonly fillColor?: string;
      readonly xRatio?: number;
      readonly yRatio?: number;
    }[];
    readonly semanticRoles?: readonly string[];
  };
}

const DEFAULT_LAYER_TRANSFORM = {
  x: 0.5,
  y: 0.5,
  scaleX: 1,
  scaleY: 1,
  rotationDegrees: 0,
  opacity: 1,
  anchorX: 0.5,
  anchorY: 0.5,
};

const DEFAULT_PROVENANCE: StyleProvenance = {
  status: "inferred",
  source: "vision-model",
  confidence: 0.5,
};

export interface AnalyzeReferenceDesignOptions {
  readonly descriptions: readonly VisionFrameDescription[];
  readonly duration: number;
  readonly fps: FrameRate;
  readonly aspectRatio: { width: number; height: number };
}

interface SceneGroup {
  startFrame: number;
  endFrame: number;
  descriptions: VisionFrameDescription[];
}

/**
 * Converts vision frame descriptions into a rich LayeredEditDNA with
 * multi-layer scenes (footage + text + shape layers), content payloads,
 * and semantic slots. Groups consecutive descriptions into scenes by
 * time gaps (>2s) or sceneType changes.
 */
export function analyzeReferenceDesign(options: AnalyzeReferenceDesignOptions): LayeredEditDNA {
  const { descriptions, duration, fps, aspectRatio } = options;
  const durationFrames = secondsToFrame(duration, fps);

  // Group descriptions into scenes
  const scenes = groupDescriptionsIntoScenes(descriptions, fps, durationFrames);

  const layeredScenes: LayeredScene[] = scenes.map((scene, index) => buildScene(scene, index));

  return {
    version: "kove.mirror.v4",
    fps,
    fpsSource: "user",
    durationFrames,
    aspectRatio,
    shots: scenes.map((s) => ({ startFrame: s.startFrame, endFrame: s.endFrame, captionWindows: [] })),
    rhythmCurve: scenes.map((s) => s.endFrame - s.startFrame),
    beatGridMs: [],
    styleEvidence: { transitions: [], textOverlays: [], effects: [] },
    scenes: layeredScenes,
    coverage: {
      cuts: { status: "measured", source: "vision-model", confidence: 0.8 },
      layers: { status: "inferred", source: "vision-model", confidence: 0.55 },
      masks: { status: "not-attempted" },
      parents: { status: "not-attempted" },
      fonts: { status: "not-attempted" },
      "semantic-effects": { status: "not-attempted" },
      slots: { status: "inferred", source: "vision-model", confidence: 0.5 },
    },
  };
}

function groupDescriptionsIntoScenes(
  descriptions: readonly VisionFrameDescription[],
  fps: FrameRate,
  durationFrames: number,
): SceneGroup[] {
  if (descriptions.length === 0) {
    return [{ startFrame: 0, endFrame: durationFrames, descriptions: [] }];
  }

  const scenes: SceneGroup[] = [];
  let current: SceneGroup | null = null;

  for (const desc of descriptions) {
    const startFrame = secondsToFrame(desc.timestamp, fps);
    const prevDesc = current?.descriptions[current.descriptions.length - 1];
    const shouldStartNew =
      !current ||
      desc.sceneType !== prevDesc?.sceneType ||
      startFrame - current.endFrame > secondsToFrame(2, fps); // >2s gap

    if (shouldStartNew) {
      if (current) scenes.push(current);
      current = { startFrame, endFrame: startFrame + 1, descriptions: [desc] };
    } else {
      current!.descriptions.push(desc);
      current!.endFrame = Math.max(current!.endFrame, startFrame + 1);
    }
  }

  if (current) scenes.push(current);

  // Scenes must tile the timeline: a gap here shifts every later scene earlier.
  scenes.forEach((scene, i) => {
    if (i === 0) scene.startFrame = 0;
    scene.endFrame = scenes[i + 1]?.startFrame ?? durationFrames;
  });

  return scenes;
}

function buildScene(scene: SceneGroup, index: number): LayeredScene {
  const { startFrame, endFrame, descriptions } = scene;
  const layers: StyleLayer[] = [];
  const slots: ContentSlot[] = [];

  // Footage layer (full bleed, background)
  const footageLayerId = `scene-${index}-footage`;
  layers.push({
    id: footageLayerId,
    kind: "footage",
    zIndex: 0,
    startFrame,
    endFrame,
    transform: {
      base: { ...DEFAULT_LAYER_TRANSFORM },
      keyframes: [],
    },
    provenance: { ...DEFAULT_PROVENANCE, confidence: 0.6 },
  });
  slots.push({
    id: `scene-${index}-hero`,
    layerId: footageLayerId,
    role: "hero",
    startFrame,
    endFrame,
    provenance: { ...DEFAULT_PROVENANCE },
  });

  // Text layers from typography entries
  const typography = collectTypography(descriptions);
  typography.forEach((typo, tIndex) => {
    const layerId = `scene-${index}-text-${tIndex}`;
    const textContent = collectOverlayText(descriptions) ?? "Text";
    const zIndex = 10 + tIndex;
    layers.push({
      id: layerId,
      kind: "text",
      zIndex,
      startFrame,
      endFrame,
      transform: {
        base: {
          ...DEFAULT_LAYER_TRANSFORM,
          x: typo.xRatio ?? 0.5,
          y: typo.yRatio ?? 0.5,
        },
        keyframes: [],
      },
      textContent,
      textStyle: {
        fontFamily: "Inter",
        fontSizeRatio: typo.fontSizeRatio,
        fontWeight: typo.fontWeight,
        color: "#ffffff",
        align: (typo.align ?? "center") as "left" | "center" | "right",
        lineHeight: 1.2,
      },
      contentRole: typo.role,
      provenance: { ...DEFAULT_PROVENANCE },
    });
    slots.push({
      id: `scene-${index}-text-${tIndex}`,
      layerId,
      role: "text",
      startFrame,
      endFrame,
      provenance: { ...DEFAULT_PROVENANCE },
    });
  });

  // Shape layers from graphicElements
  const graphicElements = collectGraphicElements(descriptions);
  graphicElements.forEach((geo, gIndex) => {
    const layerId = `scene-${index}-shape-${gIndex}`;
    const zIndex = 5 + gIndex;
    layers.push({
      id: layerId,
      kind: "shape",
      zIndex,
      startFrame,
      endFrame,
      transform: {
        base: {
          ...DEFAULT_LAYER_TRANSFORM,
          x: geo.xRatio ?? 0.5,
          y: geo.yRatio ?? 0.5,
        },
        keyframes: [],
      },
      shapeStyle: {
        shapeType: (geo.type ?? "rectangle") as "rectangle" | "circle" | "ellipse",
        widthRatio: geo.widthRatio,
        heightRatio: geo.heightRatio,
        fillColor: geo.fillColor,
      },
      contentRole: geo.type,
      provenance: { ...DEFAULT_PROVENANCE },
    });
    slots.push({
      id: `scene-${index}-shape-${gIndex}`,
      layerId,
      role: "unknown",
      startFrame,
      endFrame,
      provenance: { ...DEFAULT_PROVENANCE },
    });
  });

  return {
    id: `scene-${index}`,
    revision: 1,
    startFrame,
    endFrame,
    layers,
    slots,
    coverage: {
      layers: { status: "inferred", source: "vision-model", confidence: 0.55 },
      masks: { status: "not-attempted" },
      parents: { status: "not-attempted" },
      slots: { status: "inferred", source: "vision-model", confidence: 0.5 },
    },
  };
}

function collectTypography(
  descriptions: readonly VisionFrameDescription[],
): Array<{
  readonly role: string;
  readonly fontSizeRatio?: number;
  readonly fontWeight?: number;
  readonly align?: string;
  readonly xRatio?: number;
  readonly yRatio?: number;
}> {
  const seen = new Set<string>();
  const result: Array<{
    readonly role: string;
    readonly fontSizeRatio?: number;
    readonly fontWeight?: number;
    readonly align?: string;
    readonly xRatio?: number;
    readonly yRatio?: number;
  }> = [];

  for (const desc of descriptions) {
    const typography = desc.editSignals?.typography;
    if (!typography) continue;
    for (const entry of typography) {
      const key = `${entry.role}-${entry.xRatio ?? 0}-${entry.yRatio ?? 0}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(entry);
      }
    }
  }
  return result;
}

function collectGraphicElements(
  descriptions: readonly VisionFrameDescription[],
): Array<{
  readonly type: string;
  readonly widthRatio?: number;
  readonly heightRatio?: number;
  readonly fillColor?: string;
  readonly xRatio?: number;
  readonly yRatio?: number;
}> {
  const seen = new Set<string>();
  const result: Array<{
    readonly type: string;
    readonly widthRatio?: number;
    readonly heightRatio?: number;
    readonly fillColor?: string;
    readonly xRatio?: number;
    readonly yRatio?: number;
  }> = [];

  for (const desc of descriptions) {
    const elements = desc.editSignals?.graphicElements;
    if (!elements) continue;
    for (const entry of elements) {
      const key = `${entry.type}-${entry.xRatio ?? 0}-${entry.yRatio ?? 0}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(entry);
      }
    }
  }
  return result;
}

function collectOverlayText(descriptions: readonly VisionFrameDescription[]): string | undefined {
  for (const desc of descriptions) {
    const text = desc.editSignals?.overlayText;
    if (text) return text;
  }
  return undefined;
}
