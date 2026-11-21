#!/usr/bin/env python3
"""Mechanical pre-registration for gate scripts.

Every gate writes the git HEAD it ran against and the SHA-256 of its own gate
file into the report. A gate file that is untracked or differs from HEAD is
refused, so "committed before the run" does not depend on timestamps.

The helper is deliberately small and has no third-party imports.
"""
from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path


def _git(*args: str) -> str:
    return subprocess.check_output(["git", *args], text=True).strip()


def git_head() -> str:
    return _git("rev-parse", "HEAD")


def _tracked(path: str) -> bool:
    try:
        _git("ls-files", "--error-unmatch", "--", path)
        return True
    except subprocess.CalledProcessError:
        return False


def gate_provenance(gate_file: str | Path) -> dict:
    """Return provenance for a gate file, refusing dirty or untracked files."""
    path = Path(gate_file).resolve()
    try:
        rel = path.relative_to(Path(_git("rev-parse", "--show-toplevel")).resolve())
    except ValueError as exc:
        raise SystemExit(f"gate file is outside the repo: {path}") from exc
    rel_str = rel.as_posix()

    if not _tracked(rel_str):
        raise SystemExit(f"refusing to run: gate file is untracked: {rel_str}")
    dirty = subprocess.run(
        ["git", "diff", "--quiet", "HEAD", "--", rel_str],
        check=False,
    ).returncode
    if dirty != 0:
        raise SystemExit(f"refusing to run: gate file differs from HEAD: {rel_str}")

    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return {
        "gitHead": git_head(),
        "gateFile": rel_str,
        "gateFileSha256": digest,
        "gateFileDirty": False,
    }


def write_report(path: str | Path, report: dict) -> None:
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2) + "\n")
