#!/usr/bin/env python3
"""Assemble the B2 human-triage kit in a gitignored directory.

Copies the reference and current cut, extracts the reference burst window
(frames 116-146 at 18fps), randomizes the measured/control ablation pair, and
writes the facilitator-only key plus a manifest.

    python3 evaluation-files/test-b/b2/triage/make_kit.py --seed 0
"""
from __future__ import annotations

import argparse
import json
import random
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
REPO = HERE.parents[4]
B2 = REPO / "evaluation-files/test-b/b2"
OUT = B2 / "out/triage-kit"

REFERENCE = REPO / "reference_videos_to_select/magazine edit, motion graphics.MP4"
CURRENT_CUT = REPO / "evaluation-files/test-b/curry/out/cut/curry-cut.mp4"
MEASURED = REPO / "evaluation-files/test-b/curry/out/burst/burst-measured.mp4"
CONTROL = REPO / "evaluation-files/test-b/curry/out/burst/burst-control.mp4"

FPS = 18
START_FRAME = 116
END_FRAME = 146
FRAMES = END_FRAME - START_FRAME + 1  # 31
START_SECONDS = (START_FRAME - 1) / FPS
DURATION_SECONDS = FRAMES / FPS


def require(path: Path) -> None:
    if not path.exists():
        sys.exit(f"missing stimulus: {path}")


def copy(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    print(f"  {dst.name}  <-  {src.relative_to(REPO)}")


def extract_reference_burst(dst: Path) -> None:
    # -ss after -i advances accurately (the file is 24s, decode cost is small).
    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(REFERENCE),
        "-ss",
        f"{START_SECONDS:.6f}",
        "-t",
        f"{DURATION_SECONDS:.6f}",
        "-frames:v",
        str(FRAMES),
        "-an",
        "-c:v",
        "libx264",
        "-crf",
        "16",
        "-pix_fmt",
        "yuv420p",
        "-r",
        str(FPS),
        str(dst),
    ]
    subprocess.run(cmd, check=True)
    print(f"  {dst.name}  <-  reference f{START_FRAME}-{END_FRAME}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", type=int, default=0, help="A/B assignment seed")
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()

    for path in (REFERENCE, CURRENT_CUT, MEASURED, CONTROL):
        require(path)
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg is required to extract the reference burst clip")

    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    print(f"building {out.relative_to(REPO)}")

    copy(REFERENCE, out / "reference-full.mp4")
    copy(CURRENT_CUT, out / "current-cut.mp4")
    extract_reference_burst(out / "ablation-reference-burst.mp4")

    pair = [("measured", MEASURED), ("control", CONTROL)]
    random.Random(args.seed).shuffle(pair)
    labels = ["A", "B"]
    key = {}
    for label, (role, source) in zip(labels, pair):
        key[label] = role
        copy(source, out / f"ablation-{label}.mp4")

    (out / "ablation-key.json").write_text(
        json.dumps(
            {
                "seed": args.seed,
                "key": key,
                "note": "facilitator only; do not show this file to raters",
            },
            indent=2,
        )
        + "\n"
    )
    manifest = {
        "createdFrom": str(REPO),
        "reference": {
            "file": "reference-full.mp4",
            "source": str(REFERENCE.relative_to(REPO)),
            "durationSeconds": 24.277778,
            "audio": True,
        },
        "currentCut": {
            "file": "current-cut.mp4",
            "source": str(CURRENT_CUT.relative_to(REPO)),
            "durationSeconds": 9.0,
            "audio": False,
        },
        "ablation": {
            "referenceBurst": {
                "file": "ablation-reference-burst.mp4",
                "sourceFrames": [START_FRAME, END_FRAME],
                "fps": FPS,
                "frames": FRAMES,
                "startSeconds": round(START_SECONDS, 6),
                "durationSeconds": round(DURATION_SECONDS, 6),
                "audio": False,
            },
            "A": "ablation-A.mp4",
            "B": "ablation-B.mp4",
            "keyFile": "ablation-key.json",
        },
        "forms": {
            "triage": "responses-template.csv",
            "ablation": "ablation-template.csv",
        },
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")

    print("\nkit ready. Copy the two template CSVs into the kit:")
    print(f"  cp {HERE.parent}/responses-template.csv {out}/responses.csv")
    print(f"  cp {HERE.parent}/ablation-template.csv {out}/ablation.csv")
    print("Do not show ablation-key.json to raters.")


if __name__ == "__main__":
    main()
