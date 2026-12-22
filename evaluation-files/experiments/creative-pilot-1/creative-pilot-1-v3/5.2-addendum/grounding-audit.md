# Task 5.2 — Grounding Audit

**Source:** `packages/agent/src/eval/baseline.ts` (runBaselineCase), `packages/agent/src/eval/frames.ts` (sampleFootageAnalysis), `packages/agent/src/director/registry.ts` (plan_edit handler), `packages/creation-schema/src/director/edit-plan.ts` (EditPlan schema), `packages/creation-schema/src/director/validate.ts` (validateEditPlan)

## Grounding Audit Table

For each claim in the genre plan (`sport-01-genre-run0.json`), this table identifies:
1. What the director had available before generation
2. What the actual footage/audio shows (from our inspection)
3. Grounding status

| Claim | Planned Source Interval | Evidence Available to Director at Generation | Auditor's Later Inspection | Grounding Status | Notes |
|-------|------------------------|----------------------------------------------|----------------------------|------------------|-------|
| "Wide court action opens the montage." | 0.0–2.0s | Segment map: sceneType="action", motionLevel="high", visualContent=filename. 12 sampled frames at 3.0s, 9.1s, 15.2s... Frame at 3.0s exists within this range. | Cannot verify without viewing frames | NOT TESTED | Director had 1 frame (3.0s) in this range. Cannot verify "wide court action" without viewing. |
| "Curry jogs back on defense." | 6.7–8.3s | Segment map: action/high/false/filename. Frames at 9.1s (just after this range). | Cannot verify without viewing | INSUFFICIENT EVIDENCE | No frame sampled within 6.7–8.3s. Director had NO direct visual evidence of this specific moment. |
| "Curry continues running, blue jersey." | 8.7–10.3s | Segment map: action/high/false/filename. Frame at 9.1s within this range. | Cannot verify without viewing | NOT TESTED | Director had 1 frame (9.1s). Cannot verify "blue jersey" or "running" without viewing. |
| "Curry covers face, black jersey reaction." | 15.2–16.8s | Segment map: action/high/false/filename. Frame at 15.2s exactly at boundary. | Cannot verify without viewing | NOT TESTED | Director had 1 frame (15.2s) at exact boundary. Cannot verify "covers face" or "black jersey" without viewing. |
| "Curry on sideline in warm-up gear." | 20.8–22.2s | Segment map: action/high/false/filename. No frame in this range (next frame at 21.2s is close). | Cannot verify without viewing | INSUFFICIENT EVIDENCE | Frame at 21.24s is within range but very close to boundary. Cannot verify "sideline" or "warm-up gear" without viewing. |
| "Ball arcs toward the hoop." | 25.9–27.3s | Segment map: action/high/false/filename. No frame in this range (next frame at 27.32s is at boundary). | Cannot verify without viewing | INSUFFICIENT EVIDENCE | Frame at 27.31s is at exact boundary. Cannot verify "ball arcs toward hoop" without viewing. |
| "Curry stands on court, focused." | 30.4–31.8s | Segment map: action/high/false/filename. Frame at 33.38s (just after). | Cannot verify without viewing | NOT TESTED | No frame sampled within 30.4–31.8s. |
| "Curry leans forward, intense gaze." | 36.4–37.8s | Segment map: action/high/false/filename. Frame at 39.45s (just after). | Cannot verify without viewing | NOT TESTED | No frame sampled within 36.4–37.8s. |
| "Ball swishes through the net." | 43.4–44.8s | Segment map: action/high/false/filename. Frame at 45.52s (just after). | Cannot verify without viewing | INSUFFICIENT EVIDENCE | No frame sampled within 43.4–44.8s. Frame at 45.52s is just after. |
| "Curry reacts, hands on face." | 48.7–50.1s | Segment map: action/high/false/filename. Frame at 51.59s (just after). | Cannot verify without viewing | INSUFFICIENT EVIDENCE | Frame at 51.59s is just after this range. |
| "Ball flies high toward basket." | 54.9–56.3s | Segment map: action/high/false/filename. No frame in this range (next at 57.66s). | Cannot verify without viewing | NOT TESTED | No frame sampled within 54.9–56.3s. |
| "Bench and crowd react." | 62.5–63.9s | Segment map: action/high/false/filename. Frame at 63.72s within range. | Cannot verify without viewing | NOT TESTED | Director had 1 frame (63.72s). Cannot verify "bench and crowd" without viewing. |
| "Another shot arcs to the rim." | 67.8–69.2s | Segment map: action/high/false/filename. Frame at 69.79s (just after). | Cannot verify without viewing | INSUFFICIENT EVIDENCE | Frame at 69.79s is just after this range. |
| "Ball drops through the net." | 70.1–71.5s | Segment map: action/high/false/filename. No frame in this range (last frame at 69.79s). | Cannot verify without viewing | NOT TESTED | No frame sampled within 70.1–71.5s. |
| "Game action, players moving." | 10.3–12.0s | Segment map: action/high/false/filename. Frame at 9.1s (just before). | Cannot verify without viewing | INSUFFICIENT EVIDENCE | Frame at 9.1s is just before this range. |
| "Curry defends, low stance." | 18.5–20.0s | Segment map: action/high/false/filename. No frame in this range (next at 21.24s). | Cannot verify without viewing | NOT TESTED | No frame sampled within 18.5–20.0s. |
| "Curry moves without the ball." | 40.3–41.8s | Segment map: action/high/false/filename. No frame in this range (previous at 45.52s). | Cannot verify without viewing | NOT TESTED | No frame sampled within 40.3–41.8s. |
| "Crowd watches the play." | 59.0–60.5s | Segment map: action/high/false/filename. Frame at 63.72s (just after). | Cannot verify without viewing | NOT TESTED | No frame sampled within 59.0–60.5s. |
| "Final net swish lands the edit." | 70.1–72.8s | Segment map: action/high/false/filename. Last frame at 69.79s (just before). | Cannot verify without viewing | INSUFFICIENT EVIDENCE | Last frame at 69.79s is just before this range. Director had NO frame covering 70.1–72.8s. |

## Grounding Status Summary

| Status | Count | Cases |
|--------|-------|-------|
| SUPPORTED | 0 | No claim could be verified as supported |
| CONTRADICTED | 0 | No claim was contradicted by available evidence |
| INSUFFICIENT EVIDENCE | 14 | Most claims lack a frame in the exact source interval |
| DIRECTOR INPUT UNKNOWN | 0 | (Not applicable — we know what the director had) |

**Critical finding:** The director had access to only 12 sampled frames across 72.8 seconds of footage. For most planned segments, there was NO sampled frame within the segment's time range. The director's claims about specific visual content (Curry's face, ball through net, crowd reaction, etc.) were made without direct visual evidence from the sampled frames.

The segment map itself provides only generic labels: every segment is `sceneType: "action"`, `motionLevel: "high"`, `hasDialogue: false`, `visualContent: "High Quality Steph Curry Clips..."`. The director could not distinguish between a wide court shot, a close-up of Curry's face, a ball in flight, or a crowd reaction from the segment map alone.

## Audio Grounding

| Audio Decision | Source Interval | Evidence Available to Director | Status |
|---------------|-----------------|-------------------------------|--------|
| Music bed: source video-1, 0–29.5s, volume 0.7 | 0–29.5s | No audio analysis, no transcript, no beat timestamps | UNKNOWN — no audio evidence provided |
| SFX "release impact": 25.9–26.3s | 25.9–26.3s | No audio evidence | UNKNOWN |
| SFX "swish impact": 43.4–43.8s | 43.4–43.8s | No audio evidence | UNKNOWN |
| SFX "rim impact": 67.8–68.2s | 67.8–68.2s | No audio evidence | UNKNOWN |
| SFX "final swish": 70.1–70.5s | 70.1–70.5s | No audio evidence | UNKNOWN |

**Critical finding:** The director had ZERO audio evidence. No transcript, no beat detection, no loudness analysis, no audio fingerprinting. All 5 audio decisions (music bed + 4 SFX) were made without any information about what the audio actually contains at those timestamps. The "swish impact" at 43.4–43.8s may or may not correspond to an actual swish sound in the source audio.

## Director Input Summary

| Input Type | Provided to Director? | Evidence Available |
|------------|----------------------|-------------------|
| Segment map with generic scene labels | Yes | All segments: action/high/false/filename |
| 12 sampled frames (480x270) | Yes | Sparse coverage (~1 per 6s) |
| Audio analysis | No | None |
| Transcript | No | None |
| Beat timestamps | No | None |
| Audio features | No | None |
| Production stills beyond 12 frames | No | None |
