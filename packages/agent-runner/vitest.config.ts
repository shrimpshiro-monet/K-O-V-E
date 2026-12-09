import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // Live suites make paid network and browser calls; opt in via
    // vitest.live.config.ts (`pnpm test:e2e:live`).
    exclude: ["**/node_modules/**", "src/live/**"],
  },
});
