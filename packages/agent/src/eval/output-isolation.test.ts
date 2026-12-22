import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  assertOutputPathAllowed,
  resolveRunOutputDir,
  resolveWorktreeRoot,
} from "./baseline";

describe("output isolation", () => {
  const mainCheckoutRoot = "/Users/hamza/Desktop/k.o.v.e";
  const tag = "task-5-3";
  const runId = "run-001";
  let tempWorktree: string;

  beforeEach(() => {
    vi.resetAllMocks();
    tempWorktree = mkdtempSync(join(tmpdir(), "kove-wt-"));
    // Create .git directory to make it look like a worktree root
    mkdirSync(resolve(tempWorktree, ".git"), { recursive: true });
    process.env.KOVE_EVAL_WORKTREE_ROOT = tempWorktree;
    delete process.env.KOVE_EVAL_MAIN_ROOT;
  });

  afterEach(() => {
    delete process.env.KOVE_EVAL_WORKTREE_ROOT;
    delete process.env.KOVE_EVAL_MAIN_ROOT;
    rmSync(tempWorktree, { recursive: true, force: true });
  });

  it("resolves the worktree root from the env var", () => {
    expect(resolveWorktreeRoot()).toBe(realpathSync(tempWorktree));
  });

  it("throws when KOVE_EVAL_WORKTREE_ROOT is missing", () => {
    delete process.env.KOVE_EVAL_WORKTREE_ROOT;
    expect(() => resolveWorktreeRoot()).toThrow(/KOVE_EVAL_WORKTREE_ROOT/);
  });

  it("throws when the worktree root is not a git worktree", () => {
    rmSync(resolve(tempWorktree, ".git"), { recursive: true, force: true });
    expect(() => resolveWorktreeRoot()).toThrow(/Not a git worktree root/);
  });

  it("creates a fresh run directory inside the worktree", () => {
    const worktreeRoot = resolveWorktreeRoot();
    const result = resolveRunOutputDir(tag, runId);
    expect(result).toContain("runs/task-5-3/run-001");
    expect(result).toBe(
      resolve(
        worktreeRoot,
        "evaluation-files",
        "experiments",
        "creative-pilot-1",
        "creative-pilot-1-v3",
        "runs",
        tag,
        runId,
      ),
    );
  });

  it("rejects a run directory that already exists", () => {
    resolveRunOutputDir(tag, runId);
    expect(() => resolveRunOutputDir(tag, runId)).toThrow(/already exists/);
  });

  it("assertOutputPathAllowed accepts a path inside the run directory", () => {
    const runDir = resolveRunOutputDir(tag, runId);
    expect(() => assertOutputPathAllowed(resolve(runDir, "plan.json"), runDir)).not.toThrow();
  });

  it("assertOutputPathAllowed rejects a path escaping the run directory", () => {
    const runDir = resolveRunOutputDir(tag, runId);
    const escape = resolve(runDir, "..", "..", "outside.json");
    expect(() => assertOutputPathAllowed(escape, runDir)).toThrow(/escapes run directory/);
  });

  it("assertOutputPathAllowed rejects a path inside main checkout evaluation-files", () => {
    process.env.KOVE_EVAL_MAIN_ROOT = mainCheckoutRoot;
    const runDir = resolveRunOutputDir(tag, runId);
    const mainEval = resolve(mainCheckoutRoot, "evaluation-files");
    const badPath = resolve(mainEval, "plans", "sport-01", "showcase-5-3-run0.json");
    expect(() => assertOutputPathAllowed(badPath, runDir)).toThrow(/main checkout evaluation-files/);
  });
});
