import { describe, it } from "vitest";
import { pilotEnabled, runCreativePilot } from "../creative-pilot";

/**
 * LIVE Task 4A stage: three cases, three arms, real provider calls.
 *
 *   KOVE_EVAL_CREATIVE_PILOT=1 pnpm test:live:creative-pilot
 *
 * Requires KOVE_EVAL_CORPUS_ROOT (media live outside this worktree) and the
 * approved director credentials. It never runs in the default suite.
 */
describe.skipIf(!pilotEnabled())("creative pilot 4A", () => {
  it("runs the paired arms and writes experiment records", async () => {
    const result = await runCreativePilot();
    const completed = result.records.filter((record) => record.status === "completed").length;
    if (completed === 0) {
      throw new Error("Creative pilot produced no completed arm; see runs/ and preflight/.");
    }
  }, 3_600_000);
});
