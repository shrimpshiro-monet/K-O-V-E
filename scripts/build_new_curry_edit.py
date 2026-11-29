#!/usr/bin/env python3
"""
build_new_curry_edit.py — author a brand-new Stephen Curry edit from
multiple source videos (reference as inspiration, not a replica of v12).

Sources used (all real Curry footage on disk):
  ignites      — Steph Curry IGNITES 56 PTS (418s, 1280x720, 29.97fps)
  curry-clips  — High Quality Steph Curry Clips 2024-25 (72s, 1280x720, 30fps)
  curry-handoff— generator-v2 (9.6s, 1024x576, 18fps)

Output: evaluation-files/wow-reviews/curry-project-new.json
"""
import copy
import json
import os
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
V12 = ROOT / "evaluation-files/wow-reviews/curry-hero-montage/curry-project-v12.json"
DST = ROOT / "evaluation-files/wow-reviews/curry-hero-montage/curry-project-new.json"

MEDIA = {
    "ignites": ROOT / "evaluation-files/Steph Curry IGNITES For 56 PTS In Orlando | February 27, 2025.mp4",
    "curry-clips": ROOT / "evaluation-files/High Quality Steph Curry Clips for Edits! (2024-25).mp4",
    "flash-white": ROOT / "evaluation-files/wow-reviews/curry-hero-montage/white-flash.png",
}

def media_item(mid, path):
    st = os.path.getsize(path)
    return {
        "id": mid,
        "name": path.name,
        "type": "video" if path.suffix == ".mp4" else "image",
        "fileHandle": None,
        "blob": None,
        "metadata": {
            "duration": {"ignites": 418.237823, "curry-clips": 72.827891,
                         "curry-handoff": 9.611111, "flash-white": 0.1}[mid],
            "width": {"ignites": 1280, "curry-clips": 1280,
                      "curry-handoff": 1024, "flash-white": 576}[mid],
            "height": {"ignites": 720, "curry-clips": 720,
                       "curry-handoff": 576, "flash-white": 576}[mid],
            "frameRate": {"ignites": 29.97, "curry-clips": 30,
                          "curry-handoff": 18, "flash-white": 0}[mid],
            "codec": "h264" if path.suffix == ".mp4" else "png",
            "sampleRate": 44100 if path.suffix == ".mp4" else 0,
            "channels": 2 if path.suffix == ".mp4" else 0,
            "fileSize": st, "hasVideo": True,
            "hasAudio": path.suffix == ".mp4", "isPlaceholder": False,
        },
        "thumbnailUrl": None,
        "waveformData": None,
    }

def new_id():
    return uuid.uuid4().hex

def base_clip(clip_id, media_id, track_id, start, dur, in_pt, effects):
    return {
        "id": clip_id, "mediaId": media_id, "trackId": track_id,
        "startTime": round(start, 6), "duration": round(dur, 6),
        "inPoint": round(in_pt, 6), "outPoint": round(in_pt + dur, 6),
        "transform": {"position": {"x": 0, "y": 0}, "scale": {"x": 1, "y": 1},
                      "rotation": 0, "anchor": {"x": 0.5, "y": 0.5},
                      "opacity": 1, "fitMode": "cover"},
        "effects": effects,
    }

def text_clip(clip_id, text, start, dur, style, transform,
              animation=None, effects=None):
    return {
        "id": clip_id, "trackId": "text-track-0",
        "startTime": round(start, 6), "duration": round(dur, 6),
        "text": text, "style": style, "transform": transform,
        "animation": animation or {"preset": "none", "params": {}},
        "keyframes": [], "effects": effects or [],
    }

def main():
    proj = json.loads(V12.read_text())
    p = proj["project"]

    p["name"] = "Curry — New Reference Edit"
    p["settings"] = {"width": 576, "height": 576, "frameRate": 30,
                     "sampleRate": 48000, "channels": 2}

    # --- media library: the multiple Curry reference sources ---------------
    p["mediaLibrary"] = {"items": [media_item(m, path)
                                   for m, path in MEDIA.items()]}

    # --- timeline: brand-new cut list --------------------------------------
    video_track = None
    for tr in p["timeline"]["tracks"]:
        if tr["type"] == "video" and tr["name"] == "Video 1":
            video_track = tr
            break
    assert video_track is not None

    # Each clip: (media_id, duration, source_in_point)
    SHOTS = [
        ("ignites",      3.5, 110.0),   # lead — Curry handling
        ("curry-clips",  2.5, 12.0),    # B-roll splash
        ("ignites",      3.0, 260.0),    # back to main game footage
        ("ignites",      2.5, 400.0),    # closing run
    ]
    new_clips = []
    cursor = 0.0
    for i, (mid, dur, in_pt) in enumerate(SHOTS):
        cid = f"clip-new-{i}"
        new_clips.append(base_clip(
            cid, mid, video_track["id"], cursor, dur, in_pt,
            [{"id": f"{new_id()}-fx-contrast", "type": "contrast",
              "params": {"value": 1.15}, "enabled": True},
             {"id": f"{new_id()}-fx-saturation", "type": "saturation",
              "params": {"value": 0.9}, "enabled": True}]),
        )
        cursor += dur

    new_transitions = []
    for i in range(len(new_clips) - 1):
        ttype = "glitch" if i == 2 else "hardCut"
        new_transitions.append({
            "id": f"transition-new-{i}",
            "clipAId": new_clips[i]["id"],
            "clipBId": new_clips[i + 1]["id"],
            "type": ttype, "duration": 0.25, "params": {},
            "rationale": f"{ttype} between segment {i} and {i+1}",
        })
    video_track["clips"] = new_clips
    video_track["transitions"] = new_transitions

    # clear every other track
    for tr in p["timeline"]["tracks"]:
        if tr is not video_track:
            tr["clips"] = []
            tr["transitions"] = []

    # --- flash on text track (topmost renders last/on top) -----------------
    text_track = p["timeline"]["tracks"][0]
    assert text_track["type"] == "text"
    one_frame = 1 / 30.0
    text_track["clips"] = [
        base_clip("flash-new", "flash-white", text_track["id"], 7.0, one_frame, 0.0, []),
    ]
    text_track["transitions"] = []

    # --- text cards --------------------------------------------------------
    title_style = {"fontFamily": "Georgia", "fontSize": 48, "fontWeight": 700,
                   "fontStyle": "normal", "color": "#FFFFFF",
                   "strokeColor": "#111827", "strokeWidth": 3,
                   "textAlign": "center", "verticalAlign": "middle",
                   "lineHeight": 1.1, "letterSpacing": 2}
    cap_style = {"fontFamily": "Arial", "fontSize": 30, "fontWeight": 700,
                 "fontStyle": "normal", "color": "#FFFFFF",
                 "strokeColor": "#111827", "strokeWidth": 2,
                 "textAlign": "center", "verticalAlign": "middle",
                 "lineHeight": 1.2, "letterSpacing": 0}
    t = cursor  # end of footage ~13.5
    p["textClips"] = [
        text_clip("text-new-title", "THE CURRY\nEDIT", 0.3, 2.6, title_style,
                  {"position": {"x": 0.5, "y": 0.18}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1}),
        text_clip("text-new-caption", "handles, range, and the flick", 3.2, 2.4,
                  cap_style,
                  {"position": {"x": 0.5, "y": 0.86}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1}),
        text_clip("text-new-end", "AZRO", t - 1.2, 1.2, title_style,
                  {"position": {"x": 0.5, "y": 0.5}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1}),
    ]

    # --- reset director replay state (fresh edit) --------------------------
    p["directorPlanState"] = {
        "revision": 0,
        "commit": None,
        "lastReplay": None,
    }
    p["motionCompositions"] = []
    p["motionInstances"] = []
    p["generatedShaders"] = []

    p["timeline"]["duration"] = round(cursor, 6)
    p["modifiedAt"] = int(__import__("time").time() * 1000)

    DST.write_text(json.dumps(proj, indent=2) + "\n")
    print(f"wrote {DST}")
    print(f"  clips={len(new_clips)} transitions={len(new_transitions)} "
          f"duration={cursor:.3f}s sources={list(MEDIA)}")


if __name__ == "__main__":
    main()
