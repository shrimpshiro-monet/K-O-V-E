#!/usr/bin/env python3
"""Pre-render sanity checks. Usage: python3 validate_project.py project.json"""
import json, sys

if len(sys.argv) < 2:
    print("Usage: python3 validate_project.py project.json")
    sys.exit(1)

p = json.load(open(sys.argv[1]))["project"]
tracks = p["timeline"]["tracks"]
media = {m["id"]: m for m in p["mediaLibrary"]["items"]}
bad = []

def fail(msg): bad.append(msg); print("FAIL:", msg)
def ok(msg): print("ok  ", msg)

# 1. Check clip overlaps on each video track
for t in tracks:
    if t.get("type") != "video":
        continue
    cl = sorted(t.get("clips", []), key=lambda c: c["startTime"])
    for a, b in zip(cl, cl[1:]):
        if a["startTime"] + a["duration"] > b["startTime"] + 1e-6:
            fail(f"overlap {a['id']} ends {a['startTime']+a['duration']:.3f} > {b['id']} starts {b['startTime']:.3f}")

# 2. Check each clip's source range against media duration
for t in tracks:
    if t.get("type") != "video":
        continue
    for c in t.get("clips", []):
        m = media.get(c.get("mediaId"))
        if not m:
            fail(f"{c['id']} mediaId {c.get('mediaId')} not in library")
            continue
        md = m["metadata"]
        d = md.get("duration", 0)
        if c["outPoint"] > d + 1e-6:
            fail(f"{c['id']} source {c['inPoint']:.2f}-{c['outPoint']:.2f} beyond {m['id']} duration {d:.2f}")
        if abs((c["outPoint"] - c["inPoint"]) - c["duration"]) > 1e-3:
            fail(f"{c['id']} source length {c['outPoint']-c['inPoint']:.3f} != duration {c['duration']:.3f}")
        if t["type"] == "audio" and not md.get("hasAudio"):
            fail(f"{c['id']} audio from {m['id']} which has no audio")

# 3. Check transitions reference existing clips on same track
main = next(t for t in tracks if t["type"] == "video")
byid = {c["id"]: c for c in main["clips"]}
for x in main.get("transitions", []):
    for k in ("clipAId", "clipBId"):
        if x[k] not in byid:
            fail(f"transition {x['id']} references missing {x[k]}")
    if x["type"] != "hardCut":
        short = min(byid[x["clipAId"]]["duration"], byid[x["clipBId"]]["duration"])
        if x["duration"] > short:
            fail(f"{x['id']} {x['type']} {x['duration']}s longer than adjacent clip {short:.3f}s")

# 4. Non-main tracks shouldn't have transitions referencing main clips
for t in tracks:
    if t.get("type") == "video" and t["id"] != main["id"]:
        ids = {c["id"] for c in t.get("clips", [])}
        for x in t.get("transitions", []):
            if x["clipAId"] not in ids:
                fail(f"{t['id'][:12]} carries foreign transition {x['id']}")

# 5. Check effects on main-track clips
if main["clips"] and all(not c.get("effects") for c in main["clips"]):
    fail("no effects on any main-track clip")

# 6. Check timeline duration covers all clips
end = max(c["startTime"] + c["duration"] for t in tracks for c in t.get("clips", []))
if p["timeline"]["duration"] < end - 1e-6:
    fail(f"timeline.duration {p['timeline']['duration']} < last clip end {end:.3f}")

# 7. Check empty first N seconds
first = min(c["startTime"] for c in main["clips"])
if first > 0.05:
    fail(f"main track empty until {first:.3f}s")

# 8. Check for duplicate audio
aud = [(round(c["startTime"], 4), round(c["inPoint"], 4)) for t in tracks if t["type"] == "audio" for c in t.get("clips", [])]
if len(aud) != len(set(aud)):
    fail(f"duplicate audio clips: {aud}")

# 9. Check media placeholders
if not any(m.get("isPlaceholder") is False for m in media.values()):
    fail("all media are placeholders (relink before render)")

print(f"\n{len(bad)} problem(s)")
sys.exit(1 if bad else 0)
