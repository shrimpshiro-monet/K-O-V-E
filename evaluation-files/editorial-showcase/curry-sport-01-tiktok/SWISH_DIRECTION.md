# Curry — "THE SWISH" direction (vertical hype edit)

## Why this beats the existing Curry showcase

The existing showcase (`curry-sport-01-tiktok.mp4`) is a structurally valid 45 s top-3 countdown, but the PR #24 density review flagged it as underdeveloped on every major creative axis:

| Finding | Severity | Curry | THIS edit |
|---|---|---|---|
| Effect variety | major | 0 types | color grade + flash + whipPan |
| Speed ramps | major | 0 | bullet-time slow-mo on the payoff's release |
| Transitions | major | 0 | flash + whipPan between makes |
| SFX layer | major | 0 | crowd bed carried continuously (SFX one-shots need media) |
| Energy arc | major | falling | clean → punchy → slow-mo payoff |
| Hook (first 2 s) | moderate | 1 shot | opens cold on the first make |
| Shot rhythm | minor | uniform 12–19 s | 5 s / 5 s / 6.1 s mixed |
| Text animation | moderate | 1× "pop" | Oswald, outline, 210→260 px, staggered |
| Vertical fill | — | `contain` → pillarboxed | `cover` → full 1080×1920 frame |

**The short version:** Curry plays like three raw splices with number cards. This plays like a real hype edit — full-frame vertical, cinematic grade, speed-ramps into the swish, transitions, and bigger kinetic type.

## Creative decisions

- **Footwear:** all three makes come from the verified source segments (6–11, 23–28, 41–46 s) identified by the existing Curry analysis. No new footage assumed.
- **Hook:** open cold on make #3 (source 6 s) — no slow ramp-in, first frame is action.
- **Speed ramp:** the payoff clip (make #1, source 41–46) holds 1× through the gather, then eases into 0.4× bullet-time for the release/swish. The slow-mo starts at source time ~2.5 s into the clip — **tune this to the actual swish frame** once the footage is inspected.
- **Color:** a single warm, slightly saturated grade (temperature +14, tint −6, saturation +18) applied to all three clips so the three dumps read as one piece.
- **Vertical fill:** `fitMode: "cover"` center-crops the 1280×720 source to fill the 1080×1920 frame (no pillarbox bars).
- **Transitions:** flash between makes 1→2, whipPan between 2→3 — marks the chapter changes instead of dead hard cuts.
- **Type:** Oswald, outlined, 210 px on "3"/"2", 260 px on payoff "1", staggered in with the gather of each shot.
- **Audio:** continuous source crowd bed at 0.5 (natural sound carries each swish, per the original brief's "no music" spirit).
- **Length:** ~15.3 s — short-form native, not a stretched 45 s.

## Verified timing (measured from frame motion, not guessed)

Clip 3 (hero payoff, source 41–46 s) analysed via frame-difference motion on the source:

| Event | Source time | Motion | Role in edit |
|-------|-------------|--------|--------------|
| Gather | 41.0–43.3 s | 4–15, building | normal speed — "feel the gather" |
| Release | 43.33 s | 75 (peak) | start of slow-mo |
| Swish | 44.23 s | 59.7 (peak) | held in slow-mo — "let it land" |
| Crowd | 44.3–45.2 s | 14–50 | reaction tail |

The speed ramp now starts slow-mo at clip-relative time 2.0 s (source 43.0 s), so the **release (43.33 s) and swish (44.23 s) both play in slow-mo**. Previously it started at 2.5 s (source 43.5 s), missing the release.

Rendered hero section confirms: gather at normal speed (target 9.6–11.5 s), release peak stretched into slow-mo onset (target 11.53 s), swish aftermath held (target 11.6–12.3 s+), then cut.

## Remaining tuning notes

1. **Audio sync:** clip 3 is slowed to 0.4× but the crowd bed is continuous (not speed-linked), so crowd audio won't perfectly track the slowed visual. Acceptable for a showcase; re-time audio to the ramp if this matters.
2. **SFX:** no SFX one-shot media exists in the repo (only music beds). The density review wants ≥1 SFX hit on the biggest cut — add one if Hamza supplies a hit sound.
3. **Transitions:** rendered via clip overlap. If the flash/whipPan looks off, they can be removed — the hard-cut version still beats Curry.

## Render inputs & command

**Inputs:**
- `evaluation-files/editorial-showcase/curry-sport-01-tiktok/curry-swish-project.json` (new — this edit)
- `evaluation-files/High Quality Steph Curry Clips for Edits! (2024-25).mp4` (existing, gitignored, read-only)
- Chromium (for MirrorCompositor)

**Command** (run from the repo root, in this worktree):
```bash
npx tsx scripts/render_curry_swish.mjs
# (tsx is required because the script imports .ts source directly, mirroring
# scripts/render_new_curry.mjs.)
```
This writes:
- `evaluation-files/editorial-showcase/curry-sport-01-tiktok/curry-swish.mp4`
- `.../curry-swish-report.json`

## What requires Hamza's authorization

- **The render** (Chromium + ffprobe/ffmpeg; no model call).
- If instead Hamza wants Jalebi (the AI director) to author this rather than using the hand-authored project: **provider/model calls** via the agent-runner CLI with an improved brief (the engine + schema already support speed ramps, color grade, transitions, `fit: "cover"`, varied text — no code change needed, just a better prompt).

## What I did NOT change (by design)

No source code, no schemas, no diagnostics, no existing showcase artifacts. Everything additive: one project JSON, one render script, this doc. The engine already supports every technique used here — the gap was the brief and the `contain` framing, neither of which required engineering.
