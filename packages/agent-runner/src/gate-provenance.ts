/**
 * Mechanical gate provenance.
 *
 * A gate run writes the git HEAD it ran against and the SHA-256 of its own gate
 * file into the report. If the gate file is untracked or differs from HEAD the
 * run is refused, so "committed before the run" does not depend on timestamps.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

export interface GateProvenance {
  readonly gitHead: string;
  readonly gateFile: string;
  readonly gateFileSha256: string;
  readonly gateFileDirty: false;
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

export function gateProvenance(gateFile: string): GateProvenance {
  const root = resolve(git("rev-parse", "--show-toplevel"));
  const absolute = resolve(gateFile);
  const rel = relative(root, absolute).replaceAll("\\", "/");
  if (rel.startsWith("../")) throw new Error(`gate file is outside the repo: ${absolute}`);

  try {
    git("-C", root, "ls-files", "--error-unmatch", "--", rel);
  } catch {
    throw new Error(`refusing to run: gate file is untracked: ${rel}`);
  }

  try {
    execFileSync("git", ["-C", root, "diff", "--quiet", "HEAD", "--", rel], { stdio: "ignore" });
  } catch {
    throw new Error(`refusing to run: gate file differs from HEAD: ${rel}`);
  }

  return {
    gitHead: git("-C", root, "rev-parse", "HEAD"),
    gateFile: rel,
    gateFileSha256: createHash("sha256").update(readFileSync(absolute)).digest("hex"),
    gateFileDirty: false,
  };
}

export function fileSha256(path: string): string {
  return createHash("sha256").update(readFileSync(resolve(path))).digest("hex");
}

/** SHA-256 of a file as committed at HEAD, for "the run used the committed source" checks. */
export function headFileSha256(path: string): string {
  const root = resolve(git("rev-parse", "--show-toplevel"));
  const absolute = resolve(path);
  const rel = relative(root, absolute).replaceAll("\\", "/");
  if (rel.startsWith("../")) throw new Error(`file is outside the repo: ${absolute}`);
  const contents = execFileSync("git", ["-C", root, "show", `HEAD:${rel}`], {
    maxBuffer: 32 * 1024 * 1024,
  });
  return createHash("sha256").update(contents).digest("hex");
}
