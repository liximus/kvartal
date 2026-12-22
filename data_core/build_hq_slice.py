from __future__ import annotations

import json
import math
import time
from pathlib import Path
from typing import Any

import numpy as np
import requests
from shapely.geometry import LineString, Point, Polygon, box

from cv_pipeline.facade_hq import (
    decompose_roof_wings,
    extract_hq_facade_for_building,
    save_debug_rectified_sheet,
)
from data_core.config import KOPTEVO_BBOX, OUTPUT_DIR, LocalProjector

# Vertical Slice bounds in koptevo_tile.json local meters:
# Covers Koptevskaya 34 (corner brick stalinka), neighboring Soviet panels & residential courtyard,
# Mikhalkovo tram loop, and MCC Koptevo elevated concourse + platforms + vestibules.
SLICE_MIN_X = -35.0
SLICE_MAX_X = 275.0
SLICE_MIN_Y = -215.0
SLICE_MAX_Y = 125.0

SLICE_CX = (SLICE_MIN_X + SLICE_MAX_X) * 0.5
SLICE_CY = (SLICE_MIN_Y + SLICE_MAX_Y) * 0.5

DRIVABLE_ROADS = {
    "primary", "secondary", "tertiary", "tertiary_link",
    "residential", "unclassified", "service", "living_street",
}

_TRANSLIT = str.maketrans({
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh",
    "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o",
    "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "h", "ц": "ts",
    "ч": "ch", "ш": "sh", "щ": "sch", "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
    "А": "A", "Б": "B", "В": "V", "Г": "G", "Д": "D", "Е": "E", "Ё": "E", "Ж": "Zh",
    "З": "Z", "И": "I", "Й": "Y", "К": "K", "Л": "L", "М": "M", "Н": "N", "О": "O",
    "П": "P", "Р": "R", "С": "S", "Т": "T", "У": "U", "Ф": "F", "Х": "H", "Ц": "Ts",
    "Ч": "Ch", "Ш": "Sh", "Щ": "Sch", "Ъ": "", "Ы": "Y", "Ь": "", "Э": "E", "Ю": "Yu", "Я": "Ya",
})


def _to_ascii(s: str) -> str:
    return s.translate(_TRANSLIT).encode("ascii", "ignore").decode("ascii")


def _make_terrain_sampler(terrain: dict[str, Any], bounds_m: dict[str, Any]):
    heights = np.array(terrain["heights_m"], dtype=np.float32)
    rows, cols = heights.shape
    b = terrain.get("bounds_m") or bounds_m
    min_x, max_x = float(b["min_x"]), float(b["max_x"])
    min_y, max_y = float(b["min_y"]), float(b["max_y"])

    def sample(x: float, y: float) -> float:
        u = np.clip((x - min_x) / max(1e-6, max_x - min_x), 0.0, 1.0) * (cols - 1)
        v = np.clip((max_y - y) / max(1e-6, max_y - min_y), 0.0, 1.0) * (rows - 1)
        c0 = int(math.floor(u))
        r0 = int(math.floor(v))
        c1 = min(cols - 1, c0 + 1)
        r1 = min(rows - 1, r0 + 1)
        du = u - c0
        dv = v - r0
        z00 = heights[r0, c0]
        z10 = heights[r0, c1]
        z01 = heights[r1, c0]
        z11 = heights[r1, c1]
        return float((1 - du) * (1 - dv) * z00 + du * (1 - dv) * z10 + (1 - du) * dv * z01 + du * dv * z11)

    return sample


def _shift_pt(pt: list[float]) -> list[float]:
    return [round(float(pt[0]) - SLICE_CX, 2), round(float(pt[1]) - SLICE_CY, 2)]


def _shift_ring(ring: list[list[float]]) -> list[list[float]]:
    return [_shift_pt(p) for p in ring]


def _clip_line_to_box(coords: list[list[float]], clip_box) -> list[list[list[float]]]:
    if len(coords) < 2:
        return []
    ls = LineString(coords)
    inter = ls.intersection(clip_box)
    if inter.is_empty:
        return []
    out: list[list[list[float]]] = []
    if inter.geom_type == "LineString":
        pts = list(inter.coords)
        if len(pts) >= 2:
            out.append([[round(x - SLICE_CX, 2), round(y - SLICE_CY, 2)] for x, y in pts])
    elif inter.geom_type == "MultiLineString":
        for g in inter.geoms:
            pts = list(g.coords)
            if len(pts) >= 2:
                out.append([[round(x - SLICE_CX, 2), round(y - SLICE_CY, 2)] for x, y in pts])
    return out


def _clip_poly_to_box(ring: list[list[float]], clip_box) -> list[list[list[float]]]:
    if len(ring) < 3:
        return []
    poly = Polygon(ring)
    if not poly.is_valid:
        poly = poly.buffer(0)
    inter = poly.intersection(clip_box)
    if inter.is_empty:
        return []
    out: list[list[list[float]]] = []
    geoms = [inter] if inter.geom_type == "Polygon" else (list(inter.geoms) if inter.geom_type == "MultiPolygon" else [])
    for g in geoms:
        if g.area < 2.0:
            continue
        pts = list(g.exterior.coords)
        out.append([[round(x - SLICE_CX, 2), round(y - SLICE_CY, 2)] for x, y in pts])
    return out


def _generate_parked_cars(
    roads: list[dict[str, Any]],
    parkings: list[dict[str, Any]],
    bld_polys_shifted: list[Polygon],
    rail_lines_shifted: list[LineString],
    terrain_sample_shifted,
) -> list[dict[str, Any]]:
    """Generates realistic parked cars along courtyard service drives and inside parking polygons."""
    rng = np.random.default_rng(2026)
    cars: list[dict[str, Any]] = []
    occupied: list[tuple[float, float]] = []

    def can_place(x: float, y: float, min_sep: float = 5.4) -> bool:
        pt = Point(x, y)
        for ox, oy in occupied:
            if math.hypot(x - ox, y - oy) < min_sep:
                return False
        for bp in bld_polys_shifted:
            if bp.distance(pt) < 2.4:
                return False
        for rl in rail_lines_shifted:
            if rl.distance(pt) < 4.5:
                return False
        return True

    # 1. Along residential / service courtyard roads
    for rd in roads:
        if rd["kind"] not in ("service", "residential", "living_street"):
            continue
        coords = rd["coords_m"]
        if len(coords) < 2:
            continue
        ls = LineString(coords)
        if ls.length < 14.0:
            continue
        offset_m = max(2.2, float(rd.get("width_m", 4.5)) * 0.48)
        d = 6.0
        while d < ls.length - 6.0:
            if rng.random() < 0.62:
                p0 = ls.interpolate(d)
                p1 = ls.interpolate(min(ls.length, d + 1.0))
                dx, dy = p1.x - p0.x, p1.y - p0.y
                L = math.hypot(dx, dy) + 1e-6
                ux, uy = dx / L, dy / L
                nx, ny = -uy, ux
                side = 1.0 if rng.random() < 0.5 else -1.0
                cx = p0.x + nx * offset_m * side
                cy = p0.y + ny * offset_m * side
                if can_place(cx, cy):
                    yaw = math.atan2(dx, dy) + (0.0 if rng.random() < 0.5 else math.pi)
                    occupied.append((cx, cy))
                    cars.append({
                        "x_m": round(cx, 2),
                        "y_m": round(cy, 2),
                        "z_m": round(terrain_sample_shifted(cx, cy), 2),
                        "yaw_rad": round(yaw, 3),
                        "kind": str(rng.choice(["sedan", "hatch", "suv", "van"], p=[0.42, 0.28, 0.22, 0.08])),
                        "color_idx": int(rng.integers(0, 8)),
                    })
            d += float(rng.uniform(6.5, 11.5))

    # 2. Inside OSM parking lots
    for pk in parkings:
        ring = pk.get("polygon_m", [])
        if len(ring) < 3:
            continue
        poly = Polygon(ring)
        if poly.area < 30.0:
            continue
        minx, miny, maxx, maxy = poly.bounds
        # Align parking rows to longest bounding edge
        for x in np.arange(minx + 2.5, maxx - 2.0, 3.2):
            for y in np.arange(miny + 2.8, maxy - 2.0, 6.2):
                if rng.random() < 0.58 and poly.contains(Point(x, y)) and can_place(x, y, min_sep=3.0):
                    occupied.append((x, y))
                    cars.append({
                        "x_m": round(float(x), 2),
                        "y_m": round(float(y), 2),
                        "z_m": round(terrain_sample_shifted(float(x), float(y)), 2),
                        "yaw_rad": round(float(rng.choice([0.0, math.pi])), 3),
                        "kind": str(rng.choice(["sedan", "hatch", "suv"], p=[0.45, 0.30, 0.25])),
                        "color_idx": int(rng.integers(0, 8)),
                    })

    return cars[:110]


def _generate_streetlamps(
    roads: list[dict[str, Any]],
    bld_polys_shifted: list[Polygon],
    terrain_sample_shifted,
) -> list[dict[str, Any]]:
    """Places streetlamps regularly along major streets and courtyard footways."""
    lamps: list[dict[str, Any]] = []
    occupied: list[tuple[float, float]] = []

    for rd in roads:
        kind = rd["kind"]
        if kind not in ("secondary", "tertiary", "residential", "service", "footway"):
            continue
        ls = LineString(rd["coords_m"])
        step = 26.0 if kind in ("secondary", "tertiary") else 32.0
        if ls.length < step * 0.6:
            continue
        off = float(rd.get("width_m", 5.0)) * 0.5 + 1.1
        d = step * 0.4
        while d < ls.length - 4.0:
            p0 = ls.interpolate(d)
            p1 = ls.interpolate(min(ls.length, d + 1.0))
            dx, dy = p1.x - p0.x, p1.y - p0.y
            L = math.hypot(dx, dy) + 1e-6
            nx, ny = -dy / L, dx / L
            lx, ly = p0.x + nx * off, p0.y + ny * off
            pt = Point(lx, ly)
            if all(math.hypot(lx - ox, ly - oy) >= 18.0 for ox, oy in occupied) and all(bp.distance(pt) >= 1.8 for bp in bld_polys_shifted):
                occupied.append((lx, ly))
                lamps.append({
                    "x_m": round(lx, 2),
                    "y_m": round(ly, 2),
                    "z_m": round(terrain_sample_shifted(lx, ly), 2),
                    "yaw_rad": round(math.atan2(-nx, -ny), 3),
                    "tall": kind in ("secondary", "tertiary"),
                })
            d += step

    return lamps[:90]


def build_hq_slice() -> dict[str, Any]:
    t0 = time.time()
    src_path = OUTPUT_DIR / "koptevo_tile.json"
    tile = json.loads(src_path.read_text(encoding="utf-8"))

    out_dir = OUTPUT_DIR / "hq_slice"
    tex_dir = out_dir / "textures"
    out_dir.mkdir(parents=True, exist_ok=True)
    tex_dir.mkdir(parents=True, exist_ok=True)

    proj = LocalProjector(KOPTEVO_BBOX)
    terrain_sample_orig = _make_terrain_sampler(tile["terrain"], tile["bounds_m"])
    terrain_sample_shifted = lambda x, y: terrain_sample_orig(x + SLICE_CX, y + SLICE_CY)

    clip_box = box(SLICE_MIN_X, SLICE_MIN_Y, SLICE_MAX_X, SLICE_MAX_Y)
    road_lines_orig = [
        LineString(r["coords_m"])
        for r in tile["environment"]["roads"]
        if r["kind"] in DRIVABLE_ROADS and len(r["coords_m"]) >= 2
    ]
    major_road_lines_orig = [
        LineString(r["coords_m"])
        for r in tile["environment"]["roads"]
        if r["kind"] in {"primary", "secondary", "tertiary", "tertiary_link", "residential", "unclassified"}
        and len(r["coords_m"]) >= 2
    ]

    # 1. Filter buildings inside slice
    slice_blds_orig = [
        b for b in tile["buildings"]
        if SLICE_MIN_X <= b["centroid_m"][0] <= SLICE_MAX_X
        and SLICE_MIN_Y <= b["centroid_m"][1] <= SLICE_MAX_Y
    ]
    print(f"=== Building HQ Vertical Slice ({SLICE_MAX_X-SLICE_MIN_X:.0f}m x {SLICE_MAX_Y-SLICE_MIN_Y:.0f}m) ===")
    print(f"Buildings in slice: {len(slice_blds_orig)}")

    # 2. Resample terrain to crisp 72x72 grid over the slice
    grid_n = 72
    xs = np.linspace(SLICE_MIN_X, SLICE_MAX_X, grid_n)
    ys = np.linspace(SLICE_MAX_Y, SLICE_MIN_Y, grid_n)  # top (north) to bottom (south)
    heights_grid = [[round(terrain_sample_orig(float(x), float(y)), 2) for x in xs] for y in ys]
    flat_h = [v for row in heights_grid for v in row]
    min_elev = min(flat_h)
    max_elev = max(flat_h)

    # 3. Run HQ Facade CV (3D rectification + WB/de-lighting + Variant A PBR tiles + Variant B elements)
    sess = requests.Session()
    built_buildings: list[dict[str, Any]] = []
    debug_items: list[dict[str, Any]] = []

    for idx, b in enumerate(slice_blds_orig, 1):
        label = b.get("address") or b.get("name") or b["id"]
        hq = extract_hq_facade_for_building(
            b, proj, road_lines_orig, major_road_lines_orig, terrain_sample_orig, tex_dir, sess=sess
        )
        bal_edges = [e["edge_idx"] for e in hq.get("edges_meta", []) if e.get("has_balconies")]
        print(
            f"  [{idx:2d}/{len(slice_blds_orig)}] {label:30s} | src={hq['source']:17s} "
            f"PRI={hq['wall_primary_hex']} ACC={str(hq.get('accent_hex')):7s} "
            f"bal_edges={bal_edges} step={hq.get('window_spacing_m')}m"
        )

        # Shift building geometry to slice-centered coordinates
        b_new = json.loads(json.dumps(b))
        b_new["footprint_m"] = _shift_ring(b["footprint_m"])
        b_new["holes_m"] = [_shift_ring(h) for h in b.get("holes_m", [])]
        b_new["centroid_m"] = _shift_pt(b["centroid_m"])
        b_new["support_pillars_m"] = [_shift_pt(p) for p in b.get("support_pillars_m", [])]
        for ent in b_new.get("entrances", []):
            ent["x_m"] = round(ent["x_m"] - SLICE_CX, 2)
            ent["y_m"] = round(ent["y_m"] - SLICE_CY, 2)
        for poi in b_new.get("ground_floor_poi", []):
            poi["x_m"] = round(poi["x_m"] - SLICE_CX, 2)
            poi["y_m"] = round(poi["y_m"] - SLICE_CY, 2)

        # Update appearance with HQ extracted data + per-edge metadata + roof wing decomposition
        app = b_new["appearance"]
        app["wall_primary_hex"] = hq["wall_primary_hex"]
        app["base_hex"] = hq["base_hex"]
        app["accent_hex"] = hq.get("accent_hex")
        app["window_spacing_m"] = hq.get("window_spacing_m")
        app["used_real_patch"] = hq["used_real_patch"]
        app["hq_source"] = hq["source"]
        app["textures"] = hq["textures"]
        app["edges_meta"] = hq.get("edges_meta", [])
        if app.get("roof_shape") in ("hipped", "gabled"):
            app["roof_wings"] = decompose_roof_wings(b_new["footprint_m"])
        else:
            app["roof_wings"] = []
        app["facade_zones_hex"] = {
            "base": hq["base_hex"],
            "low": hq["wall_primary_hex"],
            "mid": hq["wall_primary_hex"],
            "top": hq["wall_primary_hex"],
        }

        built_buildings.append(b_new)
        if hq.get("rect_delit") is not None:
            debug_items.append({
                "address": b.get("address") or "",
                "label": _to_ascii(label),
                **hq,
            })

    # 4. Save debug rectified facades sheet
    debug_img_path = out_dir / "debug_rectified_facades.png"
    save_debug_rectified_sheet(debug_items, debug_img_path)
    print(f"Saved debug sheet -> {debug_img_path}")

    # 5. Clip environment layers to slice
    env_src = tile["environment"]
    roads_out: list[dict[str, Any]] = []
    for r in env_src["roads"]:
        for seg in _clip_line_to_box(r["coords_m"], clip_box):
            roads_out.append({**r, "coords_m": seg})

    rails_out: list[dict[str, Any]] = []
    for r in env_src["railways"]:
        for seg in _clip_line_to_box(r["coords_m"], clip_box):
            rails_out.append({**r, "coords_m": seg})

    barriers_out: list[dict[str, Any]] = []
    for br in env_src["barriers"]:
        for seg in _clip_line_to_box(br["coords_m"], clip_box):
            barriers_out.append({**br, "coords_m": seg})

    def clip_poly_list(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        res = []
        for it in items:
            ring = it.get("polygon_m")
            if not ring:
                continue
            for clipped in _clip_poly_to_box(ring, clip_box):
                res.append({**it, "polygon_m": clipped})
        return res

    platforms_out = clip_poly_list(env_src["platforms"])
    parkings_out = clip_poly_list(env_src["parkings"])
    playgrounds_out = clip_poly_list(env_src["playgrounds"])
    green_out = clip_poly_list(env_src["green_areas"])
    water_out = clip_poly_list(env_src["water"])

    furn_out = []
    for f in env_src["street_furniture"]:
        fx = float(f.get("x_m", f.get("x", 0.0)))
        fy = float(f.get("y_m", f.get("y", 0.0)))
        if SLICE_MIN_X <= fx <= SLICE_MAX_X and SLICE_MIN_Y <= fy <= SLICE_MAX_Y:
            furn_out.append({
                **f,
                "x_m": round(fx - SLICE_CX, 2),
                "y_m": round(fy - SLICE_CY, 2),
                "ground_z_m": round(terrain_sample_orig(fx, fy), 2),
            })

    trees_out = []
    for tr in env_src["trees"]:
        if SLICE_MIN_X <= tr["x_m"] <= SLICE_MAX_X and SLICE_MIN_Y <= tr["y_m"] <= SLICE_MAX_Y:
            trees_out.append({
                **tr,
                "x_m": round(tr["x_m"] - SLICE_CX, 2),
                "y_m": round(tr["y_m"] - SLICE_CY, 2),
                "ground_z_m": round(terrain_sample_orig(tr["x_m"], tr["y_m"]), 2),
            })

    # 6. Procedural courtyard parked cars, streetlamps & MCC station multi-part engineering assembly
    bld_polys_shifted = [Polygon(b["footprint_m"]) for b in built_buildings]
    rail_lines_shifted = [LineString(r["coords_m"]) for r in rails_out if len(r["coords_m"]) >= 2]
    cars_out = _generate_parked_cars(roads_out, parkings_out, bld_polys_shifted, rail_lines_shifted, terrain_sample_shifted)
    lamps_out = _generate_streetlamps(roads_out, bld_polys_shifted, terrain_sample_shifted)

    # Assemble MCC Koptevo engineering complex (concourse + glazed skybridges + sloped escalator gallery + platform canopy)
    mcc_station: dict[str, Any] = {"skybridges": [], "escalator_galleries": [], "platform_canopies": []}
    b_by_id = {b["id"]: b for b in built_buildings}
    conc = b_by_id.get("osm:relation/11022577")
    v_south = b_by_id.get("osm:way/725181887")
    v_north = b_by_id.get("osm:way/725181889")
    mcc_plat = next((p for p in platforms_out if p["id"] == "osm:way/359885316"), None)
    if conc:
        c_pt = conc["centroid_m"]
        c_z = float(conc["ground_elevation_m"]) + float(conc["sections"][0]["base_m"])
        if v_south:
            vs_pt = v_south["centroid_m"]
            mcc_station["skybridges"].append({
                "from_m": [round(vs_pt[0], 2), round(vs_pt[1], 2)],
                "to_m": [round(c_pt[0], 2), round(c_pt[1], 2)],
                "deck_z_m": round(c_z, 2),
                "width_m": 6.2,
                "height_m": 4.2,
            })
        if v_north:
            vn_pt = v_north["centroid_m"]
            mcc_station["skybridges"].append({
                "from_m": [round(c_pt[0], 2), round(c_pt[1], 2)],
                "to_m": [round(vn_pt[0], 2), round(vn_pt[1], 2)],
                "deck_z_m": round(c_z, 2),
                "width_m": 6.2,
                "height_m": 4.2,
            })
        if mcc_plat:
            plat_poly = Polygon(mcc_plat["polygon_m"])
            p_cx, p_cy = plat_poly.centroid.x, plat_poly.centroid.y
            p_z = terrain_sample_shifted(p_cx, p_cy) + 0.9
            # Sloped enclosed escalator gallery descending from concourse deck onto the MCC passenger platform
            mcc_station["escalator_galleries"].append({
                "top_m": [round(c_pt[0] - 8.0, 2), round(c_pt[1] - 8.0, 2)],
                "top_z_m": round(c_z, 2),
                "bottom_m": [round(p_cx, 2), round(p_cy, 2)],
                "bottom_z_m": round(p_z, 2),
                "width_m": 5.4,
                "height_m": 3.8,
            })
            # Platform canopy along the principal axis of the MCC island platform
            mrr = plat_poly.minimum_rotated_rectangle
            mcoords = list(mrr.exterior.coords)[:-1]
            e0 = math.hypot(mcoords[1][0] - mcoords[0][0], mcoords[1][1] - mcoords[0][1])
            e1 = math.hypot(mcoords[2][0] - mcoords[1][0], mcoords[2][1] - mcoords[1][1])
            if e0 >= e1:
                ang = math.atan2(mcoords[1][1] - mcoords[0][1], mcoords[1][0] - mcoords[0][0])
                plen, pwid = e0, e1
            else:
                ang = math.atan2(mcoords[2][1] - mcoords[1][1], mcoords[2][0] - mcoords[1][0])
                plen, pwid = e1, e0
            mcc_station["platform_canopies"].append({
                "cx": round(p_cx, 2),
                "cy": round(p_cy, 2),
                "base_z_m": round(p_z, 2),
                "length_m": round(plen * 0.96, 2),
                "width_m": round(max(6.0, pwid * 0.95), 2),
                "angle_rad": round(ang, 4),
                "canopy_h_m": 4.4,
            })

    half_w = round((SLICE_MAX_X - SLICE_MIN_X) * 0.5, 2)
    half_h = round((SLICE_MAX_Y - SLICE_MIN_Y) * 0.5, 2)

    slice_json = {
        "schema_version": "0.2.0-hq-slice",
        "tile_id": "koptevo_hq_vertical_slice",
        "bounds_m": {
            "min_x": -half_w,
            "max_x": half_w,
            "min_y": -half_h,
            "max_y": half_h,
            "width_m": round(SLICE_MAX_X - SLICE_MIN_X, 2),
            "height_m": round(SLICE_MAX_Y - SLICE_MIN_Y, 2),
        },
        "terrain": {
            "source": tile["terrain"]["source"],
            "grid_shape": [grid_n, grid_n],
            "bounds_m": {"min_x": -half_w, "max_x": half_w, "min_y": -half_h, "max_y": half_h},
            "elevation_min_m": round(min_elev, 2),
            "elevation_max_m": round(max_elev, 2),
            "heights_m": heights_grid,
        },
        "buildings": built_buildings,
        "environment": {
            "roads": roads_out,
            "railways": rails_out,
            "platforms": platforms_out,
            "parkings": parkings_out,
            "playgrounds": playgrounds_out,
            "green_areas": green_out,
            "water": water_out,
            "barriers": barriers_out,
            "street_furniture": furn_out,
            "trees": trees_out,
            "parked_cars": cars_out,
            "streetlamps": lamps_out,
            "mcc_station": mcc_station,
        },
        "stats": {
            "buildings_total": len(built_buildings),
            "hq_rectified_count": sum(1 for b in built_buildings if b["appearance"]["hq_source"] == "hq_rectified_pano"),
            "real_patch_count": sum(1 for b in built_buildings if b["appearance"]["used_real_patch"]),
            "trees_total": len(trees_out),
            "parked_cars_total": len(cars_out),
            "streetlamps_total": len(lamps_out),
            "roads_count": len(roads_out),
            "railways_count": len(rails_out),
            "build_time_s": round(time.time() - t0, 2),
        },
    }

    json_path = out_dir / "slice.json"
    json_path.write_text(json.dumps(slice_json, ensure_ascii=False), encoding="utf-8")

    # Storage audit
    tex_files = list(tex_dir.glob("*.webp"))
    tex_bytes = sum(p.stat().st_size for p in tex_files)
    json_bytes = json_path.stat().st_size
    total_runtime_bytes = tex_bytes + json_bytes
    per_bld_kb = (tex_bytes / max(1, len(built_buildings))) / 1024.0
    moscow_120k_gb = (total_runtime_bytes / max(1, len(built_buildings))) * 120_000 / (1024 ** 3)

    print("\n================ HQ VERTICAL SLICE SUMMARY ================")
    print(f"Slice size       : {slice_json['bounds_m']['width_m']}m x {slice_json['bounds_m']['height_m']}m")
    print(f"Buildings        : {len(built_buildings)} (rectified={slice_json['stats']['hq_rectified_count']}, real_patch={slice_json['stats']['real_patch_count']})")
    print(f"Environment      : {len(trees_out)} trees | {len(cars_out)} parked cars | {len(lamps_out)} streetlamps | {len(roads_out)} roads | {len(rails_out)} rails")
    print(f"Assets on disk   : slice.json={json_bytes/1024:.1f} KB | {len(tex_files)} WebP PBR textures={tex_bytes/1024:.1f} KB")
    print(f"Avg PBR / bld    : {per_bld_kb:.1f} KB/building (albedo+normal+roughness WebP)")
    print(f"Total runtime    : {total_runtime_bytes/1024:.1f} KB -> 120,000 buildings Moscow ≈ {moscow_120k_gb:.2f} GB (budget: 50 GB)")
    print(f"Build time       : {slice_json['stats']['build_time_s']} s")
    print("===========================================================")
    return slice_json


if __name__ == "__main__":
    build_hq_slice()
