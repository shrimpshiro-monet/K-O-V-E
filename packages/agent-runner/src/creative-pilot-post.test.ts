import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runPilotPost } from "./creative-pilot-post";

const ENABLED = process.env.KOVE_EVAL_CREATIVE_POST === "1";
const EXPERIMENT_ROOT = process.env.KOVE_EVAL_CREATIVE_PILOT_OUT
  ? resolve(process.env.KOVE_EVAL_CREATIVE_PILOT_OUT)
  : "";

/**
 * Task 4A post stage: render every valid arm, diff plans, build the blind
 * packet, and optionally run supplementary judges.
 *
 *   KOVE_EVAL_CREATIVE_POST=1 \
 *   KOVE_EVAL_CREATIVE_PILOT_OUT=<experiment dir> \
 *   KOVE_EVAL_CORPUS_ROOT=<corpus dir> \
 *   KOVE_EVAL_SECRETS_ROOT=<checkout with .dev.vars> \
 *   pnpm --filter @kove-advanced/agent-runner test:run src/creative-pilot-post.test.ts
 */
describe.skipIf(!ENABLED)("creative pilot 4A post stage", () => {
  it("renders valid plans, writes diffs, and builds the blind packet", async () => {
    const corpusRoot = process.env.KOVE_EVAL_CORPUS_ROOT;
    const secretsRoot = process.env.KOVE_EVAL_SECRETS_ROOT;
    if (!EXPERIMENT_ROOT || !corpusRoot || !secretsRoot) {
      throw new Error("KOVE_EVAL_CREATIVE_PILOT_OUT, KOVE_EVAL_CORPUS_ROOT, and KOVE_EVAL_SECRETS_ROOT are required.");
    }
    const result = await runPilotPost({
      experimentRoot: EXPERIMENT_ROOT,
      corpusRoot,
      secretsRoot,
      chromiumExecutablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
      runVisionJudges: process.env.KOVE_EVAL_CREATIVE_JUDGES === "1",
    });
    expect(result.records).toBe(9);
    expect(existsSync(resolve(EXPERIMENT_ROOT, "diff-report.json"))).toBe(true);
    expect(existsSync(resolve(EXPERIMENT_ROOT, "post-summary.json"))).toBe(true);
  }, 3_600_000);
});
