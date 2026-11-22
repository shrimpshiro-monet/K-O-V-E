/* Browser half of the identity-camera / cross-renderer gate.
   Bundle with run.mjs; runs in the same pinned Chrome as the profile harness. */
import { SUPPORTED_CLIP_EFFECT_TYPES } from "../../../../packages/creation-schema/src/director/vocab";
import { getVideoEngine } from "../../../../packages/core/src/video/video-engine";
import { ExportEngine } from "../../../../packages/core/src/export/export-engine";

const engine = getVideoEngine();
let ready: Promise<void> | null = null;
async function ensure() {
  if (!ready) ready = engine.initialize().then(() => undefined);
  await ready;
}

function transform() {
  return { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0,
    anchor: { x: 0.5, y: 0.5 }, opacity: 1 };
}

async function hydrate(project: Record<string, unknown>) {
  const lib = project.mediaLibrary as { items: { id: string; type: string; blob?: Blob; sourceUrl?: string }[] };
  for (const item of lib.items) {
    if (item.blob) continue;
    if (item.sourceUrl) {
      const r0 = await fetch(item.sourceUrl);
      if (!r0.ok) throw new Error(`missing ${item.sourceUrl}: ${r0.status}`);
      item.blob = await r0.blob();
      continue;
    }
    const ext = item.type === "image" ? "png" : "mp4";
    const r = await fetch(`/assets/${item.id}.${ext}`);
    if (!r.ok) throw new Error(`missing asset ${item.id}.${ext}: ${r.status}`);
    item.blob = await r.blob();
  }
}

async function projectHash({ project }: { project: unknown }) {
  // Hash the object actually loaded in-page, not the Node-side source.
  const bytes = new TextEncoder().encode(JSON.stringify(project));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function render({ project, time, width = 1024, height = 576 }: { project: unknown; time: number; width?: number; height?: number }) {
  await ensure();
  await hydrate(project as Record<string, unknown>);
  const frame = await engine.renderFrame(project as never, time, width, height);
  const c = new OffscreenCanvas(width, height);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(frame.image, 0, 0);
  const rgba = new Uint8Array(ctx.getImageData(0, 0, width, height).data);
  frame.image.close();
  return rgba;
}

// ------------------------------------------------------ WebGL identity pass
const VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0); }`;
const FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform mat3 uH;
uniform vec2 uTexSize;
uniform vec2 uScreenSize;
out vec4 outColor;
void main(){
  vec2 screenPx = vec2(vUv.x, 1.0 - vUv.y) * uScreenSize;
  vec3 q = uH * vec3(screenPx, 1.0);
  vec2 uv = (q.xy / q.z) / uTexSize;
  outColor = texture(uTex, uv);
}`;

let passInvocations = 0;
function resetPassInvocations() { passInvocations = 0; }
function passInvocationCount() { return passInvocations; }

let glState: {
  gl: WebGL2RenderingContext; program: WebGLProgram; tex: WebGLTexture;
  canvas: OffscreenCanvas;
} | null = null;

function initGL() {
  if (glState) return glState;
  const canvas = new OffscreenCanvas(1024, 576);
  const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false })!;
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, mk(gl.VERTEX_SHADER, VS));
  gl.attachShader(program, mk(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
  gl.useProgram(program);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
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
  gl.uniformMatrix3fv(gl.getUniformLocation(program, "uH"), false,
    new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]));
  gl.uniform2f(gl.getUniformLocation(program, "uTexSize"), 1024, 576);
  glState = { gl, program, tex, canvas };
  return glState;
}

function rgbaToBase64({ rgba, width, height }: { rgba: Uint8Array; width: number; height: number }) {
  const c = new OffscreenCanvas(width, height);
  const ctx = c.getContext("2d")!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  let binary = "";
  const buf = new Uint8Array(rgba);
  for (let i = 0; i < buf.length; i += 0x8000) {
    binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function rgbaToPng({ rgba, width, height }: { rgba: Uint8Array; width: number; height: number }) {
  const c = new OffscreenCanvas(width, height);
  const ctx = c.getContext("2d")!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  const blob = await c.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function identityPass({ rgba, width = 1024, height = 576, dx = 0, dy = 0 }: { rgba: Uint8Array; width?: number; height?: number; dx?: number; dy?: number }) {
  passInvocations++;
  const st = initGL();
  const { gl, tex, canvas } = st;
  gl.viewport(0, 0, width, height);
  gl.useProgram(st.program);
  gl.uniformMatrix3fv(gl.getUniformLocation(st.program, "uH"), false,
    new Float32Array([1, 0, 0, 0, 1, 0, -dx, -dy, 1]));
  gl.uniform2f(gl.getUniformLocation(st.program, "uTexSize"), width, height);
  gl.uniform2f(gl.getUniformLocation(st.program, "uScreenSize"), width, height);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.finish();
  const out = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
  // readPixels is bottom-up; flip for comparison
  const flipped = new Uint8Array(out.length);
  for (let y = 0; y < height; y++) {
    flipped.set(out.subarray(y * width * 4, (y + 1) * width * 4), (height - 1 - y) * width * 4);
  }
  return flipped;
}

function diff({ a, b }: { a: Uint8Array; b: Uint8Array }) {
  if (a.length !== b.length) return { rms: Infinity, max: Infinity, changed: 1 };
  let sum = 0, max = 0, changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a[i + c]! - b[i + c]!);
      sum += d * d;
      if (d > max) max = d;
      if (d > 2) changed++;
    }
  }
  return { rms: Math.sqrt(sum / (a.length / 4 * 3)), max, changed: changed / (a.length / 4) };
}

function makeCameraProject({ panX, panY, zoom, rotation = 0 }: { panX: number; panY: number; zoom: number; rotation?: number }) {
  return {
    id: "canvas-camera-gate", name: "canvas camera gate", createdAt: 0, modifiedAt: 0,
    settings: { width: 1024, height: 576, frameRate: 18, sampleRate: 48000, channels: 2 },
    mediaLibrary: { items: [{
      id: "page", name: "page", type: "image", fileHandle: null, blob: null,
      sourceUrl: "/assets/page-f019.png",
      metadata: { duration: 2, width: 1024, height: 576, frameRate: 0, codec: "png",
        sampleRate: 0, channels: 0, fileSize: 1, hasVideo: true, hasAudio: false },
      thumbnailUrl: null, waveformData: null,
    }] },
    timeline: {
      camera: { keyframes: [{ time: 0, panX, panY, zoom, rotation,
        keystone: 0, lensK1: 0, blur: 0 }] },
      tracks: [{
        id: "v1", type: "image", name: "Page", hidden: false, muted: false,
        locked: false, solo: false, transitions: [],
        clips: [{
          id: "c", mediaId: "page", trackId: "v1", startTime: 0, duration: 2,
          inPoint: 0, outPoint: 2, audioEffects: [], transform: transform(), opacity: 1,
          volume: 1, keyframes: [], effects: [],
        }],
      }], subtitles: [], duration: 2, markers: [],
    },
  };
}

function makeLargeProject() {
  const p = makeSmallProject() as unknown as Record<string, unknown> & {
    settings: { width: number; height: number }; timeline: { duration: number };
  };
  p.settings = { ...p.settings, width: 1024, height: 576 };
  return p;
}

// Same photo, two ways to reach zoom 1.18: post-composite camera vs layer scale.
function makeZoomProject({ viaCamera }: { viaCamera: boolean }) {
  const scale = viaCamera ? 1 : 1.18;
  return {
    id: viaCamera ? "zoom-camera" : "zoom-layer", name: "zoom test", createdAt: 0, modifiedAt: 0,
    settings: { width: 1024, height: 576, frameRate: 18, sampleRate: 48000, channels: 2 },
    mediaLibrary: { items: [{
      id: "page", name: "page", type: "image", fileHandle: null, blob: null,
      sourceUrl: "/assets/test-photo.jpg",
      metadata: { duration: 2, width: 1024, height: 576, frameRate: 0, codec: "jpeg",
        sampleRate: 0, channels: 0, fileSize: 1, hasVideo: true, hasAudio: false },
      thumbnailUrl: null, waveformData: null,
    }] },
    timeline: {
      ...(viaCamera ? { camera: { keyframes: [{ time: 0, panX: 0, panY: 0, zoom: 1.18, rotation: 0 }] } } : {}),
      tracks: [{
        id: "v1", type: "image", name: "Photo", hidden: false, muted: false,
        locked: false, solo: false, transitions: [],
        clips: [{
          id: "c", mediaId: "page", trackId: "v1", startTime: 0, duration: 2,
          inPoint: 0, outPoint: 2, audioEffects: [], transform: {
            ...transform(), scale: { x: scale, y: scale },
          }, volume: 1, keyframes: [], effects: [],
        }],
      }], subtitles: [], duration: 2, markers: [],
    },
  };
}

function effectIds(): string[] {
  return [...SUPPORTED_CLIP_EFFECT_TYPES];
}

function makeEffectProject({ id, params }: { id: string; params: Record<string, unknown> }) {
  return {
    id: `gate-${id}`, name: `gate ${id}`, createdAt: 0, modifiedAt: 0,
    settings: { width: 320, height: 240, frameRate: 18, sampleRate: 48000, channels: 2 },
    mediaLibrary: { items: [{
      id: "source", name: "source", type: "video", fileHandle: null, blob: null,
      sourceUrl: "/assets/source.mp4",
      metadata: { duration: 2, width: 320, height: 240, frameRate: 18, codec: "h264",
        sampleRate: 0, channels: 0, fileSize: 1, hasVideo: true, hasAudio: false },
      thumbnailUrl: null, waveformData: null,
    }] },
    timeline: { tracks: [{
      id: "v1", type: "video", name: "Video 1", hidden: false, muted: false,
      locked: false, solo: false, transitions: [],
      clips: [{
        id: "c", mediaId: "source", trackId: "v1", startTime: 0, duration: 31 / 18,
        inPoint: 0, outPoint: 31 / 18, audioEffects: [], transform: transform(), volume: 1,
        keyframes: [], effects: [{ id: `e-${id}`, type: id, enabled: true, params }],
      }],
    }], subtitles: [], duration: 31 / 18, markers: [] },
  };
}

function makeSmallProject() {
  // Effect-bearing project with locally generated media (no external assets).
  return {
    id: "identity-gate", name: "identity gate", createdAt: 0, modifiedAt: 0,
    settings: { width: 320, height: 240, frameRate: 18, sampleRate: 48000, channels: 2 },
    mediaLibrary: { items: [{
      id: "source", name: "source", type: "video", fileHandle: null, blob: null,
      sourceUrl: "/assets/source.mp4",
      metadata: { duration: 2, width: 320, height: 240, frameRate: 18, codec: "h264",
        sampleRate: 0, channels: 0, fileSize: 1, hasVideo: true, hasAudio: false },
      thumbnailUrl: null, waveformData: null,
    }] },
    timeline: { tracks: [{
      id: "v1", type: "video", name: "Video 1", hidden: false, muted: false,
      locked: false, solo: false, transitions: [],
      clips: [{
        id: "c", mediaId: "source", trackId: "v1", startTime: 0, duration: 31 / 18,
        inPoint: 0, outPoint: 31 / 18, audioEffects: [], transform: transform(), volume: 1,
        keyframes: [], effects: [
          { id: "inv", type: "invert", enabled: true, params: { amount: 1 } },
          { id: "bri", type: "brightness", enabled: true, params: { value: 40 } },
        ],
      }],
    }], subtitles: [], duration: 31 / 18, markers: [] },
  };
}

async function exportSmall({ project }: { project: unknown }) {
  await ensure();
  await hydrate(project as Record<string, unknown>);
  const exp = new ExportEngine();
  await exp.initialize();
  const chunks: { data: Uint8Array; pos: number }[] = [];
  let pos = 0;
  const writable = {
    async seek(p: number) { pos = p; },
    async write(chunk: unknown) {
      let data: Uint8Array;
      if (chunk instanceof Uint8Array) data = chunk;
      else if (chunk instanceof ArrayBuffer) data = new Uint8Array(chunk);
      else if (ArrayBuffer.isView(chunk)) {
        const v = chunk as ArrayBufferView;
        data = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      } else return;
      chunks.push({ data: data.slice(), pos });
      pos += data.length;
    },
    async close() {}, async abort() {},
  };
  let last: unknown = null;
  const ps = (project as { settings: { width: number; height: number; frameRate: number } }).settings;
  for await (const p of exp.exportVideo(project as never,
    { width: ps.width, height: ps.height, frameRate: ps.frameRate, format: "mp4", codec: "h264" }, writable as never)) {
    last = p;
  }
  const size = Math.max(0, ...chunks.map((c) => c.pos + c.data.length));
  const bytes = new Uint8Array(size);
  for (const c of chunks) bytes.set(c.data, c.pos);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { bytes: bytes.length, b64: btoa(binary), lastProgress: last };
}

// Same camera JSON, WebGL side. page image is 2600x1100 with origin (-1000,-500).
async function warpPage({ camx, camy, scale }: { camx: number; camy: number; scale: number }) {
  const st = initGL();
  const { gl, tex } = st;
  const r = await fetch("/wall-page.png");
  const bmp = await createImageBitmap(await r.blob());
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  const px = new Uint8Array(c.getContext("2d")!.getImageData(0, 0, bmp.width, bmp.height).data);
  gl.viewport(0, 0, 1024, 576);
  gl.useProgram(st.program);
  gl.uniform2f(gl.getUniformLocation(st.program, "uScreenSize"), 1024, 576);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, bmp.width, bmp.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
  // screen px -> page px, then + origin offset so texel is in image space
  const h = [
    1 / scale, 0, camx - 512 / scale + 1000,
    0, 1 / scale, camy - 288 / scale + 500,
    0, 0, 1,
  ];
  // GLSL mat3 uniforms are column-major.
  gl.uniformMatrix3fv(gl.getUniformLocation(st.program, "uH"), false,
    new Float32Array([h[0]!, h[3]!, h[6]!, h[1]!, h[4]!, h[7]!, h[2]!, h[5]!, h[8]!]));
  gl.uniform2f(gl.getUniformLocation(st.program, "uTexSize"), bmp.width, bmp.height);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.finish();
  const out = new Uint8Array(1024 * 576 * 4);
  gl.readPixels(0, 0, 1024, 576, gl.RGBA, gl.UNSIGNED_BYTE, out);
  const flipped = new Uint8Array(out.length);
  for (let y = 0; y < 576; y++) {
    flipped.set(out.subarray(y * 1024 * 4, (y + 1) * 1024 * 4), (575 - y) * 1024 * 4);
  }
  gl.uniformMatrix3fv(gl.getUniformLocation(st.program, "uH"), false,
    new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]));
  gl.uniform2f(gl.getUniformLocation(st.program, "uTexSize"), 1024, 576);
  return flipped;
}

async function loadFixture({ name }: { name: string }): Promise<unknown> {
  const r = await fetch(`/${name}.json`);
  if (!r.ok) throw new Error(`missing fixture ${name}: ${r.status}`);
  const file = await r.json() as { project?: unknown };
  if (!file.project) throw new Error(`fixture ${name} has no .project`);
  return file.project;
}

(globalThis as unknown as { __gate: unknown }).__gate = {
  ensure, projectHash, loadFixture, hydrate, render, identityPass, warpPage, rgbaToBase64, rgbaToPng, effectIds, makeEffectProject, makeCameraProject, makeLargeProject, makeZoomProject, resetPassInvocations, passInvocationCount,
  diff, makeSmallProject, exportSmall,
  glInfo: () => {
    const gl = initGL().gl;
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    return { version: gl.getParameter(gl.VERSION),
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "n/a" };
  },
};
