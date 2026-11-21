#!/usr/bin/env python3
"""Add the generator's schedule field to burst DNA /4.

`sourceFrames` stays the measured reference instant. `targetFrame` is the same
number by default, and is the only field G3 changes when it retimes one event.
The split keeps "what the reference did" separate from "where this timeline puts
it", which is the whole point of an authored target.

Transition phases get their own targetFrame for the same reason.

Writes dna/burst-events-final.json in place.
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DNA = ROOT / "evaluation-files/test-b/motion/dna/burst-events-final.json"


def main() -> None:
    dna = json.loads(DNA.read_text())
    if dna.get("schema") != "kove.test-b.burst-events/4":
        raise SystemExit(f"expected /4 input, got {dna.get('schema')}")

    for event in dna["events"]:
        first = event["sourceFrames"][0]
        event["targetFrame"] = first
        for phase in event.get("phases", []):
            phase["targetFrame"] = phase["frame"]

    dna["generator"]["scheduleField"] = "targetFrame"
    dna["generator"]["scheduleMapping"] = (
        "targetFrame defaults to the measured sourceFrame; changing it is authored"
    )
    DNA.write_text(json.dumps(dna, indent=2) + "\n")

    print(f"wrote {DNA.relative_to(ROOT)}")
    print("event  source  target")
    for event in dna["events"]:
        print(f"{event['id']}  {event['sourceFrames'][0]:5d}  {event['targetFrame']:6d}")


if __name__ == "__main__":
    main()
