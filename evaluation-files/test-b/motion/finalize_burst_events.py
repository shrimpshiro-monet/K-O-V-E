#!/usr/bin/env python3
"""Final burst event list — frozen after blind visual labelling of held-out set.

Pre-registered rule (commit BEFORE run):
  - Use the blind visual labels (from heldout-crops.png) for the 15 held-out
    candidates and the calibrated labels for the 10 burst candidates.
  - Drop candidates labelled no-cut (f285 wipe-completing, f300 e17 hold).
  - flash frames [303,304] = one flash event (not a flip_run).
  - Split provenance: instants measured; target frames authored.
  - Replace flashColors black/white with polarity kind:
      flip_run -> "flip"  (dark/bright alternation on one page)
      blank    -> "blank"   (f223 light field, f302 black, f144 black)
      flash    -> "flash"   (f303-304 bright square)

Writes dna/burst-events-final.json.
"""
import json

# Blind labels from heldout-crops.png (15 held-out) + calibrated burst labels.
# Each: frame(s), kind. Burst candidates 116..146 were labelled by the affine +
# return-test calibration; held-out 15 by eye, blind to the rule.
EVENTS = [
    (10, "cut"),
    (116, "flip"), (117, "flip"),          # f116 weak (slope -0.24), f117 return
    (131, "flip"), (132, "flip"), (133, "flip"), (134, "flip"),
    (142, "flip"), (143, "flip"),
    (144, "blank"),
    (146, "cut"),                           # cut to Yamal card
    (167, "cut"), (180, "cut"), (196, "cut"),
    (223, "blank"), (225, "cut"),
    (241, "cut"), (257, "cut"), (259, "cut"),
    (299, "cut"),                           # 285,300 dropped (motion/hold)
    (302, "blank"),
    (303, "flash"), (304, "flash"),
]

# Group consecutive same-kind flips into one flip event.
def main():
    grouped: list[dict] = []
    for frame, kind in EVENTS:
        if kind == "flip" and grouped and grouped[-1]["kind"] == "flip" and frame - grouped[-1]["frames"][-1] <= 1:
            grouped[-1]["frames"].append(frame)
        else:
            grouped.append({"kind": kind, "frames": [frame]})

    out = []
    for i, g in enumerate(grouped):
        f0 = g["frames"][0]
        out.append({
            "id": f"bf{i:02d}",
            "kind": g["kind"],
            "sourceFrames": g["frames"],
            "sourceSeconds": round((f0 - 1) / 18, 4),
            "origin": "measured",              # instants + kind from scan/crops
            "targetOrigin": "authored",        # any target-frame mapping authored
            "note": {
                "flip": "dark/bright alternation on one page (not white/black)",
                "blank": "flat field (f223 light 224/213/224 BGR; f144/f302 black)",
                "flash": "bright square on black",
                "cut": "permanent image change",
            }[g["kind"]],
        })

    payload = {
        "schema": "kove.test-b.burst-events/2",
        "thresholds": {"returnRatio": 0.30, "blankStd": 15.0, "blindAgreement": "10/15 held-out"},
        "counts": {"events": len(out), "fromCandidates": 25,
                   "byKind": {k: sum(1 for e in out if e["kind"] == k) for k in ("flip","blank","flash","cut")}},
        "events": out,
        "dropped": [285, 300],
    }
    path = "evaluation-files/test-b/motion/dna/burst-events-final.json"
    with open(path, "w") as f:
        json.dump(payload, f, indent=2)
    print(f"wrote {path}: {len(out)} events from 25 candidates")
    print("by kind:", payload["counts"]["byKind"])
    for e in out:
        print(f"  {e['id']} {e['kind']:6s} frames={e['sourceFrames']}")

if __name__ == "__main__":
    main()
