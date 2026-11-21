#!/usr/bin/env python3
"""Merge the frozen burst events into the event unit the user specified.

PRE-REGISTERED (commit BEFORE run; data transform, no new thresholds):

  - A blank followed by a cut two frames later is ONE transition through the
    blank, not two events. Applied to (144 black, 146 Yamal) and
    (223 light blank, 225 new page).
  - The tail pair (303 bright, 304 dark) is ONE exit event, not two flashes.
  - Every measured instant is preserved as a phase inside its event.
  - Kinds remain measured; target frames remain authored (this file has no
    target-frame mapping — that belongs to the generator).

Produces schema kove.test-b.burst-events/3, superseding /2 (a3fb6bb4).
Prints both counts: events-as-transitions and frames-as-kinds.
"""
import json

SRC = "evaluation-files/test-b/motion/dna/burst-events-final.json"


def main():
    data = json.load(open(SRC))
    events = data["events"]

    # Index by first source frame for the merges.
    by_first = {e["sourceFrames"][0]: e for e in events}
    used = set()
    merged = []

    for event in events:
        first = event["sourceFrames"][0]
        if first in used:
            continue

        blank = event["kind"] == "blank"
        nxt = by_first.get(first + 2) if blank else None
        if blank and nxt and nxt["kind"] == "cut":
            merged.append({
                "id": event["id"],
                "kind": "transition",
                "via": "black" if first == 144 else "light-blank",
                "phases": [
                    {"kind": "blank", "frame": first, "origin": "measured"},
                    {"kind": "cut", "frame": nxt["sourceFrames"][0], "origin": "measured"},
                ],
                "sourceFrames": [first, nxt["sourceFrames"][0]],
                "sourceSeconds": event["sourceSeconds"],
                "origin": "measured",
                "targetOrigin": "authored",
                "note": "blank then permanent image change: one transition, two measured instants",
            })
            used.add(first)
            used.add(nxt["sourceFrames"][0])
            continue

        if event["kind"] == "flash" and event["sourceFrames"] == [303]:
            nxt = by_first.get(304)
            if nxt and nxt["kind"] == "flash":
                merged.append({
                    "id": event["id"],
                    "kind": "exit",
                    "phases": [
                        {"kind": "flash", "frame": 303, "origin": "measured"},
                        {"kind": "dark", "frame": 304, "origin": "measured"},
                    ],
                    "sourceFrames": [303, 304],
                    "sourceSeconds": event["sourceSeconds"],
                    "origin": "measured",
                    "targetOrigin": "authored",
                    "note": "platform-tail exit: bright frame then collapse to dark; not part of the edit",
                })
                used.add(303)
                used.add(304)
                continue

        used.add(first)
        merged.append(event)

    by_kind = {}
    for e in merged:
        by_kind[e["kind"]] = by_kind.get(e["kind"], 0) + 1

    def kind_count(event):
        # A transition/exit has one phase per measured kind; every other event
        # is one kind regardless of how many frames its run covers.
        return len(event["phases"]) if "phases" in event else 1

    burst = [e for e in merged if 116 <= e["sourceFrames"][0] <= 146]
    burst_kinds = sum(kind_count(e) for e in burst)
    all_kinds = sum(kind_count(e) for e in merged)
    source_frames = sum(len(e["sourceFrames"]) for e in merged)

    out = {
        "schema": "kove.test-b.burst-events/3",
        "supersedes": "kove.test-b.burst-events/2",
        "corrections": [
            "144 blank + 146 cut merged into one transition through black",
            "223 blank + 225 cut merged into one transition through a light blank",
            "303/304 merged into one exit event, outside the edit",
        ],
        "thresholds": data.get("thresholds", {}),
        "counts": {
            "events": len(merged),
            "kinds": all_kinds,
            "sourceFrames": source_frames,
            "byKind": by_kind,
            "burstWindow116to146": {
                "eventsAsTransitions": len(burst),
                "kinds": burst_kinds,
                "sourceFrames": sum(len(e["sourceFrames"]) for e in burst),
            },
        },
        "events": merged,
        "dropped": data.get("dropped", []),
    }

    with open(SRC, "w") as f:
        json.dump(out, f, indent=2)

    print(f"wrote {SRC}")
    print(f"events-as-transitions: {len(merged)}")
    print(f"kinds: {all_kinds}")
    print(f"source frames represented: {source_frames}")
    print(f"by event kind: {by_kind}")
    print(f"burst f116-f146: {len(burst)} events / {burst_kinds} kinds / "
          f"{out['counts']['burstWindow116to146']['sourceFrames']} source frames")
    for e in merged:
        print(f"  {e['id']} {e['kind']:10s} frames={e['sourceFrames']}")


if __name__ == "__main__":
    main()
