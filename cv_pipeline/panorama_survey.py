"""Re-use already saved street views for nearby facades that failed exact lookup.

All input is local. An index is built from panorama poses that have a corresponding
JPEG. A visible facade must face the camera and pass three line-of-sight tests
against other buildings. Store paint evidence only, never copy source pictures.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from collections import Counter
from functools import lru_cache

import cv2
import numpy as np
from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon
from shapely.geometry.polygon import orient

from cv_pipeline.facade_hq import rectify_wall_from_pano
from cv_pipeline.facade_segformer import segment_crops_batch
from cv_pipeline.survey import _mode, combine
from data_core.chunk_manager import CHUNKS_DIR, _WORLD_PROJ
from data_core.config import CACHE_DIR
from data_core.fusion.appearance import cache_file

ROOT = CHUNKS_DIR.parent / (CHUNKS_DIR.name + "_survey")
POSES = ROOT / "panoramas.json"


def index_poses():
    jpgs = {p.stem: p for p in (CACHE_DIR / "yandex_pano_img").glob("*.jpg")}
    poses, seen = [], set()
    for path in sorted((CACHE_DIR / "yandex_pano_meta").glob("*.json")):
        try:
            m = json.loads(path.read_bytes())
            code = m.get("image_id")
            if not m.get("ok") or not code or code in seen:
                continue
            seen.add(code)
            x, y = _WORLD_PROJ.latlon_to_m(float(m["lat"]), float(m["lon"]))
            if max(abs(x), abs(y)) > 251000:
                continue
            for level in range(5):
                name = hashlib.sha1(f"pano_{code}_lvl{level}".encode()).hexdigest()[:16]
                if name not in jpgs:
                    continue
                # Metadata gives azimuth from geographic north. Rotation on the
                # projected grid differs by a few degrees even inside one zone.
                east, north = _WORLD_PROJ.latlon_to_m(m["lat"]+.001, m["lon"])
                shift = math.degrees(math.atan2(east-x, north-y))
                poses.append({"x": x, "y": y, "meta": m, "shift": round(shift, 4), "level": level, "file": name})
                break
        except (OSError, ValueError, TypeError, KeyError):
            continue
    ROOT.mkdir(exist_ok=True, parents=True)
    tmp = POSES.with_suffix(".tmp")
    tmp.write_text(json.dumps(poses, separators=(",",":")))
    tmp.replace(POSES)
    print("Saved panorama poses", len(poses), Counter(p["level"] for p in poses))
    return poses


@lru_cache(maxsize=1)
def local_index():
    try:
        poses = json.loads(POSES.read_bytes())
    except (OSError, ValueError):
        poses = []
    return poses, STRtree([Point(p["x"], p["y"]) for p in poses])


def buildings():
    result = []
    for path in sorted(CHUNKS_DIR.glob("chunk_*_*.json")):
        if path.stem.endswith("_fast") and path.with_name(path.name.replace("_fast.", ".")).is_file():
            continue
        data = json.loads(path.read_bytes())
        result.extend(data["buildings"])
    return result


def facing_views(poly, point, indices, poses, obstacles, limit=3):
    """Seek informative viewpoints along each facade, not only the nearest panorama."""
    ring = list(orient(poly, 1).exterior.coords)
    candidates = []
    for a,b in zip(ring, ring[1:]):
        length = math.dist(a,b)
        if length < 5.0:
            continue
        ux, uy = (b[0]-a[0])/length, (b[1]-a[1])/length
        for i in indices:
            pose = poses[i]
            x,y = pose["x"],pose["y"]
            dx,dy = x-a[0], y-a[1]
            dist = dx*uy-dy*ux
            if dist < 6.5 or dist > 65:
                continue
            along = dx*ux+dy*uy
            margin = max(0, -along, along-length)
            if margin > dist*.61:
                continue
            lo,hi = max(0,along-dist*.74),min(length,along+dist*.74)
            span = hi-lo
            if span < 5 or span/dist < .29:
                continue
            quality = min(1.0,span/14)*min(1.0,span/dist)*math.exp(-dist/80)
            quality *= 1.15 if pose["meta"].get("leaf_off") else 1.
            quality *= max(.68,1.-.53*margin/dist)
            candidates.append((quality,int(i),a,b,lo,hi))
    candidates.sort(reverse=True)
    picks = []
    for score,i,a,b,lo,hi in candidates:
        pose = poses[i]
        eye = (pose["x"],pose["y"])
        if any(math.dist(eye,(poses[k]["x"],poses[k]["y"]))<5 for _,k,*_ in picks):
            continue
        length = math.dist(a,b)
        ux,uy = (b[0]-a[0])/length,(b[1]-a[1])/length
        clear = True
        for fraction in (.24,.5,.76):
            u = lo+fraction*(hi-lo)
            # End just before the wall. Self-occlusion on concave outlines matters.
            target=(a[0]+u*ux+uy*.19,a[1]+u*uy-ux*.19)
            if len(obstacles.query(LineString([eye,target]),predicate="intersects")):
                clear=False
                break
        if clear:
            picks.append((score,i,a,b))
            if len(picks)>=limit:
                break
    return picks


def local_candidates(poly, height):
    """Fast nearby views for the inspector. Use the same sight lines as the survey."""
    from data_core.chunk_manager import CHUNK_SIZE_M, chunk_file_path, chunk_fast_file_path
    from data_core.fetchers.pano_provider import camera_view
    poses, tree = local_index()
    if not poses or poly.geom_type != "Polygon" or poly.is_empty:
        return []
    near = tree.query(poly, predicate="dwithin", distance=72.)
    if not len(near):
        return []
    cx = math.floor(poly.centroid.x / CHUNK_SIZE_M + .5)
    cy = math.floor(poly.centroid.y / CHUNK_SIZE_M + .5)
    solids = [poly]
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            path = chunk_file_path(cx+dx, cy+dy)
            if not path.exists():
                path = chunk_fast_file_path(cx+dx, cy+dy)
            try:
                data = json.loads(path.read_bytes())
            except (OSError, ValueError):
                continue
            for b in data.get("buildings", []):
                if b["passport"]["arch_class"] != "open_structure":
                    solids.append(Polygon(b["footprint_m"], b.get("holes_m", [])))
    picks = facing_views(poly, poly.centroid, near, poses, STRtree(solids), limit=12)
    output = []
    for _, i, a, end in picks:
        pose = poses[i]
        x, y = pose["x"], pose["y"]
        dist = poly.exterior.distance(Point(x, y))
        line = LineString([a, end])
        along = min(line.length*.82, max(line.length*.18, line.project(Point(x, y))))
        target = line.interpolate(along)
        view = camera_view(poly, pose["meta"], _WORLD_PROJ, height, x, y, dist, (target.x, target.y))
        output.append({**view, "level": pose["level"]})
    return output


def collect(only_missing=True):
    poses, tree=local_index()
    def shape(b):
        return Polygon(b["footprint_m"],b["holes_m"]).buffer(0)
    all_b=buildings()
    obstacles=STRtree([shape(b) for b in all_b if b["passport"]["arch_class"]!="open_structure"])
    result=[]
    for b in all_b:
        if (b["passport"]["arch_class"]=="open_structure" or b["area_m2"]<45
                or only_missing and b["appearance"]["source"]!="fallback_passport"):
            continue
        poly=shape(b)
        if poly.geom_type!="Polygon" or poly.is_empty:
            continue
        near=tree.query(poly,predicate="dwithin",distance=72.)
        if not len(near):
            continue
        choices=facing_views(poly,poly.centroid,near,poses,obstacles)
        if not choices:
            continue
        result.append((b,choices))
    print("Visible houses",len(result),Counter(b["appearance"]["source"] for b,_ in result))
    print("Views",sum(len(c) for _,c in result))
    return result



def estimate(rect, mask, info, quality):
    from cv_pipeline.facade_hq import estimate_window_spacing_m
    # Segmentation separates actual wall regions from trees, vehicles and sky.
    h, w = mask.shape
    valid = (mask == 2).astype(np.uint8)
    cover = valid[round(h*.15):round(h*.82),round(w*.15):round(w*.85)].mean()
    if cover < .275 or valid.mean() < .235:
        return None
    wall = cv2.erode(valid, np.ones((7,7), np.uint8)) > 0
    wall[:round(h*.10),:] = False
    wall[round(h*.79):,:] = False
    wall[:,:round(w*.12)] = False
    wall[:,round(w*.88):] = False
    if wall.sum() < 400:
        return None
    lab = cv2.cvtColor(rect,cv2.COLOR_RGB2LAB)
    lum = lab[:,:,0].astype(np.float32)
    var = cv2.blur(lum**2,(7,7))-cv2.blur(lum,(7,7))**2
    red, green, blue = np.moveaxis(rect.astype(np.float32),2,0)
    # Filter dark window glass together with highlights and paint boundaries.
    use = wall & (var<254) & (lum<242) & (lum>max(56,np.percentile(lum[wall],28)))
    use &= (green-np.maximum(red,blue)<13) & (blue-red<26)
    mode = _mode(lab[use])
    if not mode or use.mean()<.019:
        return None
    paint,fraction=mode
    # Diffuse light in shadow is cooler and darker. Estimate a restrained
    # exposure correction without turning dark red brick into white stucco.
    shadow = np.clip((174-paint[0])/100,0,1)
    paint[0] += 43*shadow
    paint[2] += shadow*min(8,max(1,136-paint[2]))
    if np.linalg.norm(paint[1:]-128)>59 or paint[2]<121:
        return None
    score=math.sqrt(float(use.mean()))*fraction*math.sqrt(float(cover))*(.62+quality*.59)
    if score<.076:
        return None
    spacing = None
    if info["span_m"]>13 and cover>.57:
        spacing=estimate_window_spacing_m(rect,valid,info["px_per_m"])
    return paint,score,spacing


def inspect(b, picks, poses):
    images=[]
    parts=[]
    sec=max(b["sections"],key=lambda s:s["height_m"])
    height=min(39.,max(3.,sec["base_m"]+sec["height_m"]))
    for quality,i,a,c in picks:
        pose=poses[i]
        path=CACHE_DIR/"yandex_pano_img"/(pose["file"]+".jpg")
        image=cv2.imread(str(path))
        if image is None or image.shape[1]<1000:
            continue
        meta={**pose["meta"],"origin_az":pose["meta"]["origin_az"]+pose["shift"]}
        rect,info=rectify_wall_from_pano(image,meta,pose["x"],pose["y"],2.45,a,c,-.75,height+1.15,15)
        if (rect.max(axis=2)<9).mean()>.12:
            continue
        images.append(cv2.cvtColor(rect,cv2.COLOR_BGR2RGB))
        parts.append((quality,i,info))
    samples,periods,files=[],[],[]
    masks,_=segment_crops_batch(images,batch_size=2,min_building_probability=.68)
    for rect,mask,(q,i,info) in zip(images,masks,parts):
        sample=estimate(rect,mask,info,q)
        if sample:
            lab,score,spacing=sample
            samples.append((lab,score))
            files.append(poses[i]["file"])
            if spacing:
                periods.append(spacing)
    result=combine(samples)
    if not result:
        return {}
    if len(periods)>1 and max(periods)-min(periods)<.43:
        result["spacing_m"]=round(float(np.median(periods)),2)
    result.update(files=files)
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reindex",action="store_true")
    parser.add_argument("--all",action="store_true",help="Check existing facade colours as well")
    args=parser.parse_args()
    cv2.setNumThreads(1)
    if not POSES.is_file() or args.reindex:
        index_poses()
    poses,_=local_index()
    tasks=collect(not args.all)
    tasks.sort(key=lambda t:(t[0]["appearance"]["source"]!="fallback_passport",-t[0]["area_m2"]))
    found=confirmed=0
    for j,(b,picks) in enumerate(tasks,1):
        dest=cache_file(b,ROOT)
        signature=hashlib.sha1(("v1"+str(b["footprint_m"])+str(b["sections"])+
                                str([poses[i]["file"] for _,i,*_ in picks])).encode()).hexdigest()[:18]
        if dest.exists():
            try:
                entry=json.loads(dest.read_bytes())
            except (OSError,ValueError):
                entry={}
        else:
            entry={}
        if entry.get("signature")!=signature:
            entry={"signature":signature,**inspect(b,picks,poses)}
            tmp=dest.with_suffix(".tmp")
            tmp.write_text(json.dumps(entry))
            tmp.replace(dest)
        if entry.get("wall"):
            found+=1
            if entry["support"]>=2 or entry["score"]>=.28:
                confirmed+=1
        if j==len(tasks) or j%25==0:
            print(f"{j}/{len(tasks)} · {found} palettes · {confirmed} high confidence",flush=True)


if __name__=="__main__":
    main()
