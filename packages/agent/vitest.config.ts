import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.spec.ts"],
    // Live suites make paid network calls; they run only via their own config.
    exclude: ["**/node_modules/**", "src/providers/live/**"],
  },
  resolve: {
    alias: {
      "@kove-advanced/core": path.resolve(__dirname, "../core/src"),
      "@kove-advanced/agent": path.resolve(__dirname, "./src"),
    },
  },
});
