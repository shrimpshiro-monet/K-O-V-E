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
    const smallPassed = await G("identityPass", { rgba: smallBase, width: 320, height: 240 });
    const smallDiff = await G("diff", { a: smallBase, b: smallPassed });
    const exp = await G("exportSmall", { project: small });
    writeFileSync(join(HERE, "identity-gate-export.mp4"), Buffer.from(exp.b64, "base64"));
    results.effectAndExport = { inPageSha256: smallHash,
      identityRms: round(smallDiff.rms), pass: smallDiff.rms === 0,
      exportBytesHeader: exp.bytes, exportLastProgress: exp.lastProgress, exportBytesOnDisk:
        readFileSync(join(HERE, "identity-gate-export.mp4")).length };
    console.log("effect/export", results.effectAndExport);
    if (smallDiff.rms !== 0) throw new Error("effect frames changed under identity camera");
    if (results.effectAndExport.exportBytesOnDisk < 1000) throw new Error("export file too small");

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
    const c = cam.camx["19"], y = cam.camy["19"], s = cam.scale["19"];
    const glWarp = await G("warpPage", { camx: c, camy: y, scale: s });
    const glB64 = await G("rgbaToPng", { rgba: glWarp, width: 1024, height: 576 });
    writeFileSync(join(work, "gl-warp.png"), Buffer.from(glB64, "base64"));
    writeFileSync(join(HERE, "cross-renderer-gl.png"), Buffer.from(glB64, "base64"));
    results.crossRenderer = { frame: 19, camx: c, camy: y, scale: s,
      glPngBytes: glB64.length, status: "awaiting OpenCV comparison" };
    writeFileSync(join(HERE, "camera-gate-results.json"), JSON.stringify(results, null, 2));
  } finally {
    await page?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await new Promise((done) => server.close(done));
    rmSync(work, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
