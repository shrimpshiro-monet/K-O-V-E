#!/usr/bin/env python3
"""
patch_v11.py — build curry-project-v12.json from curry-project-v11.json.

Spec (v12):
  - 576 x 576 (was 576 x 640)
  - 8 footage clips + lead-in, 7 transitions: hardCut everywhere except a
    glitch (whip stand-in) at 7.807808s; no crossfade.
  - flash-white overlays: 1 frame at 8.976s, 3 frames at 12.579s.
  - audio impacts land on surviving cuts: 9.042376, 12.679346, 16.18285s
    (6 audio clips total).
  - B&W grade replaces the teal/amber duotone on the graded footage slots.
  - textClips replaced with the reference's real caption strings (so nothing
    wrong ships; the user can patch exact title/motion cards afterwards).
  - lastReplay.data.editPlan rebuilt to match the 8-clip/7-transition/
    6-audio timeline (was stale: 11 segments, crossfade, duplicate 7.107
    audio, audioCount 0).

The clip map collapses v11's 11 pipeline segments into v12's 7 post-lead
segments. Each surviving clip keeps its own startTime; absorbed cut starts
are NOT re-pointed at, so audio snaps land on survivor_start.
"""
import copy
import json
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "evaluation-files/wow-reviews/curry-hero-montage/curry-project-v11.json"
DST = ROOT / "evaluation-files/wow-reviews/curry-hero-montage/curry-project-v12.json"

# v12 shot boundaries (timeline start -> (duration, source inPoint)).
# lead first, then the 7 surviving segments. Last clip ends at 19.152486.
SHOTS = [
    # (start, duration, sourceIn)
    (0.000000, 7.107107, 32.330000),   # clip-pipeline-lead  (lead-in)
    (7.107107, 0.700701, 344.910000),   # -> glitch at 7.807808
    (7.807808, 1.234568, 115.220000),   # -> hard cut at 9.042376
    (9.042376, 3.636970, 60.170000),    # survivor A -> hard cut at 12.679346
    (12.679346, 1.034368, 319.620000),  # survivor B -> hard cut at 13.713714
    (13.713714, 0.633967, 103.770000),  # -> hard cut at 14.347681
    (14.347681, 1.835169, 350.880000),  # -> hard cut at 16.182850
    (16.182850, 2.969636, 136.970000),  # survivor C -> end 19.152486
]

FLASH_ONE = 8.976      # 1 frame (~1/30s)
FLASH_THREE = 12.579   # 3 frames (~0.1s)

REF_END = 19.152486


def new_id():
    return uuid.uuid4().hex


def base_clip(clip_id, media_id, track_id, start, dur, in_pt, effects):
    return {
        "id": clip_id,
        "mediaId": media_id,
        "trackId": track_id,
        "startTime": round(start, 6),
        "duration": round(dur, 6),
        "inPoint": round(in_pt, 6),
        "outPoint": round(in_pt + dur, 6),
        "transform": {
            "position": {"x": 0, "y": 0},
            "scale": {"x": 1, "y": 1},
            "rotation": 0,
            "anchor": {"x": 0.5, "y": 0.5},
            "opacity": 1,
            "fitMode": "cover",
        },
        "effects": effects,
    }


def grade_effects(bw: bool):
    """The renderer actually applies grayscale/contrast/brightness via CSS;
    colorGrade/duotone/temperature are dropped by VideoEffectsEngine, so the
    only live grade is temperature (-14 -> blue). Use grayscale + contrast +
    brightness to crush to near-monochrome with crushed blacks."""
    if bw:
        return [
            {"id": f"{new_id()}-fx-grayscale", "type": "grayscale",
             "params": {"amount": 1}, "enabled": True},
            {"id": f"{new_id()}-fx-contrast", "type": "contrast",
             "params": {"value": 2.2}, "enabled": True},
            {"id": f"{new_id()}-fx-brightness", "type": "brightness",
             "params": {"value": -50}, "enabled": True},
        ]
    return [
        {"id": f"{new_id()}-fx-colorGrade", "type": "colorGrade",
         "params": {"contrast": 1.28, "saturation": 0.84, "brightness": 0.92},
         "enabled": True},
        {"id": f"{new_id()}-fx-temperature", "type": "temperature",
         "params": {"value": -14}, "enabled": True},
        {"id": f"{new_id()}-fx-grain", "type": "grain",
         "params": {"amount": 9}, "enabled": True},
        {"id": f"{new_id()}-fx-duotone", "type": "duotone",
         "params": {"shadowColor": "#071522", "highlightColor": "#d8914b",
                    "mix": 0.28, "contrast": 1.08}, "enabled": True},
    ]


def text_clip(clip_id, text, start, dur, style, transform, keyframes=None,
              effects=None, animation=None):
    return {
        "id": clip_id,
        "trackId": "text-track-0",
        "startTime": round(start, 6),
        "duration": round(dur, 6),
        "text": text,
        "style": style,
        "transform": transform,
        "animation": animation or {"preset": "none", "params": {}},
        "keyframes": keyframes or [],
        "effects": effects or [],
    }


def main():
    proj = json.loads(SRC.read_text())
    p = proj["project"]

    # --- settings: square 576x576 -------------------------------------------
    p["settings"]["width"] = 576
    p["settings"]["height"] = 576

    # --- media library: ensure flash-white present --------------------------
    ids = {m["id"] for m in p["mediaLibrary"]["items"]}
    if "flash-white" not in ids:
        p["mediaLibrary"]["items"].append({
            "id": "flash-white",
            "name": "White flash frame",
            "type": "image",
            "fileHandle": None,
            "blob": None,
            "metadata": {
                "duration": 0.1, "width": 576, "height": 576,
                "frameRate": 0, "codec": "png", "sampleRate": 0,
                "channels": 0, "fileSize": 2509, "hasVideo": True,
                "hasAudio": False, "isPlaceholder": True,
            },
        })

    video_track = None
    for tr in p["timeline"]["tracks"]:
        if tr["type"] == "video" and tr["name"] == "Video 1":
            video_track = tr
            break
    assert video_track is not None

    # --- rebuild the 8 footage clips ---------------------------------------
    new_clips = []
    for i, (start, dur, in_pt) in enumerate(SHOTS):
        cid = f"clip-pipeline-{i}" if i else "clip-pipeline-lead"
        bw = i > 0  # lead keeps its look; surviving footage gets B&W grade
        new_clips.append(base_clip(
            cid, "ignites", video_track["id"], start, dur, in_pt,
            grade_effects(bw),
        ))
    video_track["clips"] = new_clips

    # --- rebuild the 7 transitions -----------------------------------------
    new_transitions = []
    for i in range(len(SHOTS) - 1):
        a = new_clips[i]["id"]
        b = new_clips[i + 1]["id"]
        at = SHOTS[i][0] + SHOTS[i][1]  # boundary time
        if i == 1:
            ttype = "glitch"  # whip stand-in at 7.807808
        else:
            ttype = "hardCut"
        new_transitions.append({
            "id": f"transition-pipeline-{i}",
            "clipAId": a,
            "clipBId": b,
            "type": ttype,
            "duration": 0.25,
            "params": {},
            "rationale": f"{ttype} at {at:.6f}s",
        })
    video_track["transitions"] = new_transitions

    # --- flash-white overlays on track 0 (topmost, renders over footage) ---
    # getVisibleTrackRenderOrder reverses tracks, so index 0 renders LAST
    # (on top). Track 3 sits BEHIND track 1 footage (v11's black-card holds
    # were invisible for exactly this reason), so flash must ride track 0.
    text_track = p["timeline"]["tracks"][0]
    assert text_track["type"] == "text", text_track["type"]
    one_frame = 1 / 30.0
    three_frame = 3 / 30.0
    flash_clips = [
        base_clip("flash-one", "flash-white", text_track["id"],
                  FLASH_ONE, one_frame, 0.0,
                  [{"id": f"{new_id()}-fx", "type": "brightness",
                    "params": {"value": 0}, "enabled": True}]),
        base_clip("flash-three", "flash-white", text_track["id"],
                  FLASH_THREE, three_frame, 0.0,
                  [{"id": f"{new_id()}-fx", "type": "brightness",
                    "params": {"value": 0}, "enabled": True}]),
    ]
    text_track["clips"] = flash_clips
    text_track["transitions"] = []

    # clear the old black-card holds on track 3 (they never rendered anyway)
    # and drop the stale curry-source clip on track 2 (unused in v12)
    for tr in p["timeline"]["tracks"]:
        if tr["type"] == "video" and tr["name"] == "Video 3":
            tr["clips"] = []
            tr["transitions"] = []
        if tr["type"] == "video" and tr["name"] == "Video 2":
            tr["clips"] = []
            tr["transitions"] = []

    # --- audio impacts on surviving cuts (fixed snaps) ---------------------
    audio_track = None
    for tr in p["timeline"]["tracks"]:
        if tr["type"] == "audio":
            audio_track = tr
            break
    assert audio_track is not None
    # survivor cuts where impacts must land (9.042, 12.679, 16.183) +
    # three more on other surviving cuts = 6 total.
    audio_hits = [
        (7.107107, 3.77),   # lead/first cut
        (9.042376, 7.91),   # survivor A
        (12.679346, 14.18), # survivor B
        (13.713714, 18.85),
        (14.347681, 24.09),
        (16.182850, 33.81), # survivor C
    ]
    new_audio = []
    for i, (t, src_in) in enumerate(audio_hits):
        new_audio.append({
            "id": f"audio-pipeline-{i}",
            "mediaId": "ignites",
            "trackId": audio_track["id"],
            "startTime": round(t, 6),
            "duration": 0.1,
            "inPoint": round(src_in, 6),
            "outPoint": round(src_in + 0.1, 6),
            "transform": {
                "position": {"x": 0, "y": 0}, "scale": {"x": 1, "y": 1},
                "rotation": 0, "anchor": {"x": 0.5, "y": 0.5},
                "opacity": 1, "fitMode": "cover",
            },
            "volume": 0.8,
        })
    audio_track["clips"] = new_audio

    # --- textClips: replace wrong text with reference captions -------------
    # Small white sans w/ black stroke, centered.
    small_caption = {
        "fontFamily": "Arial", "fontSize": 34, "fontWeight": 700,
        "fontStyle": "normal", "color": "#FFFFFF",
        "strokeColor": "#111827", "strokeWidth": 2,
        "textAlign": "center", "verticalAlign": "middle",
        "lineHeight": 1.2, "letterSpacing": 0,
        "shadowColor": "#000000", "shadowBlur": 3, "shadowOffsetY": 2,
    }
    # High-contrast serif, two lines, top center.
    serif_big = {
        "fontFamily": "Georgia", "fontSize": 56, "fontWeight": 700,
        "fontStyle": "normal", "color": "#FFFFFF",
        "strokeColor": "#000000", "strokeWidth": 3,
        "textAlign": "center", "verticalAlign": "middle",
        "lineHeight": 1.1, "letterSpacing": 2,
    }
    # Uppercase serif, top left.
    serif_left = {
        "fontFamily": "Georgia", "fontSize": 24, "fontWeight": 600,
        "fontStyle": "normal", "color": "#FFFFFF",
        "strokeColor": "#000000", "strokeWidth": 2,
        "textAlign": "left", "verticalAlign": "top",
        "lineHeight": 1.3, "letterSpacing": 1,
    }

    p["textClips"] = [
        text_clip("text-caption-hook", "why did bro shoot this \U0001F62D\U0001F64F",
                  0.10, 7.65, small_caption,
                  {"position": {"x": 0.5, "y": 0.90}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1}),
        text_clip("text-name", "STEPHEN\nCURRY", 7.85, 1.10, serif_big,
                  {"position": {"x": 0.5, "y": 0.18}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1}),
        text_clip("text-bio", "Stephen Curry, full name Wardell Stephen Curry II, is a professional basketball player widely regarded as one of the greatest shooters in NBA history. He was born on March 14, 1988, in Akron, Ohio, and is best known for playing for the Golden State Warriors in the NBA.",
                  7.85, 1.10,
                  {**serif_big, "fontSize": 20, "textAlign": "left",
                   "verticalAlign": "top", "lineHeight": 1.4},
                  {"position": {"x": 0.62, "y": 0.20}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.0, "y": 0.0}, "opacity": 1}),
        text_clip("text-im-not", "IM NOT", 10.15, 0.75,
                  {**serif_big, "fontSize": 60},
                  {"position": {"x": 0.5, "y": 0.5}, "scale": {"x": 1, "y": 1},
                   "rotation": 12, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1}),
        text_clip("text-your-average", "YOUR AVERAGE", 10.90, 0.75,
                  {**serif_big, "fontSize": 60},
                  {"position": {"x": 0.5, "y": 0.5}, "scale": {"x": 1, "y": 1},
                   "rotation": -12, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1}),
        text_clip("text-achievements",
                  "NBA CHAMPIONSHIPS: WON FOUR NBA CHAMPIONSHIPS IN 2015, 2017, 2018, AND 2022\n"
                  "NBA MOST VALUABLE PLAYER: WON THE NBA MOST VALUABLE PLAYER AWARD IN 2015 AND 2016\n"
                  "NBA FINALS MVP: WON NBA FINALS MVP AWARD IN 2022\n"
                  "NBA ALL-STAR: SELECTED TO NBA ALL-STAR GAMES IN 2015, 2016, 2017, 2018, 2019, 2021, 2022, 2023, AND 2024\n"
                  "NBA ALL-STAR GAME MVP: WON THE NBA ALL-STAR GAME MVP AWARD IN 2022\n"
                  "OLYMPIC MEDAL: WON GOLD MEDAL IN MEN'S BASKETBALL AT THE 2024 SUMMER OLYMPICS\n"
                  "THREE-POINTERS: HOLDS THE RECORD FOR MOST THREE-POINTERS IN NBA HISTORY\n"
                  "CAREER THREE-POINT PERCENTAGE OF 42.7%",
                  12.6, 1.05, small_caption,
                  {"position": {"x": 0.10, "y": 0.50}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.0, "y": 0.5}, "opacity": 1}),
        text_clip("text-night", "N\nI\nG\nH\nT", 12.6, 1.05,
                  {**serif_big, "fontSize": 46, "textAlign": "center",
                   "verticalAlign": "middle", "lineHeight": 0.9},
                  {"position": {"x": 0.88, "y": 0.5}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1}),
        text_clip("text-impact",
                  "STEPHEN CURRY'S IMPACT ON THE GAME OF BASKETBALL AND THE NBA IS CONSIDERED TRANSFORMATIONAL. HE PLAYED A KEY ROLE IN POPULARIZING THE THREE-POINT SHOT, WHICH HAS FUNDAMENTALLY CHANGED HOW THE GAME IS PLAYED.",
                  14.4, 1.8, serif_left,
                  {"position": {"x": 0.05, "y": 0.08}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.0, "y": 0.0}, "opacity": 1}),
        text_clip("text-azro", "AZRO", 17.4, 1.0,
                  {**serif_big, "fontSize": 56},
                  {"position": {"x": 0.5, "y": 0.5}, "scale": {"x": 1, "y": 1},
                   "rotation": 0, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1}),
    ]

    # --- rebuild lastReplay.data.editPlan to match the real timeline -------
    replay = p["directorPlanState"]["lastReplay"]
    data = replay["data"]
    ep = data["editPlan"]

    ep["segments"] = []
    for i, (start, dur, in_pt) in enumerate(SHOTS):
        ep["segments"].append({
            "sourceVideoId": "ignites",
            "sourceStartTime": round(in_pt, 6),
            "sourceEndTime": round(in_pt + dur, 6),
            "targetPosition": round(start, 6),
            "trackIndex": 0,
            "effects": grade_effects(i > 0),
            "cameraMoves": [],
            "rationale": f"v12 segment {i} at {start:.6f}s",
        })

    ep["transitions"] = []
    for i, tr in enumerate(new_transitions):
        ep["transitions"].append({
            "afterSegmentIndex": i,
            "type": tr["type"],
            "duration": tr["duration"],
            "params": {},
            "rationale": tr["rationale"],
        })

    ep["audioDecisions"] = []
    for i, (t, src_in) in enumerate(audio_hits):
        ep["audioDecisions"].append({
            "type": "sfx",
            "sourceVideoId": "ignites",
            "sourceStartTime": round(src_in, 6),
            "sourceEndTime": round(src_in + 0.1, 6),
            "startTime": round(t, 6),
            "duration": 0.1,
            "volume": 0.8,
            "rationale": f"Impact at surviving cut {t:.6f}s",
        })

    ep["textElements"] = []
    for tc in p["textClips"]:
        ep["textElements"].append({
            "content": tc["text"],
            "style": "title",
            "startTime": tc["startTime"],
            "duration": tc["duration"],
            "position": tc["transform"]["position"],
            "fontFamily": tc["style"]["fontFamily"],
            "fontSize": tc["style"]["fontSize"],
            "color": tc["style"]["color"],
            "animation": tc["animation"]["preset"],
            "animationInSec": 0.2,
            "animationOutSec": 0.2,
            "rationale": "Reference caption",
        })

    ep["metadata"] = {
        "targetDuration": REF_END,
        "targetPlatform": "1:1 social hero montage",
        "genre": "sports-highlight",
        "pacing": "fast",
        "rationale": "8 footage clips, 7 transitions (6 hard + 1 glitch), "
                     "2 flash overlays, B&W grade, 6 audio impacts.",
    }

    data["clipIds"] = [c["id"] for c in new_clips]
    data["transitionCount"] = len(new_transitions)
    data["audioCount"] = len(new_audio)
    data["revision"] = 2
    data["mode"] = "v12-patch"
    data["baseRevision"] = 1

    p["timeline"]["duration"] = REF_END
    p["modifiedAt"] = int(__import__("time").time() * 1000)

    DST.write_text(json.dumps(proj, indent=2) + "\n")
    print(f"wrote {DST}")
    print(f"  clips={len(new_clips)} transitions={len(new_transitions)} "
          f"audio={len(new_audio)} text={len(p['textClips'])}")
    print(f"  transitions: {[t['type'] for t in new_transitions]}")
    print(f"  audio hits: {[round(a['startTime'], 4) for a in new_audio]}")


if __name__ == "__main__":
    main()
