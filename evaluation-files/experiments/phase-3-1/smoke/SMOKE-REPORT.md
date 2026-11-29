# Phase 3.1 paired smoke test

Case: `sport-01 / sport-01-detailed`, run 0. Provider: Workers AI (`KOVE_EVAL_LLM_PROVIDER=workers`), model `@cf/google/gemma-4-26b-a4b-it`, sampling `temperature 0 / seed 1234`.

First attempt used OmniRoute and failed at the model call (`fetch failed`). Those rows were archived as `failed-omniroute-arm-{a,b}`; the resume guard correctly refused to mix models. No creative code was changed.

| arm | commit | first plan | final plan | revision | effects | materialized | original sha256 | review sha256 | video id |
|---|---|---|---|---|---|---|---|---|---|
| A | `37bbc67711f7e19fe105cf3dcb4699e80ac928e8` | yes | yes | false | 8 | true | `06e33c6580ce1967062d94842344d2e5ad614c56cd10587da51d1d9bccf20583` | `d00b5fd806cd9d53de525ca9507d97983ca2a765b570ca9ae93dfe3b94587604` | V-A0EFB984 |
| B | `aa735b0e3389075476912a87a01a23dfb2ee9fdb` | yes | yes | false | 0 | true | `6dd362339a4d96cfc71a677ecadf385e8c0f0b0a4e9ffc2aa2cc5eb241fefac2` | `cbb467ad9fe1f5a30b79ea1f4f2ac81543ec1055f47f148e988f7b6d467d9c7c` | V-1F1BCE65 |

ffprobe on both originals and both sanitized copies: 1920x1080, h264, 30/1 fps, aac 48 kHz / 2 ch, duration 45.077333 s — identical within each pair. Hashes of the copied blind videos match the recorded review-copy hashes.

Original MP4 tags contained `title: sport-01`, `creation_time` and `date`; stream tags contained `MediabunnyVideoHandler` / `MediabunnySoundHandler`. Sanitized copies contain only ISO brand tags and generic `VideoHandler` / `SoundHandler`; no title, date, creation time or identifying handler tags remain.

Blind packet: two opaque `V-XXXXXXXX.mp4` files, randomized presentation order, no `arm-a`/`arm-b`, case name or source path in the review sheet. Unblind key was kept sealed during inspection and only opened afterward to verify the two entries are correctly associated with arms A and B.

Arm A failed the structural camera-move-density gate (10/10 clips carry moves; max 70%). This is diagnostic only and was not used to judge creative quality.

Smoke result: PASS. Full campaign not started; no prompts, rubric, sampling or renderer settings were changed after the run.
