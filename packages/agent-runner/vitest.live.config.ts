import { defineConfig } from "vitest/config";

/**
 * Live end-to-end suite — real provider requests, real Chromium-rendered
 * pixels, real credentials. Kept out of the default config so `pnpm test`
 * never spends money or needs keys.
 */
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/live/**/*.live.test.ts"],
    testTimeout: 300_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
