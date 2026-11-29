import sys, json, cv2, numpy as np

out = sys.argv[1]
paths = {
    "ref": "reference_videos_to_select/steph curry.MP4",
    "ren": "evaluation-files/wow-reviews/curry-hero-montage/curry-hero-v10.mp4",
}
grid_dt = 0.125  # 8 Hz sampling

def pearson(x, y):
    x = np.asarray(x, dtype=np.float64); y = np.asarray(y, dtype=np.float64)
    if len(x) < 2: return float("nan")
    xc = x - x.mean(); yc = y - y.mean()
    denom = np.sqrt(np.sum(xc**2) * np.sum(yc**2))
    if denom == 0: return float("nan")
    return float(np.sum(xc*yc) / denom)

def analyze(path):
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS)
    n_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    duration = n_frames / fps
    frames = []
    while True:
        ok, im = cap.read()
        if not ok: break
        small = cv2.resize(im, (240, 240))
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)
        frames.append(gray)
    cap.release()
    flow_times, flow_mags, flow_ang = [], [], []
    for i in range(len(frames) - 1):
        flow = cv2.calcOpticalFlowFarneback(
            frames[i], frames[i+1], None,
            pyr_scale=0.5, levels=3, winsize=15, iterations=3,
            poly_n=5, poly_sigma=1.2, flags=0
        )
        mag, ang = cv2.cartToPolar(flow[...,0], flow[...,1])
        t = i / fps
        flow_times.append(t)
        flow_mags.append(float(mag.mean()))
        w = mag
        sin_sum = float(np.sum(w * np.sin(ang)))
        cos_sum = float(np.sum(w * np.cos(ang)))
        mean_ang = float(np.arctan2(sin_sum, cos_sum))
        if mean_ang < 0: mean_ang += 2*np.pi
        flow_ang.append(mean_ang)
    n_grid = int(duration / grid_dt)
    grid_times = np.array([i * grid_dt for i in range(n_grid)])
    mag_grid = np.interp(grid_times, flow_times, flow_mags)
    ang_grid = np.interp(grid_times, flow_times, flow_ang)
    return {
        "duration": float(duration), "n_frames": n_frames, "fps": float(fps),
        "grid_times": grid_times.tolist(), "mag_grid": mag_grid.tolist(),
        "ang_grid": ang_grid.tolist(),
    }

results = {name: analyze(p) for name, p in paths.items()}
min_dur = min(results["ref"]["duration"], results["ren"]["duration"])
common_n = int(min_dur / grid_dt)
common_times = np.array([i * grid_dt for i in range(common_n)])

ref_mag_c = np.interp(common_times, results["ref"]["grid_times"], results["ref"]["mag_grid"])
ren_mag_c = np.interp(common_times, results["ren"]["grid_times"], results["ren"]["mag_grid"])
ref_ang_c = np.interp(common_times, results["ref"]["grid_times"], results["ref"]["ang_grid"])
ren_ang_c = np.interp(common_times, results["ren"]["grid_times"], results["ren"]["ang_grid"])

# Normalize magnitude to [0,1] per curve (min-max)
ref_mag_n = (ref_mag_c - ref_mag_c.min()) / (ref_mag_c.max() - ref_mag_c.min() + 1e-12)
ren_mag_n = (ren_mag_c - ren_mag_c.min()) / (ren_mag_c.max() - ren_mag_c.min() + 1e-12)
# Normalize direction to [0,1]
ref_ang_n = ref_ang_c / (2*np.pi)
ren_ang_n = ren_ang_c / (2*np.pi)

r_mag = pearson(ref_mag_n, ren_mag_n)

# DTW on direction (circular distance)
def dtw_circular(a, b):
    n, m = len(a), len(b); INF = float("inf")
    D = np.full((n+1, m+1), INF); D[0,0] = 0.0
    for i in range(1, n+1):
        for j in range(1, m+1):
            da = abs(a[i-1] - b[j-1]); da = min(da, 2*np.pi - da)
            D[i,j] = da + min(D[i-1,j], D[i,j-1], D[i-1,j-1])
    return float(D[n,m] / (n+m))

dtw_dir = dtw_circular(ref_ang_c, ren_ang_c)

mag_diff = np.abs(ref_mag_n - ren_mag_n)
mag_max_idx = int(np.argmax(mag_diff))
ang_diff = np.abs(ref_ang_c - ren_ang_c)
ang_diff = np.minimum(ang_diff, 2*np.pi - ang_diff)
ang_max_idx = int(np.argmax(ang_diff))

top3_mag_idx = np.argsort(mag_diff)[::-1][:3]
top3_mag = sorted([(float(common_times[i]), float(mag_diff[i]), float(ref_mag_n[i]), float(ren_mag_n[i])) for i in top3_mag_idx])
top3_ang_idx = np.argsort(ang_diff)[::-1][:3]
top3_ang = sorted([(float(common_times[i]), float(ang_diff[i]), float(ref_ang_c[i]), float(ren_ang_c[i])) for i in top3_ang_idx])

report = {
    "sample_hz": 8.0,
    "grid_dt_s": grid_dt,
    "ref_duration_s": results["ref"]["duration"],
    "ren_duration_s": results["ren"]["duration"],
    "min_common_duration_s": float(min_dur),
    "n_common_samples": int(common_n),
    "ref_mag_norm": ref_mag_n.tolist(),
    "ren_mag_norm": ren_mag_n.tolist(),
    "ref_angle_norm": ref_ang_n.tolist(),
    "ren_angle_norm": ren_ang_n.tolist(),
    "common_times": common_times.tolist(),
    "pearson_r_magnitude": r_mag,
    "dtw_direction_normalized_s_per_step": dtw_dir,
    "max_magnitude_divergence": {
        "time_s": float(common_times[mag_max_idx]),
        "value": float(mag_diff[mag_max_idx]),
        "ref_mag_norm": float(ref_mag_n[mag_max_idx]),
        "ren_mag_norm": float(ren_mag_n[mag_max_idx]),
    },
    "max_direction_divergence": {
        "time_s": float(common_times[ang_max_idx]),
        "value_rad": float(ang_diff[ang_max_idx]),
        "value_norm": float(ang_diff[ang_max_idx] / (2*np.pi)),
        "ref_angle_rad": float(ref_ang_c[ang_max_idx]),
        "ren_angle_rad": float(ren_ang_c[ang_max_idx]),
    },
    "top3_magnitude_divergence": top3_mag,
    "top3_direction_divergence": top3_ang,
}
json.dump(report, open(f"{out}/layer2.json", "w"), indent=2)
print(json.dumps(report, indent=2))
