import type { Project, MediaItem } from "../types/project";
import type { FrameRate } from "../mirror/timebase";
import type { Keyframe, EasingType } from "../types/timeline";
import type {
  LayeredEditDNA,
  LayerKind,
  SlotConstraints,
  SlotRole,
  StyleLayer,
} from "../mirror/layered-editdna";
import type {
  MotionComposition,
  MotionCompositionInstance,
  MotionLayer,
  MotionTransform,
  MotionAsset,
  MotionVideoLayer,
  MotionImageLayer,
  MotionTextLayer,
  MotionShapeLayer,
  MotionAdjustmentLayer,
} from "./types";
import { motionEngine } from "./motion-engine";
import { DEFAULT_MOTION_TRANSFORM } from "./types";
import {
  createMotionVideoAssetFromMediaItem,
  createMotionImageAssetFromMediaItem,
} from "./motion-assets";
import { frameToSeconds } from "../mirror/timebase";

/** One semantic slot filled with one user asset. Produced by the director/LLM
 * (scene intent -> slot filling) and consumed by this deterministic compiler. */
export interface SlotAssignment {
  readonly slotId: string;
  readonly mediaId: string;
}

export interface CompileLayeredEditDNAResult {
  readonly project: Project;
  readonly compositions: ReadonlyArray<MotionComposition>;
  /** One instance per scene, placed sequentially on the timeline. */
  readonly instances: ReadonlyArray<MotionCompositionInstance>;
  readonly unfilled: ReadonlyArray<{
    readonly slotId: string;
    readonly role: string;
    readonly sceneId: string;
    readonly layerId: string;
  }>;
}

/** Maps a reference LayerTransform key to the motion keyframe property it
 * drives. anchorX/anchorY are intentionally absent: they are set once on the
 * base transform and are not keyframed in the reference graph. */
const LAYER_TO_PROPERTY: ReadonlyMap<string, string> = new Map([
  ["x", "transform.position.x"],
  ["y", "transform.position.y"],
  ["scaleX", "transform.scale.x"],
  ["scaleY", "transform.scale.y"],
  ["rotationDegrees", "transform.rotation"],
  ["opacity", "transform.opacity"],
]);

function baseToMotionTransform(
  base: StyleLayer["transform"]["base"],
  width: number,
  height: number,
): MotionTransform {
  return {
    ...DEFAULT_MOTION_TRANSFORM,
    position: { x: base.x * width, y: base.y * height, z: 0 },
    scale: { x: base.scaleX, y: base.scaleY },
    rotation: base.rotationDegrees,
    anchor: { x: base.anchorX, y: base.anchorY },
    opacity: base.opacity,
  };
}

function keyframesFromTrack(
  track: StyleLayer["transform"]["keyframes"],
  fps: FrameRate,
  idPrefix: string,
  frameOffset: number,
  width: number,
  height: number,
): Keyframe[] {
  const result: Keyframe[] = [];
  let index = 0;
  for (const keyframe of track) {
    const time = frameToSeconds(keyframe.frame - frameOffset, fps);
    for (const [key, value] of Object.entries(keyframe.transform)) {
      const property = LAYER_TO_PROPERTY.get(key);
      if (!property) continue;
      result.push({
        id: `${idPrefix}-kf-${index++}`,
        time,
        property,
        // Positions are frame ratios in the DNA, pixels in motion layers.
        value: key === "x" ? value * width : key === "y" ? value * height : value,
        easing: keyframe.easing as EasingType,
      });
    }
  }
  return result;
}

function textStyleFor(): MotionTextLayer["style"] {
  return {
    fontFamily: "Inter",
    fontSize: 112,
    fontWeight: 800,
    color: "#ffffff",
    align: "center",
    lineHeight: 1.05,
  };
}

function maskFields(
  layer: StyleLayer,
  boxWidth: number,
  boxHeight: number,
  width: number,
  height: number,
): Pick<MotionLayer, "masks" | "trackMatte"> {
  const mask = layer.mask;
  if (!mask) return {};
  if ((mask.kind === "alpha-matte" || mask.kind === "luma-matte") && mask.sourceLayerId) {
    const type = mask.kind === "alpha-matte" ? "alpha" : "luma";
    return {
      trackMatte: {
        enabled: true,
        sourceLayerId: mask.sourceLayerId,
        type: mask.inverted ? `${type}-inverted` : type,
      },
    };
  }
  if (!mask.bounds || (mask.kind !== "rectangle" && mask.kind !== "ellipse")) return {};
  // DNA bounds are frame-relative; motion masks are relative to the layer box.
  const left = layer.transform.base.x * width - boxWidth / 2;
  const top = layer.transform.base.y * height - boxHeight / 2;
  return {
    masks: [{
      id: `${layer.id}-mask`,
      name: "Reference mask",
      enabled: true,
      shape: mask.kind,
      mode: "add",
      inverted: mask.inverted ?? false,
      x: (mask.bounds.x * width - left) / boxWidth,
      y: (mask.bounds.y * height - top) / boxHeight,
      width: (mask.bounds.width * width) / boxWidth,
      height: (mask.bounds.height * height) / boxHeight,
      rotation: 0,
      feather: mask.feather ?? 0,
    }],
  };
}

function buildMotionLayer(
  layer: StyleLayer,
  compositionWidth: number,
  compositionHeight: number,
  mediaItem: MediaItem | undefined,
  fps: FrameRate,
  sceneStartFrame: number,
): MotionLayer | null {
  const startTime = frameToSeconds(layer.startFrame - sceneStartFrame, fps);
  const duration = frameToSeconds(layer.endFrame - layer.startFrame, fps);
  const transform = baseToMotionTransform(layer.transform.base, compositionWidth, compositionHeight);
  const keyframes = keyframesFromTrack(layer.transform.keyframes, fps, layer.id, layer.startFrame, compositionWidth, compositionHeight);
  const boxWidth = Math.round((layer.box?.widthRatio ?? 1) * compositionWidth);
  const boxHeight = Math.round((layer.box?.heightRatio ?? 1) * compositionHeight);

  const base = {
    id: layer.id,
    name: layer.id,
    startTime,
    duration,
    visible: true,
    locked: false,
    transform,
    keyframes,
    ...layer.motion,
    ...maskFields(layer, boxWidth, boxHeight, compositionWidth, compositionHeight),
  };

  switch (layer.kind) {
    case "footage": {
      if (!mediaItem) return null;
      if (mediaItem.type === "video") {
        const asset = createMotionVideoAssetFromMediaItem(mediaItem, `motion-asset-${mediaItem.id}`);
        return {
          ...base,
          type: "video",
          assetId: asset.id,
          width: boxWidth,
          height: boxHeight,
          fit: "cover",
          playbackRate: 1,
          timeOffset: 0,
          trimStart: layer.sourceStartSeconds ?? 0,
        } satisfies MotionVideoLayer;
      }
      if (mediaItem.type === "image") {
        const asset = createMotionImageAssetFromMediaItem(mediaItem, `motion-asset-${mediaItem.id}`);
        return {
          ...base,
          type: "image",
          assetId: asset.id,
          width: boxWidth,
          height: boxHeight,
          fit: "cover",
        } satisfies MotionImageLayer;
      }
      return null;
    }
    case "still": {
      if (!mediaItem || mediaItem.type !== "image") return null;
      const asset = createMotionImageAssetFromMediaItem(mediaItem, `motion-asset-${mediaItem.id}`);
      return {
        ...base,
        type: "image",
        assetId: asset.id,
        width: layer.box ? boxWidth : mediaItem.metadata.width,
        height: layer.box ? boxHeight : mediaItem.metadata.height,
        fit: layer.box ? "cover" : "contain",
      } satisfies MotionImageLayer;
    }
    case "text": {
      const fontSize = layer.textStyle?.fontSizeRatio
        ? Math.max(1, Math.round(layer.textStyle.fontSizeRatio * compositionHeight))
        : 48;
      return {
        ...base,
        type: "text",
        text: layer.textContent ?? "Text",
        style: {
          ...textStyleFor(),
          ...(layer.textStyle?.fontFamily ? { fontFamily: layer.textStyle.fontFamily } : {}),
          ...(fontSize ? { fontSize } : {}),
          ...(layer.textStyle?.fontWeight !== undefined ? { fontWeight: layer.textStyle.fontWeight } : {}),
          ...(layer.textStyle?.color ? { color: layer.textStyle.color } : {}),
          ...(layer.textStyle?.align ? { align: layer.textStyle.align } : {}),
          ...(layer.textStyle?.lineHeight !== undefined ? { lineHeight: layer.textStyle.lineHeight } : {}),
          ...(layer.textStyle?.letterSpacing !== undefined ? { letterSpacing: layer.textStyle.letterSpacing } : {}),
        },
      } satisfies MotionTextLayer;
    }
    case "shape": {
      const width = layer.shapeStyle?.widthRatio
        ? Math.max(1, Math.round(layer.shapeStyle.widthRatio * compositionWidth))
        : Math.min(compositionWidth, compositionHeight) * 0.4;
      const height = layer.shapeStyle?.heightRatio
        ? Math.max(1, Math.round(layer.shapeStyle.heightRatio * compositionHeight))
        : Math.min(compositionWidth, compositionHeight) * 0.1;
      return {
        ...base,
        type: "shape",
        shapeType: layer.shapeStyle?.shapeType ?? "rectangle",
        width,
        height,
        style: {
          fill: {
            type: "solid",
            color: layer.shapeStyle?.fillColor ?? "#14b8a6",
            opacity: 1,
          },
          stroke: {
            color: layer.shapeStyle?.strokeColor ?? "#14b8a6",
            width: layer.shapeStyle?.strokeWidth ?? 0,
            opacity: 0,
          },
          cornerRadius: layer.shapeStyle?.cornerRadius,
        },
      } satisfies MotionShapeLayer;
    }
    case "effect":
    case "adjustment": {
      return {
        ...base,
        type: "adjustment",
        width: compositionWidth,
        height: compositionHeight,
      } satisfies MotionAdjustmentLayer;
    }
    default:
      return null;
  }
}

export interface CompileLayeredEditDNAOptions {
  readonly layered: LayeredEditDNA;
  readonly assignments: readonly SlotAssignment[];
}

export function compileLayeredEditDNAToMotion(
  project: Project,
  options: CompileLayeredEditDNAOptions,
): CompileLayeredEditDNAResult {
  const { layered, assignments } = options;
  const fps = layered.fps;
  const width = layered.aspectRatio.width;
  const height = layered.aspectRatio.height;

  const mediaById = new Map<string, MediaItem>(
    project.mediaLibrary.items.map((item) => [item.id, item]),
  );
  const assignmentsBySlot = new Map<string, SlotAssignment>(
    assignments.map((assignment) => [assignment.slotId, assignment]),
  );

  let nextProject = project;
  const compositions: MotionComposition[] = [];
  const unfilled: { slotId: string; role: string; sceneId: string; layerId: string }[] = [];
  const instances: MotionCompositionInstance[] = [];

  for (const scene of layered.scenes) {
    let composition = motionEngine.createComposition({
      name: scene.id,
      width,
      height,
      frameRate: fps.num / fps.den,
      duration: frameToSeconds(scene.endFrame - scene.startFrame, fps),
    });

    const sceneAssets: MotionAsset[] = [];
    // Dedup is per-composition: every composition must carry the assets its
    // own layers reference, even if another composition references the same media.
    const assetsAdded = new Set<string>();
    const matteSources = new Set(
      scene.layers.flatMap((l) => (l.mask?.sourceLayerId ? [l.mask.sourceLayerId] : [])),
    );
    // Array order is paint order.
    for (const layer of [...scene.layers].sort((a, b) => a.zIndex - b.zIndex)) {
      const slot = scene.slots.find((candidate) => candidate.layerId === layer.id);
      const assignment = slot ? assignmentsBySlot.get(slot.id) : undefined;
      const mediaItem = assignment ? mediaById.get(assignment.mediaId) : undefined;

      const motionLayer = buildMotionLayer(
        layer,
        width,
        height,
        mediaItem,
        fps,
        scene.startFrame,
      );
      if (motionLayer) {
        if (mediaItem && (motionLayer.type === "video" || motionLayer.type === "image")) {
          const assetId = motionLayer.assetId;
          if (!assetsAdded.has(assetId)) {
            const asset: MotionAsset =
              motionLayer.type === "video"
                ? createMotionVideoAssetFromMediaItem(mediaItem, assetId)
                : createMotionImageAssetFromMediaItem(mediaItem, assetId);
            sceneAssets.push(asset);
            assetsAdded.add(assetId);
          }
        }
        composition = motionEngine.addLayer(
          composition,
          matteSources.has(layer.id) ? { ...motionLayer, visible: false } : motionLayer,
        );
      }

      // A slot is unfilled whenever its layer could not be created: no
      // assignment, a missing media id, or an asset whose type the layer
      // kind rejects (e.g. a video assigned to a still/image slot).
      if (slot && !motionLayer) {
        unfilled.push({
          slotId: slot.id,
          role: slot.role,
          sceneId: scene.id,
          layerId: layer.id,
        });
      }
    }

    composition = { ...composition, assets: sceneAssets };
    nextProject = motionEngine.upsertComposition(nextProject, composition);
    compositions.push(composition);
  }

  let cursor = 0;
  for (const composition of compositions) {
    const instance = motionEngine.createInstance(composition, {
      startTime: cursor,
      duration: composition.duration,
    });
    nextProject = motionEngine.insertInstance(nextProject, instance);
    instances.push(instance);
    cursor += composition.duration;
  }

  return { project: nextProject, compositions, instances, unfilled };
}

/** Brief for one semantic slot the director/LLM must fill with a user asset. */
export interface SlotAssignmentBrief {
  readonly slotId: string;
  readonly role: SlotRole;
  readonly startSec: number;
  readonly endSec: number;
  readonly durationSec: number;
  readonly layerId: string;
  readonly layerKind: LayerKind;
  readonly contentRole?: string;
  readonly constraints?: SlotConstraints;
}

/** Brief for one user asset the director/LLM may assign. */
export interface MediaBrief {
  readonly mediaId: string;
  readonly name: string;
  readonly type: "video" | "audio" | "image";
  readonly durationSec: number;
  readonly width?: number;
  readonly height?: number;
}

export interface BuildReferenceSlotAssignmentPromptOptions {
  readonly layered: LayeredEditDNA;
  readonly media: readonly MediaBrief[];
  readonly prompt: string;
  readonly fps?: FrameRate;
}

/**
 * Builds the planning prompt that asks the director/LLM to decide scene intent
 * and fill each semantic slot with a user asset. The compiler
 * (`compileLayeredEditDNAToMotion`) deterministically turns the returned
 * assignments into editable motion compositions and timeline instances.
 */
export function buildReferenceSlotAssignmentPrompt(
  options: BuildReferenceSlotAssignmentPromptOptions,
): string {
  const { layered, media, prompt } = options;
  const fps = options.fps ?? layered.fps;

  const slots: SlotAssignmentBrief[] = [];
  for (const scene of layered.scenes) {
    for (const slot of scene.slots) {
      const layer = scene.layers.find((candidate) => candidate.id === slot.layerId);
      slots.push({
        slotId: slot.id,
        role: slot.role,
        startSec: frameToSeconds(slot.startFrame, fps),
        endSec: frameToSeconds(slot.endFrame, fps),
        durationSec: frameToSeconds(slot.endFrame - slot.startFrame, fps),
        layerId: slot.layerId,
        layerKind: layer?.kind ?? "unknown",
        contentRole: layer?.contentRole,
        constraints: slot.constraints,
      });
    }
  }

  const mediaBrief: MediaBrief[] = media.map((item) => ({
    mediaId: item.mediaId,
    name: item.name,
    type: item.type,
    durationSec: item.durationSec,
    width: item.width,
    height: item.height,
  }));

  return [
    "You are the assistant editor for Kove Advanced. The user wants an edit inspired by a reference video.",
    "",
    "REFERENCE STRUCTURE (scene/slot layout to emulate — do NOT place any reference media on the timeline):",
    JSON.stringify({ scenes: layered.scenes.map((s) => ({ id: s.id, startSec: frameToSeconds(s.startFrame, fps), endSec: frameToSeconds(s.endFrame, fps) })) }, null, 2),
    "",
    "SLOTS to fill (each slot maps to one layer inside its scene):",
    JSON.stringify(slots, null, 2),
    "",
    "USER MEDIA (assign each slot a mediaId from this list — never invent an id):",
    JSON.stringify(mediaBrief, null, 2),
    "",
    `USER REQUEST: "${prompt}"`,
    "",
    "TASK: Assign exactly one user asset to each fillable slot so the resulting edit follows the reference's scene rhythm and layout.",
    "",
    "Role guidance:",
    "- hero: main subject — prefer video, then image. Asset duration must cover the slot duration.",
    "- background: backing image or video.",
    "- cutout / logo: image.",
    "- headline / subhead / caption / body: text layers — leave unassigned, text content and typography come from the reference design.",
    "- accent: shape/graphic layers — leave unassigned, geometry and styling come from the reference design.",
    "",
    "Rules:",
    "- Never invent a mediaId that is not in USER MEDIA.",
    "- Do not assign the same media to two slots that overlap in time unless the asset is long enough to cover both ranges.",
    "- Prefer distinct assets across scenes so the edit does not repeat the same clip.",
    "- Respect constraints (minDurationSeconds, preferredAspectRatio, faceSafe, containsText) where present.",
    "",
    "Respond ONLY with JSON:",
    "{",
    '  "assignments": [{ "slotId": "...", "mediaId": "...", "rationale": "one line" }],',
    '  "notes": "short plain-English summary of the plan"',
    "}",
    "",
    "If a slot has no suitable asset, omit it — it will be flagged as unfilled and we will ask you for the missing asset. Never silently substitute a generic clip.",
  ].join("\n");
}

