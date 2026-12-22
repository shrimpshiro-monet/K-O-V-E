import { defineConfig } from "vitest/config";

/**
 * Live provider suite — makes real HTTP requests with real credentials.
 * Deliberately separate from the default config so `pnpm test` never spends
 * money or needs keys.
 */
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: [
      "src/providers/live/**/*.live.test.ts",
      "src/eval/live/**/*.live.test.ts",
    ],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
