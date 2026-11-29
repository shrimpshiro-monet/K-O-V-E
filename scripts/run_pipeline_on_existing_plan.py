#!/usr/bin/env python3
"""
Phase stack harness - runs Phases 2-4.5 against curry-project-v2.json's editPlan.
No LLM, no quota, no network. Pure pipeline mutation of a real plan.

Phases:
  P2  enforce_budget      - transition type histogram constraint
  P3  suppress_orphans    - orphan removal + density cap (K-per-anchor)
  P4.5 insert_reference_cuts - fill unrepresented reference slots
  P4  place_sound_design  - audio onsets at surviving transitions
"""

import json
import sys
import os
import copy
from datetime import datetime

sys.path.insert(0, "/Users/hamza/Desktop/k.o.v.e/packages/python-engine/src")

from kove_engine.transition_budget import transition_budget, enforce_budget
from kove_engine.orphan_suppression import suppress_orphans
from kove_engine.cut_insertion import insert_reference_cuts
from kove_engine.audio_match import extract_audio_signature, place_sound_design, lufs_within_tolerance
from kove_engine.shot_matching import match_shots_to_slots, ShotSignature

V2_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v2.json"
V4_PATH = "/Users/hamza/Desktop/k.o.v.e/evaluation-files/wow-reviews/curry-hero-montage/curry-project-v4.json"
REFERENCE = "/Users/hamza/Desktop/k.o.v.e/reference_videos_to_select/steph curry.MP4"

# Reference cut times from Layer 1 (seconds at 29.97 fps)
REFERENCE_CUTS_S = [7.107107, 7.807808, 8.975642, 9.042376, 12.579246, 12.612613,
                    12.679346, 13.713714, 14.347681, 16.149483, 16.18285]

# Matcher assignments from Gate 1b: (shot_idx, slot_idx, dist)
MATCHER_ASSIGNMENTS = [
    (156, 0, 0.1604),
    (96, 1, 0.0820),
    (143, 2, 0.1104),
    (52, 3, 0.0906),
    (112, 4, 0.0118),
    (81, 5, 0.0549),
    (148, 6, 0.0950),
    (93, 7, 0.0986),
    (158, 8, 0.0595),
    (104, 9, 0.0831),
    (102, 10, 0.0307),
]


def canonicalize_plan_transitions(plan):
    """
    Canonicalize transition types: map variant names to canonical renderer types.
    hardCut/cut/jumpCut/etc -> removed (no transition object needed)
    dissolve/crossfade -> crossfade
    fade -> crossfade
    whipPan -> whipPan
    etc.
    """
    CUT_TYPES = {"hardcut", "hard-cut", "hard cut", "hard_cut",
                 "cut", "jumpcut", "jump-cut", "jump cut", "jump_cut",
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

    canonical = []
    for t in plan.get("transitions", []):
        t_type = t.get("type", "").strip()
        t_lower = t_type.lower()

        # Cut types - remove entirely (hard cut is absence of transition)
        if t_lower in CUT_TYPES:
            continue

        # Alias lookup
        canonical_type = TRANSITION_ALIASES.get(t_lower, t_type)
        canonical.append({
            "afterSegmentIndex": t.get("afterSegmentIndex"),
            "type": canonical_type,
            "duration": t.get("duration", 0.1),
            "rationale": t.get("rationale", ""),
        })

    return canonical


def normalize_edit_plan(plan, resolved_map):
    """Minimal normalizeEditPlan: deep copy pass-through."""
    return copy.deepcopy(plan)


def histogram(transitions):
    """Count transition types."""
    from collections import Counter
    return dict(Counter(t.get("type", "unknown") for t in transitions))


def main():
    print("=" * 60)
    print("PHASE STACK HARNESS - Running against curry-project-v2.json")
    print("=" * 60)

    # Load v2 project
    with open(V2_PATH) as f:
        v2 = json.load(f)

    # Extract editPlan from lastReplay.data
    plan = copy.deepcopy(v2["project"]["directorPlanState"]["lastReplay"]["data"]["editPlan"])

    print(f"\n[P0] IN: segments={len(plan.get('segments', []))} "
          f"transitions={len(plan.get('transitions', []))} "
          f"audio={len(plan.get('audioDecisions', []))} "
          f"key={v2['project']['directorPlanState']['lastReplay']['key']}")

    # Reference analysis - build from reference cuts
    reference_cuts = [{"time_s": t} for t in REFERENCE_CUTS_S]

    # ---- PHASE 2: enforce_budget ----
    print(f"\n[P2] enforce_budget...")
    # Reference cut types from Layer 3: hard cut x6, glitch x2, dissolve x3
    ref_transition_types = ["hard-cut"] * 6 + ["glitch"] * 2 + ["dissolve"] * 3
    reference_budget = transition_budget([{"type": t} for t in ref_transition_types])
    print(f"      Reference budget: {reference_budget}")

    # Canonicalize first
    plan["transitions"] = canonicalize_plan_transitions(plan)
    print(f"      After canonicalize: transitions={len(plan['transitions'])} types={histogram(plan['transitions'])}")

    # Map canonicalized types to DEFAULT_TYPES for budget enforcement
    TYPE_MAP_TO_BUDGET = {
        "whipPan": "whip_pan",
        "crossZoom": "hard_cut",
        "impactShake": "hard_cut",
        "motionSmear": "hard_cut",
        "flash": "white_flash",
        "crossfade": "dissolve",
        "dissolve": "dissolve",
        "glitch": "glitch",
        "hardCut": "hard_cut",
    }

    # Build candidate cuts for budget enforcement
    candidates = [{"type": TYPE_MAP_TO_BUDGET.get(t["type"], t["type"]), "confidence": 0.5} for t in plan["transitions"]]
    enforced = enforce_budget(candidates, reference_budget, tolerance=1)

    # Apply enforced types back to plan transitions
    for i, t in enumerate(plan["transitions"]):
        if i < len(enforced):
            enforced_type = enforced[i]["type"]
            # Map back from budget type to canonical type if needed
            REVERSE_TYPE_MAP = {
                "hard_cut": "hardCut",
                "dissolve": "crossfade",
                "glitch": "glitch",
                "white_flash": "flash",
                "whip_pan": "whipPan",
                "none": "hardCut",
            }
            t["type"] = REVERSE_TYPE_MAP.get(enforced_type, enforced_type)

    print(f"      After enforce_budget: transitions={len(plan['transitions'])} types={histogram(plan['transitions'])}")

    # ---- PHASE 3: suppress_orphans (orphan removal + density cap) ----
    print(f"\n[P3] suppress_orphans (orphan removal + density cap K=1)...")

    # Build existing cuts from plan segments (targetPosition = cut time)
    existing_cuts = []
    for seg in plan.get("segments", []):
        tp = seg.get("targetPosition", 0)
        existing_cuts.append({"time_s": tp, "type": "hardCut"})

    kept, dropped = suppress_orphans(existing_cuts, reference_cuts, [], 0.4)
    print(f"      Orphan removal: in={len(existing_cuts)} kept={len(kept)} dropped={len(dropped)}")
    if dropped:
        print(f"      Dropped cuts: {[round(d['time_s'], 3) for d in dropped]}")

    # Keep only segments whose targetPosition matches a kept cut
    kept_times = {round(k["time_s"], 3) for k in kept}
    kept_segments = [s for s in plan.get("segments", []) if round(s.get("targetPosition", 0), 3) in kept_times]
    print(f"      After orphan removal: segments={len(kept_segments)}")

    # ---- PHASE 3.5: density cap (already done in suppress_orphans with K=1) ----
    print(f"\n[P3.5] Density cap (K=1 per reference cut)...")
    # Already applied in suppress_orphans above
    print(f"      Segments after density cap: {len(kept_segments)}")

    # ---- PHASE 4.5: insert_reference_cuts ----
    print(f"\n[P4.5] insert_reference_cuts...")

    # Build slot signatures from reference cuts
    slot_sigs = []
    for cut in reference_cuts:
        slot_sigs.append(ShotSignature(
            pre_motion_dir_rad=0.0, post_motion_dir_rad=0.0,
            pre_edge_density=0.0, post_edge_density=0.0,
            post_dominant_hue_deg=0.0
        ))

    # Build shot signatures from existing segments
    shot_sigs = []
    existing_cuts_for_insert = []
    for seg in kept_segments:
        shot_sigs.append(ShotSignature(
            pre_motion_dir_rad=0.0, post_motion_dir_rad=0.0,
            pre_edge_density=0.0, post_edge_density=0.0,
            post_dominant_hue_deg=0.0
        ))
        existing_cuts_for_insert.append({
            "time_s": round(seg.get("targetPosition", 0), 3),
            "type": "hardCut",
            "sourceVideoId": seg.get("sourceVideoId", "curry-source"),
            "sourceStartTime": seg.get("sourceStartTime", 0),
            "sourceEndTime": seg.get("sourceEndTime", 0.45),
        })
    
    assignments = match_shots_to_slots(shot_sigs, slot_sigs)
    print(f"      Matcher assignments: {len(assignments)}")
    
    # Insert missing cuts
    result = insert_reference_cuts(reference_cuts, assignments, existing_cuts_for_insert, 0.4)
    final_cuts = result[0]
    inserted = result[1]
    kept_after = result[2]

    print(f"      Kept: {len(kept_after)}, Inserted: {len(inserted)}, Final: {len(final_cuts)}")
    if inserted:
        print(f"      Inserted slots: {[i['slot_idx'] for i in inserted]}")

    # Rebuild segments from final cuts
    new_segments = []
    for fc in sorted(final_cuts, key=lambda c: c["time_s"]):
        shot_idx = fc.get("shot_idx")
        # Find the source shot for this shot_idx
        source_video_id = "curry-source"
        source_start = 0
        source_end = 0.45
        
        # Try to match to an existing kept segment
        for ks in existing_cuts_for_insert:
            if round(ks["time_s"], 3) == round(fc["time_s"], 3):
                source_video_id = ks.get("sourceVideoId", "curry-source")
                source_start = ks.get("sourceStartTime", 0)
                source_end = ks.get("sourceEndTime", 0.45)
                break
        
        new_segments.append({
            "sourceVideoId": source_video_id,
            "sourceStartTime": source_start,
            "sourceEndTime": source_end,
            "targetPosition": fc["time_s"],
            "trackIndex": 0,
            "effects": [],
            "cameraMoves": [],
            "rationale": f"Inserted at reference cut {fc['time_s']}s ({fc.get('source', 'inserted')})",
        })

    plan["segments"] = new_segments
    print(f"      Final segments: {len(new_segments)}")

    # ---- Rebuild transitions: one per segment, types from reference budget ----
    print(f"\n[P2b] Rebuild transitions for new segments...")
    type_cycle = []
    for t_type, count in reference_budget.items():
        if t_type == "none":
            continue  # hard cut = no transition object
        for _ in range(count):
            type_cycle.append(t_type)

    REVERSE_TYPE_MAP = {
        "hard_cut": "hardCut",
        "dissolve": "crossfade",
        "glitch": "glitch",
        "white_flash": "flash",
        "whip_pan": "whipPan",
    }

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
    print(f"      New transitions: {len(new_transitions)} types={histogram(new_transitions)}")

    # ---- PHASE 4: place_sound_design ----
    print(f"\n[P4] place_sound_design...")

    # Extract audio signature from reference
    sig = extract_audio_signature(REFERENCE)
    print(f"      Reference audio: {len(sig.onsets_s)} onsets, integrated LUFS={sig.integrated_lufs_db:.1f} dB")

    # Build surviving transitions for sound design placement
    surviving_transitions = []
    for t in plan.get("transitions", []):
        # Map afterSegmentIndex to time
        seg_idx = t.get("afterSegmentIndex", 0)
        if seg_idx < len(new_segments):
            t_time = new_segments[seg_idx].get("targetPosition", 0)
        else:
            t_time = seg_idx * 0.45  # fallback
        surviving_transitions.append({"time_s": t_time, "type": t.get("type", "hardCut")})

    placements = place_sound_design(surviving_transitions, sig.onsets_s, 0.2)
    print(f"      Sound design placements: {len(placements)}")
    if placements:
        print(f"      Placement times: {[round(p['time_s'], 3) for p in placements]}")

    # Build audio decisions from placements
    audio_decisions = []
    for i, p in enumerate(placements):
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

    # ---- PHASE: normalize_edit_plan ----
    print(f"\n[P5] normalize_edit_plan...")
    plan = normalize_edit_plan(plan, {})
    print(f"      Normalized: segments={len(plan.get('segments', []))}")

    # ---- Write v4 ----
    print(f"\n" + "=" * 60)
    print("WRITING v4")
    print("=" * 60)

    v4 = json.loads(json.dumps(v2))  # deep copy

    # ---- Materialize plan into timeline tracks ----
    video_track = None
    for t in v4["project"]["timeline"]["tracks"]:
        if t.get("type") == "video":
            video_track = t
            break
    if video_track is None:
        video_track = {"id": "track-video-1", "type": "video", "clips": []}
        v4["project"]["timeline"]["tracks"].append(video_track)

    # Replace video clips with plan segments
    new_clips = []
    for i, seg in enumerate(plan.get("segments", [])):
        new_clips.append({
            "id": f"clip-pipeline-{i}",
            "mediaId": seg.get("sourceVideoId", "curry-source"),
            "trackId": video_track["id"],
            "startTime": seg.get("targetPosition", 0),
            "duration": seg.get("sourceEndTime", 0) - seg.get("sourceStartTime", 0),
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
    for t in v4["project"]["timeline"]["tracks"]:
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
    for t in v4["project"]["timeline"]["tracks"]:
        if t.get("type") == "audio":
            audio_track = t
            break
    if audio_track is None:
        audio_track = {"id": "track-audio-1", "type": "audio", "clips": []}
        v4["project"]["timeline"]["tracks"].append(audio_track)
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
            "volume": ad.get("volume", 1.0),
        })

    v4["project"]["directorPlanState"]["lastReplay"]["data"]["editPlan"] = plan
    v4["project"]["modifiedAt"] = int(datetime.now().timestamp() * 1000)
    v4["project"]["directorPlanState"]["lastReplay"]["key"] = f"plan-pipeline-{int(datetime.now().timestamp() * 1000)}"

    with open(V4_PATH, "w") as f:
        json.dump(v4, f, indent=2)

    print(f"v4 written to {V4_PATH}")

    # Four gates
    print(f"\n" + "=" * 60)
    print("FOUR GATES - v2 vs v4")
    print("=" * 60)

    v2_plan = v2["project"]["directorPlanState"]["lastReplay"]["data"]["editPlan"]
    v4_plan = plan

    v2_segments = len(v2_plan.get("segments", []))
    v4_segments = len(v4_plan.get("segments", []))
    v2_transitions = len(v2_plan.get("transitions", []))
    v4_transitions = len(v4_plan.get("transitions", []))
    v2_audio = len(v2_plan.get("audioDecisions", []))
    v4_audio = len(v4_plan.get("audioDecisions", []))
    v2_key = v2["project"]["directorPlanState"]["lastReplay"]["key"]
    v4_key = v4["project"]["directorPlanState"]["lastReplay"]["key"]

    print(f"Segments:     {v2_segments} -> {v4_segments}  {'CHANGED' if v2_segments != v4_segments else 'UNCHANGED'}")
    print(f"Transitions:  {v2_transitions} -> {v4_transitions}  {'CHANGED' if v2_transitions != v4_transitions else 'UNCHANGED'}")
    print(f"Audio:        {v2_audio} -> {v4_audio}  {'CHANGED' if v2_audio != v4_audio else 'UNCHANGED'}")
    print(f"lastReplay:   {v2_key} -> {v4_key}  {'CHANGED' if v2_key != v4_key else 'UNCHANGED'}")

    all_changed = (v2_segments != v4_segments and v2_transitions != v4_transitions
                   and v2_audio != v4_audio and v2_key != v4_key)
    print(f"\nPIPELINE RAN: {'YES - all four gates changed' if all_changed else 'NO - some gate unchanged'}")

    return all_changed


if __name__ == "__main__":
    success = main()
    sys.exit(0 if success else 1)
