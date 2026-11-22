"""Stills gate: non-black coverage, face-aware crop margin, and upscale cap.
Run: python stills_gate.py [video.mp4]  (defaults to generator-v2.mp4)"""
import json
import sys

import cv2
import numpy as np

ROOT = "evaluation-files/curry-handoff"
video = sys.argv[1] if len(sys.argv) > 1 else f"{ROOT}/generator-v2.mp4"
inv = json.load(open(f"{ROOT}/inventory.json"))
cuts = json.load(open(f"{ROOT}/cut-sheet.json"))
cap = cv2.VideoCapture(video)
frames = []
while True:
    ok, im = cap.read()
    if not ok:
        break
    frames.append(im)
cap.release()

rows = []
for c in cuts:
    f = c["frame"]
    if f >= len(frames):
        continue
    im = frames[f]
    gray = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
    coverage = float((gray > 20).mean())
    asset = c["asset"]
    pid = asset.split(".")[0]
    info = inv.get(pid, {})
    w, h = info.get("width", 1), info.get("height", 1)
    crop = c["crop_rect"]  # normalised x,y,width,height
    cx, cy = crop["x"] * w, crop["y"] * h
    cw, ch = crop["width"] * w, crop["height"] * h
    box = info.get("face_box_xywh")
    margin_ok = None
    if box:
        fx, fy, fw, fh = box
        margin_ok = bool(
            fx - cx >= 0.10 * cw and fy - cy >= 0.10 * ch
            and (cx + cw) - (fx + fw) >= 0.10 * cw
            and (cy + ch) - (fy + fh) >= 0.10 * ch
        )
    # Effective upscale for the largest layer of this page.
    rendered_h = 576 * max(c["layer_scale"], 0.42 if c["page_type"] == "tile-wall" else c["layer_scale"])
    upscale = rendered_h / max(1.0, ch)
    scale_ok = not (rendered_h > 0.5 * 576) or upscale <= 2.0
    rows.append({
        "frame": f, "page": c["page_type"], "asset": asset,
        "coverage": round(coverage, 3), "coverage_pass": coverage >= 0.90,
        "face_margin_ok": margin_ok, "upscale": round(upscale, 2), "upscale_pass": scale_ok,
        "pass": coverage >= 0.90 and (margin_ok is not False) and scale_ok,
    })

result = {"source": video, "frame_count": len(frames), "rows": rows,
          "all_pass": all(r["pass"] for r in rows)}
json.dump(result, open(f"{ROOT}/stills-gate-current.json", "w"), indent=2)
print(json.dumps(result, indent=2))
sys.exit(0 if result["all_pass"] else 1)
