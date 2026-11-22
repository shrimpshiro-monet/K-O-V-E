# MISSING effects: GPU vs Canvas2D

Source of truth: `phase1/motion-inventory.json` (MISSING M1-M8, per-shot `missing`).
Engine audit: `VideoEngine.renderFrame` (Canvas2D `OffscreenCanvas`), `applyClipVideoProcessing`
-> `VideoEffectsEngine.applyEffects`, `renderMotionInstancesToCanvasCtx`,
`ExportEngine.exportVideo` -> `WebCodecsBackend.addVideoFrame`.

## Needs the WebGL camera pass

| MISSING / shot | What it needs | Why Canvas2D cannot do it |
|---|---|---|
| M3 page curl / ribbed gutter (s02, s10b) | page roll + the dark gutter of a curled sheet | a curl is a non-affine warp of a page with its own shading; Canvas2D offers affine transforms only |
| s05 fast perspective sweep, s10b newspaper push, s01 late wall keystone | homography (4-point perspective), not just pan/scale | `drawImage` + `setTransform` is affine; it cannot map a tilted/keystoned quad |
| s01 panel-edge bow (7px, f019) and lens | radial/barrel distortion | needs per-pixel remap; CPU getImageData remap at 1024x576 is the slow path the benchmark actually measures |
| sub-frame motion blur for the filmed look (s01, s05, s11) | accumulate N camera poses of the same warped page | tap warps must share one homography; doing N CPU warps is the expensive option |

That is exactly one camera/perspective step: page layers -> Canvas2D offscreen -> texture ->
quad with homography + radial lens + optional N-tap accumulation. It is additive; no timeline,
effect, text, mask, flip-plate or gate format changes.

## Stays in Canvas2D (no migration)

| MISSING / shot | Fix | Evidence |
|---|---|---|
| clip `blendMode` ignored (Route A) | read `clip.blendMode` / `blendOpacity` in `renderFrame` and set `ctx.globalCompositeOperation` | the engine already does this for adjustment layers (`video-engine.ts:1282`) and motion layers (`getCanvasBlendMode`, `:3741`); clip data is currently never read |
| `invert` drift | fix the clip-effect path / export path directly | `invert` is a registered clip effect applied in `VideoEffectsEngine`; it is not a renderer-capability problem |
| M1 animated crest identity per slot (s01, s02) | measured slot-state keyframes + Real/PSG crest assets | data and assets, not pixels |
| M2 multi-plane overlapping card stack (s01) | measured per-card layers with individual affine transforms | `drawImage` already handles layered affine cards |
| M4 per-card print-size variation (s01) | measure each card's print width and scale its sprite | texture/asset measurement |
| M5 source art (all remaining shots) | supply assets | content |
| s03 pixel-sort (4 frames, f163-166) | CPU column sort is fine at this length | short duration; no sustained GPU need |
| s03 glitch/RGB split, scanlines | existing shader effects / Canvas2D composite | already registered in the director palette and golden-tested |
| s04 card shadows, s06/s07 type, s12 rounded flash | existing Canvas2D primitives | no perspective involved |

## Bottom line

Only the camera/perspective/lens/sub-frame-blur group justifies a GPU pass, and it is the
same group the shot table flagged. Blend modes and invert are local Canvas2D bugs, not
reasons to change renderers. Frame-time numbers decide whether anything beyond the spike
is warranted.
