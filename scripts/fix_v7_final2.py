#!/usr/bin/env python3
"""
Final fix: curry-project-v7.json -> curry-project-v8.json

Fix remaining issue: outPoint should equal inPoint + duration for each clip.
Also fix transition durations that exceed adjacent clip duration.
"""

import json
import copy

V7_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v7.json"
OUT_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v8.json"

def main():
    with open(V7_PATH) as f:
        data = json.load(f)

    p = data["project"]

    # Fix clip outPoint: outPoint = inPoint + duration
    video_track = None
    for t in p["timeline"]["tracks"]:
        if t.get("type") == "video":
            main_track = t
            break

    clips = main_track["clips"]
    for clip in clips:
        clip["outPoint"] = round(clip["inPoint"] + clip["duration"], 6)

    # Fix transition durations
    for tr in main_track.get("transitions", []):
        ai = tr.get("afterSegmentIndex", 0)
        if ai < len(clips) - 1:
            clip_a_dur = clips[ai]["duration"]
            clip_b_dur = clips[ai + 1]["duration"]
            max_dur = min(clip_a_dur, clip_b_dur)
            tr["duration"] = round(min(tr.get("duration", 0.25), max_dur), 6)

    # Fix timeline duration
    max_end = max(c["startTime"] + c["duration"] for c in clips)
    p["timeline"]["duration"] = round(max_end, 3)

    with open(OUT_PATH, "w") as f:
        json.dump(data, f, indent=2)

    print(f"v8 written to {OUT_PATH}")
    print(f"\n=== FINAL CLIP SCHEDULE ===")
    for i, clip in enumerate(clips):
        dur = clip["duration"]
        print(f"  slot {i:2d} @{clip['startTime']:8.3f}s -> source {clip['inPoint']:8.3f}-{clip['outPoint']:8.3f}s (dur={dur:.3f}) media={clip['mediaId'][:8]}...")
    
    print(f"\nTimeline duration: {p['timeline']['duration']}")
    print(f"Transitions: {len(main_track.get('transitions', []))}")
    for tr in main_track.get("transitions", []):
        print(f"  {tr['id']}: {tr['type']} {tr['duration']}s")

if __name__ == "__main__":
    main()
