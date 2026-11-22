# Phase 1 shot table and motion inventory (f10-f304)

Reference: 1024x576, 18fps, lossy capture. `measured` = read from the reference capture; `authored` = reconstruction choice. Element motion is raw per-frame measured playback, no easing fits.

| Shot | Frames | Camera / origin | Elements (origin) | Effects | Transitions | Engine mapping |
|---|---|---|---|---|---|---|
| s01 | 10-115 | pan right and up, decelerating then reversing; constant row-scale ~0.98 (measured) | FCB crest card L 10-60 (measured); FCB crest card C 60-115 (measured); wall left edge 10-46 (measured); right card stack edge 64-115 (measured) | 3-tap camera motion blur (authored); radial vignette (authored); right-edge card shadow + lit rim (measured edge, authored shading); left black slide panel (measured edge) | none (single continuous camera shot) | camera-3d, sprite-layer, mask, shader:vignette, motion-blur |
| s02 | 116-145 | wall camera largely continues; rapid content flips, no hard cuts (described) | plate instants 116-142 (described); crest page to type page 116-140 (described) | plate cuts (invert + brightness + contrast), already passing the flip gate; fast directional smear; WHAT'S WHAT'S UP!! type page with text echo | plate at 116, 131, 133, 142; blank 144; hold 145 | sprite-layer, track-matte, motion-blur, text-layer |
| s03 | 146-166 | near-static with slight push/scan (described) | portrait cutout + type block 146-166 (described) | progressive glitch ramp f163-166; RGB split; pixel sort; scanlines | cut in from s02 at 146 | sprite-layer, text-layer, shader:glitch-blocks, shader:chromatic-aberration, shader:scanlines |
| s04 | 167-179 | slow drift (described) | floating polaroid cards 167-179 (described) | card shadows; vertical LAMINE type | cut at 167 | sprite-layer, mask, text-layer |
| s05 | 180-195 | fast perspective sweep (described) | tilted photos + vertical type band 180-195 (described) | directional motion blur; perspective page warp | cut at 180 | camera-3d, sprite-layer, motion-blur, text-layer |
| s06 | 196-222 | vertical pan down a tall dark-red page (described) | tall page 196-222 (described) | vignette; type stack | cut at 196; blank 223; hold 224 | camera-3d, sprite-layer, text-layer, shader:vignette |
| s07 | 225-240 | pan right and down (described) | avatar/cards/article cluster 225-240 (described) | card shadows | cut at 225 | camera-3d, sprite-layer, text-layer |
| s08 | 241-256 | push in (described) | face + TEXAN type 241-256 (described) | mild motion blur | cut at 241 | camera-3d, sprite-layer, text-layer |
| s09 | 257-258 | push in continues (described) | face + TEXAN type 257-258 (described) | mild motion blur | no cut from s08 | camera-3d, sprite-layer |
| s10a | 259-274 | pan/push over pattern (described) | Lamine Yamal graffiti repeat 259-274 (described) | none significant | cut at 259 | camera-3d, sprite-layer |
| s10b | 275-298 | push in after reveal (described) | page slide/peel 275-279 (described); newspaper sheet 279-298 (described) | page peel/roll; card shadow | page reveal at 275-279 | sprite-layer, mask, camera-3d |
| s11 | 299-301 | fast whip / blur (described) | newspaper close-up 299-301 (described) | strong directional blur | blank 302 | camera-3d, motion-blur |
| s12 | 303-305 | static (described) | white rounded rectangle 303-305 (described) | hard cut/flash | white rounded rect collapses to a square | sprite-layer, mask, opacity-keyframe |

## Start / mid / end frames

- **s01 f10-115**: `frames/ss01_start_f010.png`, `frames/ss01_mid_f062.png`, `frames/ss01_end_f115.png` — Reconstructed as s01 wall page + camera-final.json; f10-f115 render shipped.
- **s02 f116-145**: `frames/ss02_start_f116.png`, `frames/ss02_mid_f130.png`, `frames/ss02_end_f145.png` — Expected hardest shot: rapid non-cut page changes over the same wall.
- **s03 f146-166**: `frames/ss03_start_f146.png`, `frames/ss03_mid_f156.png`, `frames/ss03_end_f166.png` — Glitch ramp is progressive, not a single on/off effect.
- **s04 f167-179**: `frames/ss04_start_f167.png`, `frames/ss04_mid_f173.png`, `frames/ss04_end_f179.png` — Short establishing page.
- **s05 f180-195**: `frames/ss05_start_f180.png`, `frames/ss05_mid_f187.png`, `frames/ss05_end_f195.png` — High camera velocity; blur is the dominant cue.
- **s06 f196-222**: `frames/ss06_start_f196.png`, `frames/ss06_mid_f209.png`, `frames/ss06_end_f222.png` — Longest pan after s01.
- **s07 f225-240**: `frames/ss07_start_f225.png`, `frames/ss07_mid_f232.png`, `frames/ss07_end_f240.png` — Cream palette matches s04/s05.
- **s08 f241-256**: `frames/ss08_start_f241.png`, `frames/ss08_mid_f248.png`, `frames/ss08_end_f256.png` — Continues into s09.
- **s09 f257-258**: `frames/ss09_start_f257.png`, `frames/ss09_mid_f257.png`, `frames/ss09_end_f258.png` — 2-frame tail, grouped separately for the shot table.
- **s10a f259-274**: `frames/ss10a_start_f259.png`, `frames/ss10a_mid_f266.png`, `frames/ss10a_end_f274.png` — Red-on-red page.
- **s10b f275-298**: `frames/ss10b_start_f275.png`, `frames/ss10b_mid_f286.png`, `frames/ss10b_end_f298.png` — Runner-up for hardest shot; peel is not in the current engine.
- **s11 f299-301**: `frames/ss11_start_f299.png`, `frames/ss11_mid_f300.png`, `frames/ss11_end_f301.png` — Only 3 frames; blur dominates.
- **s12 f303-305**: `frames/ss12_start_f303.png`, `frames/ss12_mid_f304.png`, `frames/ss12_end_f305.png` — Last shot of the edit window.

## MISSING primitives (union of per-shot lists, with frame exposure)

- **M5** [184 frames, s02-s11] Source art: PSG/Real crests, Yamal portrait, polaroids, article photos, graffiti, newspaper, brick, TEXAN and other type pages — asset acquisition, not a build item
- **M1** [143 frames, wall f1-f143] Animated crest identity per slot (Real / FCB / PSG) — blocking for s01 fidelity
- **M3a** [143 frames, wall f1-f143] Hard dark card seams with staggered card offsets (the f019 gutter) — build now, cheap
- **M4** [106 frames, s01] Per-card print-size variation (crest 248px -> 175px); verify against fitted camera perspective first — verify, then decide
- **M2** [65 frames, s01 right edge + s04] Multi-plane overlapping card stack with per-card depth/parallax — blocking for s01 fidelity
- **M3b** [5 frames, s10b f275-279] Page curl / peel primitive — defer: most expensive, least screen time
- **M6** [7 frames, s03 f163-166 + s11 f299-301] Pixel-sort and whip-blur shaders — defer
- **MW** [16 frames, s05 f180-195] Perspective page warp (s05) — covered by the camera pass
- **MS12** [3 frames, s12 f303-305] Rounded-rectangle corner-radius keyframes — defer
- **ME** [30 frames, s02 f116-145] Text echo on the s02 type page — build with s02 type page
- **M7** [305 frames, all] TikTok watermark — intentionally omitted
- **M8** [28 frames, s01/s02 boundary] Wall continues behind the burst to about f143; s01 replica stops at f115 as scoped — scope note

## Expected hardest shot

**s02 (f116-145)**: fast plate cuts and page/type swaps over the same wall. The flip gate already passes with invert + brightness + contrast plates, so no curl primitive is needed here. Animated slot identities (M1) and the type page remain. s10b (f275-298, newspaper peel) is the runner-up.

## s01 reconstructed wall (Phase 2)

- Page layers: authored wall texture from a measured FCB crest sprite and measured seam phase.
- Camera: measured per-frame crest centres (card L f10-f59, card C f60-f115), constant row-scale 0.98.
- Fit: CMA-ES refinement on masked FCB NCC; mean NCC 0.684 -> 0.731 (fit run), translation correction median-smoothed, zoom kept at measured row-scale to avoid crest-print confound.
- Element motion: raw per-frame measured crest/edge tracks, stepped playback, no ease curves.
- Effects: 3-tap motion blur, vignette, measured left/right edge masks with authored shading.
- Renderer: `s01/build_wall.py` is a Python/OpenCV compositor, NOT the browser engine; this replica is a second pipeline, not engine-integrated.
- Side-by-side: `s01/side-by-side-f10-f115.mp4` (reference left, replica right, 18fps).
- Strip: `s01/start-mid-end-strip.png` (f10 / f62 / f115).
