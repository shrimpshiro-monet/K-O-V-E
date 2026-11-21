#!/usr/bin/env python3
"""Promote the frozen burst event list from schema /3 to /4.

The /3 list merged events correctly but carried three errors that matter to the
generator:

1. bf02 was described as a "flip run [131..134]". Only 131 and 133 are plates;
   132 and 134 are normal-page returns (same(n, n-2) ~= 22).
2. bf16's exit stopped at 304 and was labelled "outside the edit". Frames
   303-305 are the edit's ending (flash, collapse, dark hold). Only the platform
   black hold / TikTok card from about 325 is outside.
3. The burst window had no explicit start or plate/return list, so a generator
   could not express burst instants relative to the burst start.

/4 stores the four plates explicitly (116 dark, 131/133/142 inverted), their
returns (117/132/134/143), the inferred hold frames inside the two blank+cut
transitions (145, 224), and the three-frame exit (303, 304, 305). It also tags
the unmeasured "WHATS WHATS UP!! UP!!" text echo as authored.

Luma is measured with the same ffmpeg gray decode used by the generator gates,
so the stored range agrees with the plate-luma gate (n=4, one reference).

Writes dna/burst-events-final.json in place.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
DNA = ROOT / "evaluation-files/test-b/motion/dna/burst-events-final.json"
NATIVE = ROOT / "evaluation-files/test-b/motion/out/native"

PLATES = [
    {"frame": 116, "polarity": "dark", "returnFrame": 117, "note": "slope -0.24; dark/bright, not inverted"},
    {"frame": 131, "polarity": "inverted", "returnFrame": 132},
    {"frame": 133, "polarity": "inverted", "returnFrame": 134},
    {"frame": 142, "polarity": "inverted", "returnFrame": 143},
]


def gray_stats(frame: int) -> tuple[float, float]:
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error",
        "-i", str(NATIVE / f"{frame:04d}.png"),
        "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ])
    data = np.frombuffer(raw, dtype=np.uint8).astype(np.float64)
    return float(data.mean()), float(data.std())


def main() -> None:
    dna = json.loads(DNA.read_text())
    if dna.get("schema") != "kove.test-b.burst-events/3":
        raise SystemExit(f"expected /3 input, got {dna.get('schema')}")

    by_id = {event["id"]: event for event in dna["events"]}

    by_id["bf01"]["note"] = (
        "frame 116 is a dark plate (affine slope -0.24), not an inverted pair; "
        "117 is the normal-page return"
    )
    by_id["bf01"]["plates"] = [116]
    by_id["bf01"]["returns"] = [117]

    by_id["bf02"]["note"] = (
        "two one-frame plates at 131 and 133; 132 and 134 are normal-page returns, "
        "not a four-frame flip run"
    )
    by_id["bf02"]["plates"] = [131, 133]
    by_id["bf02"]["returns"] = [132, 134]

    by_id["bf03"]["plates"] = [142]
    by_id["bf03"]["returns"] = [143]

    by_id["bf04"]["holdFrames"] = [145]
    by_id["bf04"]["holdOrigin"] = "inferred"
    by_id["bf09"]["holdFrames"] = [224]
    by_id["bf09"]["holdOrigin"] = "inferred"

    exit_event = by_id["bf16"]
    exit_event["sourceFrames"] = [303, 304, 305]
    exit_event["phases"] = [
        {"kind": "flash", "frame": 303, "origin": "measured"},
        {"kind": "dark", "frame": 304, "origin": "measured"},
        {"kind": "dark", "frame": 305, "origin": "measured"},
    ]
    exit_event["note"] = (
        "edit ending: flash then collapse to dark, frames 303-305. Only the "
        "platform black hold / TikTok card from about 325 is outside the edit"
    )

    # Burst instants are stored both as absolute source frames and as offsets
    # from f116, so a generator can hold the burst's internal rhythm without
    # re-deriving it from seconds.
    burst_start = 116
    burst_ids = ["bf01", "bf02", "bf03", "bf04"]
    for event_id in burst_ids:
        event = by_id[event_id]
        event["burstOffsetFrames"] = [frame - burst_start for frame in event["sourceFrames"]]

    plate_rows = []
    for row in PLATES:
        mean, std = gray_stats(row["frame"])
        plate_rows.append({
            **row,
            "origin": "measured",
            "luma": {"mean": round(mean, 2), "std": round(std, 2)},
        })

    source_frame_count = sum(len(event["sourceFrames"]) for event in dna["events"])
    if source_frame_count != 24:
        raise SystemExit(f"source-frame count drifted: {source_frame_count} != 24")

    dna["schema"] = "kove.test-b.burst-events/4"
    dna["supersedes"] = "kove.test-b.burst-events/3"
    dna["corrections"] = [
        "bf02 is two plates (131, 133) with returns (132, 134), not a four-frame flip run",
        "303-305 are one exit event at the edit's ending; the platform tail from ~325 is outside",
        "plate frames stored explicitly: 116 dark, 131/133/142 inverted",
        "burst instants stored relative to burst start f116",
        "text echo tagged authored because offset/opacity/frames are unmeasured",
    ]
    dna["thresholds"]["blindAgreement"] = "13/15 family (11/15 strict); extractor unvalidated"
    dna["counts"]["sourceFrames"] = source_frame_count
    dna["counts"]["burstWindow116to146"]["sourceFrames"] = sum(
        len(by_id[event_id]["sourceFrames"]) for event_id in burst_ids
    )

    dna["generator"] = {
        "timebaseFps": 18,
        "editWindowFrames": [1, 305],
        "durationSeconds": round(304 / 18, 4),
        "burstStartFrame": burst_start,
        "holdCompression": "none",
        "holdCompressionOrigin": "authored",
        "note": (
            "target is the source edit window 1..305, so no hold compression is "
            "applied; if a shorter master is requested, only holds may be "
            "compressed and the compression table is authored"
        ),
    }
    dna["plateFrames"] = plate_rows
    dna["plateLumaRange"] = {
        "mean": [15, 37],
        "std": [38, 59],
        "n": 4,
        "source": "one reference; range is descriptive, not a fitted tolerance",
    }
    dna["unmeasuredElements"] = [
        {
            "id": "text-echo",
            "text": "WHATS WHATS UP!! UP!!",
            "origin": "authored",
            "note": (
                "offset, opacity and frame count are unmeasured; do not carry "
                "origin: measured for this element"
            ),
        }
    ]

    DNA.write_text(json.dumps(dna, indent=2) + "\n")
    print(f"wrote {DNA.relative_to(ROOT)}")
    print(f"schema {dna['schema']}  events {dna['counts']['events']}  "
          f"kinds {dna['counts']['kinds']}  source frames {source_frame_count}")
    for row in plate_rows:
        print(f"  plate f{row['frame']}: {row['polarity']:<8} luma mean {row['luma']['mean']:.2f} "
              f"std {row['luma']['std']:.2f}  return f{row['returnFrame']}")
    print(f"  exit frames {exit_event['sourceFrames']}")


if __name__ == "__main__":
    main()
