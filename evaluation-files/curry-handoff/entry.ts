/* Render generator-v2 frames through the real VideoEngine in pinned Chrome. */
import { getVideoEngine } from "../../packages/core/src/video/video-engine";
import { titleEngine } from "../../packages/core/src/text/title-engine";

const engine = getVideoEngine();
let ready: Promise<void> | null = null;
async function ensure() {
  if (!ready) ready = engine.initialize().then(() => undefined);
  await ready;
}

async function loadProject() {
  const r = await fetch("/generator-project.json");
  if (!r.ok) throw new Error(`project fetch ${r.status}`);
  const project = await r.json() as {
    mediaLibrary: { items: { sourceUrl?: string; blob?: Blob }[] };
    textClips?: unknown[];
  };
  for (const item of project.mediaLibrary.items) {
    if (!item.blob && item.sourceUrl) {
      const rr = await fetch(item.sourceUrl);
      if (!rr.ok) throw new Error(`asset ${item.sourceUrl}: ${rr.status}`);
      item.blob = await rr.blob();
    }
  }
  titleEngine.loadTextClips(project.textClips ?? []);
  return project;
}

async function renderBatch({ frames }: { frames: number[] }) {
  await ensure();
  const project = await loadProject();
  const out: { frame: number; png: string }[] = [];
  for (const frame of frames) {
    const t = frame / 18;
    const rendered = await engine.renderFrame(project as never, t, 1024, 576);
    const c = new OffscreenCanvas(1024, 576);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(rendered.image, 0, 0);
    rendered.image.close();
    const blob = await c.convertToBlob({ type: "image/png" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    out.push({ frame, png: btoa(binary) });
  }
  return out;
}

async function debug() {
  await ensure();
  const p = await loadProject() as { mediaLibrary: { items: { id: string; blob?: Blob; sourceUrl?: string }[] }; timeline: { tracks: { clips: unknown[] }[] } };
  const f = await engine.renderFrame(p as never, 0, 1024, 576);
  const c = new OffscreenCanvas(1024, 576);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(f.image, 0, 0);
  const d = ctx.getImageData(0, 0, 1024, 576).data;
  let sum = 0, nonzero = 0;
  for (let i = 0; i < d.length; i += 4) { sum += d[i]! + d[i+1]! + d[i+2]!; if (d[i] || d[i+1] || d[i+2]) nonzero++; }
  f.image.close();
  return { blobs: p.mediaLibrary.items.map(i => ({ id: i.id, size: i.blob?.size ?? null, url: i.sourceUrl })),
    clips: p.timeline.tracks.map(t => t.clips.length), mean: sum / (d.length / 4 * 3), nonzero };
}
(globalThis as unknown as { __gen: unknown }).__gen = { ensure, loadProject, renderBatch, debug };
