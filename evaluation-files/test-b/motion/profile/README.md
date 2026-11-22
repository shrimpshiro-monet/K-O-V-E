# Renderer profile + WebGL camera-pass spike

Run: `node evaluation-files/test-b/motion/profile/run.mjs`
Raw numbers: `profile-results.json`. Spike frame: `spike-f019.png`
(reference f019 left, WebGL camera pass right). Effect classification:
`effect-gpu-classification.md`.

## Environment (pinned)

- Chrome 157.0.8103.79, headless, channel `chrome`
- flags: `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader
  --disable-gpu-sandbox --disable-dev-shm-usage`
- GL: WebGL 2.0, ANGLE / Vulkan 1.3 SwiftShader (**software rasterizer, not a real GPU**)
- **1024×576**, 18fps. 31-frame generated burst (0.1s clips + invert/brightness
  plates) and 305-frame / 16.94s timeline, sampled at 34 times.

## Asserts (harness cannot pass on empty renders)

- `clipCount > 0` checked in Node and in-page for both timelines (both reported 17).
- A probe frame is rendered and asserted non-flat before timing: ≥8 distinct
  colours and luma std ≥3. Burst: 1409 colours / std 42.29; 17s: 1636 / 42.48.
- Cleanup (page, browser, server, temp dir) is in a `finally` block.

## Frame cost at target resolution

| path | mean ms/frame | p50 | p95 | notes |
|---|---|---|---|---|
| preview, 31-frame burst | **126.17** | 128.0 | 155.8 | 17 clips |
| preview, 305-frame / 16.94s | **113.85** | 119.6 | 162.8 | 17 clips |
| export, 31 frames | **115.83 total** | — | — | ExportEngine logs render=106.8ms/f |

Actual export log line from this run:
`[browser:info] [export] render=106.8ms/f frames=31`.
The exported file size is **unknown and retracted**: the harness writable captured
0 bytes (`bytes: 0` in the JSON), so no size claim is made. The JSON fields
`engineReportedRenderMsPerFrame` and `encodeMsRemainder` are `null`; the log line
above is the only source for 106.8.

At 1024×576 on SwiftShader, frame time **does exceed** the 18fps budget
(55.6ms). Scaling from 320×240 was not linear: 7.3ms → 106.8ms (14.6× for 7.7×
pixels). My earlier "frame time is fine" conclusion was wrong and is withdrawn.

Instrumentation caveat: the prototype wrappers measured decode/draw at ~0.02ms
and did not observe the effects methods or the export engine's `renderFrame` in
this run. Only the wall-clock per-frame totals are trustworthy. Export render
cost comes from ExportEngine's own `render=106.8ms/f` log; encode cost is not
separated. These numbers describe software GL; a real GPU may differ and must be
measured separately before any performance decision for users.

## Spike — capability demo only

- Page layer composite from s01 f019 → OffscreenCanvas → RGBA texture → quad
  with a 4-point homography (keystone), radial lens term and a 5-tap blur.
- **Blur definition: spatial, not temporal.** Five texture samples at screen-space
  offsets along one velocity direction. It does **not** re-render the scene at
  sub-frame camera times and average. Real sub-frame motion blur is not implemented.
- `k1 = 0.16` was *tuned* to produce **7.06px** of bow (target 7px; `k1=0` → 0.03px).
  This demonstrates the pass can make that bow; it does not prove the reference's
  bow is lens distortion. It could be a physically curved page. The keystone was
  likewise hand-picked, not fitted to the reference.
- Cost: 0.3–1.5 ms/frame at 1024×576 on SwiftShader. The interval covers texture
  upload + `drawArrays` + `gl.finish()` (so it is not pure submission time), but
  the `readPixels` readback is outside it. Treat as a lower bound, not a full
  presentation cost; re-measure with readback if this number ever gates a decision.
- Determinism: two runs produced byte-identical PNGs (613,360 bytes each) —
  valid only for this machine, Chrome 157 and the ANGLE SwiftShader backend.
  Do not claim this for users' GPUs.

The spike frame is not a fidelity claim: it still shows FCB where the reference
has Real (M1) and authored seams (M4).
