import sys, json, cv2, numpy as np, statistics as st
from collections import Counter, defaultdict

out = sys.argv[1]
paths = {"ref":"reference_videos_to_select/steph curry.MP4",
         "ren":"evaluation-files/wow-reviews/curry-hero-montage/curry-hero-v2.mp4"}
cuts = {"ref":[7.107107,7.807808,8.975642,9.042376,12.579246,12.612613,12.679346,
               13.713714,14.347681,16.149483,16.18285],
        "ren":[2.0,2.466667,5.833333,8.566667,12.166667,12.6,12.633333,12.666667,
               12.8,13.166667,13.5,14.166667,14.333333,14.4,14.5]}

def open_cap(name):
    cap = cv2.VideoCapture(paths[name])
    dur = cap.get(cv2.CAP_PROP_FRAME_COUNT)/cap.get(cv2.CAP_PROP_FPS)
    return cap, dur

def get_frame(cap, t, dur):
    t = max(0.0, min(t, dur - 0.02))
    cap.set(cv2.CAP_PROP_POS_MSEC, t*1000.0)
    ok, im = cap.read()
    if not ok: return None, None
    small = cv2.resize(im, (240,240))
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)
    hsv  = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    return gray, hsv

def hist_bgr(hsv):
    h = cv2.calcHist([hsv],[0,1,2],None,[16,8,8],[0,180,0,256,0,256])
    cv2.normalize(h, h)
    return h.flatten()

def luma(gray): return float(gray.mean())
def edge_den(gray):
    sx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    sy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    return float((np.abs(sx)+np.abs(sy)).mean())

def flow_feat(prev_gray, cur_gray):
    flow = cv2.calcOpticalFlowFarneback(prev_gray, cur_gray, None, 0.5,3,15,3,5,1.2,0)
    mag, ang = cv2.cartToPolar(flow[...,0], flow[...,1])
    w = mag
    tot = w.sum()
    if tot == 0: return 0.0, 0.0
    mean_ang = float(np.arctan2((w*np.sin(ang)).sum(), (w*np.cos(ang)).sum()))
    if mean_ang < 0: mean_ang += 2*np.pi
    return float(mag.mean()), mean_ang

def circular_dist(a,b):
    d = abs(a-b); return min(d, 2*np.pi-d)

def classify(luma_delta, hist_delta, flow_mag, pre_luma, post_luma):
    # rule-based; PROBABLY tier
    if post_luma > 0.75 and pre_luma < 0.45 and luma_delta > 0.35:
        return "white-flash"
    if flow_mag > 12 and luma_delta > 0.25:
        return "whip pan"
    if luma_delta < 0.2 and (post_luma-pre_luma) > 0 and abs(post_luma-pre_luma) < 0.15:
        return "dissolve"
    if luma_delta > 0.3 and flow_mag < 10:
        return "hard cut"
    if hist_delta > 0.5 and luma_delta > 0.2:
        return "glitch"
    if luma_delta < 0.08 and flow_mag < 4:
        return "none"
    return "hard cut"

results = {}
for name in ("ref","ren"):
    cap, dur = open_cap(name)
    recs = []
    for idx, t in enumerate(cuts[name], start=1):
        window_times = [t-0.5, t-0.3, t-0.05, t+0.05, t+0.3, t+0.5]
        frames = {}
        for wt in window_times:
            g, h = get_frame(cap, wt, dur)
            frames[wt] = (g, h)
        pre = [wt for wt in window_times if wt <= t + 1e-9]
        post = [wt for wt in window_times if wt >= t - 1e-9]
        g_pre_close, h_pre_close = frames[max(pre)]
        g_post_close, h_post_close = frames[min(post)]
        luma_pre = luma(g_pre_close); luma_post = luma(g_post_close)
        luma_delta = abs(luma_post - luma_pre) / 255.0
        hist_pre = hist_bgr(h_pre_close); hist_post = hist_bgr(h_post_close)
        hist_delta = float(cv2.compareHist(hist_pre, hist_post, cv2.HISTCMP_BHATTACHARYYA))
        edge_pre = edge_den(g_pre_close); edge_post = edge_den(g_post_close)
        edge_delta = abs(edge_post - edge_pre)
        flow_mag, flow_ang = flow_feat(g_pre_close, g_post_close)
        # luminance delta curve (6 samples), normalized per side within window
        luma_curve = [luma(frames[wt][0])/255.0 for wt in window_times]
        tr = classify(luma_delta, hist_delta, flow_mag, luma_pre/255.0, luma_post/255.0)
        recs.append({
            "ordinal": idx, "cut_time": round(t,6),
            "pre_luma_norm": round(luma_pre/255.0,4), "post_luma_norm": round(luma_post/255.0,4),
            "luma_delta_norm": round(luma_delta,4),
            "hist_bhattacharyya": round(hist_delta,4),
            "edge_pre": round(edge_pre,2), "edge_post": round(edge_post,2), "edge_delta": round(edge_delta,2),
            "flow_mag": round(flow_mag,3), "flow_angle_rad": round(flow_ang,4),
            "transition": tr,
            "luma_curve": [round(x,4) for x in luma_curve],
        })
    cap.release()
    results[name] = recs

# Align by ordinal position
n_pairs = min(len(results["ref"]), len(results["ren"]))
pairs = []
for i in range(n_pairs):
    a, b = results["ref"][i], results["ren"][i]
    transition_score = 0.0 if a["transition"]==b["transition"] else 1.0
    direction_score = circular_dist(a["flow_angle_rad"], b["flow_angle_rad"]) / np.pi
    hist_score = abs(a["hist_bhattacharyya"] - b["hist_bhattacharyya"])
    edge_score = abs(a["edge_delta"] - b["edge_delta"]) / 60.0  # normalize by plausible max edge diff
    luma_curve_a = np.array(a["luma_curve"]); luma_curve_b = np.array(b["luma_curve"])
    luma_score = float(np.abs(luma_curve_a - luma_curve_b).mean())
    luma_time_delta = abs(a["cut_time"] - b["cut_time"])
    summed = transition_score + direction_score + hist_score + edge_score + luma_score
    pairs.append({
        "pair_index": i+1,
        "ref_cut_time": a["cut_time"], "ren_cut_time": b["cut_time"],
        "cut_time_delta_s": round(luma_time_delta,6),
        "ref_transition": a["transition"], "ren_transition": b["transition"],
        "transition_score": round(transition_score,3),
        "ref_direction_rad": round(a["flow_angle_rad"],4), "ren_direction_rad": round(b["flow_angle_rad"],4),
        "direction_score": round(direction_score,4),
        "ref_hist_delta": a["hist_bhattacharyya"], "ren_hist_delta": b["hist_bhattacharyya"],
        "hist_score": round(hist_score,4),
        "ref_edge_delta": a["edge_delta"], "ren_edge_delta": b["edge_delta"],
        "edge_score": round(edge_score,4),
        "ref_luma_curve": a["luma_curve"], "ren_luma_curve": b["luma_curve"],
        "luma_score": round(luma_score,4),
        "summed_diff": round(summed,4),
    })
worst = sorted(pairs, key=lambda p:-p["summed_diff"])[:5]

orphan_ren = results["ren"][n_pairs:]
ref_hist = Counter(r["transition"] for r in results["ref"])
ren_hist = Counter(r["transition"] for r in results["ren"])

out_obj = {
    "n_cuts_ref": len(results["ref"]), "n_cuts_ren": len(results["ren"]),
    "n_aligned_pairs": n_pairs,
    "aligned_pairs": pairs,
    "worst_five": worst,
    "orphan_ren_cuts": [{"ordinal": r["ordinal"], "cut_time": r["cut_time"], "transition": r["transition"]} for r in orphan_ren],
    "transition_histogram_ref": dict(ref_hist),
    "transition_histogram_ren": dict(ren_hist),
    "ref_cut_details": results["ref"], "ren_cut_details": results["ren"],
}
json.dump(out_obj, open(f"{out}/layer3.json","w"), indent=2)

print("ALIGNED PAIRS (ordinal by ordinal):")
for p in pairs:
    print(f"  pair {p['pair_index']}: F@{p['ref_cut_time']}s [{p['ref_transition']}] vs R@{p['ren_cut_time']}s [{p['ren_transition']}] | dt={p['cut_time_delta_s']}s | "
          f"tr={p['transition_score']} dir={p['direction_score']} hist={p['hist_score']} edge={p['edge_score']} luma={p['luma_score']} SUM={p['summed_diff']}")
print("\nWORST FIVE (by summed diff):")
for p in worst:
    print(f"  pair {p['pair_index']}: SUM={p['summed_diff']} F@{p['ref_cut_time']}s[{p['ref_transition']}] R@{p['ren_cut_time']}s[{p['ren_transition']}]")
print("\nTRANSITION HISTOGRAM ref:", dict(ref_hist))
print("TRANSITION HISTOGRAM ren:", dict(ren_hist))
print("\nORPHAN REN CUTS (no ref counterpart):", out_obj["orphan_ren_cuts"])
