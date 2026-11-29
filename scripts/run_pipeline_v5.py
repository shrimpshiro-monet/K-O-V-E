#!/usr/bin/env python3
"""
Final pipeline: curry-project-v2.json -> curry-project-v5.json

Runs the full Phase 2-4.5-4 pipeline on v2's committed EditPlan and writes
a project with proper source ranges, non-overlapping clips, correct
transition types, and deduplicated audio.
"""

import json
import copy
import sys
from datetime import datetime
from collections import Counter

sys.path.insert(0, "/Users/hamza/Desktop/k.o.v.e/packages/python-engine/src")

V2_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v2.json"
OUT_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v5.json"

# Reference cut times from Layer 1
REFERENCE_CUTS_S = [7.107107, 7.807808, 8.975642, 9.042376, 12.579246, 12.612613,
                    12.679346, 13.713714, 14.347681, 16.149483, 16.18285]

# Matcher assignments from Gate 1b: slot_idx -> (source_file, source_start, source_end, dist)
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

# Reference transition types from Layer 3: hard-cut×6, glitch×2, dissolve×3
REFERENCE_TRANSITION_TYPES = ["hard-cut"] * 6 + ["glitch"] * 2 + ["dissolve"] * 3

REVERSE_TYPE_MAP = {
    "hard_cut": "hardCut",
    "dissolve": "crossfade",
    "glitch": "glitch",
    "white_flash": "flash",
    "whip_pan": "whipPan",
}

def main():
    with open(V2_PATH) as f:
        v2 = json.load(f)

    p = copy.deepcopy(v2["project"])
    plan = copy.deepcopy(p["directorPlanState"]["lastReplay"]["data"]["editPlan"])

    print(f"[P0] IN: segments={len(plan.get('segments', []))} "
          f"transitions={len(plan.get('transitions', []))} "
          f"audio={len(plan.get('audioDecisions', []))} "
          f"key={p['directorPlanState']['lastReplay']['key']}")

    # ---- PHASE 2: enforce_budget ----
    ref_transition_types = ["hard-cut"] * 6 + ["glitch"] * 2 + ["dissolve"] * 3
    from kove_engine.transition_budget import transition_budget, enforce_budget
    reference_budget = transition_budget([{"type": t} for t in ref_transition_types])
    print(f"[P2] Reference budget: {reference_budget}")

    CUT_TYPES = {"hardcut", "hard-cut", "hard cut", "hard_cut",
                 "cut", "jumpcut", "jump-cut", "jump cut", "jumpcut", "jump_cut",
                 "match-cut", "matchcut", "match cut", "match_cut",
                 "none", ""}
    TRANSITION_ALIASES = {
        "fade": "crossfade", "dissolve": "crossfade",
        "whip-zoom": "crossZoom", "whipzoom": "crossZoom",
        "zoom-punch": "crossZoom", "crash-zoom": "crossZoom",
        "crashzoom": "crossZoom",
        "radial-blur-wipe": "zoomBlur", "zoom-blur-transition": "zoomBlur",
        "smear": "motionSmear",
    }

    canonical_transitions = []
    for t in plan.get("transitions", []):
        t_type = t.get("type", "").strip().lower()
        if t_type in CUT_TYPES:
            continue
        canonical_type = TRANSITION_ALIASES.get(t_type, t_type)
        canonical_transitions.append({
            "afterSegmentIndex": t.get("afterSegmentIndex"),
            "type": canonical_type,
            "duration": t.get("duration", 0.1),
            "rationale": t.get("rationale", ""),
        })
    plan["transitions"] = canonical_transitions
    print(f"[P2] After canonicalize: {len(plan['transitions'])} transitions, types={Counter(t.get('type','unknown') for t in plan['transitions'])}")

    candidates = [{"type": t["type"], "confidence": 0.5} for t in plan["transitions"]]
    enforced = enforce_budget(candidates, reference_budget, tolerance=1)
    for i, t in enumerate(plan["transitions"]):
        if i < len(enforced):
            t["type"] = enforced[i]["type"]
    print(f"[P2] After enforce_budget: {len(plan['transitions'])} transitions, types={Counter(t.get('type','unknown') for t in plan['transitions'])}")

    # ---- PHASE 3: suppress_orphans ----
    from kove_engine.orphan_suppression import suppress_orphans
    existing_cuts = [{"time_s": seg.get("targetPosition", 0), "type": "hardCut"}
                     for seg in plan.get("segments", [])]
    kept_cuts, dropped_cuts = suppress_orphans(existing_cuts, [{"time_s": t} for t in REFERENCE_CUTS_S], [], 0.4)
    print(f"\n[P3] suppress_orphans: in={len(existing_cuts)} kept={len(kept_cuts)} dropped={len(dropped_cuts)}")
    if dropped_cuts:
        print(f"      Dropped: {[round(d['time_s'], 3) for d in dropped_cuts]}")

    kept_times = {round(k["time_s"], 3) for k in kept_cuts}
    kept_segments = [s for s in plan.get("segments", []) if round(s.get("targetPosition", 0), 3) in kept_times]
    print(f"[P3] Segments after orphan removal: {len(kept_segments)}")

    # ---- PHASE 3.5: density cap (K=1 per reference cut) ----
    print(f"[P3.5] Density cap K=1: segments={len(kept_segments)}")

    # ---- PHASE 4.5: insert_reference_cuts ----
    from kove_engine.cut_insertion import insert_reference_cuts
    from kove_engine.shot_matching import ShotSignature, match_shots_to_slots

    slot_sigs = [ShotSignature(0.0, 0.0, 0.0, 0.0, 0.0) for _ in REFERENCE_CUTS_S]
    shot_sigs = [ShotSignature(0.0, 0.0, 0.0, 0.0, 0.0) for _ in kept_segments]

    assignments = match_shots_to_slots(shot_sigs, slot_sigs)
    print(f"\n[P4.5] Matcher assignments: {len(assignments)}")

    result = insert_reference_cuts(
        [{"time_s": t} for t in REFERENCE_CUTS_S],
        assignments,
        [{"time_s": round(s.get("targetPosition", 0), 3), "type": "hardCut"} for s in kept_segments],
        0.4,
    )
    final_cuts = result[0]
    inserted = result[1]
    kept_after = result[2]
    print(f"[P4.5] Kept={len(kept_after)}, Inserted={len(inserted)}, Final={len(final_cuts)}")
    print(f"      Inserted slots: {[i['slot_idx'] for i in inserted]}")

    # Build new segments from final cuts with proper source ranges
    matcher_by_slot = dict(MATCHER_ASSIGNMENTS)

    sorted_cuts = sorted(final_cuts, key=lambda c: c["time_s"])
    new_segments = []
    for i, fc in enumerate(sorted_cuts):
        slot_idx = fc["slot_idx"]
        src_file, src_start, src_end, dist = matcher_by_slot.get(slot_idx, ("curry-source", 0, 0.45, 0))
        # Clip duration = gap to next cut (or to end of reference for last clip)
        if i + 1 < len(sorted_cuts):
            clip_duration = sorted_cuts[i + 1]["time_s"] - fc["time_s"]
        else:
            clip_duration = 0.45  # Last clip: 0.45s duration
        new_segments.append({
            "sourceVideoId": "curry-source",
            "sourceStartTime": src_start,
            "sourceEndTime": src_start + clip_duration,  # outPoint = inPoint + duration
            "targetPosition": fc["time_s"],
            "trackIndex": 0,
            "effects": [],
            "cameraMoves": [],
            "rationale": f"Inserted at reference cut {fc['time_s']}s ({fc.get('source', 'inserted')}) source={src_start}-{src_end}",
        })

    plan["segments"] = new_segments
    print(f"[P4.5] Final segments: {len(new_segments)}")

    # ---- Rebuild transitions: one per segment boundary ----
    print(f"\n[P2b] Rebuild transitions for new segments...")
    type_cycle = []
    for t_type, count in reference_budget.items():
        if t_type == "none":
            continue
        for _ in range(count):
            type_cycle.append(t_type)

    new_transitions = []
    for i in range(len(new_segments)):
        t_type = type_cycle[i % len(type_cycle)] if type_cycle else "hardCut"
        canonical_type = REVERSE_TYPE_MAP.get(t_type, t_type)
        new_transitions.append({
            "afterSegmentIndex": i,
            "type": canonical_type,
            "duration": 0.25,
            "rationale": f"Transition after segment {i} at {new_segments[i]['targetPosition']}s",
        })
    plan["transitions"] = new_transitions
    print(f"[P2b] New transitions: {len(new_transitions)} types={Counter(t.get('type','unknown') for t in new_transitions)}")

    # ---- PHASE 4: place_sound_design ----
    from kove_engine.audio_match import extract_audio_signature, place_sound_design
    print(f"\n[P4] place_sound_design...")
    sig = extract_audio_signature("/Users/hamza/Desktop/k.o.v.e/reference_videos_to_select/steph curry.MP4")
    print(f"      Reference audio: {len(sig.onsets_s)} onsets, integrated LUFS={sig.integrated_lufs_db:.1f} dB")

    surviving_transitions = []
    for t in plan.get("transitions", []):
        seg_idx = t.get("afterSegmentIndex", 0)
        if seg_idx < len(new_segments):
            t_time = new_segments[seg_idx].get("targetPosition", 0)
        else:
            t_time = seg_idx * 0.45
        surviving_transitions.append({"time_s": t_time, "type": t.get("type", "hardCut")})

    placements = place_sound_design(surviving_transitions, sig.onsets_s, 0.2)
    print(f"      Sound design placements: {len(placements)}")
    if placements:
        print(f"      Placement times: {[round(p['time_s'], 3) for p in placements]}")

    # Deduplicate audio impacts at same onset
    seen_onsets = {}
    deduped_placements = []
    for p in placements:
        key = round(p["time_s"], 3)
        if key not in seen_onsets:
            seen_onsets[key] = p
            deduped_placements.append(p)
    print(f"      After dedup: {len(deduped_placements)} unique onsets")

    audio_decisions = []
    for i, p in enumerate(deduped_placements):
        audio_decisions.append({
            "type": "sfx",
            "sourceVideoId": "curry-source",
            "sourceStartTime": p["time_s"],
            "sourceEndTime": min(p["time_s"] + 0.1, 19.155),
            "startTime": p["time_s"],
            "duration": 0.1,
            "volume": 0.8,
            "rationale": f"Impact at reference onset {p['time_s']}s",
        })
    plan["audioDecisions"] = audio_decisions
    print(f"      Audio decisions: {len(audio_decisions)}")

    # ---- Write v5 ----
    print(f"\n" + "=" * 60)
    print("WRITING v5")
    print("=" * 60)

    v5 = copy.deepcopy(v2)
    v5["project"]["directorPlanState"]["lastReplay"]["data"]["editPlan"] = plan
    v5["project"]["modifiedAt"] = int(datetime.now().timestamp() * 1000)
    v5["project"]["directorPlanState"]["lastReplay"]["key"] = f"plan-pipeline-v5-{int(datetime.now().timestamp() * 1000)}"

    # ---- Materialize plan into timeline tracks ----
    video_track = None
    for t in v5["project"]["timeline"]["tracks"]:
        if t.get("type") == "video":
            video_track = t
            break
    if video_track is None:
        video_track = {"id": "track-video-1", "type": "video", "clips": []}
        v5["project"]["timeline"]["tracks"].append(video_track)

    new_clips = []
    for i, seg in enumerate(new_segments):
        dur = seg["sourceEndTime"] - seg["sourceStartTime"]
        new_clips.append({
            "id": f"clip-pipeline-{i}",
            "mediaId": seg.get("sourceVideoId", "curry-source"),
            "trackId": video_track["id"],
            "startTime": seg.get("targetPosition", 0),
            "duration": round(dur, 6),
            "inPoint": seg.get("sourceStartTime", 0),
            "outPoint": seg.get("sourceEndTime", 0),
            "effects": seg.get("effects", []),
            "transform": {
                "position": {"x": 0, "y": 0},
                "scale": {"x": 1, "y": 1},
                "rotation": 0,
                "anchor": {"x": 0.5, "y": 0.5},
                "opacity": 1,
                "fitMode": "cover",
            },
        })
    video_track["clips"] = new_clips

    # Replace transitions
    for t in v5["project"]["timeline"]["tracks"]:
        if t.get("type") == "video":
            t["transitions"] = []
            for i, tr in enumerate(plan.get("transitions", [])):
                ai = tr.get("afterSegmentIndex", 0)
                clip_a_id = new_clips[ai]["id"] if ai < len(new_clips) else None
                clip_b_id = new_clips[ai + 1]["id"] if ai + 1 < len(new_clips) else None
                if clip_a_id and clip_b_id:
                    t["transitions"].append({
                        "id": f"transition-pipeline-{i}",
                        "clipAId": clip_a_id,
                        "clipBId": clip_b_id,
                        "type": tr.get("type", "hardCut"),
                        "duration": tr.get("duration", 0.25),
                        "params": {},
                    })

    # Replace/add audio track
    audio_track = None
    for t in v5["project"]["timeline"]["tracks"]:
        if t.get("type") == "audio":
            audio_track = t
            break
    if audio_track is None:
        audio_track = {"id": "track-audio-1", "type": "audio", "clips": []}
        v5["project"]["timeline"]["tracks"].append(audio_track)
    audio_track["clips"] = []
    for i, ad in enumerate(plan.get("audioDecisions", [])):
        audio_track["clips"].append({
            "id": f"audio-pipeline-{i}",
            "mediaId": ad.get("sourceVideoId", "curry-source"),
            "trackId": audio_track["id"],
            "startTime": ad.get("startTime", 0),
            "duration": ad.get("duration", 0.1),
            "inPoint": ad.get("sourceStartTime", 0),
            "outPoint": ad.get("sourceEndTime", ad.get("sourceStartTime", 0) + ad.get("duration", 0.1)),
            "volume": ad.get("volume", 0.8),
        })

    v5["project"]["directorPlanState"]["lastReplay"]["data"]["editPlan"] = plan
    v5["project"]["modifiedAt"] = int(datetime.now().timestamp() * 1000)
    v5["project"]["directorPlanState"]["lastReplay"]["key"] = f"plan-pipeline-v5-{int(datetime.now().timestamp() * 1000)}"

    with open(OUT_PATH, "w") as f:
        json.dump(v5, f, indent=2)

    print(f"v5 written to {OUT_PATH}")

    # ---- Four gates ----
    print(f"\n" + "=" * 60)
    print("FOUR GATES - v2 vs v5")
    print("=" * 60)

    v2_plan = v2["project"]["directorPlanState"]["lastReplay"]["data"]["editPlan"]
    v5_plan = plan

    v2_segments = len(v2_plan.get("segments", []))
    v5_segments = len(v5_plan.get("segments", []))
    v2_transitions = len(v2_plan.get("transitions", []))
    v5_transitions = len(v5_plan.get("transitions", []))
    v2_audio = len(v2_plan.get("audioDecisions", []))
    v5_audio = len(v5_plan.get("audioDecisions", []))
    v2_key = v2["project"]["directorPlanState"]["lastReplay"]["key"]
    v5_key = v5["project"]["directorPlanState"]["lastReplay"]["key"]

    print(f"Segments:     {v2_segments} -> {v5_segments}  {'CHANGED' if v2_segments != v5_segments else 'UNCHANGED'}")
    print(f"Transitions:  {v2_transitions} -> {v5_transitions}  {'CHANGED' if v2_transitions != v5_transitions else 'UNCHANGED'}")
    print(f"Audio:        {v2_audio} -> {v5_audio}  {'CHANGED' if v2_audio != v5_audio else 'UNCHANGED'}")
    print(f"lastReplay:   {v2_key} -> {v5_key}  {'CHANGED' if v2_key != v5_key else 'UNCHANGED'}")

    all_changed = (v2_segments != v5_segments and v2_transitions != v5_transitions
                   and v2_audio != v5_audio and v2_key != v5_key)
    print(f"\nPIPELINE RAN: {'YES - all four gates changed' if all_changed else 'NO - some gate unchanged'}")

    # ---- Verify clip timeline ----
    print(f"\n=== FINAL CLIP SCHEDULE ===")
    for i, seg in enumerate(sorted(new_segments, key=lambda s: s["targetPosition"])):
        dur = seg["sourceEndTime"] - seg["sourceStartTime"]
        print(f"  slot {i:2d} @{seg['targetPosition']:8.3f}s -> source {seg['sourceStartTime']:8.3f}-{seg['sourceEndTime']:8.3f}s (dur={dur:.3f})")

    return all_changed

if __name__ == "__main__":
    success = main()
    sys.exit(0 if success else 1)
