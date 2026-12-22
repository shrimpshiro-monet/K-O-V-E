import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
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

  it("assertOutputPathAllowed rejects a symlink inside the run directory that escapes it", () => {
    const runDir = resolveRunOutputDir(tag, runId);
    const outside = mkdtempSync(join(tmpdir(), "kove-out-"));
    try {
      symlinkSync(outside, join(runDir, "escape"));
      expect(() => assertOutputPathAllowed(join(runDir, "escape", "plan.json"), runDir))
        .toThrow(/escapes run directory/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("assertOutputPathAllowed rejects a symlink redirected into the main checkout", () => {
    const mainRoot = mkdtempSync(join(tmpdir(), "kove-main-"));
    try {
      mkdirSync(join(mainRoot, "evaluation-files"), { recursive: true });
      process.env.KOVE_EVAL_MAIN_ROOT = mainRoot;
      const runDir = resolveRunOutputDir(tag, runId);
      symlinkSync(join(mainRoot, "evaluation-files"), join(tempWorktree, "to-main"));
      const redirected = join(tempWorktree, "to-main", "plans", "sport-01", "plan.json");
      expect(() => assertOutputPathAllowed(redirected, runDir)).toThrow(/main checkout evaluation-files/);
    } finally {
      rmSync(mainRoot, { recursive: true, force: true });
    }
  });

  it("rejects a run directory whose worktree evaluation-files is symlinked into the main checkout", () => {
    const mainRoot = mkdtempSync(join(tmpdir(), "kove-main-"));
    try {
      mkdirSync(join(mainRoot, "evaluation-files"), { recursive: true });
      process.env.KOVE_EVAL_MAIN_ROOT = mainRoot;
      symlinkSync(join(mainRoot, "evaluation-files"), join(tempWorktree, "evaluation-files"));
      expect(() => resolveRunOutputDir(tag, runId)).toThrow(/main checkout evaluation-files/);
      // Nothing may have been created inside the main checkout.
      expect(existsSync(join(mainRoot, "evaluation-files", "experiments"))).toBe(false);
    } finally {
      rmSync(mainRoot, { recursive: true, force: true });
    }
  });

  it("canonicalizes and verifies the run directory after creation", () => {
    const runDir = resolveRunOutputDir(tag, runId);
    expect(realpathSync(runDir)).toBe(runDir);
    expect(runDir.startsWith(realpathSync(tempWorktree))).toBe(true);
  });
});
