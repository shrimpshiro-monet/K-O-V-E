import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import path from "path";
import fs from "fs";
import { stripFfmpegPlugin } from "./vite-plugins/strip-ffmpeg";
import { pruneFontsPlugin } from "./vite-plugins/prune-fonts";

const isDesktop = process.env.KOVE_ADVANCED_DESKTOP === "1";

function getBuildIdentity(): { commit: string; worktree: "clean" | "dirty" | "unknown" } {
  try {
    const cwd = path.resolve(__dirname, "../..");
    const commit = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd,
      encoding: "utf8",
    }).trim();
    const status = execFileSync("git", ["status", "--porcelain"], {
      cwd,
      encoding: "utf8",
    });
    return { commit, worktree: status.trim() ? "dirty" : "clean" };
  } catch {
    return { commit: "unavailable", worktree: "unknown" };
  }
}

const buildIdentity = getBuildIdentity();

/**
 * Reads .dev.vars (Cloudflare Workers local env) and injects CLOUDFLARE_*
 * values as VITE_* env vars so the frontend can auto-populate during dev.
 * OMNIROUTE_* follows the same route, but only for a dev server or a desktop
 * build — a hosted production bundle must never embed the gateway key, and a
 * visitor's browser could not reach a localhost gateway anyway.
 */
function cloudflareDevVarsPlugin() {
  const devVarsPath = path.resolve(__dirname, "../../.dev.vars");
  return {
    name: "cloudflare-dev-vars",
    config(_config: unknown, env: { command: string }) {
      if (!fs.existsSync(devVarsPath)) return;
      const injectOmni = env.command === "serve" || isDesktop;
      const content = fs.readFileSync(devVarsPath, "utf-8");
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx === -1) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        const injectable =
          key.startsWith("CLOUDFLARE_") ||
          key.startsWith("LOUDFLARE_") ||
          key === "KOVE_VISION_MOSAIC" ||
          (injectOmni &&
            (key.startsWith("OMNIROUTE_") ||
              key.startsWith("NVIDIA_NIM_") ||
              key.startsWith("GROQ_") ||
              key.startsWith("AGENT_FALLBACK_")));
        if (injectable) {
          const viteKey = `VITE_${key}`;
          if (!process.env[viteKey]) {
            process.env[viteKey] = val;
          }
        }
      }
    },
  };
}

function desktopHtmlPlugin() {
  return {
    name: "kove-advanced-desktop-html",
    transformIndexHtml(html: string) {
      if (!isDesktop) return html;
      let out = html
        .replace(/href="\/favicon\.svg"/g, 'href="./favicon.svg"')
        .replace(/href="\/manifest\.json"/g, 'href="./manifest.json"')
        .replace(/href="\/icons\/icon-192\.png"/g, 'href="./icons/icon-192.png"');
      out = out.replace(
        /<link rel="preconnect"[^>]*>\s*/g,
        "",
      );
      out = out.replace(
        /<link href="https:\/\/fonts\.googleapis\.com[^>]*>\s*/g,
        '<link href="./fonts/google-fonts.css" rel="stylesheet" />',
      );
      return out;
    },
  };
}

export default defineConfig({
  base: isDesktop ? "./" : "/",
  plugins: [react(), cloudflareDevVarsPlugin(), desktopHtmlPlugin(), stripFfmpegPlugin(isDesktop), pruneFontsPlugin(isDesktop)],
  define: {
    "import.meta.env.VITE_KOVE_BUILD_COMMIT": JSON.stringify(buildIdentity.commit),
    "import.meta.env.VITE_KOVE_WORKTREE": JSON.stringify(buildIdentity.worktree),
  },
  assetsInclude: ["**/*.wasm"],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      react: path.resolve(__dirname, "./node_modules/react"),
      "react-dom": path.resolve(__dirname, "./node_modules/react-dom"),
      "@": path.resolve(__dirname, "./src"),
      "@kove-advanced/core": path.resolve(__dirname, "../../packages/core/src"),
      "@kove-advanced/agent": path.resolve(__dirname, "../../packages/agent/src"),
      "@kove-advanced/ui": path.resolve(__dirname, "../../packages/ui/src"),
    },
  },
  worker: { format: "es" },
  optimizeDeps: {
    exclude: ["@ffmpeg/ffmpeg", "@ffmpeg/util", "@ffmpeg/core", "@ffmpeg/core-mt"],
  },
  build: {
    target: "esnext",
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) return "react";
          if (id.includes("node_modules/zustand")) return "zustand";
          if (id.includes("node_modules/three")) return "three";
          if (id.includes("node_modules/@radix-ui")) return "radix";
        },
      },
    },
  },
  server: {
    // Distinct from the Vite default 5173 so this worktree never collides
    // with another local K.O.V.E dev server.
    port: 5391,
    strictPort: true,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
    // Local sandboxed preview environments reach the dev server through a
    // proxy host; enable only when explicitly requested.
    allowedHosts: process.env.KOVE_DEV_ALLOW_ALL_HOSTS ? true : undefined,
    proxy: (() => {
      // Read the API token directly from .dev.vars
      const devVarsPath = path.resolve(__dirname, "../../.dev.vars");
      let apiToken = "";
      let apiToken2 = "";
      let apiToken3 = "";
      let omniOrigin = "http://localhost:20128";
      let omniPathBase = "/v1";
      let nimApiKey = "";
      let nimOrigin = "https://integrate.api.nvidia.com";
      let nimPathBase = "/v1";
      if (fs.existsSync(devVarsPath)) {
        for (const line of fs.readFileSync(devVarsPath, "utf-8").split("\n")) {
          const trimmed = line.trim();
          if (trimmed.startsWith("CLOUDFLARE_API_TOKEN=")) {
            apiToken = trimmed.slice("CLOUDFLARE_API_TOKEN=".length).trim();
          } else if (trimmed.startsWith("CLOUDFLARE_API_TOKEN_2=")) {
            apiToken2 = trimmed.slice("CLOUDFLARE_API_TOKEN_2=".length).trim();
          } else if (trimmed.startsWith("CLOUDFLARE_API_TOKEN_3=")) {
            apiToken3 = trimmed.slice("CLOUDFLARE_API_TOKEN_3=".length).trim();
          } else if (trimmed.startsWith("OMNIROUTE_BASE_URL=")) {
            const value = trimmed.slice("OMNIROUTE_BASE_URL=".length).trim();
            try {
              const url = new URL(value);
              omniOrigin = url.origin;
              omniPathBase = url.pathname.replace(/\/+$/, "");
            } catch {
              // Keep the localhost default when the base URL is malformed.
            }
          } else if (trimmed.startsWith("NVIDIA_NIM_API_KEY=")) {
            nimApiKey = trimmed.slice("NVIDIA_NIM_API_KEY=".length).trim();
          } else if (trimmed.startsWith("NVIDIA_NIM_BASE_URL=")) {
            const value = trimmed.slice("NVIDIA_NIM_BASE_URL=".length).trim();
            try {
              const url = new URL(value);
              nimOrigin = url.origin;
              nimPathBase = url.pathname.replace(/\/+$/, "");
            } catch {
              // Keep the NVIDIA NIM default when the base URL is malformed.
            }
          }
        }
      }
      console.log("[vite] Cloudflare proxy token:", apiToken ? "configured" : "MISSING");
      console.log("[vite] OmniRoute proxy:", `${omniOrigin}${omniPathBase}`);
      const cfProxy = (token: string) => ({
        target: "https://api.cloudflare.com",
        changeOrigin: true,
        rewrite: (p: string) => p.replace(/^\/api\/cf-ai(-[23])?/, ""),
        headers: {
          Authorization: `Bearer ${token}`,
        },
        timeout: 120000,
        proxyTimeout: 120000,
      });
      return {
        // Account-specific lanes must precede the default prefix.
        "/api/cf-ai-2": cfProxy(apiToken2),
        "/api/cf-ai-3": cfProxy(apiToken3),
        "/api/cf-ai": cfProxy(apiToken),
        // Same-origin lane to the local OmniRoute gateway: the browser cannot
        // call localhost cross-origin, and the director's long generations
        // need an untruncated stream (hence the 30-minute proxy window).
        "/api/omni": {
          target: omniOrigin,
          changeOrigin: true,
          rewrite: (p: string) => p.replace(/^\/api\/omni/, omniPathBase),
          timeout: 1800000,
          proxyTimeout: 1800000,
        },
        "/api/nim": {
          target: nimOrigin,
          changeOrigin: true,
          rewrite: (p: string) => p.replace(/^\/api\/nim/, ""),
          timeout: 1800000,
          proxyTimeout: 1800000,
        },
      };
    })(),
  },
  preview: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
});
