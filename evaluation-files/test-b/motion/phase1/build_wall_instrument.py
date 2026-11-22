"""ANALYSIS INSTRUMENT ONLY — NOT A REPLICA PATH.

Python/OpenCV compositor used to measure the s01 wall and to test camera-fit
ideas. It does not call VideoEngine, ExportEngine, Canvas2D or WebGL, so its
output says nothing about KOVE's renderer. Any engine replica work must be done
in the engine; do not extend this script into a production pipeline.

The reference wall is a collage of overlapping white cards. A single plane
cannot represent the card stack, so this instrument keeps the dominant FCB row
and the seams/shadows, and drops the foreground PSG/Real cards (documented in
the MISSING list). Camera translation comes from raw per-frame crest measurements;
the wall texture is authored from a measured crest sprite.
"""
import json
import os

import cv2
import numpy as np

BASE = "evaluation-files/test-b/motion/out/replica"
FRAMES = f"{BASE}/frames"
OUT = f"{BASE}/s01"
FPS = 18
S = 0.98  # constant screen scale; per-frame zoom after f60 comes from the C track

# ---------------------------------------------------------------- camera track
cz = np.load(f"{OUT}/crest-tracks.npz")
Cf = cz["Cf"].astype(int)
CP = cz["C"]  # cx, cy, scale, score  (card C, f60..115)
lz = np.load(f"{OUT}/crest-L.npz")
Lf = lz["F"].astype(int)
LP = lz["P"]  # cx, cy, scale, score  (card L, f28..60)
Cmap = {f: CP[i] for i, f in enumerate(Cf)}
Lmap = {f: LP[i] for i, f in enumerate(Lf)}

# early frames: crest L positions read from the colour mask
early = {
    10: (785.0, 190.0),
    20: (482.0, 315.0),
    28: (429.0, 200.0),
}

camx = {}
camy = {}
scale = {}
for f in range(10, 61):
    if f in Lmap:
        x, y = Lmap[f][0], Lmap[f][1]
    elif f in early:
        x, y = early[f]
    elif 10 < f < 20:
        t = (f - 10) / 10.0
        x = (1 - t) * early[10][0] + t * early[20][0]
        y = (1 - t) * early[10][1] + t * early[20][1]
    elif 20 < f < 28:
        t = (f - 20) / 8.0
        x = (1 - t) * early[20][0] + t * early[28][0]
        y = (1 - t) * early[20][1] + t * early[28][1]
    else:
        x, y = early[28]
    camx[f] = (512.0 - x) / S
    # the colour bbox y is unreliable while the wall slides in; use the
    # measured crest-top ramp (100 -> -6) instead of the noisy centre
    camy[f] = max(-6.0, 100.0 + (f - 10) * (-106.0 / 35.0))
    scale[f] = S

for f in range(60, 116):
    x, y = Cmap[f][0], Cmap[f][1]
    # Constant scale: the two visible FCB crests keep a ~420 px spacing from
    # f60 to f115, so the apparent crest-width shrink is card print size, not
    # camera zoom. Using the width as scale drifted the row apart by ~30 px.
    scale[f] = S
    camx[f] = 426.0 - (x - 512.0) / S
    camy[f] = -(y - 288.0) / S

# blend the L/C handoff over four frames
for f in range(58, 61):
    t = (f - 58) / 3.0
    lx = (512.0 - Lmap[f][0]) / S
    ly = -(Lmap[f][1] - 288.0) / S
    camx[f] = (1 - t) * lx + t * camx[f]
    camy[f] = (1 - t) * ly + t * camy[f]

# 3-tap median on translation to reject single-frame match spikes
def median3(d):
    out = dict(d)
    for f in range(11, 115):
        out[f] = float(np.median([d[f - 1], d[f], d[f + 1]]))
    return out

camx = median3(camx)
camy = median3(camy)

# ------------------------------------------------- CMA-ES refinement (optional)
# Per-frame 3-param CMA-ES maximises masked NCC on detected FCB crests only,
# with a weak prior to the measured track. The refined value is used as a
# correction to the measured translation: camera scale stays at the measured
# row-scale because crest print size varies per card and would otherwise pull
# the zoom around (see refine_camera.py).
CAM_SOURCE = "measured"
refined_path = f"{OUT}/camera-refined.json"
if os.environ.get("KOVE_USE_REFINED") and os.path.exists(refined_path):
    ref = json.load(open(refined_path))
    fr = ref["frames"]

    def smooth(d):
        m = median3(d)
        out = dict(m)
        for f in range(11, 115):
            out[f] = 0.25 * m[f - 1] + 0.5 * m[f] + 0.25 * m[f + 1]
        return out

    dx = smooth({f: fr[str(f)]["dx"] if str(f) in fr else 0.0 for f in range(10, 116)})
    dy = smooth({f: fr[str(f)]["dy"] if str(f) in fr else 0.0 for f in range(10, 116)})
    # f10 is a near-black frame (NCC 0.00), its fit is meaningless
    for f in range(10, 12):
        dx[f] = dy[f] = 0.0
    for f in range(10, 116):
        camx[f] += dx[f]
        camy[f] += dy[f]
    CAM_SOURCE = f"measured + CMA-ES correction (mean NCC {ref['mean_ncc_before']:.3f} -> {ref['mean_ncc_after']:.3f})"

# ---------------------------------------------------------------- wall texture
X0, Y0, W, H = -1000, -500, 2600, 1100
wall = np.full((H, W, 3), (231, 221, 234), np.float32)

# low-frequency paper shading so the wall is not a flat vector fill
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
shade = (
    4.0 * np.sin(xx / 410.0 + 0.7)
    + 3.0 * np.cos(yy / 230.0 - 0.4)
    + 2.0 * np.sin((xx + yy) / 170.0)
)
wall += shade[..., None]
rng = np.random.default_rng(7)
wall += rng.normal(0, 1.6, (H, W, 1)).astype(np.float32)

def page_pt(px, py):
    return int(round(px - X0)), int(round(py - Y0))

# Card seams. Measured from clean wall bands: vertical seams at page x 196 and
# 654 at f60 (~457 pitch), horizontal seams ~433 screen px apart (~442 page).
# The real wall is a collage of uneven cards, so this is the dominant pitch only.
SEAM_X, PITCH_X = 196.0, 457.0
SEAM_Y, PITCH_Y = 193.0, 442.0
for k in range(-4, 7):
    px = SEAM_X + PITCH_X * k
    x, _ = page_pt(px, 0)
    if 0 <= x < W:
        cv2.line(wall, (x, 0), (x, H - 1), (104, 100, 98), 1, cv2.LINE_AA)
        shadow = np.linspace(0.0, 0.10, 22).astype(np.float32)
        x0s, x1s = max(0, x - 22), x
        wall[:, x0s:x1s] *= (1.0 - shadow[: x1s - x0s])[None, :, None]
for k in range(-3, 4):
    py = SEAM_Y + PITCH_Y * k
    _, y = page_pt(0, py)
    if 0 <= y < H:
        cv2.line(wall, (0, y), (W - 1, y), (104, 100, 98), 1, cv2.LINE_AA)
        shadow = np.linspace(0.0, 0.09, 18).astype(np.float32)
        y0s, y1s = max(0, y - 18), y
        wall[y0s:y1s, :] *= (1.0 - shadow[: y1s - y0s])[:, None, None]

# crest sprite from the sharp anchor frame. The crop sits on white card stock;
# keep only the printed crest so the patch does not show as a tinted rectangle.
sprite = cv2.imread(f"{FRAMES}/0060.png")[178:410, 400:628].astype(np.float32)
sh, sw = sprite.shape[:2]
border = np.concatenate([
    sprite[:4].reshape(-1, 3), sprite[-4:].reshape(-1, 3),
    sprite[:, :4].reshape(-1, 3), sprite[:, -4:].reshape(-1, 3),
])
bg = np.median(border, axis=0)
dist = np.abs(sprite - bg).max(axis=2)
alpha = np.clip((dist - 12.0) / 18.0, 0, 1)
alpha = cv2.morphologyEx(alpha, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
alpha = cv2.GaussianBlur(alpha, (0, 0), 1.2)
sprite_mask = alpha

for px in (-426, 0):
    cx, cy = page_pt(px, 0)
    x0, y0 = cx - sw // 2, cy - sh // 2
    if x0 < 0 or y0 < 0 or x0 + sw > W or y0 + sh > H:
        continue
    roi = wall[y0:y0 + sh, x0:x0 + sw]
    a = sprite_mask[..., None]
    roi[:] = roi * (1 - a) + sprite * a

# Card bow + per-card shading. The reference cards are large paper sheets that
# bow toward the lens: seams bend by a few px and each card is slightly brighter
# in its middle. Applied in page space so it survives the camera pan.
py_page = (np.arange(H, dtype=np.float32) + Y0)[:, None]
px_page = (np.arange(W, dtype=np.float32) + X0)[None, :]
wall *= (1.0 + 0.030 * np.cos(2 * np.pi * (px_page - SEAM_X) / PITCH_X)
             + 0.018 * np.cos(2 * np.pi * (py_page - SEAM_Y) / PITCH_Y))[..., None]
bow = 2.6 * np.sin(2 * np.pi * (px_page - SEAM_X) / PITCH_X)
map_x = np.repeat(np.arange(W, dtype=np.float32)[None, :], H, axis=0)
map_y = (np.arange(H, dtype=np.float32)[:, None] - bow).astype(np.float32)
wall = cv2.remap(wall, map_x, map_y, cv2.INTER_LINEAR,
                 borderMode=cv2.BORDER_REFLECT_101)

wall = np.clip(wall, 0, 255).astype(np.uint8)
cv2.imwrite(f"{OUT}/wall-page.png", wall)
json.dump(
    {
        "page_origin": [X0, Y0],
        "width": W,
        "height": H,
        "scale": S,
        "crest_row_page_x_baked": [-426, 0],
        "crest_layers": [
            {"page_x": 426, "alpha": "0 until f48, ramp to 1 at f56"},
            {"page_x": 852, "alpha": "0 until f104, ramp to 1 at f113"},
        ],
        "seam_x": SEAM_X,
        "seam_y": SEAM_Y,
        "seam_pitch": [PITCH_X, PITCH_Y],
        "wall_edge_screen": {
            str(f): e
            for f, e in zip(
                range(10, 47),
                [514, 415, 349, 302, 266, 238, 219, 200, 183, 156, 145, 136, 127,
                 119, 112, 106, 100, 95, 86, 82, 78, 74, 71, 67, 64, 61, 57, 51,
                 47, 43, 39, 34, 29, 23, 16, 7, 0],
            )
        },
        "origin": {
            "camera": CAM_SOURCE,
            "wall_page": "authored from measured crest sprite f60 + measured seam phase",
            "wall_edge": "measured colour threshold f10-f46",
        },
    },
    open(f"{OUT}/wall-page.json", "w"),
    indent=1,
)
json.dump(
    {
        "fps": FPS,
        "source": CAM_SOURCE,
        "scale": {str(f): scale[f] for f in range(10, 116)},
        "camx": {str(f): camx[f] for f in range(10, 116)},
        "camy": {str(f): camy[f] for f in range(10, 116)},
    },
    open(f"{OUT}/camera-final.json", "w"),
    indent=1,
)

# ---------------------------------------------------------------- render
# The page-426 / page-852 crests are not present the whole time. The reference
# wall swaps crest identity per slot: page 426 is blank/Real-style until the
# centre FCB arrives (~f56) and page 852 only appears near the end (~f113).
def layer_alpha(px, f):
    if px == 426:
        return float(np.clip((f - 48) / 8.0, 0, 1))
    if px == 852:
        return float(np.clip((f - 111) / 4.0, 0, 1))
    return 1.0

def render(f, sub=None, cx=None, cy=None, blur=True):
    cx = camx[f] if cx is None else cx
    cy = camy[f] if cy is None else cy
    sub = scale[f] if sub is None else sub
    layers = [(426, layer_alpha(426, f)), (852, layer_alpha(852, f))]

    def one(ccx, ccy, ss, alphas):
        M = np.array(
            [[ss, 0, ss * (X0 - ccx) + 512.0], [0, ss, ss * (Y0 - ccy) + 288.0]],
            np.float64,
        )
        img = cv2.warpAffine(
            wall, M, (1024, 576), flags=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0),
        ).astype(np.float32)
        for px, alpha in alphas:
            if alpha <= 0:
                continue
            W2 = max(1, int(round(sw * ss)))
            H2 = max(1, int(round(sh * ss)))
            spr = cv2.resize(sprite, (W2, H2), interpolation=cv2.INTER_AREA)
            msk = cv2.resize(sprite_mask, (W2, H2), interpolation=cv2.INTER_AREA) * alpha
            ccx2 = ss * (px - ccx) + 512.0
            ccy2 = ss * (0 - ccy) + 288.0
            x0 = int(round(ccx2 - W2 / 2)); y0 = int(round(ccy2 - H2 / 2))
            x1, y1 = x0 + W2, y0 + H2
            if x1 <= 0 or y1 <= 0 or x0 >= 1024 or y0 >= 576:
                continue
            sx0, sy0 = max(0, -x0), max(0, -y0)
            sx1, sy1 = W2 - max(0, x1 - 1024), H2 - max(0, y1 - 576)
            roi = img[max(0, y0):min(576, y1), max(0, x0):min(1024, x1)]
            a = msk[sy0:sy1, sx0:sx1][..., None]
            roi[:] = roi * (1 - a) + spr[sy0:sy1, sx0:sx1] * a
        return img

    if not blur:
        img = one(cx, cy, sub, layers)
    else:
        taps = []
        for d, wgt in ((-0.33, 0.25), (0.0, 0.5), (0.33, 0.25)):
            ff = int(np.clip(round(f + d), 10, 115))
            t = (f + d) - ff
            ccx = camx[ff] + t * (camx.get(ff + 1, camx[ff]) - camx[ff])
            ccy = camy[ff] + t * (camy.get(ff + 1, camy[ff]) - camy[ff])
            ss = scale[ff] + t * (scale.get(ff + 1, scale[ff]) - scale[ff])
            taps.append((one(ccx, ccy, ss, layers), wgt))
        img = sum(t[0] * t[1] for t in taps)

    # screen-space vignette
    yy, xx = np.mgrid[0:576, 0:1024].astype(np.float32)
    r = np.sqrt(((xx - 512) / 512) ** 2 + ((yy - 288) / 288) ** 2) / np.sqrt(2)
    vig = np.clip(1.0 - 0.34 * np.clip(r, 0, 1) ** 2.2, 0, 1)
    img *= vig[..., None]

    # right-edge shadow: a stack of foreground cards enters at f64 and parks
    # around x 845-900. Edge x is measured per frame (luminance < 140).
    re_ = right_edge.get(f)
    if re_ is not None and re_ < 1024:
        ramp = np.clip((xx - re_) / 3.0, 0, 1)
        img *= (1.0 - 0.94 * ramp)[..., None]
        # lit paper edge just before the shadow
        rim = np.exp(-((xx - (re_ - 3.0)) / 2.2) ** 2)
        img += (34.0 * rim)[..., None]
        img = np.clip(img, 0, 255)

    # foreground black slide panel (measured edge)
    edge = None
    if f <= 46:
        edge = wall_edge[f]
    if edge is not None and edge > 0:
        m = np.zeros((576, 1024), np.float32)
        m[:, :edge] = 1.0
        m = cv2.GaussianBlur(m, (0, 0), 1.2)
        img = img * (1 - m[..., None])
    return np.clip(img, 0, 255).astype(np.uint8)

right_edge = {
    56: 1024, 57: 1024, 58: 1024, 59: 1024, 60: 1024, 61: 1024, 62: 1024,
    63: 1015, 64: 1005, 65: 999, 66: 997, 67: 994, 68: 991, 69: 975,
    70: 960, 71: 938, 72: 917, 73: 902, 74: 887, 75: 883, 76: 880,
    77: 872, 78: 866, 79: 862, 80: 859, 81: 857, 82: 855, 83: 853,
    84: 852, 85: 848, 86: 845, 87: 846, 88: 847, 89: 847, 90: 847,
    91: 844, 92: 842, 93: 842, 94: 842, 95: 844, 96: 847, 97: 846,
    98: 846, 99: 846, 100: 847, 101: 851, 102: 855, 103: 856, 104: 857,
    105: 858, 106: 860, 107: 865, 108: 871, 109: 879, 110: 887,
    111: 891, 112: 895, 113: 906, 114: 918, 115: 930,
}

wall_edge = {
    10: 514, 11: 415, 12: 349, 13: 302, 14: 266, 15: 238, 16: 219, 17: 200,
    18: 183, 19: 156, 20: 145, 21: 136, 22: 127, 23: 119, 24: 112, 25: 106,
    26: 100, 27: 95, 28: 86, 29: 82, 30: 78, 31: 74, 32: 71, 33: 67, 34: 64,
    35: 61, 36: 57, 37: 51, 38: 47, 39: 43, 40: 39, 41: 34, 42: 29, 43: 23,
    44: 16, 45: 7, 46: 0,
}

if __name__ == "__main__":
    os.makedirs(f"{OUT}/render", exist_ok=True)
    for f in range(10, 116):
        cv2.imwrite(f"{OUT}/render/{f:04d}.png", render(f))
    print("rendered", 106, "frames")

    # test contact sheet
    picks = [10, 20, 30, 45, 60, 75, 90, 105, 115]
    rows = []
    for f in picks:
        ref = cv2.imread(f"{FRAMES}/{f:04d}.png")
        ren = cv2.imread(f"{OUT}/render/{f:04d}.png")
        cell = np.hstack([ref, ren])
        cv2.putText(cell, f"f{f}  REF | REPLICA", (12, 30),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 0), 2, cv2.LINE_AA)
        rows.append(cv2.resize(cell, (1280, 360)))
    sheet = np.vstack(rows)
    cv2.imwrite(f"{OUT}/test-sheet.png", sheet)
    print("sheet", sheet.shape)
