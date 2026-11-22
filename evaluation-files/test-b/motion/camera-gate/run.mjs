/* Identity-camera gate + cross-renderer gate. Pinned Chrome, cleanup in finally. */
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const work = join(tmpdir(), `kove-camera-gate-${process.pid}`);
mkdirSync(work, { recursive: true });
mkdirSync(join(work, "assets"), { recursive: true });
const requireFromPnpm = createRequire(join(ROOT, "node_modules/.pnpm/node_modules/esbuild/package.json"));
const requireFromStudio = createRequire(join(ROOT, "apps/studio/package.json"));
const round = (x) => Math.round(x * 1000) / 1000;

const ASSETS = {
  "page-bg": "evaluation-files/test-b/b2/assets/page-bg.png",
  panel: "evaluation-files/test-b/b2/assets/panel.png",
  card1: "evaluation-files/test-b/b2/assets/card1.png",
  card2: "evaluation-files/test-b/b2/assets/card2.png",
  card3: "evaluation-files/test-b/b2/assets/card3.png",
  avatar: "evaluation-files/test-b/b2/assets/avatar.png",
  "burst-photo-1": "evaluation-files/test-b/curry/photos/card-1.jpg",
  "burst-photo-2": "evaluation-files/test-b/curry/photos/card-3.jpg",
  "burst-photo-3": "evaluation-files/test-b/curry/photos/card-7.jpg",
  "burst-flash-white": "evaluation-files/test-b/curry/photos/flash-white.png",
  "burst-flash-black": "evaluation-files/test-b/curry/photos/flash-black.png",
  "burst-flash-dark": "evaluation-files/test-b/curry/photos/flash-dark.png",
};

function copyFixtures() {
  copyFileSync(join(ROOT, "evaluation-files/test-b/b2/stage1-project.json"), join(work, "stage1.json"));
  copyFileSync(join(ROOT, "evaluation-files/test-b/curry/out/burst/burst-project.json"), join(work, "burst.json"));
  copyFileSync(join(ROOT, "evaluation-files/test-b/motion/out/replica/s01/wall-page.png"), join(work, "wall-page.png"));
  copyFileSync(join(ROOT, "evaluation-files/test-b/motion/out/replica/s01/camera-final.json"), join(work, "camera-final.json"));
  copyFileSync(join(ROOT, "evaluation-files/test-b/motion/profile/ref-f019.png"), join(work, "assets/page-f019.png"));
  copyFileSync(join(ROOT, "evaluation-files/test-b/curry/photos/card-3.jpg"), join(work, "assets/test-photo.jpg"));
  for (const [id, src] of Object.entries(ASSETS)) {
    copyFileSync(join(ROOT, src), join(work, "assets", `${id}.png`));
  }
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi",
    "-i", "testsrc2=size=320x240:rate=18:duration=2", "-c:v", "libx264",
    "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(work, "assets/source.mp4")], { stdio: "pipe" });
}

async function bundle() {
  const esbuild = requireFromPnpm("esbuild");
  await esbuild.build({
    entryPoints: [join(HERE, "entry.ts")], bundle: true, format: "iife",
    platform: "browser", target: "chrome110", outfile: join(work, "bundle.js"), logLevel: "silent",
    alias: {
      "@kove-advanced/core": join(ROOT, "packages/core/src"),
      "@kove-advanced/creation-schema": join(ROOT, "packages/creation-schema/src"),
      "@kove-advanced/fxpkg": join(ROOT, "packages/fxpkg/src"),
    },
    loader: { ".glsl": "text", ".wgsl": "text", ".svg": "text" },
    plugins: [{
      name: "wasm-stub",
      setup(b) {
        b.onResolve({ filter: /\.wasm$/ }, (a) => ({ path: a.path, namespace: "wasm-stub" }));
        b.onLoad({ filter: /.*/, namespace: "wasm-stub" }, () => ({
          contents: "export default new Uint8Array(0);", loader: "js",
        }));
      },
    }],
  });
  writeFileSync(join(work, "index.html"), '<!doctype html><html><head><link rel="icon" href="data:,"></head><body></body></html>');
}

async function serve() {
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? "/").replace(/^\//, ""));
    try {
      const body = readFileSync(join(work, name === "" ? "index.html" : name));
      const type = name.endsWith(".js") ? "text/javascript" : name.endsWith(".png") ? "image/png"
        : name.endsWith(".jpg") ? "image/jpeg" : name.endsWith(".json") ? "application/json"
        : name.endsWith(".mp4") ? "video/mp4" : "text/html";
      res.writeHead(200, { "content-type": type });
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const a = server.address();
  if (!a || typeof a === "string") throw new Error("no port");
  return { server, url: `http://127.0.0.1:${a.port}` };
}

async function main() {
  if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).error) throw new Error("ffmpeg missing");
  copyFixtures();
  await bundle();
  const { server, url } = await serve();
  let browser, page;
  try {
    const pw = requireFromStudio("@playwright/test");
    const opts = { headless: true, args: ["--use-gl=angle", "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader", "--disable-gpu-sandbox", "--disable-dev-shm-usage"] };
    try { browser = await pw.chromium.launch({ ...opts, channel: "chrome" }); }
    catch { browser = await pw.chromium.launch(opts); }
    page = await browser.newPage();
    page.on("console", (m) => console.log(`[browser:${m.type()}] ${m.text()}`));
    await page.goto(`${url}/index.html`);
    await page.addScriptTag({ url: `${url}/bundle.js` });
    const G = (fn, arg) => page.evaluate(
      ({ name, payload }) => (window).__gate[name](payload), { name: fn, payload: arg });
    const results = { environment: { browser: browser.version(), gl: await G("glInfo", {}) }, fixtures: [] };

    for (const [name, time, width, height] of [
      ["stage1", 0.5, 1024, 576],
      ["burst", 0.5, 1024, 576],
    ]) {
      const project = await G("loadFixture", { name });
      const hash = await G("projectHash", { project });
      const base = await G("render", { project, time, width, height });
      const base64 = await G("rgbaToBase64", { rgba: base, width, height });
      const passed = await G("identityPass", { rgba: base, width, height });
      const diff = await G("diff", { a: base, b: passed });
      results.fixtures.push({ name, inPageSha256: hash, time,
        baselinePngBytes: Buffer.from(base64, "base64").length,
        identityRms: round(diff.rms), identityMax: diff.max,
        changedFraction: round(diff.changed), pass: diff.rms === 0 });
      console.log(name, "hash", hash.slice(0, 12), "identity RMS", diff.rms);
      if (diff.rms !== 0) throw new Error(`${name}: identity camera changed pixels`);
    }

    const small = await G("makeSmallProject", {});
    const smallHash = await G("projectHash", { project: small });
    const smallBase = await G("render", { project: small, time: 0.5, width: 320, height: 240 });
    await G("resetPassInvocations", {});
    const smallPassed = await G("identityPass", { rgba: smallBase, width: 320, height: 240 });
    const invocationCount = await G("passInvocationCount", {});
    const shifted = await G("identityPass", { rgba: smallBase, width: 320, height: 240, dx: 0.5, dy: 0 });
    const sensitivityDiff = await G("diff", { a: smallBase, b: shifted });
    const smallDiff = await G("diff", { a: smallBase, b: smallPassed });
    if (invocationCount !== 1) throw new Error(`identity pass invoked ${invocationCount} times, expected 1`);
    if (!(sensitivityDiff.rms > 0.5)) throw new Error(`sensitivity control too weak: RMS ${sensitivityDiff.rms}`);
    console.log(`sensitivity 0.5px RMS=${round(sensitivityDiff.rms)} invocations=${invocationCount}`);
    const exp = await G("exportSmall", { project: small });
    writeFileSync(join(HERE, "identity-gate-export.mp4"), Buffer.from(exp.b64, "base64"));
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0",
      "-count_frames", "-show_entries", "stream=width,height,nb_read_frames,codec_name", "-of", "json",
      join(HERE, "identity-gate-export.mp4")], { encoding: "utf8" }));
    const stream = probe.streams[0];
    results.effectAndExport = { inPageSha256: smallHash, ffprobe: stream,
      identityRms: round(smallDiff.rms), pass: smallDiff.rms === 0,
      exportBytesHeader: exp.bytes, exportLastProgress: exp.lastProgress, exportBytesOnDisk:
        readFileSync(join(HERE, "identity-gate-export.mp4")).length };
    console.log("effect/export", results.effectAndExport);
    if (smallDiff.rms !== 0) throw new Error("effect frames changed under identity camera");
    if (results.effectAndExport.exportBytesOnDisk < 1000) throw new Error("export file too small");
    if (Number(stream.nb_read_frames) !== 31 || stream.width !== 320 || stream.height !== 240) {
      throw new Error(`ffprobe mismatch: ${JSON.stringify(stream)}`);
    }
    console.log(`ffprobe frames=${stream.nb_read_frames} ${stream.width}x${stream.height} codec=${stream.codec_name}`);

    // Target-resolution export through ExportEngine.
    const large = await G("makeLargeProject", {});
    const largeHash = await G("projectHash", { project: large });
    const largeExp = await G("exportSmall", { project: large });
    writeFileSync(join(HERE, "identity-gate-export-1024.mp4"), Buffer.from(largeExp.b64, "base64"));
    const largeProbe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames",
      "-select_streams", "v:0", "-show_entries", "stream=width,height,nb_read_frames,codec_name",
      "-of", "json", join(HERE, "identity-gate-export-1024.mp4")], { encoding: "utf8" }));
    const ls = largeProbe.streams[0];
    results.export1024 = { inPageSha256: largeHash, ffprobe: ls,
      bytesOnDisk: readFileSync(join(HERE, "identity-gate-export-1024.mp4")).length };
    if (Number(ls.nb_read_frames) !== 31 || ls.width !== 1024 || ls.height !== 576) {
      throw new Error(`1024 export ffprobe mismatch: ${JSON.stringify(ls)}`);
    }
    console.log(`1024 export: ${ls.nb_read_frames}f ${ls.width}x${ls.height} ${results.export1024.bytesOnDisk}B`);

    // Full clip-effect registry: identity camera must not perturb any golden.
    const EFFECT_PARAMS = {
      brightness: { value: 60 }, contrast: { value: 2.2 }, saturation: { value: 0 },
      invert: { amount: 1 }, hue: { rotation: 90 }, blur: { radius: 6 },
      sharpen: { amount: 90 }, vignette: { amount: 90 }, grain: { amount: 70, size: 2 },
      chromaKey: { keyColor: { r: 0, g: 1, b: 0 }, tolerance: 0.35, edgeSoftness: 0.15 },
      temperature: { value: 80 }, tint: { value: 80 },
      tonal: { shadows: 0.7, midtones: 0.7, highlights: 0.7 },
      shadow: { offsetX: 12, offsetY: 12, blur: 8, color: "#FF00FF", opacity: 1 },
      glow: { radius: 20, intensity: 1.5, color: "#00FFFF" },
      shader: { shaderId: "scanlines", density: 360, intensity: 0.9 },
      "motion-blur": { distance: 14, angle: 45 },
      "radial-blur": { amount: 45, centerX: 50, centerY: 50 },
      "chromatic-aberration": { amount: 15 },
    };
    const ids = await G("effectIds", {});
    results.effectGoldens = [];
    for (const id of ids) {
      const project = await G("makeEffectProject", { id, params: EFFECT_PARAMS[id] ?? { value: 1, amount: 50 } });
      const base = await G("render", { project, time: 0.5, width: 320, height: 240 });
      const passed = await G("identityPass", { rgba: base, width: 320, height: 240 });
      const d = await G("diff", { a: base, b: passed });
      results.effectGoldens.push({ id, rms: round(d.rms), pass: d.rms === 0 });
      if (d.rms !== 0) throw new Error(`effect golden ${id}: identity camera changed pixels`);
    }
    console.log(`effect goldens: ${ids.length} effects, all RMS 0`);

    const cam = JSON.parse(readFileSync(join(work, "camera-final.json"), "utf8"));
    const frames = Object.keys(cam.camx).map(Number).sort((a, b) => a - b);
    const scales = frames.map((f) => cam.scale[String(f)]);
    const minScale = Math.min(...scales), maxScale = Math.max(...scales);
    const reversal = frames.reduce((best, f) => cam.camy[String(f)] < cam.camy[String(best)] ? f : best, frames[0]);
    const poses = [
      { name: `f${frames[0]}-start`, camx: cam.camx[String(frames[0])], camy: cam.camy[String(frames[0])], scale: minScale },
      { name: "min-scale", camx: cam.camx["60"], camy: cam.camy["60"], scale: minScale },
      { name: `f${reversal}-reversal`, camx: cam.camx[String(reversal)], camy: cam.camy[String(reversal)], scale: maxScale },
      { name: "large-offset-left", camx: cam.camx["60"] - 150, camy: cam.camy["60"] - 60, scale: maxScale },
      { name: "large-offset-right", camx: cam.camx["60"] + 150, camy: cam.camy["60"] + 60, scale: maxScale },
      { name: "rot-2deg", camx: cam.camx["60"], camy: cam.camy["60"], scale: maxScale, rotation: 2 },
    ];
    writeFileSync(join(HERE, "cross-renderer-poses.json"), JSON.stringify(poses, null, 2));
    results.crossRenderer = { thresholdLabel: "RMS in 8-bit intensity levels (< 1.0)", poses: [] };
    for (const pose of poses) {
      const glWarp = await G("warpPage", pose);
      const glB64 = await G("rgbaToPng", { rgba: glWarp, width: 1024, height: 576 });
      writeFileSync(join(HERE, `cross-renderer-gl-${pose.name}.png`), Buffer.from(glB64, "base64"));
      const camProject = await G("makeCameraProject", {
        panX: pose.scale * (512 - pose.camx),
        panY: pose.scale * (288 - pose.camy),
        zoom: pose.scale,
        rotation: pose.rotation ?? 0,
      });
      const camFrame = await G("render", { project: camProject, time: 0, width: 1024, height: 576 });
      const camB64 = await G("rgbaToPng", { rgba: camFrame, width: 1024, height: 576 });
      writeFileSync(join(HERE, `canvas-camera-${pose.name}.png`), Buffer.from(camB64, "base64"));
      results.crossRenderer.poses.push({ ...pose, glPngBytes: glB64.length, canvasPngBytes: camB64.length });
    }
    for (const viaCamera of [true, false]) {
      const p = await G("makeZoomProject", { viaCamera });
      const frame = await G("render", { project: p, time: 0, width: 1024, height: 576 });
      const b64 = await G("rgbaToPng", { rgba: frame, width: 1024, height: 576 });
      writeFileSync(join(HERE, `zoom-${viaCamera ? "camera" : "layer"}.png`), Buffer.from(b64, "base64"));
    }
    console.log("sharpness pair written");

    console.log(`cross-renderer: ${poses.length} poses written`);
    writeFileSync(join(HERE, "camera-gate-results.json"), JSON.stringify(results, null, 2));
  } finally {
    await page?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await new Promise((done) => server.close(done));
    rmSync(work, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
