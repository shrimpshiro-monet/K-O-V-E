/* Browser-side entry for the renderer profile + WebGL camera-pass spike.
   Bundled by run.mjs with esbuild; runs in real headless Chrome. */
import { getVideoEngine } from "../../../../packages/core/src/video/video-engine";
import { ExportEngine } from "../../../../packages/core/src/export/export-engine";
import { WebCodecsBackend } from "../../../../packages/core/src/export/webcodecs-backend";

const engine = getVideoEngine();
let ready: Promise<void> | null = null;
async function ensure() {
  if (!ready) ready = engine.initialize().then(() => undefined);
  await ready;
}

const stats = { decode: 0, effects: 0, draw: 0, render: 0, frames: 0 };
let instrumented = false;
function instrument() {
  if (instrumented) return;
  instrumented = true;
  const proto = Object.getPrototypeOf(engine) as Record<string, (...a: unknown[]) => unknown>;
  for (const [name, bucket] of [
    ["decodeFrameWithMediaBunny", "decode"],
    ["decodeFrameWithVideoElement", "decode"],
    ["applyClipVideoProcessing", "effects"],
    ["applyClipEffects", "effects"],
    ["drawClipFrameToContext", "draw"],
    ["renderFrame", "render"],
  ] as const) {
    const original = proto[name];
    if (typeof original !== "function") continue;
    proto[name] = function (...args: unknown[]) {
      const t0 = performance.now();
      try {
        return original.apply(this, args);
      } finally {
        // applyClipEffects is nested inside applyClipVideoProcessing: count
        // only the outermost call in each bucket by checking re-entry.
        if (!(globalThis as unknown as { __inBucket?: Record<string, boolean> }).__inBucket) {
          (globalThis as unknown as { __inBucket?: Record<string, boolean> }).__inBucket = {};
        }
        const g = globalThis as unknown as { __inBucket: Record<string, boolean> };
        if (!g.__inBucket[bucket]) {
          g.__inBucket[bucket] = true;
          try {
            (stats as unknown as Record<string, number>)[bucket] += performance.now() - t0;
          } finally {
            g.__inBucket[bucket] = false;
          }
        }
      }
    };
  }
}

function transform() {
  return {
    position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0,
    anchor: { x: 0.5, y: 0.5 }, opacity: 1,
  };
}
function media(id: string, sourceUrl: string) {
  return {
    id, name: id, type: "video", fileHandle: null, blob: null, sourceUrl,
    metadata: { duration: 17, width: 1024, height: 576, frameRate: 18, codec: "h264",
      sampleRate: 0, channels: 0, fileSize: 1, hasVideo: true, hasAudio: false },
    thumbnailUrl: null, waveformData: null,
  };
}
function makeProject({ duration, clipDuration, effects, sourceUrl, fps = 18 }: {
  duration: number; clipDuration: number; effects: boolean; sourceUrl: string; fps?: number;
}) {
  const clips: unknown[] = [];
  const n = Math.max(1, Math.round(duration / clipDuration));
  for (let i = 0; i < n; i++) {
    clips.push({
      id: `c${i}`, mediaId: "media-a", trackId: "v1",
      startTime: i * clipDuration, duration: clipDuration,
      inPoint: (i % 100) * 0.1, outPoint: (i % 100) * 0.1 + clipDuration,
      effects: effects
        ? [
            { id: `e${i}-a`, type: "invert", enabled: true, params: { amount: 1 } },
            { id: `e${i}-b`, type: "brightness", enabled: true, params: { value: 20 } },
          ]
        : [],
      audioEffects: [], transform: transform(), volume: 1, keyframes: [],
    });
  }
  return {
    id: "profile-project", name: "profile", createdAt: 0, modifiedAt: 0,
    settings: { width: 320, height: 240, frameRate: fps, sampleRate: 48000, channels: 2 },
    mediaLibrary: { items: [media("media-a", sourceUrl)] },
    timeline: {
      tracks: [{ id: "v1", type: "video", name: "Video 1", clips, transitions: [],
        locked: false, hidden: false, muted: false, solo: false }],
      subtitles: [], duration, markers: [],
    },
  };
}
async function hydrate(project: unknown) {
  const p = project as { mediaLibrary: { items: { sourceUrl?: string; blob?: Blob }[] } };
  for (const item of p.mediaLibrary.items) {
    if (!item.blob && item.sourceUrl) {
      const r = await fetch(item.sourceUrl);
      item.blob = await r.blob();
    }
  }
}

function assertNonFlat(frame: { image: ImageBitmap }, width: number, height: number) {
  const c = new OffscreenCanvas(width, height);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(frame.image, 0, 0);
  const data = ctx.getImageData(0, 0, width, height).data;
  const colors = new Set<number>();
  let sum = 0, sum2 = 0, n = 0;
  for (let i = 0; i < data.length; i += 4 * 37) {
    const v = (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
    colors.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!);
    sum += v; sum2 += v * v; n++;
  }
  const std = Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2));
  if (colors.size < 8 || std < 3) {
    throw new Error(`blank/flat frame: colours=${colors.size} std=${std.toFixed(2)}`);
  }
  return { colors: colors.size, std };
}
function clipCount({ project }: { project: unknown }) {
  const p = project as { timeline: { tracks: { clips: unknown[] }[] } };
  return p.timeline.tracks.reduce((a, t) => a + t.clips.length, 0);
}

async function profile({ project, times }: { project: unknown; times: number[] }) {
  await ensure();
  if (clipCount({ project }) === 0) throw new Error("profile project has zero clips");
  await hydrate(project);
  instrument();
  // Probe frame is asserted but not timed, so getImageData never pollutes cost.
  const probe = await engine.renderFrame(project as never, times[0]!, 1024, 576);
  const probeStats = assertNonFlat(probe, 1024, 576);
  probe.image.close();
  const keys = ["decode", "effects", "draw", "render"];
  const before = keys.map((k) => (stats as unknown as Record<string, number>)[k]);
  const perFrame: number[] = [];
  for (const t of times) {
    const t0 = performance.now();
    const frame = await engine.renderFrame(project as never, t, 1024, 576);
    perFrame.push(performance.now() - t0);
    frame.image.close();
  }
  const after = keys.map((k) => (stats as unknown as Record<string, number>)[k]);
  const totals = Object.fromEntries(keys.map((k, i) => [k, after[i] - before[i]]));
  return { frames: times.length, perFrame, totals, clipCount: clipCount({ project }), probeStats,
    mean: perFrame.reduce((a, b) => a + b, 0) / perFrame.length };
}

async function exportProfile({ project, frameRate, frames }: { project: unknown; frameRate: number; frames: number }) {
  await ensure();
  if (clipCount({ project }) === 0) throw new Error("export profile project has zero clips");
  await hydrate(project);
  const probe = await engine.renderFrame(project as never, 0.05, 1024, 576);
  assertNonFlat(probe, 1024, 576);
  probe.image.close();
  instrument();
  const exp = new ExportEngine();
  await exp.initialize();
  const chunks: Uint8Array[] = [];
  const writable = {
    async write(chunk: unknown) {
      if (chunk instanceof Uint8Array) chunks.push(chunk);
    },
    async close() {}, async abort() {},
  };
  const before = { ...stats };
  const t0 = performance.now();
  let result: unknown;
  for await (const p of exp.exportVideo(project as never,
    { width: 1024, height: 576, frameRate, format: "mp4", codec: "h264" },
    writable as never)) {
    result = p;
  }
  const total = performance.now() - t0;
  const delta = {
    decode: stats.decode - before.decode,
    effects: stats.effects - before.effects,
    draw: stats.draw - before.draw,
    render: stats.render - before.render,
  };
  return { total, frames, perFrameTotal: total / frames, buckets: delta,
    clipCount: clipCount({ project }),
    bytes: chunks.reduce((a, c) => a + c.length, 0), result };
}

// ------------------------------------------------------------ WebGL camera pass
const VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main(){
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;
const FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform mat3 uInvH;
uniform float uK1;
uniform int uBlur;
out vec4 outColor;
vec2 warp(vec2 uv){
  vec2 c = uv - 0.5;
  float r2 = dot(c,c);
  vec2 p = c * (1.0 + uK1 * r2) + 0.5;
  vec3 q = uInvH * vec3(p, 1.0);
  vec2 outUv = q.xy / q.z;
  return vec2(outUv.x, 1.0 - outUv.y);
}
void main(){
  vec2 uv = warp(vUv);
  if(uBlur == 0){ outColor = texture(uTex, uv); return; }
  vec4 sum = vec4(0.0);
  for(int i=0;i<5;i++){
    float s = (float(i)-2.0) * 0.0025;
    sum += texture(uTex, warp(vUv + vec2(s, 0.0)));
  }
  outColor = sum / 5.0;
}`;

function homography(src: number[][], dst: number[][]): number[][] {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]!, [u, v] = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let col = 0; col < 8; col++) {
    let piv = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(A[r]![col]!) > Math.abs(A[piv]![col]!)) piv = r;
    [A[col], A[piv]] = [A[piv]!, A[col]!];
    const d = A[col]![col]!;
    for (let c = col; c < 9; c++) A[col]![c]! /= d;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = A[r]![col]!;
      for (let c = col; c < 9; c++) A[r]![c]! -= f * A[col]![c]!;
    }
  }
  const h = A.slice(0, 8).map((row) => row![8]!);
  return [[h[0]!, h[1]!, h[2]!], [h[3]!, h[4]!, h[5]!], [h[6]!, h[7]!, 1]];
}
function invert3(m: number[][]): number[][] {
  const [a, b, c] = m[0]!, [d, e, f] = m[1]!, [g, h, i] = m[2]!;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [C / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
}
function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader error");
  return s;
}
function lumaEdgeBow(rgba: Uint8Array, w: number, h: number) {
  const xs: number[] = [], ys: number[] = [];
  for (let y = 90; y < Math.min(520, h); y += 4) {
    for (let x = 80; x < w; x++) {
      const o = (y * w + x) * 4;
      if (rgba[o]! + rgba[o + 1]! + rgba[o + 2]! > 150) { xs.push(x); ys.push(y); break; }
    }
  }
  if (xs.length < 20) return { bow: NaN, n: xs.length };
  // median-smooth the detected edge to reject seam/shadow false positives
  const smooth = xs.map((_, i) => xs.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b)[2]!);
  // least-squares quadratic x(y) = a*y^2 + b*y + c
  const n = smooth.length;
  const S = (p: number[]) => p.reduce((a, b) => a + b, 0);
  const y = ys, x = smooth;
  const sy = S(y), sy2 = S(y.map((v) => v ** 2)), sy3 = S(y.map((v) => v ** 3)), sy4 = S(y.map((v) => v ** 4));
  const sx = S(x), sxy = S(x.map((v, i) => v * y[i]!)), sxy2 = S(x.map((v, i) => v * y[i]! ** 2));
  const M = [[sy4, sy3, sy2], [sy3, sy2, sy], [sy2, sy, n]];
  const V = [sxy2, sxy, sx];
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[piv]![col]!)) piv = r;
    [M[col], M[piv]] = [M[piv]!, M[col]!]; [V[col], V[piv]] = [V[piv]!, V[col]!];
    const d = M[col]![col]!;
    for (let c = col; c < 3; c++) M[col]![c]! /= d;
    V[col]! /= d;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = M[r]![col]!;
      for (let c = col; c < 3; c++) M[r]![c]! -= f * M[col]![c]!;
      V[r]! -= f * V[col]!;
    }
  }
  const a = V[0]!, b = V[1]!;
  const span = Math.max(...ys) - Math.min(...ys);
  // deviation of the quadratic from its chord, max at span/2
  const bow = Math.abs(a) * span * span / 4;
  return { bow, n, slope: b };
}

async function loadBitmap(url: string) {
  const r = await fetch(url);
  return await createImageBitmap(await r.blob());
}

let glState: {
  gl: WebGL2RenderingContext; program: WebGLProgram; tex: WebGLTexture;
  uInvH: WebGLUniformLocation | null; uK1: WebGLUniformLocation | null;
  uBlur: WebGLUniformLocation | null; canvas: OffscreenCanvas; page: OffscreenCanvas;
  pixels: Uint8Array;
} | null = null;

async function initGL() {
  if (glState) return glState;
  // "page layers" composite: the existing measured s01 page-layer render at
  // f019, drawn into an OffscreenCanvas before upload. The WebGL pass below is
  // the only new stage; nothing upstream of it changes.
  const layers = await loadBitmap("/page-f019.png");
  const page = new OffscreenCanvas(1024, 576);
  const ctx = page.getContext("2d")!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, 1024, 576);
  ctx.drawImage(layers, 0, 0, 1024, 576);

  const canvas = new OffscreenCanvas(1024, 576);
  const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false })!;
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link error");
  gl.useProgram(program);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(gl.getUniformLocation(program, "uTex"), 0);
  const pixels = new Uint8Array(ctx.getImageData(0, 0, 1024, 576).data);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 576, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  const info = {
    version: gl.getParameter(gl.VERSION) as string,
    vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) as string : "n/a",
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) as string : "n/a",
  };
  (globalThis as unknown as { __glInfo: unknown }).__glInfo = info;
  glState = { gl, program, tex, canvas, page, pixels,
    uInvH: gl.getUniformLocation(program, "uInvH"),
    uK1: gl.getUniformLocation(program, "uK1"),
    uBlur: gl.getUniformLocation(program, "uBlur") };
  return glState;
}

async function spike({ k1, blur }: { k1: number; blur: boolean }) {
  const st = await initGL();
  const { gl, program, tex, canvas, pixels } = st;
  // keystone + slight tilt: top edge 6% narrower, shifted right 12px
  // Homography in normalised UV space (shader works in 0..1, not pixels).
  const src = [[0, 0], [1, 0], [0, 1], [1, 1]];
  const dst = [[10 / 1024, 2 / 576], [1014 / 1024, 0], [0, 575 / 576], [1, 574 / 576]];
  const inv = invert3(homography(src, dst));
  gl.viewport(0, 0, 1024, 576);
  gl.useProgram(program);
  // GLSL mat3 uniforms are column-major; invert3 returns row-major.
  const columnMajor = [
    inv[0]![0]!, inv[1]![0]!, inv[2]![0]!,
    inv[0]![1]!, inv[1]![1]!, inv[2]![1]!,
    inv[0]![2]!, inv[1]![2]!, inv[2]![2]!,
  ];
  const debugIdentity = k1 === 999;
  gl.uniformMatrix3fv(st.uInvH, false, new Float32Array(debugIdentity
    ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : columnMajor));
  gl.uniform1f(st.uK1, debugIdentity ? 0 : k1);
  gl.uniform1i(st.uBlur, debugIdentity ? 0 : blur ? 1 : 0);
  const t0 = performance.now();
  // upload the Canvas2D page-layer composite as a texture each frame
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1024, 576, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.finish();
  const ms = performance.now() - t0;
  const rgba = new Uint8Array(1024 * 576 * 4);
  gl.readPixels(0, 0, 1024, 576, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  // readPixels is bottom-up; flip for analysis/output
  const flipped = new Uint8Array(rgba.length);
  for (let y = 0; y < 576; y++) flipped.set(rgba.subarray(y * 1024 * 4, (y + 1) * 1024 * 4), (575 - y) * 1024 * 4);
  const outCanvas = new OffscreenCanvas(1024, 576);
  const octx = outCanvas.getContext("2d")!;
  octx.putImageData(new ImageData(new Uint8ClampedArray(flipped), 1024, 576), 0, 0);
  const blob = await outCanvas.convertToBlob({ type: "image/png" });
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]!);
  const o = (288 * 1024 + 512) * 4;
  return { ms, k1, bow: lumaEdgeBow(flipped, 1024, 576), png: btoa(binary),
    glError: gl.getError(), center: [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]] };
}

async function spikeSweep() {
  const out = [];
  for (const k1 of [-0.20, -0.16, -0.14, -0.10, -0.06, -0.03, 0, 0.03, 0.06, 0.10, 0.14, 0.16, 0.20]) {
    const r = await spike({ k1, blur: false });
    out.push({ k1, bow: r.bow, ms: r.ms });
  }
  return out;
}

async function sideBySide({ k1 }: { k1: number }): Promise<string> {
  const ref = await loadBitmap("/ref-f019.png");
  const r = await spike({ k1, blur: true });
  const spikeBmp = await loadBitmapUrl(`data:image/png;base64,${r.png}`);
  const c = new OffscreenCanvas(2048, 576);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, 2048, 576);
  ctx.drawImage(ref, 0, 0, 1024, 576);
  ctx.drawImage(spikeBmp, 1024, 0, 1024, 576);
  ctx.font = "24px sans-serif"; ctx.fillStyle = "#00ff00";
  ctx.fillText("REFERENCE f019", 12, 36);
  ctx.fillText(`WEBGL CAMERA PASS  k1=${k1.toFixed(2)}  bow=${r.bow.bow.toFixed(1)}px`, 1036, 36);
  const blob = await c.convertToBlob({ type: "image/png" });
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]!);
  return btoa(binary);
}
async function loadBitmapUrl(url: string) {
  const r = await fetch(url);
  return await createImageBitmap(await r.blob());
}

async function debugPage() {
  const st = await initGL();
  const ctx = st.page.getContext("2d")!;
  const pts = [[500, 300], [200, 300], [800, 300], [500, 500]];
  return pts.map(([x, y]) => Array.from(ctx.getImageData(x!, y!, 1, 1).data));
}

(globalThis as unknown as { __prof: unknown }).__prof = {
  ensure, makeProject, clipCount, profile, exportProfile, spike, spikeSweep, sideBySide, debugPage,
  glInfo: () => (globalThis as unknown as { __glInfo?: unknown }).__glInfo,
  browser: () => navigator.userAgent,
};
