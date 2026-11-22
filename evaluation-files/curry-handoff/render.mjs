/* Headless render of generator-project.json through VideoEngine -> PNG frames -> mp4. */
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const work = join(tmpdir(), `kove-gen-v2-${process.pid}`);
mkdirSync(join(work, "assets"), { recursive: true });
const requireFromPnpm = createRequire(join(ROOT, "node_modules/.pnpm/node_modules/esbuild/package.json"));
const requireFromStudio = createRequire(join(ROOT, "apps/studio/package.json"));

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
}
function copyAssets() {
  const src = join(HERE, "photos");
  for (const f of readdirSync(src)) copyFileSync(join(src, f), join(work, "assets", f));
  copyFileSync(join(HERE, "generator-project.json"), join(work, "generator-project.json"));
}

async function serve() {
  const { readFileSync } = await import("node:fs");
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? "/").replace(/^\//, ""));
    try {
      const body = readFileSync(join(work, name === "" ? "index.html" : name));
      const type = name.endsWith(".js") ? "text/javascript" : name.endsWith(".png") ? "image/png"
        : name.endsWith(".jpg") ? "image/jpeg" : name.endsWith(".json") ? "application/json" : "text/html";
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
  copyAssets();
  await bundle();
  writeFileSync(join(work, "index.html"), '<!doctype html><html><head><link rel="icon" href="data:,"></head><body></body></html>');
  const { server, url } = await serve();
  let browser, page;
  try {
    const pw = requireFromStudio("@playwright/test");
    const opts = { headless: true, args: ["--use-gl=angle", "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader", "--disable-gpu-sandbox", "--disable-dev-shm-usage"] };
    try { browser = await pw.chromium.launch({ ...opts, channel: "chrome" }); }
    catch { browser = await pw.chromium.launch(opts); }
    page = await browser.newPage();
    page.on("console", (m) => { if (m.type() === "error") console.log("[browser:error]", m.text()); });
    await page.goto(`${url}/index.html`);
    await page.addScriptTag({ url: `${url}/bundle.js` });
    console.log("debug", await page.evaluate(() => (window).__gen.debug()));
    const totalFrames = 173;
    const framesDir = join(work, "frames");
    mkdirSync(framesDir, { recursive: true });
    for (let start = 0; start < totalFrames; start += 10) {
      const frames = Array.from({ length: Math.min(10, totalFrames - start) }, (_, i) => start + i);
      const batch = await page.evaluate(
        (f) => (window).__gen.renderBatch({ frames: f }), frames);
      for (const item of batch) {
        writeFileSync(join(framesDir, `${String(item.frame).padStart(4, "0")}.png`),
          Buffer.from(item.png, "base64"));
      }
      console.log(`rendered ${start + frames.length}/${totalFrames}`);
    }
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "18",
      "-i", join(framesDir, "%04d.png"), "-frames:v", String(totalFrames),
      "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p",
      join(HERE, "generator-v2.mp4")], { stdio: "pipe" });
    const probe = execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0",
      "-show_entries", "stream=width,height,nb_read_frames,codec_name", "-of", "json",
      join(HERE, "generator-v2.mp4")], { encoding: "utf8" });
    console.log("ffprobe", probe.trim());
  } finally {
    await page?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await new Promise((done) => server.close(done));
    rmSync(work, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
