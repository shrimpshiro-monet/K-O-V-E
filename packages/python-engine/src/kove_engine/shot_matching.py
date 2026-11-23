"""Content-aware shot matching for reference-directed editing.

Extracts a 5-number signature for any shot and for any reference cut slot,
computes cosine distance between signatures, and stubs a Hungarian
assignment (scipy.optimize.linear_sum_assignment) over a 26xN matrix so
the engine assigns shots to slots by content match instead of directory order.

This is Phase 1 of the content-aware edit build. It changes what the engine
is (cut-placer -> editor) without tuning any existing parameter.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import List, Sequence, Tuple

import cv2
import numpy as np

# Five-number shot signature:
#   [0] pre-shot  motion direction (rad, 0..2pi)
#   [1] post-shot motion direction (rad, 0..2pi)
#   [2] pre-shot  edge density  (mean |Sobel x| + |Sobel y|)
#   [3] post-shot edge density  (mean |Sobel x| + |Sobel y|)
#   [4] post-shot dominant hue  (degrees, 0..360, HSV H channel peak bin)
SIGNATURE_DIM = 5


@dataclass
class ShotSignature:
    pre_motion_dir_rad: float
    post_motion_dir_rad: float
    pre_edge_density: float
    post_edge_density: float
    post_dominant_hue_deg: float

    def vector(self) -> np.ndarray:
        return np.array(
            [
                self.pre_motion_dir_rad,
                self.post_motion_dir_rad,
                self.pre_edge_density,
                self.post_edge_density,
                self.post_dominant_hue_deg,
            ],
            dtype=np.float64,
        )


def shot_signature(frames: Sequence[np.ndarray]) -> ShotSignature:
    """Extract the 5-number signature from a shot's sampled frames.

    ``frames`` should be sampled BGR frames spanning the shot, with the first
    frame treated as the pre-cut side and the last frame as the post-cut side.
    """
    if len(frames) < 2:
        raise ValueError("need at least two frames to extract a shot signature")

    def edge_density(gray: np.ndarray) -> float:
        sx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
        sy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
        return float((np.abs(sx) + np.abs(sy)).mean())

    def flow_direction(prev: np.ndarray, cur: np.ndarray) -> float:
        flow = cv2.calcOpticalFlowFarneback(
            prev, cur, None, 0.5, 3, 15, 3, 5, 1.2, 0
        )
        mag, ang = cv2.cartToPolar(flow[..., 0], flow[..., 1])
        w = mag
        total = float(w.sum())
        if total <= 0:
            return 0.0
        mean_ang = float(
            np.arctan2((w * np.sin(ang)).sum(), (w * np.cos(ang)).sum())
        )
        if mean_ang < 0:
            mean_ang += 2 * np.pi
        return mean_ang

    def dominant_hue_deg(bgr: np.ndarray) -> float:
        hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
        h = hsv[..., 0].astype(np.int32)  # OpenCV hue is 0..179
        hist = np.bincount(h.ravel(), minlength=180)
        peak = int(hist.argmax())
        return float(peak) * (360.0 / 180.0)

    first_gray = cv2.cvtColor(frames[0], cv2.COLOR_BGR2GRAY).astype(np.float32)
    last_gray = cv2.cvtColor(frames[-1], cv2.COLOR_BGR2GRAY).astype(np.float32)

    pre_dir = flow_direction(first_gray, last_gray)
    post_dir = flow_direction(last_gray, first_gray)
    pre_edge = edge_density(first_gray)
    post_edge = edge_density(last_gray)
    post_hue = dominant_hue_deg(frames[-1])

    return ShotSignature(
        pre_motion_dir_rad=pre_dir,
        post_motion_dir_rad=post_dir,
        pre_edge_density=pre_edge,
        post_edge_density=post_edge,
        post_dominant_hue_deg=post_hue,
    )


def cosine_distance(a: Sequence[float], b: Sequence[float]) -> float:
    av = np.asarray(a, dtype=np.float64)
    bv = np.asarray(b, dtype=np.float64)
    denom = float(np.linalg.norm(av) * np.linalg.norm(bv))
    if denom == 0:
        return 1.0
    sim = float(np.dot(av, bv) / denom)
    return 1.0 - sim


def match_shots_to_slots(
    shot_signatures: List[ShotSignature],
    slot_signatures: List[ShotSignature],
) -> List[Tuple[int, int, float]]:
    """Stub: assign shots to reference slots by minimum total cosine distance.

    Returns a list of (shot_index, slot_index, distance) triples for the
    optimal one-to-one assignment via the Hungarian algorithm. Unbalanced
    matrices (more shots than slots, or vice versa) are padded with a
    high-cost dummy row/column so every slot still receives a shot.

    The reference has 11 cuts; the curry-hero-v2 render used 26 clips
    (evaluation-files/wow-reviews/curry-hero-montage/curry-project-v2.json).
    This is built for a 26 x N shot-to-slot matrix.
    """
    from scipy.optimize import linear_sum_assignment

    n_shots = len(shot_signatures)
    n_slots = len(slot_signatures)
    if n_shots == 0 or n_slots == 0:
        return []

    size = max(n_shots, n_slots)
    cost = np.full((size, size), 1e6, dtype=np.float64)

    shot_vecs = [s.vector() for s in shot_signatures]
    slot_vecs = [s.vector() for s in slot_signatures]

    for i in range(n_shots):
        for j in range(n_slots):
            cost[i, j] = cosine_distance(shot_vecs[i], slot_vecs[j])

    row_ind, col_ind = linear_sum_assignment(cost)

    assignments: List[Tuple[int, int, float]] = []
    for r, c in zip(row_ind, col_ind):
        if r < n_shots and c < n_slots:
            assignments.append((int(r), int(c), float(cost[r, c])))
    return assignments
