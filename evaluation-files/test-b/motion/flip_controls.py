#!/usr/bin/env python3
"""Same-asset controls + isotonic flip fit for the B2 burst.

Pre-registered (commit BEFORE run) — no new pass/fail thresholds here, only
controls and a different function class to compare against the affine result:
  - lag-matched same-page controls: D(118,125), D(119,126)
  - text-overlay bbox excluded diff: mask rows/cols where the red "WHATS UP"
    ink sits (measured by red-channel dominance), report diff outside it
  - affine MAE on adjacent NON-flip pairs (124->125, 138->139, 118->119) as the
    same-asset floor for the 12.0 threshold used in classify_flips.py
  - monotone-decreasing LUT via isotonic regression on bright->dark pairs
    (130->131, 132->133, 141->142), report MAE vs the affine MAE and the
    same-asset control
  - RGB sample of f223/224 vs stage-1 page colour (209,188,184)
"""
import cv2
import numpy as np
from sklearn.isotonic import IsotonicRegression

PATH = "reference_videos_to_select/magazine edit, motion graphics.MP4"
PAGE_STAGE1 = (209, 188, 184)


def D(fr, a, b, mask=None):
    x = fr[a - 1].astype(float)
    y = fr[b - 1].astype(float)
    if mask is not None:
        x, y = x[mask], y[mask]
    return float(np.abs(x - y).mean())


def affine_mae(fr, a, b):
    x = fr[a - 1].astype(float).ravel()
    y = fr[b - 1].astype(float).ravel()
    A = np.vstack([x, np.ones_like(x)]).T
    coef = np.linalg.lstsq(A, y, rcond=None)[0]
    return float(coef[0]), float(np.abs(coef[0] * x + coef[1] - y).mean())


def isotonic_decreasing(fr, a, b):
    x = fr[a - 1].astype(float).ravel()
    y = fr[b - 1].astype(float).ravel()
    order = np.argsort(x)
    ir = IsotonicRegression(increasing=False, out_of_bounds="clip")
    ir.fit(x[order], y[order])
    pred = ir.predict(x)
    return float(np.abs(pred - y).mean())


def text_mask(rgb):
    # Red-dominant ink of "WHATS UP" -> exclude from same-page diff.
    r, g, b = rgb[:, :, 2].astype(int), rgb[:, :, 1].astype(int), rgb[:, :, 0].astype(int)
    return ~((r - g > 25) & (r - b > 25))


def main():
    cap = cv2.VideoCapture(PATH)
    fr = [cap.read()[1] for _ in range(437)]
    cap.release()
    gray = [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY) for f in fr]

    print("=== LAG-MATCHED SAME-PAGE CONTROLS (lag 7) ===")
    print(f"D(118,125) = {D(gray,118,125):.2f}   D(119,126) = {D(gray,119,126):.2f}")
    print(f"lag-1 control D(118,119) = {D(gray,118,119):.2f}")
    print(f"disputed: D(121,122)={D(gray,121,122):.2f} D(122,129)={D(gray,122,129):.2f} D(129,136)={D(gray,129,136):.2f}")

    print("\n=== SAME-PAGE DIFF OUTSIDE TEXT OVERLAY ===")
    mask_122 = text_mask(fr[121])
    print(f"D(122,129) full = {D(gray,122,129):.2f}  outside-text = {D(gray,122,129,mask_122):.2f}  (excluded {(~mask_122).mean()*100:.1f}% pixels)")
    mask_129 = text_mask(fr[128])
    print(f"D(129,136) full = {D(gray,129,136):.2f}  outside-text = {D(gray,129,136,mask_129):.2f}  (excluded {(~mask_129).mean()*100:.1f}% pixels)")

    print("\n=== AFFINE SAME-ASSET CONTROL (the 12.0 floor check) ===")
    print("pair      slope   MAE")
    for a, b in [(124,125),(138,139),(118,119),(125,126)]:
        s, m = affine_mae(gray, a, b)
        print(f"{a}->{b:3d}   {s:7.3f} {m:6.2f}")

    print("\n=== BRIGHT->DARK FLIP PAIRS (direction-fair) ===")
    print("pair      affine_slope affine_MAE isotonic_MAE")
    for a, b in [(130,131),(132,133),(141,142)]:
        s, m = affine_mae(gray, a, b)
        it = isotonic_decreasing(gray, a, b)
        print(f"{a}->{b:3d}   {s:11.3f} {m:10.2f} {it:11.2f}")

    print("\n=== f223/224 RGB vs stage-1 page colour (209,188,184) ===")
    for n in (223,224):
        rgb = fr[n-1].reshape(-1,3).mean(axis=0)
        print(f"f{n} mean RGB (BGR order)={rgb.round(1)}  delta from page={np.abs(rgb-np.array(PAGE_STAGE1[::-1])).round(1)}")


if __name__ == "__main__":
    main()
