"""Incremental local search over cached districts. Coordinates use the active world grid."""
from __future__ import annotations

import json
import difflib
import math
import os
import re
import threading
import time
from pathlib import Path

from data_core.chunk_manager import CHUNKS_DIR, CHUNK_SIZE_M, MOSCOW_WELCOME, _WORLD_PROJ, chunk_fast_file_path, chunk_file_path

_LOCK = threading.Lock()
_INDEX = None
_LAST_CHECK = 0.
_LIMIT = 500  # 250 km from the current origin; use a different local projection beyond it.
_NAMES = {"hamlet": "Деревня", "village": "Село", "town": "Город", "city": "Город",
          "neighbourhood": "Квартал", "suburb": "Район", "allotments": "СНТ",
          "tram_stop": "Трамвай", "bus_stop": "Остановка"}


def normalize(q):
    s = q.replace("\u200b","").casefold().replace("ё", "е")
    s = re.sub(r"\b(?:улица|ул|переулок|пер|проезд|проспект|пр-т|шоссе|дом|д|деревня|село|поселок|снт)\b", " ", s)
    s = re.sub(r"(?<=\d)\s*(корпус|корп|к|k)\.?\s*(?=\d)", " к", s)
    s = re.sub(r"(?<=\d)\s*(строение|стр|ст|с)\.?\s*(?=\d)", " с", s)
    s = re.sub(r"(?<=\d)\s*([a-zа-я])\b", lambda m: m[1].translate(
        str.maketrans("abcehkmoptxy", "авсенкмортху")), s)
    return " ".join(re.findall(r"[\w]+", s))


def cell(x):
    return math.floor(x / CHUNK_SIZE_M + .5)


def coordinate(name, lat, lon, kind="Координаты", x=None, y=None):
    if not (-85 <= lat <= 85 and -180 <= lon <= 180):
        return None
    remote = False
    if x is None:
        b = _WORLD_PROJ.bbox
        remote = abs(lat-b.center_lat)>2.25 or abs(lon-b.center_lon)*math.cos(math.radians(lat))>2.25
        # A UTM zone cannot project every point on Earth, especially the antipode.
        x, y = (0.,0.) if remote else _WORLD_PROJ.latlon_to_m(lat, lon)
    if not math.isfinite(x) or not math.isfinite(y):
        return None
    cx, cy = cell(x), cell(y)
    return {"name": name, "kind": kind, "lat": round(lat, 6), "lon": round(lon, 6),
            "x_m": round(x, 2), "y_m": round(y, 2), "cx": cx, "cy": cy,
            "outside": remote or max(abs(cx), abs(cy)) > _LIMIT}


def _records(scene):
    env = scene["environment"]
    rows, seen = [], set()
    def add(name, kind, xy, priority):
        if not name or not xy or (name,kind) in seen:
            return
        key = normalize(name)
        if not key:
            return
        seen.add((name,kind))
        rows.append((key, name, kind, xy[0], xy[1], priority))

    for v in env.get("places", []):
        add(v["name"], _NAMES.get(v["kind"], "Место"), (v["x"], v["y"]), 0)
    for b in scene["buildings"]:
        add(b.get("name"), "Здание", b["centroid_m"], 1)
        for label in b.get("aliases",[]):
            add(label, "Адрес", b["centroid_m"], 3)
        if b.get("address") and any(ch.isdigit() for ch in b["address"]):
            add(b["address"], "Дом", b["centroid_m"], 2)
    for point in env.get("address_points", []):
        add(point["name"], "Адрес", (point["x"],point["y"]), 3)
    for obj in env.get("platforms", []):
        if obj.get("polygon_m"):
            add(obj.get("name"), "Станция", obj["polygon_m"][0], 1)
    for rd in env.get("roads_centerlines", []):
        pts = rd["coords_m"]
        mid = max(0, len(pts)//2-1)
        if len(pts) < 2:
            continue
        xy = [(a+b)*.5 for a,b in zip(pts[mid], pts[mid+1])]
        add(rd.get("name"), "Улица", xy, 1)
    if "bbox_wgs84" in scene:
        from data_core.fusion.street_data import _extract
        bounds=scene["bounds_m"]
        for item in _extract(*scene['bbox_wgs84']):
            tags=item.get('tags',{})
            if item['type']!='node' or tags.get('railway')!='subway_entrance':
                continue
            lat,lon,name=item['lat'],item['lon'],tags.get('name')
            x,y=_WORLD_PROJ.latlon_to_m(lat,lon)
            if bounds["min_x"]<=x<bounds["max_x"] and bounds["min_y"]<=y<bounds["max_y"]:
                add("Метро · "+(name or "Вход"),"Метро",(x,y),0)
    for sf in env.get("street_furniture", []):
        if sf["kind"] in ("tram_stop", "bus_stop"):
            add(sf.get("name"), _NAMES[sf["kind"]], (sf["x"], sf["y"]), 1)
    for shop in env.get("storefronts", []):
        add(shop.get("name"), "Вывеска", (shop["x_m"], shop["y_m"]), 3)
    for water in env.get("water", []):
        ring = water.get("polygon_m") or water.get("exterior_m")
        if ring:
            add(water.get("name"), "Водоём", ring[0], 1)
    return rows


def update_index(force=False):
    global _INDEX, _LAST_CHECK
    with _LOCK:
        if _INDEX is not None and not force and time.monotonic() - _LAST_CHECK < 10:
            return _INDEX
        path = CHUNKS_DIR.parent / (CHUNKS_DIR.name + "_places3.json")
        if _INDEX is None:
            try:
                _INDEX = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                _INDEX = {}
        index = {}
        for file in sorted(CHUNKS_DIR.glob("chunk_*_*.json")):
            key = file.stem.removesuffix("_fast")
            if key in index:
                continue
            try:
                stamp = (file.name, file.stat().st_size, file.stat().st_mtime_ns)
                old = _INDEX.get(key)
                if old and tuple(old[0]) == stamp:
                    index[key] = old
                    continue
                scene = json.loads(file.read_bytes())
                index[key] = [stamp, _records(scene)]
            except (ValueError, KeyError, OSError):
                continue
        if _INDEX != index:
            try:
                tmp = path.with_suffix(f".{os.getpid()}.tmp")
                tmp.write_text(json.dumps(index, ensure_ascii=False, separators=(",",":")), encoding="utf-8")
                tmp.replace(path)
            except OSError:
                pass  # A read-only installation can still search its in-memory index.
        _INDEX = index
        _LAST_CHECK = time.monotonic()
        return index


def cities(q):
    from data_core.config import KOPTEVO_BBOX, OUTPUT_DIR, origin_id
    for name, aliases, lat, lon in [
        ("Москва", ("москва","мск","moscow"), KOPTEVO_BBOX.center_lat, KOPTEVO_BBOX.center_lon),
        ("Санкт-Петербург", ("санкт петербург","санктпетербург","спб","питер","петербург","saint petersburg"),59.938676, 30.314494),
        ("Казань", ("казань", "kazan"), 55.79, 49.12),
    ]:
        if len(q)>=2 and any(alias.startswith(q) for alias in aliases):
            folder = "chunks_v5" if name == "Москва" else "chunks_v5_" + origin_id(lat, lon)
            p = coordinate(name, lat, lon, "Город")
            if name == "Москва" and folder == CHUNKS_DIR.name:
                lat, lon = _WORLD_PROJ.m_to_latlon(*MOSCOW_WELCOME)
                p = coordinate(name, lat, lon, "Город")
            key = "_".join(str(cell(v)) for v in MOSCOW_WELCOME) if name == "Москва" else "0_0"
            p["cached"] = any((OUTPUT_DIR/folder/f"chunk_{key}{suffix}.json").is_file() for suffix in ("","_fast"))
            p["exact_city"] = q in aliases
            yield p


def search_local(q, origin=(0.,0.), limit=10):
    coord = re.fullmatch(r"\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*", q)
    if coord:
        lat, lon = map(float, coord.groups())
        result = coordinate(f"{lat:.5f}, {lon:.5f}", lat, lon)
        return [result] if result else []
    needle = normalize(q)
    if not needle:
        return []
    shortcuts = list(cities(needle))
    if any(p.get("exact_city") for p in shortcuts):
        return shortcuts
    tokens = needle.split()
    # Full addresses often include a city that is implicit in this local grid.
    # Do not strip the city when it refers to a different region.
    if len(tokens) > 1:
        local = next((p for p in cities(tokens[0]) if p["exact_city"] and not p["outside"]), None)
        if local:
            tokens.pop(0)
            needle = " ".join(tokens)
    category = {"мцк":"Станция","станция":"Станция","магазин":"Вывеска","метро":"Метро"}.get(tokens[0])
    if category:
        tokens = tokens[1:]
    numeric = [word for word in tokens if re.match(r"^(?:[кс])?\d", word)]
    hits = []
    index = update_index()
    for _, rows in index.values():
        for key, name, kind, x, y, priority in rows:
            if category and kind!=category and (category!="Метро" or kind!="Станция"):
                continue
            if not all(word in key for word in tokens):
                continue
            if numeric and any(word not in key.split() for word in numeric):
                continue
            dist = math.hypot(x-origin[0], y-origin[1])
            rank = (key != needle, not key.startswith(needle), priority, dist)
            hits.append((rank, key, name, kind, x, y))
    # Offer a nearby spelling only when there are no direct hits. Keep house
    # numbers exact, and narrow the candidate set before computing similarity.
    if not hits and not shortcuts and not category and len(tokens)==1 and len(needle)>=5 and not numeric:
        scores = {}
        for _,rows in index.values():
            for key,name,kind,x,y,priority in rows:
                first = key.split()[0]
                if first[:2]!=needle[:2] or abs(len(first)-len(needle))>2:
                    continue
                if first not in scores:
                    scores[first]=difflib.SequenceMatcher(None,needle,first).ratio()
                if scores[first]>=.78:
                    rank=(1-scores[first],True,priority,math.hypot(x-origin[0],y-origin[1]))
                    hits.append((rank,key,name,kind,x,y))
    results, seen = shortcuts, {}
    for rank, key, name, kind, x, y in sorted(hits):
        group = "Дом" if kind == "Адрес" else kind
        # Collapse duplicated platform and tile fragments without hiding
        # genuinely different settlements or addresses sharing a name.
        locations = seen.setdefault((key, group), [])
        radius = 4200 if group == "Улица" else 350 if group == "Станция" else 175
        if any(math.hypot(x-a,y-b)<radius for a,b in locations):
            continue
        locations.append((x,y))
        lat, lon = _WORLD_PROJ.m_to_latlon(x,y)
        result = coordinate(name, lat, lon, kind, x, y)
        if result:
            result["distance_m"] = round(rank[-1])
            results.append(result)
        if len(results) >= limit:
            break
    return results


def cached_regions():
    """Choose one measured street per connected group of tiles. No named teleports."""
    index = update_index()
    coords = {tuple(map(int, key.replace("chunk_", "").split("_"))) for key in index}
    regions = []
    while coords:
        queue, cells = [min(coords)], set()
        while queue:
            x,y = queue.pop()
            if (x,y) not in coords:
                continue
            coords.remove((x,y))
            cells.add((x,y))
            queue.extend(((x+1,y),(x-1,y),(x,y+1),(x,y-1)))
        if len(cells) < 3 and (0,0) not in cells:
            continue
        cx = sum(x for x,_ in cells)/len(cells)
        cy = sum(y for _,y in cells)/len(cells)
        candidates = []
        for x,y in sorted(cells):
            for _,name,kind,px,py,prio in index[f"chunk_{x}_{y}"][1]:
                if kind not in {"Деревня","Село","Город","Улица","Район","Квартал"}:
                    continue
                score = math.hypot(x-cx,y-cy) + (5 if kind == "Улица" else 0)
                candidates.append((score, name, kind, px, py))
        if candidates:
            _,name,kind,x,y = min(candidates)
            regions.append({"name": name, "kind": kind, "x_m": x, "y_m": y, "count": len(cells)})
    return sorted(regions, key=lambda a: -a["count"])[:10]


if __name__ == "__main__":
    print(len(update_index(force=True)), "tiles indexed")
    print(cached_regions())
