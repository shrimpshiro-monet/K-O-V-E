"""Audio matching for reference-directed editing. Phase 4.

Extracts the reference's audio signature (beat grid, onsets, loudness curve,
spectral centroid curve) and places sound-design impacts at surviving
transitions anchored to reference onsets. Never invents audio that isn't in
the reference — no music track unless the reference has one.

Constraints (hard rules):
  - No sound-design at transitions that aren't anchored to a reference cut.
    If Phase 3.5 dropped a cut, no impact sound there.
  - Don't tune the mix to "sound good." Match the reference: peaky if the
    reference is peaky, quiet if the reference is quiet.
  - Don't add a music track that isn't in the reference.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import librosa
import numpy as np


@dataclass
class AudioSignature:
    """Reference audio signature extracted from the reference video."""

    beat_grid_s: list[float]        # beat times in seconds
    onsets_s: list[float]           # onset times in seconds
    lufs_curve_db: list[float]      # short-term loudness (dB) at 1 Hz grid
    lufs_times_s: list[float]       # time stamps for lufs_curve_db
    spectral_centroid_hz: list[float]
    spectral_centroid_times_s: list[float]
    integrated_lufs_db: float       # overall loudness (approx LUFS)
    duration_s: float
    sample_rate: int


def extract_audio_signature(
    ref_path: str,
    target_sr: int = 22050,
    hop_length: int = 512,
    frame_length: int = 2048,
) -> AudioSignature:
    """Extract the reference's audio signature.

    Returns beat grid, onsets, loudness curve, spectral centroid curve, and
    integrated loudness. All times in seconds.
    """
    y, sr = librosa.load(ref_path, sr=target_sr, mono=True)
    duration = float(len(y)) / sr

    # Beat tracking
    _tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
    beat_grid_s = librosa.frames_to_time(beat_frames, sr=sr).tolist()

    # Onsets
    onset_frames = librosa.onset.onset_detect(y=y, sr=sr, backtrack=True)
    onsets_s = librosa.frames_to_time(onset_frames, sr=sr).tolist()

    # Short-term loudness curve (RMS in dB, approx LUFS) at 1 Hz grid
    rms = librosa.feature.rms(
        y=y, frame_length=frame_length, hop_length=hop_length
    )[0]
    rms_times = librosa.frames_to_time(
        np.arange(len(rms)), sr=sr, hop_length=hop_length
    )
    rms_db = 20 * np.log10(np.maximum(rms, 1e-10))

    # Resample loudness to 1 Hz grid
    one_hz_times = np.arange(0, duration, 1.0)
    lufs_curve_db = np.interp(one_hz_times, rms_times, rms_db).tolist()
    lufs_times_s = one_hz_times.tolist()

    # Spectral centroid
    centroid = librosa.feature.spectral_centroid(y=y, sr=sr)[0]
    centroid_times = librosa.frames_to_time(
        np.arange(len(centroid)), sr=sr, hop_length=hop_length
    )

    # Integrated loudness (mean of RMS curve, approx LUFS)
    integrated_lufs_db = float(np.mean(rms_db))

    return AudioSignature(
        beat_grid_s=[float(t) for t in beat_grid_s],
        onsets_s=[float(t) for t in onsets_s],
        lufs_curve_db=[float(v) for v in lufs_curve_db],
        lufs_times_s=lufs_times_s,
        spectral_centroid_hz=[float(v) for v in centroid],
        spectral_centroid_times_s=centroid_times.tolist(),
        integrated_lufs_db=integrated_lufs_db,
        duration_s=duration,
        sample_rate=sr,
    )


def nearest_onset(
    transition_time_s: float,
    onsets_s: list[float],
    max_offset_s: float = 0.2,
) -> Optional[float]:
    """Return the nearest onset to a transition time, within max_offset_s.

    Returns None if no onset is within max_offset_s.
    """
    if not onsets_s:
        return None
    nearest = min(onsets_s, key=lambda o: abs(o - transition_time_s))
    if abs(nearest - transition_time_s) <= max_offset_s:
        return float(nearest)
    return None


def place_sound_design(
    surviving_transitions: list[dict],
    onsets_s: list[float],
    max_offset_s: float = 0.2,
) -> list[dict]:
    """Place sound-design impacts at surviving transitions.

    Each surviving transition (a dict with at least ``time_s`` and ``type``)
    gets a sound-design placement at the nearest reference onset within
    ``max_offset_s``. Transitions with no nearby onset get no sound-design
    (silence at that cut). Transitions dropped by Phase 3.5 are simply not in
    this list — no sound is placed for them.

    Returns a list of placement dicts:
        {"time_s": onset_time_s, "transition_time_s": transition_time_s,
         "type": "impact", "source": "reference_onset"}

    Transitions with no onset within max_offset_s are excluded from the
    result (silent cut).
    """
    placements: list[dict] = []
    for t in surviving_transitions:
        t_time = float(t.get("time_s", t.get("time", 0.0)))
        onset = nearest_onset(t_time, onsets_s, max_offset_s)
        if onset is None:
            # No reference onset near this transition — silent cut.
            # Do not invent sound.
            continue
        placements.append(
            {
                "time_s": onset,
                "transition_time_s": t_time,
                "type": "impact",
                "source": "reference_onset",
            }
        )
    return placements


def lufs_within_tolerance(
    render_integrated_lufs_db: float,
    reference_integrated_lufs_db: float,
    tolerance_db: float = 1.0,
) -> bool:
    """Check if render's integrated loudness is within tolerance of reference."""
    return abs(render_integrated_lufs_db - reference_integrated_lufs_db) <= tolerance_db
