#!/usr/bin/env python3
"""
Fix item 1: clip placement with proper source ranges.

All pipeline-injected clips have inPoint=0, outPoint=0.45, duration=0.45 -
they all play the first 0.45s of curry-source, regardless of what the matcher
assigned. This script assigns each clip its matched source range from Gate 1b.

Matcher assignments from Gate 1b (shot_idx -> slot_idx mapping):
  slot 0 @7.107s -> IGNITES [344.91-348.68]
  slot 1 @7.808s -> IGNITES [115.22-115.82]
  slot 2 @8.976s -> IGNITES [292.89-296.43]
  slot 3 @9.042s -> High Quality [60.17-60.90]
  slot 4 @12.579s -> IGNITES [176.61-181.25]
  slot 5 @12.613s -> IGNITES [31.43-32.33]
  slot 6 @12.679s -> IGNITES [319.62-324.29]
  slot 7 @13.714s -> IGNITES [103.77-109.01]
  slot 8 @14.348s -> High Quality [350.88-355.82]
  slot 9 @16.149s -> IGNITES [144.24-149.02]
  slot 10 @16.183s -> IGNITES [136.97-140.17]
"""

import json
import sys

V4_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v4.json"
OUT_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v4_3.json"

# Matcher assignments: slot_idx -> (source_start, source_end, source_file)
MATCHER_ASSIGNMENTS = {
    0: ("IGNITES", 344.91, 348.68),
    1: ("IGNITES", 115.22, 115.82),
    2: ("IGNITES", 292.89, 296.43),
    3: ("High Quality", 60.17, 60.90),
    4: ("IGNITES", 176.61, 181.25),
    5: ("IGNITES", 31.43, 32.33),
    6: ("IGNITES", 319.62, 324.29),
    7: ("IGNITES", 103.77, 109.01),
    8: ("High Quality", 350.88, 355.82),
    9: ("IGNITES", 144.24, 149.02),
    10: ("IGNITES", 136.97, 140.17),
}

def main():
    with open(V4_PATH) as f:
        v4 = json.load(f)

    p = v4["project"]
    tracks = p["timeline"]["tracks"]
    video = [t for t in tracks if t["type"] == "video"]
    main = video[0]  # main track with pipeline clips

    clips = main["clips"]
    print(f"Main track clips: {len(clips)}")

    # Map clips by startTime to slot order (they're already in order)
    clips.sort(key=lambda c: c["startTime"])

    fixed = 0
    for i, clip in enumerate(clips):
        if i >= len(MATCHER_ASSIGNMENTS):
            print(f"  WARNING: clip {clip['id']} at {clip['startTime']} has no matcher assignment")
            continue

        source_file, in_point, out_point = MATCHER_ASSIGNMENTS[i]
        duration = out_point - in_point

        clip["inPoint"] = round(in_point, 3)
        clip["outPoint"] = round(out_point, 3)
        clip["duration"] = round(duration, 3)

        fixed += 1
        print(f"  clip {clip['id']} @{clip['startTime']}s -> source {in_point}-{out_point}s ({duration:.3f}s) [{source_file}]")

    print(f"\nFixed {fixed} clips with proper source ranges.")

    # Fix durations: make sure no clip extends past timeline end
    timeline_duration = p["timeline"]["duration"]
    for clip in main["clips"]:
        end = clip["startTime"] + clip["duration"]
        if end > timeline_duration:
            print(f"  WARNING: clip {clip['id']} ends at {end}s, past timeline duration {timeline_duration}s")

    # Write output
    with open(OUT_PATH, "w") as f:
        json.dump(v4, f, indent=2)

    print(f"\nWritten to {OUT_PATH}")
    print("\nClip schedule:")
    for clip in main["clips"]:
        print(f"  {clip['startTime']:8.3f}s -> source {clip['inPoint']:8.3f}-{clip['outPoint']:8.3f}s  id={clip['id'][:14]}")

if __name__ == "__main__":
    main()
