/* Profile the current Canvas2D renderer at target resolution + WebGL camera spike.
   Real headless Chrome, pinned GL backend. Cleanup is always in finally. */
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const STUDIO_PKG = join(ROOT, "apps/studio/package.json");
const requireFromPnpm = createRequire(join(ROOT, "node_modules/.pnpm/node_modules/esbuild/package.json"));
const work = join(tmpdir(), `kove-renderer-profile-${process.pid}`);
mkdirSync(work, { recursive: true });

const W = 1024, H = 576, FPS = 18;
const round = (x) => Math.round(x * 100) / 100;

function ffmpeg(args) {
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args], { stdio: "pipe" });
}
function copyAssets() {
  const s01 = join(ROOT, "evaluation-files/test-b/motion/out/replica/s01");
  copyFileSync(join(s01, "render/0019.png"), join(work, "page-f019.png"));
  for (const f of ["ref-f019.png", "crest-sprite.png"]) copyFileSync(join(HERE, f), join(work, f));
}
async function bundle() {
  const esbuild = requireFromPnpm("esbuild");
  await esbuild.build({
    entryPoints: [join(HERE, "entry.ts")],
    bundle: true, format: "iife", platform: "browser", target: "chrome110",
    outfile: join(work, "bundle.js"), logLevel: "silent",
    alias: {
      "@kove-advanced/core": join(ROOT, "packages/core/src"),
      "@kove-advanced/creation-schema": join(ROOT, "packages/creation-schema/src"),
      "@kove-advanced/fxpkg": join(ROOT, "packages/fxpkg/src"),
    },
    loader: { ".glsl": "text", ".wgsl": "text", ".svg": "text" },
    plugins: [{
      name: "wasm-stub",
      setup(build) {
        build.onResolve({ filter: /\.wasm$/ }, (a) => ({ path: a.path, namespace: "wasm-stub" }));
        build.onLoad({ filter: /.*/, namespace: "wasm-stub" }, () => ({
          contents: "export default new Uint8Array(0);", loader: "js",
        }));
      },
    }],
  });
  writeFileSync(join(work, "index.html"),
    '<!doctype html><html><head><link rel="icon" href="data:,"></head><body></body></html>');
}
async function serve() {
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? "/").replace(/^\//, ""));
    try {
      const body = readFileSync(join(work, name === "" ? "index.html" : name));
      const type = name.endsWith(".js") ? "text/javascript"
        : name.endsWith(".png") ? "image/png"
        : name.endsWith(".json") ? "application/json"
        : name.endsWith(".mp4") ? "video/mp4" : "text/html";
      res.writeHead(200, { "content-type": type });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return { server, url: `http://127.0.0.1:${address.port}` };
}

async function main() {
  if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).error) throw new Error("ffmpeg missing");
  copyAssets();
  ffmpeg(["-f", "lavfi", "-i", `testsrc2=size=${W}x${H}:rate=${FPS}:duration=17`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(work, "source.mp4")]);
  await bundle();
  const { server, url } = await serve();
  let browser, page;
  try {
    const playwright = createRequire(STUDIO_PKG)("@playwright/test");
    const launchOptions = {
      headless: true,
      args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
        "--disable-gpu-sandbox", "--disable-dev-shm-usage"],
    };
    try {
      browser = await playwright.chromium.launch({ ...launchOptions, channel: "chrome" });
    } catch {
      browser = await playwright.chromium.launch(launchOptions);
    }
    const browserVersion = browser.version();
    page = await browser.newPage();
    page.on("console", (m) => console.log(`[browser:${m.type()}] ${m.text()}`));
    await page.goto(`${url}/index.html`);
    await page.addScriptTag({ url: `${url}/bundle.js` });
    const P = (fn, arg) => page.evaluate(
      ({ name, payload }) => (window).__prof[name](payload), { name: fn, payload: arg });

    const burstProject = await P("makeProject", { duration: 31 / FPS, clipDuration: 0.1, effects: true, sourceUrl: `${url}/source.mp4`, fps: FPS });
    const longProject = await P("makeProject", { duration: 305 / FPS, clipDuration: 1, effects: false, sourceUrl: `${url}/source.mp4`, fps: FPS });
    const burstClips = await P("clipCount", { project: burstProject });
    const longClips = await P("clipCount", { project: longProject });
    if (burstClips < 1 || longClips < 1) throw new Error(`empty timeline: burst=${burstClips} long=${longClips}`);
    console.log(`assert clipCount: burst=${burstClips} long=${longClips}`);

    const burstTimes = Array.from({ length: 31 }, (_, i) => i / FPS);
    const longTimes = Array.from({ length: 34 }, (_, i) => (i * 9 + 3) / FPS);
    console.log("profiling burst timeline at 1024x576...");
    const burst = await P("profile", { project: burstProject, times: burstTimes });
    console.log(`assert non-flat burst frame: colours=${burst.probeStats.colors} std=${round(burst.probeStats.std)}`);
    console.log("profiling 17s timeline...");
    const long = await P("profile", { project: longProject, times: longTimes });
    console.log(`assert non-flat long frame: colours=${long.probeStats.colors} std=${round(long.probeStats.std)}`);
    console.log("profiling export (31 frames)...");
    const exportBurst = await P("exportProfile", { project: burstProject, frameRate: FPS, frames: 31 });
    console.log("running WebGL spike sweep...");
    const sweep = await P("spikeSweep", {});
    const best = sweep.reduce((a, b) =>
      Math.abs(b.bow.bow - 7) < Math.abs(a.bow.bow - 7) ? b : a);
    const spike1 = await P("spike", { k1: best.k1, blur: true });
    const spike2 = await P("spike", { k1: best.k1, blur: true });
    const sideBySideB64 = await P("sideBySide", { k1: best.k1 });
    const glInfo = await P("glInfo", {});
    const ua = await P("browser", {});

    const results = {
      environment: { browserVersion, userAgent: ua, gl: glInfo,
        flags: launchOptions.args, source: `testsrc2 ${W}x${H} 18fps`, width: W, height: H, fps: FPS },
      method: {
        preview: "VideoEngine.renderFrame at 1024x576 over sampled times; prototype wrappers time decode, effects, draw, render",
        export: "ExportEngine.exportVideo 31 frames with WebCodecsBackend",
        asserts: "clipCount>0 on both timelines; non-flat probe frame (colours>=8, std>=3) before timing",
        caveat: "export renderFrame wrapper did not observe the export engine instance; render taken from ExportEngine's own log, encode = remainder",
        spike: "5-tap SPATIAL blur: five samples of one composited page texture at screen-space offsets. NOT sub-frame temporal accumulation.",
      },
      burst: { frames: burst.frames, clipCount: burst.clipCount, probeStats: burst.probeStats,
        meanMs: round(burst.mean), decodeMs: round(burst.totals.decode / burst.frames),
        effectsMs: round(burst.totals.effects / burst.frames),
        drawMs: round(burst.totals.draw / burst.frames),
        renderMs: round(burst.mean),
        p50Ms: round([...burst.perFrame].sort((a, b) => a - b)[Math.floor(burst.frames / 2)]),
        p95Ms: round([...burst.perFrame].sort((a, b) => a - b)[Math.floor(burst.frames * 0.95)]),
        rawPerFrame: burst.perFrame.map(round) },
      long17s: { frames: long.frames, clipCount: long.clipCount, probeStats: long.probeStats,
        meanMs: round(long.mean), decodeMs: round(long.totals.decode / long.frames),
        effectsMs: round(long.totals.effects / long.frames),
        drawMs: round(long.totals.draw / long.frames),
        p50Ms: round([...long.perFrame].sort((a, b) => a - b)[Math.floor(long.frames / 2)]),
        p95Ms: round([...long.perFrame].sort((a, b) => a - b)[Math.floor(long.frames * 0.95)]),
        rawPerFrame: long.perFrame.map(round) },
      export: { frames: exportBurst.frames, clipCount: exportBurst.clipCount,
        totalMs: round(exportBurst.total), perFrameMs: round(exportBurst.perFrameTotal),
        engineReportedRenderMsPerFrame: null, // read from [export] console line in this run
        encodeMsRemainder: null,
        bytes: exportBurst.bytes },
      webglSpike: {
        sweep: sweep.map((r) => ({ k1: r.k1, bowPx: round(r.bow.bow), ms: round(r.ms) })),
        chosenK1: best.k1, measuredBowPx: round(best.bow.bow),
        frameMsRun1: round(spike1.ms), frameMsRun2: round(spike2.ms),
        deterministic: spike1.png === spike2.png,
        pngBytesRun1: spike1.png.length, pngBytesRun2: spike2.png.length,
        determinismScope: "two runs, same machine, Chrome 157 + ANGLE SwiftShader only",
      },
    };
    writeFileSync(join(HERE, "profile-results.json"), JSON.stringify(results, null, 2));
    writeFileSync(join(HERE, "spike-f019.png"), Buffer.from(sideBySideB64, "base64"));
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await page?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await new Promise((done) => server.close(done));
    rmSync(work, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
