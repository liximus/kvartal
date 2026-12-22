"""Small offline vector summaries for panning outside the active 3D neighbourhood."""
import json
from functools import lru_cache

from data_core.chunk_manager import chunk_file_path, chunk_fast_file_path
from data_core.places import _LIMIT, update_index


def labels():
    wanted = {"Деревня", "Село", "Город", "Квартал", "Район", "СНТ", "Станция", "Метро"}
    return [{"name": name, "kind": kind, "x_m": x, "y_m": y}
            for _, rows in update_index().values() for _, name, kind, x, y, _ in rows if kind in wanted]


def summaries(keys):
    output = {}
    for key in keys[:24]:
        try:
            a, b = map(int, key.split("_"))
            if max(abs(a), abs(b)) > _LIMIT:
                continue
            path = chunk_file_path(a, b)
            if not path.is_file():
                path = chunk_fast_file_path(a, b)
            output[key] = _summary(path, path.stat().st_mtime_ns)
        except (OSError, ValueError, TypeError, KeyError):
            continue
    return output


@lru_cache(maxsize=96)
def _summary(path, stamp):
    tile = json.loads(path.read_bytes())
    env = tile["environment"]
    def compact(points):
        out = []
        for x, y in points:
            pos = [round(x), round(y)]
            if not out or pos != out[-1]:
                out.append(pos)
        return out

    # Keep one entry per footprint. Parallel metadata preserves compatibility
    # with older clients which only draw b, g and w. Never fill courtyards.
    houses = [b for b in tile["buildings"] if b.get("area_m2", 0) > 15]
    rails = env.get("railways", [])
    return {
        "shops": [[p["x_m"], p["y_m"], p.get("name")] for p in env.get("storefronts", [])],
        "br": [[[[p["x_m"], p["y_m"]] for p in b["profile"]], b["width_m"]]
               for b in env.get("bridges", []) if b.get("profile")],
        "n": [[*b["centroid_m"], b["address"].split(", ")[-1]] for b in houses if b.get("address")],
        "r": [[compact(r["coords_m"]), r["width_m"], r.get("name")] for r in env.get("roads_centerlines", [])],
        "b": [compact(b["footprint_m"]) for b in houses],
        "houses": [[*b["centroid_m"], b.get("address"), b.get("name"), b.get("id"),
                    [compact(r) for r in b.get("holes_m", [])]] for b in houses],
        "g": [compact(g.get("polygon_m") or g.get("exterior_m", [])) for g in env.get("green_areas", [])],
        "w": [compact(w.get("polygon_m") or w.get("exterior_m", [])) for w in env.get("water", [])],
        "p": [compact(p["coords_m"]) for p in env.get("paths", []) if not p.get("underground")],
        "l": [compact(tr["coords_m"]) for tr in rails if not tr.get("underground") and tr.get("kind") != "subway"],
        "metro": [[compact(tr["coords_m"]), (tr.get("routes") or [{}])[0].get("color")]
                  for tr in rails if tr.get("kind") == "subway"],
        "stops": [{k: p.get(k) for k in ("name", "mode", "x", "y")} for p in env.get("rail_stops", [])],
    }



def basemap(x, y, scale, width, height):
    """Visible XYZ tiles and local coordinates of their corners, including meridian convergence."""
    import math
    from data_core.chunk_manager import _WORLD_PROJ as proj
    lat, lon = proj.m_to_latlon(x, y)
    if not (-85 < lat < 85 and -180 <= lon <= 180):
        return []
    zoom = max(4, min(19, round(math.log2(156543 * math.cos(math.radians(lat)) * scale))))
    n = 2 ** zoom
    def uv(a, b):
        lat, lon = proj.m_to_latlon(a, b)
        return (lon+180)/360*n, (1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2*n
    def xy(i, j):
        return proj.latlon_to_m(math.degrees(math.atan(math.sinh(math.pi*(1-2*j/n)))), i*360/n-180)
    us, vs = zip(*(uv(x+i*width/scale/2, y+j*height/scale/2) for i in [-1,1] for j in [-1,1]))
    ranges = [range(max(0, math.floor(min(v))), min(n, math.ceil(max(v)))) for v in (us,vs)]
    if len(ranges[0])*len(ranges[1]) > 120:
        return []
    return [[f"{zoom}/{i}/{j}",xy(i,j),xy(i+1,j),xy(i,j+1)] for i in ranges[0] for j in ranges[1]]
