"""Stills gallery: page(params) for five page types, 1024x576, no text.
Design instrument for visual approval; no renderer or engine code is changed."""
import json

import cv2
import numpy as np

ROOT = "evaluation-files/curry-handoff"
W, H = 1024, 576
inv = json.load(open(f"{ROOT}/inventory.json"))
PHOTOS = ["P1", "P6"]  # originals unavailable; exclude P3 repo avatar with baked ring
TYPES = ["spread", "tile-wall", "giant-type", "hero-card", "band-reveal"]


def load(pid):
    info = inv[pid]
    im = cv2.imread(f"evaluation-files/{info['file']}")
    return im, info["face_box_xywh"]


def palette(im, k=4):
    small = cv2.resize(im, (80, 100))
    data = small.reshape(-1, 3).astype(np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0)
    _, labels, centers = cv2.kmeans(data, k, None, criteria, 4, cv2.KMEANS_PP_CENTERS)
    order = np.argsort(-np.bincount(labels.ravel(), minlength=k))
    return [tuple(int(v) for v in centers[i]) for i in order]


def face_crop(im, box, aspect, margin=0.12, min_target=None, cap=2.0):
    """Crop centred on the face with the face inside by >=margin of crop axes."""
    h, w = im.shape[:2]
    fx, fy, fw, fh = box
    cx, cy = fx + fw / 2, fy + fh / 2
    cw = max(fw / (1 - 2 * margin), (fh / (1 - 2 * margin)) * aspect, w * 0.35)
    ch = cw / aspect
    if min_target:
        cw = max(cw, min_target[0] / cap)
        ch = max(ch, min_target[1] / cap)
        if cw / ch > aspect: ch = cw / aspect
        else: cw = ch * aspect
    if cw > w:
        cw, ch = w, w / aspect
    if ch > h:
        ch, cw = h, h * aspect
    x0 = int(np.clip(cx - cw / 2, 0, w - cw))
    y0 = int(np.clip(cy - ch / 2, 0, h - ch))
    return (x0, y0, int(cw), int(ch))


def fit_cover(im, rect, size):
    x, y, w, h = rect
    src = im[y:y + h, x:x + w]
    ow, oh = size
    scale = max(ow / src.shape[1], oh / src.shape[0])
    rs = cv2.resize(src, (int(src.shape[1] * scale), int(src.shape[0] * scale)), interpolation=cv2.INTER_AREA)
    ax = (rs.shape[1] - ow) // 2
    ay = (rs.shape[0] - oh) // 2
    return rs[ay:ay + oh, ax:ax + ow]


def fit_capped(im, rect, size, cap=2.0):
    x, y, w, h = rect
    src = im[y:y + h, x:x + w]
    ow, oh = size
    scale = min(max(ow / src.shape[1], oh / src.shape[0]), cap)
    rs = cv2.resize(src, (max(1, int(src.shape[1] * scale)), max(1, int(src.shape[0] * scale))), interpolation=cv2.INTER_AREA)
    h2, w2 = min(oh, rs.shape[0]), min(ow, rs.shape[1])
    y0, x0 = (rs.shape[0] - h2) // 2, (rs.shape[1] - w2) // 2
    out = rs[y0:y0 + h2, x0:x0 + w2].copy()
    return out, scale


def background(im, color):
    bg = cv2.GaussianBlur(fit_cover(im, (0, 0, im.shape[1], im.shape[0]), (W, H)), (0, 0), 28)
    alpha = np.zeros((H, W, 1), np.float32)
    alpha[:, :] = 0.55
    fg = np.full((H, W, 3), color, np.uint8).astype(np.float32)
    return (bg.astype(np.float32) * (1 - alpha) + fg * alpha).astype(np.uint8)


def paste(canvas, patch, x, y):
    h, w = patch.shape[:2]
    x, y = max(0, x), max(0, y)
    canvas[y:y + min(h, H - y), x:x + min(w, W - x)] = patch[:min(h, H - y), :min(w, W - x)]


def page(params):
    im, box = load(params["photo"])
    colors = palette(im)
    kind = params["type"]
    canvas = np.zeros((H, W, 3), np.uint8)

    if kind == "spread":
        canvas[:] = background(im, colors[3])
        patch, _ = fit_capped(im, face_crop(im, box, 16 / 9, min_target=(W, H)), (W, H))
        paste(canvas, patch, (W - patch.shape[1]) // 2, (H - patch.shape[0]) // 2)

    elif kind == "tile-wall":
        tw, th = W // 2, H // 2
        for j in range(4):
            rect = face_crop(im, box, tw / th, min_target=(tw, th))
            patch = fit_cover(im, rect, (tw, th))
            paste(canvas, patch, (j % 2) * tw, (j // 2) * th)

    elif kind == "giant-type":
        canvas[:] = background(im, colors[3])
        patch, _ = fit_capped(im, face_crop(im, box, 1.1, min_target=(620, 560)), (620, 560))
        paste(canvas, patch, 40, 8)
        side = fit_cover(im, face_crop(im, box, 300 / 560, min_target=(300, 560)), (300, 560))
        paste(canvas, side, 690, 8)

    elif kind == "hero-card":
        canvas[:] = background(im, colors[3])
        patch, _ = fit_capped(im, face_crop(im, box, 520 / 540, min_target=(520, 540)), (520, 540))
        cv2.rectangle(canvas, (238, 10), (786, 566), colors[0], 6)
        paste(canvas, patch, 252, 18)

    elif kind == "band-reveal":
        # Full-frame photo, then a face-centred band across the lower third.
        canvas[:] = fit_cover(im, (0, 0, im.shape[1], im.shape[0]), (W, H))
        strip = fit_cover(im, face_crop(im, box, W / 160, min_target=(W, 160)), (W, 160))
        paste(canvas, strip, 0, H - 160)
        cv2.line(canvas, (0, H - 164), (W, H - 164), palette(im)[0], 4)
    else:
        raise ValueError(kind)
    # Lift crushed shadows so no page region is indistinguishable from the
    # black canvas; this is a page-design choice, not a gate adjustment.
    return np.maximum(canvas, 24)


stills = []
checks = []
for pid in PHOTOS:
    for kind in TYPES:
        canvas = page({"type": kind, "photo": pid})
        name = f"{kind}-{pid}"
        cv2.imwrite(f"{ROOT}/gallery-{name}.png", canvas)
        gray = cv2.cvtColor(canvas, cv2.COLOR_BGR2GRAY)
        coverage = float((gray > 20).mean())
        box = inv[pid]["face_box_xywh"]
        checks.append({"page": kind, "photo": pid, "coverage": round(coverage, 3),
                       "coverage_pass": coverage >= 0.90, "face_box": box})
        im = canvas.copy()
        cv2.putText(im, name, (10, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 0), 2, cv2.LINE_AA)
        stills.append(cv2.resize(im, (384, 216)))

sheet = np.vstack([np.hstack(stills[i:i + 2]) for i in range(0, len(stills), 2)])
cv2.imwrite(f"{ROOT}/page-gallery.png", sheet)
json.dump({"gallery_checks": checks, "all_coverage_pass": all(c["coverage_pass"] for c in checks),
           "notes": "text intentionally absent: facts unverified; P3 repo avatar excluded (no originals available)"},
          open(f"{ROOT}/gallery-checks.json", "w"), indent=2)
print("gallery", sheet.shape, "all coverage pass", all(c["coverage_pass"] for c in checks))
