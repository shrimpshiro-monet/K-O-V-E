/**
 * Audio matching for reference-directed editing. Phase 4.
 *
 * TypeScript port of packages/python-engine/src/kove_engine/audio_match.py.
 *
 * Extracts the reference's audio signature (beat grid, onsets, loudness curve,
 * spectral centroid curve) and places sound-design impacts at surviving
 * transitions anchored to reference onsets. Never invents audio that isn't in
 * the reference — no music track unless the reference has one.
 *
 * NOTE: extract_audio_signature() requires librosa (Python) and is implemented
 * in packages/python-engine/src/kove_engine/audio_match.py. This TS port
 * provides the types + place_sound_design() + lufs_within_tolerance(), which
 * run in the Node pipeline. The Python side is called via the kove_engine
 * bridge when audio analysis is needed.
 *
 * Constraints (hard rules):
 *   - No sound-design at transitions that aren't anchored to a reference cut.
 *     If Phase 3.5 dropped a cut, no impact sound there.
 *   - Don't tune the mix to "sound good." Match the reference: peaky if the
 *     reference is peaky, quiet if the reference is quiet.
 *   - Don't add a music track that isn't in the reference.
 */

export interface AudioSignature {
  /** Beat times in seconds (librosa.beat_track). */
  readonly beat_grid_s: number[];
  /** Onset times in seconds (librosa.onset.onset_detect). */
  readonly onsets_s: number[];
  /** Short-term loudness (dB, approx LUFS) at 1 Hz grid. */
  readonly lufs_curve_db: number[];
  /** Time stamps for lufs_curve_db (1 Hz grid). */
  readonly lufs_times_s: number[];
  /** Spectral centroid (Hz). */
  readonly spectral_centroid_hz: number[];
  /** Time stamps for spectral_centroid_hz. */
  readonly spectral_centroid_times_s: number[];
  /** Overall loudness (approx LUFS, mean of RMS curve). */
  readonly integrated_lufs_db: number;
  /** Reference duration in seconds. */
  readonly duration_s: number;
  /** Audio sample rate. */
  readonly sample_rate: number;
}

export interface SoundDesignPlacement {
  /** Onset time in seconds where the impact is placed. */
  readonly time_s: number;
  /** Transition time in seconds that triggered this placement. */
  readonly transition_time_s: number;
  /** Always "impact". */
  readonly type: "impact";
  /** Always "reference_onset". */
  readonly source: "reference_onset";
}

/**
 * Return the nearest onset to a transition time, within max_offset_s.
 * Returns null if no onset is within max_offset_s.
 */
export function nearestOnset(
  transitionTimeS: number,
  onsetsS: number[],
  maxOffsetS: number = 0.2,
): number | null {
  if (onsetsS.length === 0) return null;
  let nearest = onsetsS[0]!;
  let nearestOffset = Math.abs(nearest - transitionTimeS);
  for (let i = 1; i < onsetsS.length; i++) {
    const offset = Math.abs(onsetsS[i]! - transitionTimeS);
    if (offset < nearestOffset) {
      nearestOffset = offset;
      nearest = onsetsS[i]!;
    }
  }
  if (nearestOffset <= maxOffsetS) return nearest;
  return null;
}

/**
 * Place sound-design impacts at surviving transitions.
 *
 * Each surviving transition (a dict with at least ``time_s`` and ``type``)
 * gets a sound-design placement at the nearest reference onset within
 * ``maxOffsetS``. Transitions with no nearby onset get no sound-design
 * (silence at that cut). Transitions dropped by Phase 3.5 are simply not in
 * this list — no sound is placed for them.
 *
 * Returns placement dicts:
 *   { time_s, transition_time_s, type: "impact", source: "reference_onset" }
 *
 * Transitions with no onset within maxOffsetS are excluded (silent cut).
 */
export function placeSoundDesign(
  survivingTransitions: ReadonlyArray<{ readonly time_s: number; readonly type: string }>,
  onsetsS: number[],
  maxOffsetS: number = 0.2,
): SoundDesignPlacement[] {
  const placements: SoundDesignPlacement[] = [];
  for (const t of survivingTransitions) {
    const onset = nearestOnset(t.time_s, onsetsS, maxOffsetS);
    if (onset === null) {
      // No reference onset near this transition — silent cut.
      // Do not invent sound.
      continue;
    }
    placements.push({
      time_s: onset,
      transition_time_s: t.time_s,
      type: "impact",
      source: "reference_onset",
    });
  }
  return placements;
}

/**
 * Check if render's integrated loudness is within tolerance of reference.
 */
export function lufsWithinTolerance(
  renderIntegratedLufsDb: number,
  referenceIntegratedLufsDb: number,
  toleranceDb: number = 1.0,
): boolean {
  return Math.abs(renderIntegratedLufsDb - referenceIntegratedLufsDb) <= toleranceDb;
}
