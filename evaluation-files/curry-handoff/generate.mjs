/* Generator v2: inputs are ONLY photos/ and facts.json. Logs every file read. */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PHOTOS = join(HERE, "photos");
const FACTS = join(HERE, "facts.json");
const reads = [];
function read(path) {
  const value = readFileSync(path);
  reads.push({ path: path.replace(join(dirname(HERE)), ""), bytes: value.length, at: new Date().toISOString() });
  return value;
}

const facts = JSON.parse(read(FACTS).toString("utf8"));
const files = readdirSync(PHOTOS).sort().filter((f) => /^P[1-6]\./i.test(f));
for (const f of files) read(join(PHOTOS, f));
if (files.length < 6) throw new Error(`only ${files.length} photos found`);
// Dimensions come from the file headers themselves, not a sidecar manifest.
function dimensions(buf) {
  if (buf[0] === 0x89 && buf.toString("ascii", 1, 4) === "PNG") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  let i = 2;
  while (i < buf.length - 9) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    const len = buf.readUInt16BE(i + 2);
    i += 2 + len;
  }
  throw new Error("unsupported image header");
}
const dims = {};
for (const f of files) dims[f] = dimensions(read(join(PHOTOS, f)));

const W = 1024, H = 576, FPS = 18, CUT_SECONDS = 1.2, CUT_FRAMES = 22;
const TYPES = ["spread", "tile-wall", "giant-type", "band-reveal", "hero-card", "spread", "tile-wall", "giant-type"];
const tr = () => ({ position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0,
  anchor: { x: 0.5, y: 0.5 }, opacity: 1, fitMode: "cover" });

const clip = (id, mediaId, start, dur, transform, effects = [], trackId = "v1") => ({
  id, mediaId, trackId, startTime: start, duration: dur,
  inPoint: 0, outPoint: dur, effects, audioEffects: [], transform,
  volume: 1, keyframes: [],
});
const text = (id, start, dur, str, fontSize, color, position) => ({
  id, trackId: "t1", startTime: start, duration: dur, text: str,
  style: { fontFamily: "Arial", fontSize, fontWeight: 700, fontStyle: "normal",
    color, textAlign: "center", verticalAlign: "middle", lineHeight: 1,
    letterSpacing: 1 },
  transform: { ...tr(), position, fitMode: "none" }, keyframes: [], effects: [],
});

const items = files.map((f, i) => ({
  id: `photo${i + 1}`, name: f, type: "image", fileHandle: null, blob: null,
  sourceUrl: `/assets/${f}`,
  metadata: { duration: 10, width: dims[f].width,
    height: dims[f].height, frameRate: 0, codec: f.endsWith(".png") ? "png" : "jpeg",
    sampleRate: 0, channels: 0, fileSize: 1, hasVideo: true, hasAudio: false },
  thumbnailUrl: null, waveformData: null,
}));

const clips = [];
const texts = [];
const cutSheet = [];
for (let i = 0; i < TYPES.length; i++) {
  const type = TYPES[i];
  const pid = (i % files.length) + 1;
  const info = dims[files[pid - 1]];
  const start = i * CUT_SECONDS;
  const dur = CUT_SECONDS;
  // Transform.crop is normalised 0..1 in the engine, not pixels.
  const faceCrop = { x: 0.25, y: 0.08, width: 0.5, height: 0.5 };
  const wideCrop = { x: 0.08, y: 0.12, width: 0.84, height: 0.7 };
  let crop, scale = 1, pos = { x: 0, y: 0 }, rot = 0;
  if (type === "hero-card") { crop = faceCrop; scale = 1.05; }
  else if (type === "giant-type") { crop = wideCrop; scale = 1.0; }
  else if (type === "tile-wall") { crop = { x: 0, y: 0, width: 1, height: 1 }; scale = 0.42; }
  else if (type === "band-reveal") { crop = wideCrop; scale = 1.0; }
  else { crop = wideCrop; scale = 1.0; }
  const baseTransform = { ...tr(), crop, scale: { x: scale, y: scale }, position: pos, rotation: rot };

  if (type === "tile-wall") {
    const offsets = [[-230, -120], [230, -120], [-230, 120], [230, 120]];
    for (let j = 0; j < 4; j++) {
      clips.push(clip(`cut${i}-tile${j}`, `photo${pid}`, start, dur, {
        ...baseTransform, scale: { x: 0.42, y: 0.42 }, position: offsets[j],
        opacity: 1,
      }, [], `v${j + 1}`));
    }
  } else {
    clips.push(clip(`cut${i}`, `photo${pid}`, start, dur, baseTransform));
  }

  if (type === "giant-type") {
    texts.push(text(`cut${i}-type`, start, dur, "CURRY", 168, "#ffffff", { x: 0, y: 40 }));
  } else if (type === "band-reveal") {
    texts.push(text(`cut${i}-band`, start, dur, "MOTION STUDY", 48, "#0b1b34", { x: 0, y: -180 }));
  } else {
    texts.push(text(`cut${i}-tag`, start, dur, String(i + 1).padStart(2, "0"), 36, "#ffffff", { x: -420, y: -230 }));
  }

  const camStart = { time: start, panX: 0, panY: 0, zoom: 1, rotation: 0 };
  const camEnd = {
    time: start + dur, panX: type === "hero-card" ? -12 : 8,
    panY: type === "band-reveal" ? -10 : 6,
    zoom: type === "hero-card" ? 1.06 : 1.03,
    rotation: type === "tile-wall" ? 0.2 : 0, keystone: 0, lensK1: 0, blur: 0,
  };
  cutSheet.push({
    frame: Math.round(start * FPS), time: start, page_type: type,
    asset: files[pid - 1], asset_id: `photo${pid}`,
    crop_rect: crop, layer_scale: scale, camera: [camStart, camEnd],
    text: texts[texts.length - 1].text,
    fact_text: null,
    fact_reason: facts.status.startsWith("UNVERIFIED") ? "facts unverified; no fact text rendered" : "verified",
  });
}

const total = TYPES.length * CUT_SECONDS;
const project = {
  id: "generator-v2", name: "Curry generator v2", createdAt: 0, modifiedAt: 0,
  settings: { width: W, height: H, frameRate: FPS, sampleRate: 48000, channels: 2 },
  mediaLibrary: { items },
  timeline: {
    camera: { keyframes: cutSheet.flatMap((c) => c.camera) },
    tracks: [
      ...Array.from({ length: 4 }, (_, j) => ({
        id: `v${j + 1}`, type: "video", name: `Page layers ${j + 1}`,
        hidden: false, muted: false, locked: false, solo: false, transitions: [],
        clips: clips.filter((c) => c.trackId === `v${j + 1}`),
      })),
      { id: "t1", type: "text", name: "Text", hidden: false, muted: false,
        locked: false, solo: false, transitions: [], clips: [] },
    ],
    subtitles: [], duration: total, markers: [],
  },
  textClips: texts,
};

// No consecutive pair shares both page type and asset.
for (let i = 1; i < cutSheet.length; i++) {
  const a = cutSheet[i - 1], b = cutSheet[i];
  if (a.page_type === b.page_type && a.asset === b.asset) {
    throw new Error(`consecutive repeat at cut ${i}`);
  }
}

writeFileSync(join(HERE, "generator-project.json"), JSON.stringify(project, null, 2));
writeFileSync(join(HERE, "cut-sheet.json"), JSON.stringify(cutSheet, null, 2));
writeFileSync(join(HERE, "file-read-log.json"), JSON.stringify(reads, null, 2));
writeFileSync(join(HERE, "cut-sheet.md"), [
  "# Generator v2 cut sheet", "",
  "| Frame | Time | Page type | Asset | Crop rect | Camera | Text | Fact text |",
  "|---|---|---|---|---|---|---|---|",
  ...cutSheet.map((c) => `| ${c.frame} | ${c.time.toFixed(2)} | ${c.page_type} | ${c.asset} | ` +
    `${Math.round(c.crop_rect.x)},${Math.round(c.crop_rect.y)},${Math.round(c.crop_rect.width)},${Math.round(c.crop_rect.height)} | ` +
    `zoom ${c.camera[0].zoom}->${c.camera[1].zoom} | ${c.text} | ${c.fact_text ?? "none"} |`),
  "",
].join("\n"));
console.log(`generated ${cutSheet.length} cuts, ${Math.round(total * FPS)} frames; reads ${reads.length}`);
