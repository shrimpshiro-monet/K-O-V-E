import json, sys, statistics as st
import cv2, numpy as np

out = sys.argv[1]
P = {}
for name in ("ref","ren"):
    p = json.load(open(f"{out}/{name}.ffprobe.json"))
    P[name] = {
        "duration": float(p["format"]["duration"]),
        "size": int(p["format"]["size"]),
        "streams": [(s.get("codec_name"), s.get("width"), s.get("height"), s.get("r_frame_rate"), s.get("nb_frames")) for s in p["streams"]],
        "cuts": sorted(float(x) for x in open(f"{out}/{name}.cuts.txt").read().split() if x.strip()),
    }

def fps_of(name):
    v = P[name]["streams"][0][3]
    a,b = v.split("/")
    return float(a)/float(b)

def intervals(cuts):
    return [round(cuts[i]-cuts[i-1], 6) for i in range(1,len(cuts))]

def burst_clusters(cuts, limit=0.5):
    iv = intervals(cuts)
    clusters=[]; i=1
    while i < len(cuts):
        if cuts[i]-cuts[i-1] < limit:
            j=i
            while j < len(cuts) and cuts[j]-cuts[j-1] < limit:
                j+=1
            clusters.append({"start": cuts[i-1], "end": cuts[j-1], "cuts_in_cluster": j-i+1})
            i=j
        else:
            i+=1
    return clusters

def holds(name, cuts, threshold_sec=3.0, pixel_frac_limit=0.02):
    dur=P[name]["duration"]; fps=fps_of(name)
    bounds=[0.0]+cuts+[dur]
    cap=cv2.VideoCapture({"ref":"reference_videos_to_select/steph curry.MP4","ren":"evaluation-files/wow-reviews/curry-hero-montage/curry-hero-v2.mp4"}[name])
    res=[]
    for k in range(len(bounds)-1):
        s,e=bounds[k],bounds[k+1]
        if e-s <= threshold_sec: continue
        ts=[s+i*0.5 for i in range(int((e-s)/0.5)+1) if s+i*0.5 < e-0.02]
        if not ts: continue
        frames=[]
        for t in ts:
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(round(t*fps)))
            ok,im=cap.read()
            if not ok: continue
            frames.append(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY))
        fracs=[float((np.abs(frames[i].astype(np.int16)-frames[i-1].astype(np.int16))>8).mean()) for i in range(1,len(frames))] if len(frames)>1 else [0.0]
        if st.mean(fracs) < pixel_frac_limit:
            res.append({"shot_index":k+1,"start":round(s,3),"end":round(e,3),"duration":round(e-s,3),"mean_pixel_frac":round(st.mean(fracs),5),"max_pixel_frac":round(max(fracs),5)})
    cap.release()
    return res

def dtw(a,b,cost=lambda x,y:abs(x-y)):
    n,m=len(a),len(b); INF=float("inf")
    D=[[INF]*(m+1) for _ in range(n+1)]; D[0][0]=0.0
    for i in range(1,n+1):
        for j in range(1,m+1):
            D[i][j]=cost(a[i-1],b[j-1])+min(D[i-1][j],D[i][j-1],D[i-1][j-1])
    i,j=n,m; path=[]
    while i>0 and j>0:
        path.append((i-1,j-1,round(abs(a[i-1]-b[j-1]),6)))
        step=min((D[i-1][j],(i-1,j)),(D[i][j-1],(i,j-1)),(D[i-1][j-1],(i-1,j-1)),key=lambda x:x[0])[1]
        i,j=step
    return D[n][m], D[n][m]/(n+m), path

def nearest_offsets(a,b):
    return [min(abs(x-y) for y in b) if b else None for x in a]

R={}
for name in ("ref","ren"):
    cuts=P[name]["cuts"]; iv=intervals(cuts)
    R[name]={
        "duration":P[name]["duration"], "streams":P[name]["streams"],
        "cuts":cuts, "cut_count":len(cuts),
        "shot_bounds":[0.0]+cuts+[P[name]["duration"]],
        "shot_durations":[round(x,6) for x in [cuts[0]-0.0]+iv+[P[name]["duration"]-cuts[-1]]],
        "intervals":iv,
        "interval_stats":{
            "min":min(iv),"max":max(iv),"mean":round(st.mean(iv),6),
            "median":round(st.median(iv),6),"stdev":round(st.stdev(iv),6) if len(iv)>1 else 0.0,
            "bins":{
                "<0.1s":sum(1 for x in iv if x<0.1),
                "0.1-0.5s":sum(1 for x in iv if 0.1<=x<0.5),
                "0.5-1s":sum(1 for x in iv if 0.5<=x<1),
                "1-2s":sum(1 for x in iv if 1<=x<2),
                "2-3s":sum(1 for x in iv if 2<=x<3),
                ">=3s":sum(1 for x in iv if x>=3)}},
        "bursts":burst_clusters(cuts),
        "holds":holds(name,cuts),
    }
R["cross"]={
    "cut_count_delta": R["ren"]["cut_count"]-R["ref"]["cut_count"],
    "duration_delta_s": round(R["ren"]["duration"]-R["ref"]["duration"],6),
    "longest_shot_ref":max(R["ref"]["shot_durations"]),"longest_shot_ren":max(R["ren"]["shot_durations"]),
    "longest_shot_delta_s":round(max(R["ren"]["shot_durations"])-max(R["ref"]["shot_durations"]),6),
    "static_duration_ref":sum(x for x in R["ref"]["shot_durations"] if x>3),
    "static_duration_ren":sum(x for x in R["ren"]["shot_durations"] if x>3),
    "dtw_cut_timestamps_total_s":None,"dtw_cut_timestamps_normalized_s":None,
    "dtw_intervals_total_s":None,"dtw_intervals_normalized_s":None,
    "nearest_ref_cut_to_ren_max_s":None,"nearest_ren_cut_to_ref_max_s":None,
}
a,b=R["ref"]["cuts"],R["ren"]["cuts"]
tot,norm,path=dtw(a,b); R["cross"]["dtw_cut_timestamps_total_s"]=round(tot,6); R["cross"]["dtw_cut_timestamps_normalized_s"]=round(norm,6)
R["cross"]["dtw_path_max_local_cost_s"]=max(p[2] for p in path)
R["cross"]["dtw_worst_pair"]=max(path,key=lambda p:p[2])
ia,ib=R["ref"]["intervals"],R["ren"]["intervals"]
tot2,norm2,_=dtw(ia,ib); R["cross"]["dtw_intervals_total_s"]=round(tot2,6); R["cross"]["dtw_intervals_normalized_s"]=round(norm2,6)
off=nearest_offsets(a,b); R["cross"]["nearest_ref_cut_to_ren_max_s"]=round(max(off),6)
R["cross"]["nearest_ref_cut_to_ren_mean_s"]=round(st.mean(off),6)
R["cross"]["top3_ref_cut_nearest_offsets"]=sorted([{"ref_cut":round(x,6),"offset_s":round(o,6)} for x,o in zip(a,off)],key=lambda d:-d["offset_s"])[:3]
off2=nearest_offsets(b,a); R["cross"]["nearest_ren_cut_to_ref_max_s"]=round(max(off2),6)
R["cross"]["nearest_ren_cut_to_ref_mean_s"]=round(st.mean(off2),6)
R["cross"]["top3_ren_cut_nearest_offsets"]=sorted([{"ren_cut":round(x,6),"offset_s":round(o,6)} for x,o in zip(b,off2)],key=lambda d:-d["offset_s"])[:3]
R["cross"]["ref_bursts"]=R["ref"]["bursts"]; R["cross"]["ren_bursts"]=R["ren"]["bursts"]
R["cross"]["ref_holds"]=R["ref"]["holds"]; R["cross"]["ren_holds"]=R["ren"]["holds"]
json.dump(R,open(f"{out}/layer1.json","w"),indent=2)
print(json.dumps(R,indent=2))
