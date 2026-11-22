"""OpenCV half of the cross-renderer gate: same camera JSON, same page image."""
import json
import os

import cv2
import numpy as np

HERE = "evaluation-files/test-b/motion/camera-gate"
S01 = "evaluation-files/test-b/motion/out/replica/s01"
cam = json.load(open(f"{S01}/camera-final.json"))
f = "19"
cx, cy, s = cam["camx"][f], cam["camy"][f], cam["scale"][f]
wall = cv2.imread(f"{S01}/wall-page.png")
M = np.array([[s, 0, s * (-1000 - cx) + 512.0],
              [0, s, s * (-500 - cy) + 288.0]], np.float64)
cv_img = cv2.warpAffine(wall, M, (1024, 576), flags=cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0))
gl_bgr = cv2.imread(f"{HERE}/cross-renderer-gl.png")
if gl_bgr is None or gl_bgr.shape != cv_img.shape:
    raise SystemExit("missing or wrong-sized WebGL warp PNG")
d = cv_img.astype(np.float32) - gl_bgr.astype(np.float32)
rms = float(np.sqrt((d * d).mean()))
maxd = float(np.abs(d).max())
shift = round(float(np.sqrt((d * d).mean())), 3)

results_path = f"{HERE}/camera-gate-results.json"
results = json.load(open(results_path)) if os.path.exists(results_path) else {}
results["crossRenderer"] = {
    "frame": int(f), "camx": cx, "camy": cy, "scale": s,
    "rms": round(rms, 3), "maxDiff": maxd,
    "pass_1px_rms": rms < 1.0,
    "note": "RMS in 8-bit BGR levels; ~1 level ~= sub-pixel alignment at this scale",
}
json.dump(results, open(results_path, "w"), indent=2)
cv2.imwrite(f"{HERE}/cross-renderer-opencv.png", cv_img)
print(json.dumps(results["crossRenderer"], indent=2))
