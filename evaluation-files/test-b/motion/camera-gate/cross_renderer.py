"""OpenCV half of the cross-renderer gate: same camera JSON, same page image.
Threshold is RMS in 8-bit intensity levels, NOT pixels."""
import json

import cv2
import numpy as np

HERE = "evaluation-files/test-b/motion/camera-gate"
S01 = "evaluation-files/test-b/motion/out/replica/s01"
wall = cv2.imread(f"{S01}/wall-page.png")
poses = json.load(open(f"{HERE}/cross-renderer-poses.json"))
results_path = f"{HERE}/camera-gate-results.json"
results = json.load(open(results_path))
rows = []
for pose in poses:
    cx, cy, s = pose["camx"], pose["camy"], pose["scale"]
    M = np.array([[s, 0, s * (-1000 - cx) + 512.0],
                  [0, s, s * (-500 - cy) + 288.0]], np.float64)
    cv_img = cv2.warpAffine(wall, M, (1024, 576), flags=cv2.INTER_LINEAR,
                            borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0))
    gl = cv2.imread(f"{HERE}/cross-renderer-gl-{pose['name']}.png")
    if gl is None or gl.shape != cv_img.shape:
        raise SystemExit(f"missing/bad WebGL PNG for {pose['name']}")
    d = cv_img.astype(np.float32) - gl.astype(np.float32)
    rms = float(np.sqrt((d * d).mean()))
    rows.append({"pose": pose["name"], "camx": round(cx, 3), "camy": round(cy, 3),
                 "scale": round(s, 5), "rms_levels": round(rms, 3),
                 "max_diff_levels": float(np.abs(d).max()), "pass": rms < 1.0})
    cv2.imwrite(f"{HERE}/cross-renderer-opencv-{pose['name']}.png", cv_img)

results["crossRenderer"] = {
    "unit": "RMS in 8-bit intensity levels (not pixels)",
    "threshold_levels": 1.0,
    "poses": rows,
    "all_pass": all(r["pass"] for r in rows),
}
json.dump(results, open(results_path, "w"), indent=2)
print(json.dumps(results["crossRenderer"], indent=2))
