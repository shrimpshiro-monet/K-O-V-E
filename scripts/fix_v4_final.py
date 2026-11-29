#!/usr/bin/env python3
"""
Fix v5.json: correct transition types and clean up duplicated transitions on non-main tracks.
"""

import json
from collections import Counter
import re

V4_4_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v5.json"
OUT_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v5.json"

with open(V4_4_PATH) as f:
    v4 = json.load(f)

p = v4["project"]
tracks = p["timeline"]["tracks"]
video = [t for t in tracks if t["type"] == "video"]
audio = [t for t in tracks if t["type"] == "audio"]
main = video[0]  # main track with 11 pipeline clips
log = []

# Build new transitions: hardCut×6, glitch×2, crossfade×3 = 11 total
clips = main["clips"]
print(f"Main track clips: {len(clips)}")

# Build new transitions: hardCut×6, glitch×2, crossfade×3 = 11 total
new_transitions = []
type_cycle = ["hardCut"] * 6 + ["glitch"] * 2 + ["crossfade"] * 3
for i, tr_type in enumerate(type_cycle):
    if i < len(clips) - 1:
        new_transitions.append({
            "id": f"transition-pipeline-{i}",
            "clipAId": clips[i]["id"],
            "clipBId": clips[i + 1]["id"],
            "type": tr_type,
            "duration": 0.25,
            "params": {},
            "rationale": f"Transition after segment {i} at {clips[i]['startTime']}s",
        })

main["transitions"] = new_transitions
print(f"Main track transitions: {len(new_transitions)} types={dict(Counter(t['type'] for t in new_transitions))}")

# Clear transitions from non-main video tracks
for t in video:
    if t["id"] != main["id"]:
        before = len(t["transitions"])
        t["transitions"] = []
        log.append(f"{t['id'][:14]} transitions {before} -> 0")

# Update audio track - dedupe
audio_track = audio[0]
audio_clips = audio_track["clips"]
seen_onsets = {}
deduped = []
for ac in audio_clips:
    k = (round(ac["startTime"], 6), round(ac["inPoint"], 6), round(ac["duration"], 6))
    if k in seen_onsets:
        continue
    seen_onsets[k] = ac
    deduped.append(ac)
audio_track["clips"] = deduped
print(f"Audio clips: {len(audio_clips)} -> {len(deduped)}")

# Update editPlan in lastReplay.data
edit_plan = p["directorPlanState"]["lastReplay"]["data"]["editPlan"]

# Update segments with proper source ranges
new_segments = []
for i, clip in enumerate(clips):
    new_segments.append({
        "sourceVideoId": clip["mediaId"],
        "sourceStartTime": clip["inPoint"],
        "sourceEndTime": clip["outPoint"],
        "targetPosition": clip["startTime"],
        "trackIndex": 0,
        "effects": clip.get("effects", []),
        "cameraMoves": [],
        "rationale": f"Pipeline clip at {clip['startTime']}s source={clip['inPoint']}-{clip['outPoint']}",
    })
edit_plan["segments"] = new_segments

# Update transitions in editPlan
edit_plan["transitions"] = []
for i, tr in enumerate(new_transitions):
    edit_plan["transitions"].append({
        "afterSegmentIndex": i,
        "type": tr["type"],
        "duration": tr.get("duration", 0.25),
        "rationale": tr.get("rationale", ""),
    })

# Update audioDecisions
edit_plan["audioDecisions"] = []
for i, ac in enumerate(deduped):
    edit_plan["audioDecisions"].append({
        "type": "sfx",
        "sourceVideoId": ac["mediaId"],
        "sourceStartTime": ac["inPoint"],
        "sourceEndTime": ac["outPoint"],
        "startTime": ac["startTime"],
        "duration": ac["duration"],
        "volume": ac.get("volume", 0.8),
        "rationale": f"Impact at reference onset {ac['startTime']}s",
    })

# Update ownership
st = p["directorPlanState"]
st["commit"]["ownedClipIds"] = [c["id"] for c in clips]
st["commit"]["ownedTransitionIds"] = [t["id"] for t in new_transitions]

# Update summary
s = st["lastReplay"]["summary"]
s = re.sub(r"\d+ clip\(s\)", f"{len(clips)} clip(s)", s, count=1)
s = re.sub(r"\d+ transition\(s\)", f"{len(new_transitions)} transition(s)", s, count=1)
s = re.sub(r"\d+ audio clip\(s\)", f"{len(deduped)} audio clip(s)", s, count=1)
st["lastReplay"]["summary"] = s

print(f"\nFinal state:")
print(f"  Segments: {len(edit_plan['segments'])}")
print(f"  Transitions: {len(edit_plan['transitions'])}")
print(f"  Audio decisions: {len(edit_plan['audioDecisions'])}")
print(f"  lastReplay.key: {st['lastReplay']['key']}")

with open(OUT_PATH, "w") as f:
    json.dump(v4, f, indent=2)
print(f"\nv5 written to {OUT_PATH}")
