# Task 5.2 — Technical Verification

**Source:** `packages/agent-runner/src/export-plan.ts` (renderPlan, probeMp4, verifyRenderProbe), `packages/core/src/export/export-engine.ts` (ExportEngine)

## 5.1 Render: sport-01-showcase.mp4

**File:** `evaluation-files/experiments/creative-pilot-1/creative-pilot-1-v3/renders/sport-01-showcase.mp4`

### ffprobe Output

```json
{
  "format": {
    "format_name": "mov,mp4,m4a,3gp,3g2,mj2",
    "duration": "10.069333",
    "size": "19071542",
    "tags": {
      "major_brand": "iso5",
      "minor_version": "512",
      "compatible_brands": "iso5iso6mp41",
      "creation_time": "2026-12-13T15:55:31.000000Z",
      "title": "sport-01",
      "date": "2026-12-13"
    }
  },
  "streams": [
    {
      "codec_type": "video",
      "codec_name": "h264",
      "width": 1920,
      "height": 1080,
      "avg_frame_rate": "30/1",
      "tags": {
        "language": "und",
        "handler_name": "MediabunnyVideoHandler"
      }
    },
    {
      "codec_type": "audio",
      "codec_name": "aac",
      "sample_rate": "48000",
      "channels": 2,
      "tags": {
        "language": "und",
        "handler_name": "MediabunnySoundHandler"
      }
    }
  ]
}
```

### Technical Verification Results

| Check | Result | Evidence |
|-------|--------|----------|
| File exists | YES | 19,071,542 bytes |
| ffprobe succeeds | YES | Valid container (mov,mp4,m4a,3gp,3g2,mj2) |
| Video stream | h264, 1920×1080, 30fps | Confirmed by ffprobe |
| Audio stream | aac, 48kHz, 2ch | Confirmed by ffprobe |
| Duration | 10.069s | Plausible for 10s target |
| Decode (full stream) | NOT TESTED | ffprobe reads headers only; `ffmpeg -i input -f null -` not run |
| Metadata tags | CLEAN | Only `major_brand`, `minor_version`, `compatible_brands`, `creation_time`, `title`, `date`. No personal data. |
| Review copy | EXISTS | `sport-01-showcase.review.mp4` with stripped metadata |

### Decode Verification Status

The `verifyRenderProbe` function in `export-plan.ts` only checks:
- `videoCodec === "h264"` ✓
- `audioCodec === "aac"` ✓
- `durationSec > 0` ✓

**Full decode was NOT performed.** No `ffmpeg -i input -f null -` was run to verify every frame decodes without error. The render could have corrupted frames mid-stream that ffprobe would not detect.

---

## Render Pipeline Trace

```
plan_edit (validated EditPlan)
  │
  ▼
replayPlan (wow-eval.ts:364)
  • buildBaselineProject(entry, corpusRoot) — rebuilds project from corpus
  • HeadlessHost with SavedPlanClient(plan) — replays plan via plan_edit tool
  • Returns Project + mediaPaths (maps media IDs to corpus file paths)
  │
  ▼
createMirrorSnapshot(project, mediaPaths)
  • Serializes project to JSON via ProjectSerializer
  • Collects media file paths
  │
  ▼
MirrorCompositor.exportVideo(snapshot, renderPath, settings)
  • Vite dev server + Playwright Chromium
  • Renders timeline frames via Chromium compositor
  • Outputs MP4 via FFmpeg (muxing)
  │
  ▼
probeMp4(renderPath)
  • ffprobe -show_format -show_streams -of json
  • Verifies H.264 + AAC + positive duration
  │
  ▼
makeReviewCopy(renderPath, reviewPath)
  • ffmpeg stream copy with -map_metadata -1 (strips metadata)
  • Verifies probe fields match between original and review
```

## Render Settings Used

| Setting | Value |
|---------|-------|
| Format | mp4 |
| Codec | h264 |
| Resolution | 1920×1080 |
| Frame rate | 30 fps |
| Bitrate | 12000 (VBR) |
| Quality | 85 |
| Keyframe interval | 2 |
| Audio | AAC, 48kHz, 16-bit, 192kbps, 2ch |

## What Was NOT Verified

1. **Full decode:** No `ffmpeg -i input -f null -` was run. Corrupted frames mid-stream would not be detected by ffprobe.
2. **Visual content:** No frame-level inspection of the rendered MP4 was done to verify that shots appear in the correct order, transitions render correctly, or effects are visible.
3. **Audio synchronization:** No verification that the music bed aligns with the visual cuts.
4. **Frame accuracy:** No verification that source in/out points match the rendered output.

## Render Artifacts

| File | Path | Size | Purpose |
|------|------|------|---------|
| Rendered MP4 | `.../renders/sport-01-showcase.mp4` | 19,071,542 bytes | Final output |
| Review copy | `.../renders/sport-01-showcase.review.mp4` | Not measured | Sanitized copy (metadata stripped) |
| Probe report | `.../renders/sport-01-showcase.mp4.report.json` | 2,278 bytes | ffprobe output + settings |
