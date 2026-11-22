"""Write the Phase 1 shot table / motion inventory for f10-f304."""
import json
import os

BASE = "evaluation-files/test-b/motion/out/replica"
OUT = f"{BASE}/phase1"
os.makedirs(OUT, exist_ok=True)

# origin values: measured = read directly from the reference capture;
# authored = reconstruction choice / engine-side implementation.
shots = [
    dict(id="s01", name="wall glide", f0=10, f1=115,
         camera="pan right and up, decelerating then reversing; constant row-scale ~0.98",
         camera_origin="measured",
         tracks=[
             dict(name="FCB crest card L", range=[10, 60],
                  kind="per-frame xy template/colour track", origin="measured"),
             dict(name="FCB crest card C", range=[60, 115],
                  kind="per-frame xy template track", origin="measured"),
             dict(name="wall left edge", range=[10, 46],
                  kind="per-frame threshold edge x", origin="measured"),
             dict(name="right card stack edge", range=[64, 115],
                  kind="per-frame luminance edge x", origin="measured"),
         ],
         effects=["3-tap camera motion blur (authored)", "radial vignette (authored)",
                  "right-edge card shadow + lit rim (measured edge, authored shading)",
                  "left black slide panel (measured edge)"],
         transitions="none (single continuous camera shot)",
         engine=["camera-3d", "sprite-layer", "mask", "shader:vignette", "motion-blur"],
         missing=["animated per-slot crest identity (Real/FCB/PSG)",
                  "multi-plane overlapping card stack + per-card parallax",
                  "page-curl / ribbed card gutter", "per-card print-size variation",
                  "TikTok watermark (intentionally omitted)"],
         note="Reconstructed as s01 wall page + camera-final.json; f10-f115 render shipped."),
    dict(id="s02", name="wall burst / type page", f0=116, f1=145,
         camera="wall camera largely continues; rapid content flips, no hard cuts",
         camera_origin="measured",
         tracks=[
             dict(name="plate instants", range=[116, 142], values=[116, 131, 133, 142],
                  kind="digital plate detections", origin="measured"),
             dict(name="crest page to type page", range=[116, 140],
                  kind="slot identity / page swap", origin="measured"),
         ],
         effects=["plate cuts (invert + brightness + contrast), already passing the flip gate",
                  "fast directional smear", "WHAT'S WHAT'S UP!! type page with text echo"],
         transitions="plate at 116, 131, 133, 142; blank 144; hold 145",
         engine=["sprite-layer", "track-matte", "motion-blur", "text-layer"],
         missing=["burst page assets and type design", "text echo on the type page",
                  "exact plate-to-plate timing at 18fps"],
         note="Expected hardest shot: rapid non-cut page changes over the same wall."),
    dict(id="s03", name="Yamal collage", f0=146, f1=166,
         camera="near-static with slight push/scan", camera_origin="measured",
         tracks=[dict(name="portrait cutout + type block", range=[146, 166],
                      kind="static layout, slowly revealed", origin="measured")],
         effects=["progressive glitch ramp f163-166", "RGB split", "pixel sort",
                  "scanlines"],
         transitions="cut in from s02 at 146",
         engine=["sprite-layer", "text-layer", "shader:glitch-blocks",
                 "shader:chromatic-aberration", "shader:scanlines"],
         missing=["portrait cutout asset", "pixel-sort shader",
                  "LAMINE YAMAL / RANEL MADE THIS SHI type assets"],
         note="Glitch ramp is progressive, not a single on/off effect."),
    dict(id="s04", name="dark polaroid page", f0=167, f1=179,
         camera="slow drift", camera_origin="measured",
         tracks=[dict(name="floating polaroid cards", range=[167, 179],
                      kind="multi-card parallax", origin="measured")],
         effects=["card shadows", "vertical LAMINE type"],
         transitions="cut at 167",
         engine=["sprite-layer", "mask", "text-layer"],
         missing=["polaroid photo assets", "per-card 3D parallax"],
         note="Short establishing page."),
    dict(id="s05", name="article page sweep", f0=180, f1=195,
         camera="fast perspective sweep", camera_origin="measured",
         tracks=[dict(name="tilted photos + vertical type band", range=[180, 195],
                      kind="rigid page transform", origin="measured")],
         effects=["directional motion blur", "perspective page warp"],
         transitions="cut at 180",
         engine=["camera-3d", "sprite-layer", "motion-blur", "text-layer"],
         missing=["article/photo assets", "perspective page-warp primitive"],
         note="High camera velocity; blur is the dominant cue."),
    dict(id="s06", name="IT'S UP / horns page", f0=196, f1=222,
         camera="vertical pan down a tall dark-red page", camera_origin="measured",
         tracks=[dict(name="tall page", range=[196, 222],
                      kind="single-layer vertical translation", origin="measured")],
         effects=["vignette", "type stack"],
         transitions="cut at 196; blank 223; hold 224",
         engine=["camera-3d", "sprite-layer", "text-layer", "shader:vignette"],
         missing=["type assets (IT'S UP!, PUT THE HORNS, ON THE FRONT OF THE BACK)"],
         note="Longest pan after s01."),
    dict(id="s07", name="avatar / TEXAN page", f0=225, f1=240,
         camera="pan right and down", camera_origin="measured",
         tracks=[dict(name="avatar/cards/article cluster", range=[225, 240],
                      kind="rigid page translation", origin="measured")],
         effects=["card shadows"], transitions="cut at 225",
         engine=["camera-3d", "sprite-layer", "text-layer"],
         missing=["avatar, card and article assets"],
         note="Cream palette matches s04/s05."),
    dict(id="s08", name="large face / TEXAN spread", f0=241, f1=256,
         camera="push in", camera_origin="measured",
         tracks=[dict(name="face + TEXAN type", range=[241, 256],
                      kind="uniform scale", origin="measured")],
         effects=["mild motion blur"], transitions="cut at 241",
         engine=["camera-3d", "sprite-layer", "text-layer"],
         missing=["face cutout asset"], note="Continues into s09."),
    dict(id="s09", name="face spread continuation", f0=257, f1=258,
         camera="push in continues", camera_origin="measured",
         tracks=[dict(name="face + TEXAN type", range=[257, 258],
                      kind="uniform scale", origin="measured")],
         effects=["mild motion blur"], transitions="no cut from s08",
         engine=["camera-3d", "sprite-layer"],
         missing=["face cutout asset"],
         note="2-frame tail, grouped separately for the shot table."),
    dict(id="s10a", name="graffiti pattern page", f0=259, f1=274,
         camera="pan/push over pattern", camera_origin="measured",
         tracks=[dict(name="Lamine Yamal graffiti repeat", range=[259, 274],
                      kind="rigid page transform", origin="measured")],
         effects=["none significant"], transitions="cut at 259",
         engine=["camera-3d", "sprite-layer"],
         missing=["graffiti pattern asset"], note="Red-on-red page."),
    dict(id="s10b", name="newspaper on brick wall", f0=275, f1=298,
         camera="push in after reveal", camera_origin="measured",
         tracks=[dict(name="page slide/peel", range=[275, 279],
                      kind="two-layer reveal", origin="measured"),
                 dict(name="newspaper sheet", range=[279, 298],
                      kind="uniform scale", origin="measured")],
         effects=["page peel/roll", "card shadow"], transitions="page reveal at 275-279",
         engine=["sprite-layer", "mask", "camera-3d"],
         missing=["page-peel primitive", "newspaper + brick assets"],
         note="Runner-up for hardest shot; peel is not in the current engine."),
    dict(id="s11", name="newspaper whip to brick", f0=299, f1=301,
         camera="fast whip / blur", camera_origin="measured",
         tracks=[dict(name="newspaper close-up", range=[299, 301],
                      kind="rapid translation", origin="measured")],
         effects=["strong directional blur"], transitions="blank 302",
         engine=["camera-3d", "motion-blur"],
         missing=["whip-blur shader", "newspaper/brick assets"],
         note="Only 3 frames; blur dominates."),
    dict(id="s12", name="white rounded flash to square", f0=303, f1=305,
         camera="static", camera_origin="measured",
         tracks=[dict(name="white rounded rectangle", range=[303, 305],
                      kind="scale collapse to small square", origin="measured")],
         effects=["hard cut/flash"], transitions="white rounded rect collapses to a square",
         engine=["sprite-layer", "mask", "opacity-keyframe"],
         missing=["exact corner-radius + timing keyframes"],
         note="Last shot of the edit window."),
]

for s in shots:
    # Only s01 has a fitted camera. Everything else is described from the
    # reference, not measured, until a track is actually fitted.
    if s["id"] != "s01":
        s["camera_origin"] = "described"
        for t in s["tracks"]:
            t["origin"] = "described"
    s["start_frame"] = f"frames/s{s['id']}_start_f{s['f0']:03d}.png"
    s["mid_frame"] = f"frames/s{s['id']}_mid_f{(s['f0'] + s['f1']) // 2:03d}.png"
    s["end_frame"] = f"frames/s{s['id']}_end_f{s['f1']:03d}.png"

# Union of the per-shot `missing` lists. Frame counts are exposure in the
# edit window, not difficulty. `origin` is intentionally absent: a MISSING
# item is a gap, not a measurement.
missing_global = [
    dict(id="M5", item="Source art: PSG/Real crests, Yamal portrait, polaroids, article photos, graffiti, newspaper, brick, TEXAN and other type pages",
         status="asset acquisition, not a build item", shots="s02-s11", frames=184),
    dict(id="M1", item="Animated crest identity per slot (Real / FCB / PSG)",
         status="blocking for s01 fidelity", shots="wall f1-f143", frames=143),
    dict(id="M3a", item="Hard dark card seams with staggered card offsets (the f019 gutter)",
         status="build now, cheap", shots="wall f1-f143", frames=143),
    dict(id="M4", item="Per-card print-size variation (crest 248px -> 175px); verify against fitted camera perspective first",
         status="verify, then decide", shots="s01", frames=106),
    dict(id="M2", item="Multi-plane overlapping card stack with per-card depth/parallax",
         status="blocking for s01 fidelity", shots="s01 right edge + s04", frames=65),
    dict(id="M3b", item="Page curl / peel primitive",
         status="defer: most expensive, least screen time", shots="s10b f275-279", frames=5),
    dict(id="M6", item="Pixel-sort and whip-blur shaders",
         status="defer", shots="s03 f163-166 + s11 f299-301", frames=7),
    dict(id="MW", item="Perspective page warp (s05)",
         status="covered by the camera pass", shots="s05 f180-195", frames=16),
    dict(id="MS12", item="Rounded-rectangle corner-radius keyframes",
         status="defer", shots="s12 f303-305", frames=3),
    dict(id="ME", item="Text echo on the s02 type page",
         status="build with s02 type page", shots="s02 f116-145", frames=30),
    dict(id="M7", item="TikTok watermark",
         status="intentionally omitted", shots="all", frames=305),
    dict(id="M8", item="Wall continues behind the burst to about f143; s01 replica stops at f115 as scoped",
         status="scope note", shots="s01/s02 boundary", frames=28),
]

inv = dict(
    reference=dict(path="evaluation-files/test-b/motion/out/replica/frames",
                   fps=18, decoded_frames=437, edit_window=[1, 305],
                   resolution=[1024, 576], capture="lossy 18fps; scores are diagnostic only"),
    replica=dict(shot="s01", range=[10, 115],
                 renderer="Python/OpenCV compositor; NOT rendered by VideoEngine/ExportEngine (second pipeline)",
                 engine_integrated=False,
                 script="s01/build_wall.py",
                 camera="s01/camera-final.json",
                 fit="s01/camera-refined.json (CMA-ES, 3 params, masked crest NCC)",
                 render_dir="s01/render",
                 video="s01/side-by-side-f10-f115.mp4",
                 strip="s01/start-mid-end-strip.png"),
    motion_model=dict(
        element_motion="raw per-frame measured tracks played back as stepped keyframes; no easing fits",
        camera="measured track, optional CMA-ES per-frame correction with weak prior and median smoothing",
        origin_policy="fitted track = measured; shots without a fitted track = described; MISSING items have no origin",
    ),
    shots=shots,
    missing=missing_global,
    hardest_shot=dict(id="s02", range=[116, 145],
                      reason="rapid plate cuts and page/type swaps over the same wall; flip gate already passes, remaining gaps are slot identities and type page; s10b page peel is runner-up"),
)
json.dump(inv, open(f"{OUT}/motion-inventory.json", "w"), indent=2)

lines = [
    "# Phase 1 shot table and motion inventory (f10-f304)",
    "",
    "Reference: 1024x576, 18fps, lossy capture. `measured` = read from the reference capture; "
    "`authored` = reconstruction choice. Element motion is raw per-frame measured playback, "
    "no easing fits.",
    "",
    "| Shot | Frames | Camera / origin | Elements (origin) | Effects | Transitions | Engine mapping |",
    "|---|---|---|---|---|---|---|",
]
for s in shots:
    tr = "; ".join(f"{t['name']} {t['range'][0]}-{t['range'][1]} ({t['origin']})" for t in s["tracks"])
    lines.append(
        "| {id} | {f0}-{f1} | {cam} ({co}) | {tr} | {fx} | {trans} | {eng} |".format(
            id=s["id"], f0=s["f0"], f1=s["f1"], cam=s["camera"],
            co=s["camera_origin"], tr=tr, fx="; ".join(s["effects"]),
            trans=s["transitions"], eng=", ".join(s["engine"])))
lines += ["", "## Start / mid / end frames", ""]
for s in shots:
    lines.append(f"- **{s['id']} f{s['f0']}-{s['f1']}**: "
                 f"`{s['start_frame']}`, `{s['mid_frame']}`, `{s['end_frame']}` — {s['note']}")
lines += ["", "## MISSING primitives (union of per-shot lists, with frame exposure)", ""]
for m in missing_global:
    lines.append(f"- **{m['id']}** [{m['frames']} frames, {m['shots']}] {m['item']} — {m['status']}")
lines += [
    "", "## Expected hardest shot",
    "",
    "**s02 (f116-145)**: fast plate cuts and page/type swaps over the same wall. The flip "
    "gate already passes with invert + brightness + contrast plates, so no curl primitive "
    "is needed here. Animated slot identities (M1) and the type page remain. "
    "s10b (f275-298, newspaper peel) is the runner-up.",
    "",
    "## s01 reconstructed wall (Phase 2)",
    "",
    "- Page layers: authored wall texture from a measured FCB crest sprite and measured seam phase.",
    "- Camera: measured per-frame crest centres (card L f10-f59, card C f60-f115), constant row-scale 0.98.",
    "- Fit: CMA-ES refinement on masked FCB NCC; mean NCC 0.684 -> 0.731 (fit run), "
    "translation correction median-smoothed, zoom kept at measured row-scale to avoid crest-print confound.",
    "- Element motion: raw per-frame measured crest/edge tracks, stepped playback, no ease curves.",
    "- Effects: 3-tap motion blur, vignette, measured left/right edge masks with authored shading.",
    "- Renderer: `s01/build_wall.py` is a Python/OpenCV compositor, NOT the browser engine; this replica is a second pipeline, not engine-integrated.",
    "- Side-by-side: `s01/side-by-side-f10-f115.mp4` (reference left, replica right, 18fps).",
    "- Strip: `s01/start-mid-end-strip.png` (f10 / f62 / f115).",
    "",
]
open(f"{OUT}/motion-inventory.md", "w").write("\n".join(lines))
print("wrote", f"{OUT}/motion-inventory.json", "and .md")
