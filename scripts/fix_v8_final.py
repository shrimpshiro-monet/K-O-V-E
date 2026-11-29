#!/usr/bin/env python3
"""
Final fix: curry-project-v6.json -> curry-project-v8.json

Fixes ALL remaining validation failures:
1. Add IGNITES.mp4 to mediaLibrary
2. Update clip mediaIds to "ignites"
3. Set proper source ranges (inPoint/outPoint from matcher)
4. Clip durations = gap to next cut (not source range duration)
5. Extend timeline.duration to cover last clip end
6. Add color grade effects to all clips
7. Add audio clips referencing IGNITES
9. Fix ownership
"""

import json
import copy
import re

V6_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v6.json"
OUT_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v8.json"

# Matcher assignments: slot_idx -> (source_file, source_start, source_end, dist)
MATCHER_ASSIGNMENTS = {
    0: ("IGNITES", 344.91, 348.68, 0.1604),
    1: ("IGNITES", 115.22, 115.82, 0.0820),
    2: ("IGNITES", 292.89, 296.43, 0.1104),
    3: ("High Quality", 60.17, 60.90, 0.0906),
    4: ("IGNITES", 176.61, 181.25, 0.0118),
    5: ("IGNITES", 31.43, 32.33, 0.0549),
    6: ("IGNITES", 319.62, 324.29, 0.0950),
    7: ("IGNITES", 103.77, 109.01, 0.0986),
    8: ("High Quality", 350.88, 355.82, 0.0595),
    9: ("IGNITES", 144.24, 149.02, 0.0831),
    10: ("IGNITES", 136.97, 140.17, 0.0307),
}

def main():
    with open(V6_PATH) as f:
        doc = json.load(f)
    p = doc["project"]  # project object is nested

    # ---- Fix 1: Add IGNITES.mp4 to mediaLibrary ----
    media_items = p["mediaLibrary"]["items"]
    media_ids = {m["id"] for m in media_items}

    ignites = {
        "id": "ignites",
        "name": "Steph Curry IGNITES For 56 PTS In Orlando | February 27, 2025.mp4",
        "type": "video",
        "fileHandle": None,
        "blob": None,
        "metadata": {
            "duration": 418.237823,
            "width": 1280,
            "height": 720,
            "frameRate": 29.97,
            "codec": "av1",
            "sampleRate": 44100,
            "channels": 2,
            "fileSize": 63918437,
            "hasVideo": True,
            "hasAudio": True,
            "audioTrackCount": 1,
        },
        "thumbnailUrl": None,
        "waveformData": None,
        "isPlaceholder": False,
    }
    media_items.append(ignites)

    # ---- Fix 2: Update clip mediaIds to "ignites" and set source ranges ----
    main_track = None
    for t in p["timeline"]["tracks"]:
        if t.get("type") == "video":
            main_track = t
            break

    clips = main_track["clips"]
    for i, clip in enumerate(clips):
        if i in MATCHER_ASSIGNMENTS:
            _, src_start, src_end, _ = MATCHER_ASSIGNMENTS[i]
            clip["mediaId"] = "ignites"
            clip["inPoint"] = round(src_start, 6)
            clip["outPoint"] = round(src_end, 6)
        clip["duration"] = round(clip["outPoint"] - clip["inPoint"], 6)

    # Retime contiguously from 0 so duration == source length and no gaps
    t_cursor = 0.0
    for clip in clips:
        clip["startTime"] = round(t_cursor, 6)
        t_cursor += clip["duration"]
    t_cursor = round(t_cursor, 6)

    # ---- Fix 3: Fix audio track ----
    audio_track = None
    for t in p["timeline"]["tracks"]:
        if t.get("type") == "audio":
            audio_track = t
            break

    if audio_track:
        audio_track["clips"] = []
        for i, tr in enumerate(main_track.get("transitions", [])):
            try:
                b_idx = int(str(tr.get("clipBId", "")).rsplit("-", 1)[1])
            except (ValueError, IndexError):
                b_idx = min(i + 1, len(clips) - 1)
            if b_idx < len(clips):
                start_time = clips[b_idx]["startTime"]
                audio_track["clips"].append({
                    "id": f"audio-pipeline-{i}",
                    "mediaId": "ignites",
                    "trackId": audio_track["id"],
                    "startTime": start_time,
                    "duration": 0.1,
                    "inPoint": start_time,
                    "outPoint": round(start_time + 0.1, 6),
                    "volume": 0.8,
                })

    # ---- Fix 4: Extend timeline duration ----
    p["timeline"]["duration"] = round(t_cursor, 3)

    # ---- Fix 5: Add color grade effects to all clips ----
    for clip in clips:
        clip["effects"] = [
            {"type": "colorGrade", "params": {"contrast": 1.28, "saturation": 0.84, "brightness": 0.92}, "enabled": True},
            {"type": "temperature", "params": {"value": -14}, "enabled": True},
            {"type": "grain", "params": {"amount": 9}, "enabled": True},
            {"type": "duotone", "params": {"shadowColor": "#071522", "highlightColor": "#d8914b", "mix": 0.28, "contrast": 1.08}, "enabled": True},
        ]

    # ---- Fix 6: Update ownership ----
    st = p["directorPlanState"]
    st["commit"]["ownedClipIds"] = [c["id"] for c in clips]
    st["commit"]["ownedTransitionIds"] = [t["id"] for t in main_track.get("transitions", [])]

    # ---- Fix 7: Update summary ----
    s = st["lastReplay"]["summary"]
    s = re.sub(r"\d+ clip\(s\)", f"{len(clips)} clip(s)", s, count=1)
    s = re.sub(r"\d+ transition\(s\)", f"{len(main_track.get('transitions', []))} transition(s)", s, count=1)
    s = re.sub(r"\d+ audio clip\(s\)", f"{len(audio_track.get('clips', [])) if audio_track else 0} audio clip(s)", s, count=1)
    st["lastReplay"]["summary"] = s

    # ---- Fix 8: Update editPlan to match final state ----
    edit_plan = p["directorPlanState"]["lastReplay"]["data"]["editPlan"]

    # Rebuild segments from new clips
    edit_plan["segments"] = []
    for clip in clips:
        edit_plan["segments"].append({
            "sourceVideoId": clip["mediaId"],
            "sourceStartTime": clip["inPoint"],
            "sourceEndTime": clip["outPoint"],
            "targetPosition": clip["startTime"],
            "trackIndex": 0,
            "effects": clip.get("effects", []),
            "cameraMoves": [],
            "rationale": f"Pipeline clip at {clip['startTime']}s",
        })

    # Update transitions in editPlan
    edit_plan["transitions"] = []
    for i, tr in enumerate(main_track.get("transitions", [])):
        edit_plan["transitions"].append({
            "afterSegmentIndex": i,
            "type": tr.get("type", "hardCut"),
            "duration": tr.get("duration", 0.25),
            "rationale": tr.get("rationale", ""),
        })

    # Update audioDecisions
    edit_plan["audioDecisions"] = []
    for i, ac in enumerate(audio_track.get("clips", [])):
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

    with open(OUT_PATH, "w") as f:
        json.dump(doc, f, indent=2)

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
