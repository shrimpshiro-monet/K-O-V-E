import type { Project } from "@kove-advanced/core/types/project";

/**
 * Compact, token-efficient, blob-free views of the project for the agent's read
 * tools. All times are seconds (float).
 */

export interface EditorStateView {
  readonly project: {
    readonly id: string;
    readonly name: string;
    readonly settings: {
      readonly width: number;
      readonly height: number;
      readonly fps: number;
    };
  };
  readonly durationSec: number;
  readonly trackCount: number;
  readonly clipCount: number;
  readonly mediaCount: number;
  readonly overlayCount: number;
  readonly creation?: {
    readonly version: string;
    readonly assetCount: number;
    readonly sceneCount: number;
    readonly activeSceneId?: string;
    readonly operationCount: number;
  };
}

export interface MediaView {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly durationSec?: number;
  readonly width?: number;
  readonly height?: number;
  readonly analysisRole?: "source" | "reference";
}

export interface TrackView {
  readonly index: number;
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly locked: boolean;
  readonly hidden: boolean;
  readonly muted: boolean;
  readonly solo: boolean;
  readonly clipCount: number;
}

export interface ClipView {
  readonly id: string;
  readonly trackIndex: number;
  readonly trackType: string;
  readonly startSec: number;
  readonly endSec: number;
  readonly durationSec: number;
  readonly mediaId?: string;
  readonly speed: number;
  readonly hasEffects: boolean;
  readonly hasColorGrading: boolean;
  /** Set on text/shape/svg/sticker overlays so an id can be routed to update_text_clip etc. */
  readonly overlayKind?: "text" | "shape" | "svg" | "sticker";
  readonly text?: string;
}

export interface ClipFilter {
  readonly trackIndex?: number;
  readonly fromSec?: number;
  readonly toSec?: number;
  /** Pagination for huge timelines: skip `offset`, return at most `limit`. */
  readonly offset?: number;
  readonly limit?: number;
}

interface RawClip {
  id: string;
  mediaId?: string;
  startTime: number;
  duration: number;
  speed?: number;
  effects?: unknown[];
  colorGrading?: unknown;
}

interface RawTrack {
  id: string;
  type: string;
  name: string;
  locked?: boolean;
  hidden?: boolean;
  muted?: boolean;
  solo?: boolean;
  clips: RawClip[];
}

interface RawOverlay {
  id: string;
  trackId: string;
  startTime: number;
  duration: number;
  effects?: unknown[];
  text?: string;
}

function tracks(project: Project): RawTrack[] {
  return project.timeline.tracks as unknown as RawTrack[];
}

function overlays(project: Project): Array<{ kind: NonNullable<ClipView["overlayKind"]>; clips: readonly RawOverlay[] }> {
  const p = project as unknown as Record<string, readonly RawOverlay[] | undefined>;
  return [
    { kind: "text", clips: p.textClips ?? [] },
    { kind: "shape", clips: p.shapeClips ?? [] },
    { kind: "svg", clips: p.svgClips ?? [] },
    { kind: "sticker", clips: p.stickerClips ?? [] },
  ];
}

function overlayCount(project: Project): number {
  const p = project as unknown as Record<string, unknown[] | undefined>;
  return (
    (p.textClips?.length ?? 0) +
    (p.shapeClips?.length ?? 0) +
    (p.svgClips?.length ?? 0) +
    (p.stickerClips?.length ?? 0)
  );
}

export function serializeEditorState(project: Project): EditorStateView {
  const ts = tracks(project);
  const creation = project.creation;
  return {
    project: {
      id: project.id,
      name: project.name,
      settings: {
        width: project.settings.width,
        height: project.settings.height,
        fps: project.settings.frameRate,
      },
    },
    durationSec: project.timeline.duration,
    trackCount: ts.length,
    clipCount: ts.reduce((sum, t) => sum + t.clips.length, 0),
    mediaCount: project.mediaLibrary.items.length,
    overlayCount: overlayCount(project),
    creation: creation
      ? {
          version: creation.version,
          assetCount: creation.assets.length,
          sceneCount: creation.scenes.length,
          activeSceneId: creation.activeSceneId,
          operationCount: creation.operationHistory.length,
        }
      : undefined,
  };
}

export function listMedia(project: Project): MediaView[] {
  return project.mediaLibrary.items.map((item) => ({
    id: item.id,
    name: item.name,
    type: item.type,
    durationSec: item.metadata?.duration,
    width: item.metadata?.width,
    height: item.metadata?.height,
    analysisRole: item.analysisRole ?? "source",
  }));
}

export function listTracks(project: Project): TrackView[] {
  return tracks(project).map((t, index) => ({
    index,
    id: t.id,
    type: t.type,
    name: t.name,
    locked: t.locked ?? false,
    hidden: t.hidden ?? false,
    muted: t.muted ?? false,
    solo: t.solo ?? false,
    clipCount: t.clips.length,
  }));
}

export function listClips(project: Project, filter: ClipFilter = {}): ClipView[] {
  const result: ClipView[] = [];
  const ts = tracks(project);
  const inRange = (startSec: number, duration: number): boolean => {
    const endSec = startSec + duration;
    if (filter.fromSec !== undefined && endSec < filter.fromSec) return false;
    if (filter.toSec !== undefined && startSec > filter.toSec) return false;
    return true;
  };
  for (let trackIndex = 0; trackIndex < ts.length; trackIndex++) {
    if (filter.trackIndex !== undefined && filter.trackIndex !== trackIndex) {
      continue;
    }
    const track = ts[trackIndex];
    for (const clip of track.clips) {
      if (!inRange(clip.startTime, clip.duration)) continue;
      result.push({
        id: clip.id,
        trackIndex,
        trackType: track.type,
        startSec: clip.startTime,
        endSec: clip.startTime + clip.duration,
        durationSec: clip.duration,
        mediaId: clip.mediaId,
        speed: clip.speed ?? 1,
        hasEffects: (clip.effects?.length ?? 0) > 0,
        hasColorGrading: clip.colorGrading != null,
      });
    }
  }
  // Overlays live outside timeline.tracks, so list them too or an agent can
  // report a text defect and then has no id to hand to update_text_clip.
  for (const { kind, clips } of overlays(project)) {
    for (const clip of clips) {
      const trackIndex = ts.findIndex((track) => track.id === clip.trackId);
      if (filter.trackIndex !== undefined && filter.trackIndex !== trackIndex) continue;
      if (!inRange(clip.startTime, clip.duration)) continue;
      result.push({
        id: clip.id,
        trackIndex,
        trackType: trackIndex >= 0 ? ts[trackIndex]!.type : kind,
        startSec: clip.startTime,
        endSec: clip.startTime + clip.duration,
        durationSec: clip.duration,
        speed: 1,
        hasEffects: (clip.effects?.length ?? 0) > 0,
        hasColorGrading: false,
        overlayKind: kind,
        ...(kind === "text" ? { text: clip.text } : {}),
      });
    }
  }
  if (filter.offset !== undefined || filter.limit !== undefined) {
    const start = Math.max(0, filter.offset ?? 0);
    const end = filter.limit !== undefined ? start + Math.max(0, filter.limit) : undefined;
    return result.slice(start, end);
  }
  return result;
}

export function getClipDetail(
  project: Project,
  clipId: string,
): Record<string, unknown> | undefined {
  const ts = tracks(project);
  for (let trackIndex = 0; trackIndex < ts.length; trackIndex++) {
    const clip = ts[trackIndex].clips.find((c) => c.id === clipId);
    if (clip) {
      return { ...clip, trackIndex, trackType: ts[trackIndex].type };
    }
  }
  for (const { kind, clips } of overlays(project)) {
    const clip = clips.find((c) => c.id === clipId);
    if (clip) {
      const trackIndex = ts.findIndex((track) => track.id === clip.trackId);
      return {
        ...clip,
        trackIndex,
        trackType: trackIndex >= 0 ? ts[trackIndex]!.type : kind,
        overlayKind: kind,
      };
    }
  }
  return undefined;
}

/** Resolve a clip by id, 0-based index, or `atSec`+trackIndex to its id. */
export function resolveClipId(
  project: Project,
  ref: { id?: string; index?: number; atSec?: number; trackIndex?: number },
): string | undefined {
  const ts = tracks(project);
  if (ref.id) {
    for (const t of ts) if (t.clips.some((c) => c.id === ref.id)) return ref.id;
    return undefined;
  }
  if (ref.trackIndex !== undefined && ref.index !== undefined) {
    return ts[ref.trackIndex]?.clips[ref.index]?.id;
  }
  if (ref.index !== undefined) {
    const flat = ts.flatMap((t) => t.clips);
    return flat[ref.index]?.id;
  }
  if (ref.atSec !== undefined) {
    const candidates = ts
      .filter((_, i) => ref.trackIndex === undefined || i === ref.trackIndex)
      .flatMap((t) => t.clips)
      .filter(
        (c) => ref.atSec! >= c.startTime && ref.atSec! < c.startTime + c.duration,
      );
    return candidates[0]?.id;
  }
  return undefined;
}
