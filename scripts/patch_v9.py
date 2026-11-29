#!/usr/bin/env python3
"""v9 -> v10: truncate outPoints to reference intervals, last clip to ref end,
clamp short-adjacent transitions, restore audio starts from v8.
Usage: python3 patch_v9.py v9.json v8.json out.json REF_END"""
import json, sys
src, v8src, dst, ref_end = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4])
d = json.load(open(src)); p = d["project"]
v8 = json.load(open(v8src))["project"]
tr = p["timeline"]["tracks"]
main = [t for t in tr if t["type"] == "video"][0]
cl = sorted(main["clips"], key=lambda c: c["startTime"])
log = []
for a, b in zip(cl, cl[1:]):
    a["duration"] = round(b["startTime"] - a["startTime"], 6)
    a["outPoint"] = round(a["inPoint"] + a["duration"], 6)
last = cl[-1]
last["duration"] = round(ref_end - last["startTime"], 6)
last["outPoint"] = round(last["inPoint"] + last["duration"], 6)
log.append(f"clips truncated; last clip {last['duration']}s")
byid = {c["id"]: c for c in cl}
for x in main["transitions"]:
    if x["type"] != "hardCut":
        m = min(byid[x["clipAId"]]["duration"], byid[x["clipBId"]]["duration"])
        if x["duration"] > m:
            x["duration"] = round(m, 6); log.append(f"{x['id']} clamped to {m:.3f}")
aud = [t for t in tr if t["type"] == "audio"][0]
a8 = sorted([c for t in v8["timeline"]["tracks"] if t["type"] == "audio" for c in t["clips"]], key=lambda c: c["startTime"])
for c, cut, src8 in zip(sorted(aud["clips"], key=lambda c: c["id"]), cl[1:], a8):
    c["startTime"] = cut["startTime"]; c["inPoint"] = src8["inPoint"]
    c["outPoint"] = round(c["inPoint"] + c["duration"], 6)
log.append("audio starts set to cuts 1..10, inPoints from v8")
p["timeline"]["duration"] = ref_end
json.dump(d, open(dst, "w"), indent=2); print("\n".join(log))
