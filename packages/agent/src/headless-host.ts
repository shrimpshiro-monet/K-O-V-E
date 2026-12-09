import { ActionExecutor } from "@kove-advanced/core/actions/action-executor";
import { measureExportFile } from "@kove-advanced/core/qc/measure-export";
import type { ExportMeasureReport } from "@kove-advanced/core/qc/measure-export";
import { ActionHistory } from "@kove-advanced/core/actions/action-history";
import { CAPABILITY_MANIFEST } from "@kove-advanced/core/capabilities/manifest";
import type { CapabilityManifest } from "@kove-advanced/core/capabilities/manifest";
import { DEFAULT_TEXT_STYLE } from "@kove-advanced/core/text/types";
import type { TextStyle } from "@kove-advanced/core/text/types";
import type { Action, ActionResult } from "@kove-advanced/core/types/actions";
import type { Project } from "@kove-advanced/core/types/project";
import { HistoryLedger, fingerprintProject } from "./checkpoints";
import type { HistoryBackend } from "./checkpoints";
import type { AudioSamples, EditingHost, HostFeatures, JobKind, JobResult, JobRunner, OverlayRef, TextOverlayOptions, TimelineFrame, TimelineFrameRequest, TxnHandle } from "./host";
import type { LLMClient, LlmProviderName } from "./llm";

export interface HeadlessHostOptions {
  readonly history?: ActionHistory;
  readonly jobRunner?: JobRunner;
  /** Supply real decoded reference + rendered timeline frames (e.g. via ffmpeg and a compositor).
   * Without this runner mirror_refine reports UNSUPPORTED_HOST rather than fake scores. */
  readonly mirrorFrameRunner?: NonNullable<EditingHost["sampleMirrorFrame"]>;
  readonly lpipsRunner?: NonNullable<EditingHost["lpipsMirrorFrames"]>;
  /** Supplies decoded audio for analysis tools (measure_loudness). Without it they report UNSUPPORTED_HOST. */
  readonly audioSource?: (mediaId: string, audioTrackIndex: number) => Promise<AudioSamples | null>;
  /**
   * Renders full-color composited timeline frames (render_timeline_frame) through a
   * real compositor (e.g. the Chromium VideoEngine mirror harness). Without it the
   * host reports `features().renderTimelineFrame === false` and the tool returns
   * UNSUPPORTED_HOST — it never fabricates a stand-in image. Mirrors the
   * `mirrorFrameRunner` injection pattern: the host owns no compositor of its own.
   */
  readonly timelineFrameRunner?: NonNullable<EditingHost["renderTimelineFrame"]>;
  /**
   * Command runner for measure_export QC. Defaults to spawning ffmpeg/ffprobe
   * via node:child_process; tests inject recorded output instead.
   */
  readonly measureRunner?: (
    command: string,
    args: readonly string[],
  ) => Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }>;
  /** LLM client for delegate_tasks subagents. Without it, delegate_tasks reports NO_MODEL. */
  readonly llm?: { client: LLMClient; provider: LlmProviderName };
}

/**
 * A pure-Node EditingHost. Wraps the core ActionExecutor over an in-memory
 * project so an agent can edit headlessly (cloud / CLI / tests). Rendering and
 * GPU/export jobs are delegated to an injected JobRunner.
 */
export class HeadlessHost implements EditingHost {
  private project: Project | null;
  private readonly executor: ActionExecutor;
  private readonly history: ActionHistory;
  private readonly jobRunner?: JobRunner;
  private readonly mirrorFrameRunner?: HeadlessHostOptions["mirrorFrameRunner"];
  private readonly lpipsRunner?: HeadlessHostOptions["lpipsRunner"];
  private readonly audioSource?: HeadlessHostOptions["audioSource"];
  private readonly timelineFrameRunner?: HeadlessHostOptions["timelineFrameRunner"];
  private readonly measureRunner?: HeadlessHostOptions["measureRunner"];
  readonly llm?: { client: LLMClient; provider: LlmProviderName };
  /** Per-specialist routing; set by hosts that own a provider registry. */
  resolveAgentClient?: EditingHost["resolveAgentClient"];
  private txnCounter = 0;
  private readonly txnSnapshots = new Map<string, Project>();
  private readonly ledger: HistoryLedger;
  readonly historyControl: HistoryLedger;

  constructor(project: Project | null, options: HeadlessHostOptions = {}) {
    this.project = project;
    this.history = options.history ?? new ActionHistory();
    this.executor = new ActionExecutor(this.history);
    this.jobRunner = options.jobRunner;
    this.mirrorFrameRunner = options.mirrorFrameRunner;
    this.lpipsRunner = options.lpipsRunner;
    this.audioSource = options.audioSource;
    this.timelineFrameRunner = options.timelineFrameRunner;
    this.measureRunner = options.measureRunner;
    this.llm = options.llm;
    this.ledger = new HistoryLedger(this.historyBackend());
    this.historyControl = this.ledger;
  }

  features(): HostFeatures {
    const hasRunner = this.jobRunner !== undefined;
    return {
      mirrorFrames: this.mirrorFrameRunner !== undefined,
      lpipsMirrorFrames: this.lpipsRunner !== undefined,
      renderMotionFrame: hasRunner,
      renderTimelineFrame: this.timelineFrameRunner !== undefined,
      renderMulticamPreview: false,
      exportVideo: hasRunner,
      checkpoints: true,
      analyzeAudio: this.audioSource !== undefined,
      // Vision analysis needs a video decoder + MediaPipe, which only the
      // browser host has. Headless tools fail clearly with UNSUPPORTED_HOST.
      analyzeFaces: false,
      analyzeSubjectMatte: false,
      applySubjectMatte: false,
      autoReframe: false,
      refineMatteEdges: false,
    };
  }

  async sampleMirrorFrame(request: Parameters<NonNullable<EditingHost["sampleMirrorFrame"]>>[0]) {
    if (!this.mirrorFrameRunner) throw new Error("Headless reference decoder and timeline renderer are not configured");
    return this.mirrorFrameRunner(request);
  }

  async lpipsMirrorFrames(reference: Parameters<NonNullable<EditingHost["lpipsMirrorFrames"]>>[0], candidate: Parameters<NonNullable<EditingHost["lpipsMirrorFrames"]>>[1]) {
    if (!this.lpipsRunner) throw new Error("LPIPS model is not configured");
    return this.lpipsRunner(reference, candidate);
  }

  /**
   * Render one composited timeline frame through the injected runner. When no
   * runner is configured the host reports the capability as false (see
   * `features()`) and the tool layer returns UNSUPPORTED_HOST without calling
   * this method; if it is called without a runner we still fail honestly rather
   * than returning a placeholder image, per the host contract.
   */
  async renderTimelineFrame(
    request: TimelineFrameRequest,
  ): Promise<TimelineFrame | { readonly code: "unsupported_host"; readonly error: string }> {
    if (!this.timelineFrameRunner) {
      return {
        code: "unsupported_host",
        error: "No timeline frame compositor is configured for this headless host.",
      };
    }
    return this.timelineFrameRunner(request);
  }

  loadAudioSamples(mediaId: string, audioTrackIndex = 0): Promise<AudioSamples | null> {
    return this.audioSource ? this.audioSource(mediaId, audioTrackIndex) : Promise.resolve(null);
  }

  private historyBackend(): HistoryBackend {
    return {
      position: () => ({ actions: this.history.getUndoStackSize(), aux: 0 }),
      markersAt: (pos) => {
        const entries = this.history.getHistoryEntries();
        if (entries.length < pos.actions) return undefined;
        return [pos.actions === 0 ? null : entries[pos.actions - 1]!.action, null];
      },
      token: () => `${this.history.getRevision()}:${this.history.getUndoStackSize()}:${this.history.getRedoStackSize()}`,
      canUndo: () => this.history.canUndo(),
      canRedo: () => this.history.canRedo(),
      undoStep: () => this.executor.undo(this.getProject()),
      redoStep: () => this.executor.redo(this.getProject()),
      sealGroup: () => this.history.sealGroup(),
      fingerprint: () => fingerprintProject(this.project),
    };
  }

  getProject(): Project {
    this.requireOpenProject();
    return this.project as Project;
  }

  async applyAction(action: Action): Promise<ActionResult> {
    this.requireOpenProject();
    this.ledger.beforeAgentMutation();
    try {
      return await this.executor.execute(action, this.project as Project);
    } finally {
      this.ledger.afterAgentMutation();
    }
  }

  beginTransaction(label?: string): TxnHandle {
    const id = `txn-${++this.txnCounter}`;
    // Snapshot the pre-turn project; rollback restores it wholesale, which is
    // robust to inverse handlers throwing and to history trimming (maxHistorySize)
    // discarding entries mid-turn — both of which can defeat inverse-replay.
    if (this.project) this.txnSnapshots.set(id, structuredClone(this.project));
    this.history.beginGroup(label ?? id);
    return { id };
  }

  commitTransaction(handle: TxnHandle, _label: string): void {
    this.history.endGroup();
    this.txnSnapshots.delete(handle.id);
  }

  async rollbackTransaction(handle: TxnHandle): Promise<void> {
    this.history.endGroup();
    const snapshot = this.txnSnapshots.get(handle.id);
    this.txnSnapshots.delete(handle.id);
    if (snapshot) {
      // Restore the authoritative pre-turn state and drop the turn's history
      // entries so the (errored) turn leaves no partial state and nothing stale
      // to redo.
      this.project = snapshot;
      this.history.clear();
      this.ledger.invalidateAll();
    }
  }

  async runJob(
    kind: JobKind,
    params: Record<string, unknown>,
  ): Promise<JobResult> {
    if (!this.jobRunner) {
      return {
        ok: false,
        error: `Job '${kind}' is not available in this host (no job runner configured)`,
      };
    }
    return this.jobRunner(kind, params);
  }

  capabilities(): CapabilityManifest {
    return CAPABILITY_MANIFEST;
  }

  requireOpenProject(): void {
    if (!this.project) {
      throw new Error("No project is open");
    }
  }

  /** Test/host helper: replace the open project (e.g. after load). */
  setProject(project: Project | null): void {
    this.project = project;
    this.history.clear();
    this.ledger.invalidateAll();
  }

  async createTextOverlay(options: TextOverlayOptions): Promise<OverlayRef> {
    this.requireOpenProject();
    const id = `text-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const trackId = options.trackId
      ?? this.project!.timeline.tracks.find((track) => track.type === "text")?.id
      ?? "text-track-0";
    const track = this.project!.timeline.tracks.find((item) => item.id === trackId);
    if (track && track.type !== "text") {
      throw new Error(`Text overlay track "${trackId}" is a ${track.type} track`);
    }
    if (!track) {
      const trackResult = await this.applyAction({
        type: "track/add",
        id: `track-${id}`,
        timestamp: Date.now(),
        params: { trackType: "text", trackId, position: 0 },
      });
      if (!trackResult.success) {
        throw new Error(trackResult.error?.message ?? "Failed to create text overlay track");
      }
    }
    const styleOptions = options.style ?? {};
    const requestedAlign = styleOptions.align ?? styleOptions.textAlign;
    const textAlign = requestedAlign === "left"
      || requestedAlign === "right"
      || requestedAlign === "justify"
      || requestedAlign === "center"
      ? requestedAlign
      : DEFAULT_TEXT_STYLE.textAlign;
    const styleOverrides = { ...styleOptions };
    delete styleOverrides.align;
    delete styleOverrides.textAlign;
    const style = {
      ...DEFAULT_TEXT_STYLE,
      ...styleOverrides,
      textAlign,
    } as TextStyle;
    const clip = {
      id,
      trackId,
      startTime: options.startSec,
      duration: options.durationSec,
      text: options.text,
      style,
      transform: {
        position: options.position
          ? { x: options.position.x, y: options.position.y }
          : { x: 0.5, y: 0.5 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        anchor: { x: 0.5, y: 0.5 },
        opacity: 1,
      },
      keyframes: [],
    };
    const result = await this.applyAction({
      type: "text/create",
      id: `create-${id}`,
      timestamp: Date.now(),
      params: { clip },
    });
    if (!result.success) throw new Error(result.error?.message ?? "Failed to create text overlay");
    return { id, trackId };
  }

  async removeOverlay(kind: string, id: string): Promise<boolean> {
    this.requireOpenProject();
    const result = await this.applyAction({
      type: `${kind}/remove`,
      id: `remove-${id}`,
      timestamp: Date.now(),
      params: { clipId: id },
    });
    return result.success;
  }

  /**
   * ffmpeg/ffprobe QC of an exported file. Requires the ffmpeg/ffprobe
   * binaries on PATH; missing binaries surface as per-section `errors` in the
   * report rather than a crash.
   */
  async measureExportFile(request: {
    readonly path: string;
    readonly expectedDurationSec?: number;
  }): Promise<
    ExportMeasureReport | { readonly code: "unsupported_host"; readonly error: string }
  > {
    return measureExportFile(
      this.measureRunner ?? nodeCommandRunner,
      request.path,
      { expectedDurationSec: request.expectedDurationSec },
    );
  }
}

/**
 * Spawns ffmpeg/ffprobe via node:child_process; numeric exits resolve, spawn
 * failures reject.
 *
 * `node:child_process` is imported lazily: this module is re-exported from the
 * package barrel, so a top-level import drags a Node builtin into browser
 * bundles (Vite externalizes it and throws on access at module init, which
 * takes down any UI that imports the agent).
 */
async function nodeCommandRunner(
  command: string,
  args: readonly string[],
): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      { maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const exitCode = (error as { code?: unknown }).code;
          if (typeof exitCode === "number") {
            resolve({ stdout, stderr, exitCode });
          } else {
            reject(error);
          }
        } else {
          resolve({ stdout, stderr, exitCode: 0 });
        }
      },
    );
  });
}
