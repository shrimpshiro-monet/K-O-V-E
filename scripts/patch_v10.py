#!/usr/bin/env python3
"""v10 -> v11: add lead-in clip (0 -> first cut) and a crossfade into clip 0.
Usage: python3 patch_v10.py in.json out.json SRC_START [MEDIA_ID]"""
import json, copy, re, sys
src, dst, in_pt = sys.argv[1], sys.argv[2], float(sys.argv[3])
media = sys.argv[4] if len(sys.argv) > 4 else "ignites"
d = json.load(open(src)); p = d["project"]
main = [t for t in p["timeline"]["tracks"] if t["type"] == "video"][0]
cl = sorted(main["clips"], key=lambda c: c["startTime"])
first = cl[0]
dur = round(first["startTime"], 6)
lead = copy.deepcopy(first)
lead.update(id="clip-pipeline-lead", mediaId=media, startTime=0, duration=dur,
            inPoint=in_pt, outPoint=round(in_pt + dur, 6))
for i, e in enumerate(lead.get("effects", [])):
    e["id"] = f"clip-pipeline-lead-fx{i}"
main["clips"].insert(0, lead)
tid = "transition-pipeline-lead"
main["transitions"].insert(0, {"id": tid, "clipAId": lead["id"], "clipBId": first["id"],
    "type": "crossfade", "duration": round(min(0.25, first["duration"], dur), 6), "params": {},
    "rationale": f"Transition into first reference cut at {first['startTime']}s"})
st = p["directorPlanState"]
st["commit"]["ownedClipIds"].insert(0, lead["id"])
st["commit"]["ownedTransitionIds"].insert(0, tid)
s = st["lastReplay"]["summary"]
s = re.sub(r"\d+ clip\(s\)", f"{len(st['commit']['ownedClipIds'])} clip(s)", s, count=1)
s = re.sub(r"\d+ transition\(s\)", f"{len(st['commit']['ownedTransitionIds'])} transition(s)", s, count=1)
st["lastReplay"]["summary"] = s
json.dump(d, open(dst, "w"), indent=2)
print(f"lead-in {media} {in_pt}-{lead['outPoint']} at 0, {dur}s; transitions now {len(main['transitions'])}")
