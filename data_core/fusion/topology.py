from __future__ import annotations

import hashlib
import math
import re
from typing import Any

import numpy as np
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely import STRtree, prepare, set_precision
from shapely.ops import unary_union

from data_core.fusion.roof_wings import decompose_roof_wings
from data_core.config import LocalProjector, TileBBox
from data_core.fusion.surface import fit_bridges
from data_core.fusion.road_space import parking_allowed
from data_core.fusion.roadbed import DRIVABLE_ROADS
from data_core.fusion.building_use import worship_height
from data_core.fusion.landscape import landscape, fit_roof
from data_core.fusion.archetypes import ARCHETYPES, classify_archetype
from data_core.fusion.buildings import (
    PURPOSES, RoadIndex, fill_entrances, infer_context, infer_type, match_catalog, partition_conflicts, positive, sections_for,
)

FOOT_ROADS = {"footway", "path", "cycleway", "pedestrian", "steps", "track", "bridleway", "corridor"}

# Strict Y height hierarchy above local DEM terrain (meters)
LAYER_HEIGHTS_M = {
    "terrain": 0.00,
    "lawn": 0.03,
    "asphalt": 0.08,
    "sidewalk": 0.13,
    "rail_ballast": 0.14,
    "markings": 0.15,
    "curb_top": 0.22,
    "bridge_clearance": 5.80,
}


def _poly_to_ring(poly: Polygon) -> list[list[float]]:
    coords = list(poly.exterior.coords)
    if len(coords) > 1 and coords[0] == coords[-1]:
        coords = coords[:-1]
    return [[round(float(x), 2), round(float(y), 2)] for x, y in coords]


def _poly_to_dict(poly: Polygon) -> dict[str, Any]:
    ext = _poly_to_ring(poly)
    holes = []
    for interior in poly.interiors:
        hc = list(interior.coords)
        if len(hc) > 1 and hc[0] == hc[-1]:
            hc = hc[:-1]
        if len(hc) >= 3:
            holes.append([[round(float(x), 2), round(float(y), 2)] for x, y in hc])
    return {"exterior_m": ext, "holes_m": holes}


def _extract_polys(geom, min_area: float = 1.5) -> list[Polygon]:
    if geom is None or geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom] if geom.area >= min_area else []
    if geom.geom_type in ("MultiPolygon", "GeometryCollection"):
        out = []
        for g in geom.geoms:
            if g.geom_type == "Polygon" and g.area >= min_area:
                out.append(g)
        return out
    return []


def _norm_addr(addr: str | None) -> str:
    if not addr:
        return ""
    s = addr.lower().replace("ё", "е")
    s = re.sub(r"[^a-zа-я0-9]+", " ", s).strip()
    return s


def _ensure_ccw(ring: list[list[float]]) -> list[list[float]]:
    area2 = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        area2 += (x1 * y2 - x2 * y1)
    return list(reversed(ring)) if area2 < 0 else list(ring)


def _project_point_to_polygon_edge(
    px: float,
    py: float,
    ring_ccw: list[list[float]],
    hint_vec: tuple[float, float] | None = None,
) -> tuple[float, float, float, float, int]:
    """Projects (px, py) onto nearest edge of CCW ring.
    Returns (proj_x, proj_y, normal_x, normal_y, edge_idx) where (normal_x, normal_y) points outward."""
    n = len(ring_ccw)
    best_dist = 1e9
    best = (px, py, 0.0, 1.0, 0)
    for i in range(n):
        x0, y0 = ring_ccw[i]
        x1, y1 = ring_ccw[(i + 1) % n]
        dx, dy = x1 - x0, y1 - y0
        l2 = dx * dx + dy * dy
        if l2 < 1e-6:
            continue
        t = max(0.0, min(1.0, ((px - x0) * dx + (py - y0) * dy) / l2))
        qx, qy = x0 + t * dx, y0 + t * dy
        d = math.hypot(px - qx, py - qy)
        L = math.sqrt(l2)
        # For CCW ring, outward normal is (dy/L, -dx/L)
        nx, ny = dy / L, -dx / L
        # If 2GIS provided a wall direction vector, slightly prefer edges aligned with it
        score = d
        if hint_vec is not None:
            hv_l = math.hypot(hint_vec[0], hint_vec[1])
            if hv_l > 1e-6:
                dot = (nx * hint_vec[0] + ny * hint_vec[1]) / hv_l
                score -= 0.6 * dot
        if score < best_dist:
            best_dist = score
            best = (qx, qy, nx, ny, i)
    return best


def _find_road_intersections(drivable_roads: list[dict[str, Any]]) -> list[tuple[float, float]]:
    """Finds road junctions (degree >= 3 endpoints or pairwise line intersections)."""
    node_counts: dict[tuple[int, int], int] = {}
    lines: list[LineString] = []
    for r in drivable_roads:
        pts = r["coords_m"]
        if len(pts) < 2:
            continue
        lines.append(LineString(pts))
        for p in (pts[0], pts[-1]):
            k = (int(round(p[0] * 2)), int(round(p[1] * 2)))
            node_counts[k] = node_counts.get(k, 0) + 1

    junctions: list[tuple[float, float]] = [
        (k[0] * 0.5, k[1] * 0.5) for k, c in node_counts.items() if c >= 3
    ]
    if len(lines) >= 2:
        tree = STRtree(lines)
        for i, line in enumerate(lines):
            for j in tree.query(line, predicate="intersects"):
                j = int(j)
                if j <= i:
                    continue
                inter = line.intersection(lines[j])
                if inter.geom_type == "Point":
                    junctions.append((float(inter.x), float(inter.y)))
                elif inter.geom_type == "MultiPoint":
                    for pt in inter.geoms:
                        junctions.append((float(pt.x), float(pt.y)))
    return junctions


def _build_bridges(
    bridge_roads: list[dict[str, Any]],
    bridge_polys: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Preserve original way vertices and routing tags for deck fitting."""
    bridges = []
    for idx, br in enumerate(bridge_roads):
        pts = br["coords_m"]
        if len(pts) < 2:
            continue
        kind = br.get("kind") or "bridge"
        is_foot_bridge = kind in FOOT_ROADS
        is_rail_bridge = kind in ("rail", "tram", "light_rail", "subway")
        if is_foot_bridge:
            width_m = max(2.0, float(br.get("width_m") or 2.4))
        elif is_rail_bridge:
            width_m = 4.2 if kind == "rail" else 3.2
        else:
            width_m = max(4.2, float(br.get("width_m") or 7.0))

        profile = [{"x_m": x, "y_m": y} for x,y in pts]
        bridges.append({
            "id": br.get("id") or f"bridge_{idx}",
            "kind": kind,
            "width_m": round(width_m, 2),
            **{k: br[k] for k in ("oneway", "lanes", "access", "name", "layer") if k in br},
            "profile": profile,
            "piers": [],
        })

    for idx, bp in enumerate(bridge_polys):
        bridges.append({
            "id": bp.get("id") or f"bridge_poly_{idx}",
            "kind": "man_made_bridge",
            "layer": bp.get("layer", 1),
            "clearance_m": round(LAYER_HEIGHTS_M["bridge_clearance"] * max(1, int(bp.get("layer") or 1)), 2),
            "polygon_m": bp["polygon_m"],
            "profile": [],
            "piers": [],
        })
    return bridges


def _generate_parked_cars(
    drivable_roads: list[dict[str, Any]],
    parkings_clipped: list[dict[str, Any]],
    junctions: list[tuple[float, float]],
    crossings: list[tuple[float, float]],
    buildings_union,
    rail_union,
    sidewalk_union,
    trees: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Place cars on legal sides with room for through lanes and within parking polygons."""
    if not drivable_roads and not parkings_clipped:
        return []
    car_palette = [
        "#e8ecf0", "#d4d8de", "#252930", "#3a404a", "#7e858f",
        "#244778", "#8f2727", "#4f594f", "#c7b99e", "#3d5e7a",
    ]
    tree_grid: dict[tuple[int, int], list[tuple[float, float]]] = {}
    for t in trees:
        tx, ty = float(t["x_m"]), float(t["y_m"])
        tree_grid.setdefault((int(tx // 4.0), int(ty // 4.0)), []).append((tx, ty))
    cars: list[dict[str, Any]] = []
    parked: dict[tuple[int,int], list[Polygon]] = {}
    roads = STRtree([LineString(r["coords_m"]).buffer(max(1.4, r["width_m"]*.45), quad_segs=3)
                     for r in drivable_roads if len(r.get("coords_m", ())) > 1])

    def _is_clear(cx: float, cy: float, yaw: float, lot=None) -> bool:
        # Distance to junctions >= 7 m
        for jx, jy in junctions:
            if (cx - jx) ** 2 + (cy - jy) ** 2 < 49.0:
                return False
        # Distance to pedestrian crossings >= 5 m
        for zx, zy in crossings:
            if (cx - zx) ** 2 + (cy - zy) ** 2 < 25.0:
                return False
        # Distance to tree trunks >= 2.2 m
        gx, gy = int(cx // 4.0), int(cy // 4.0)
        for ix in range(gx - 1, gx + 2):
            for iy in range(gy - 1, gy + 2):
                bucket = tree_grid.get((ix, iy))
                if bucket:
                    for tx, ty in bucket:
                        if (cx - tx) ** 2 + (cy - ty) ** 2 <= 4.84:
                            return False

        # Car footprint box (4.3m x 1.85m)
        c, s = math.cos(yaw), math.sin(yaw)
        hl, hw = 2.15, 0.92
        corners = [
            (cx + c * hl - s * hw, cy + s * hl + c * hw),
            (cx + c * hl + s * hw, cy + s * hl - c * hw),
            (cx - c * hl + s * hw, cy - s * hl - c * hw),
            (cx - c * hl - s * hw, cy - s * hl + c * hw),
        ]
        car_poly = Polygon(corners)
        if buildings_union is not None and car_poly.intersects(buildings_union):
            return False
        if rail_union is not None and car_poly.intersects(rail_union):
            return False
        if sidewalk_union is not None and car_poly.intersects(sidewalk_union):
            return False
        if lot is not None and (not lot.covers(car_poly) or len(roads.query(car_poly, predicate="intersects"))):
            return False
        # A radius test incorrectly rejected every adjacent parking space.
        # Test the oriented car rectangles and leave space to open a door.
        a, b = math.floor(cx / 6), math.floor(cy / 6)
        for u in range(a-1,a+2):
            for v in range(b-1,b+2):
                if any(car_poly.distance(prev) < .57 for prev in parked.get((u,v), ())):
                    return False
        parked.setdefault((a, b), []).append(car_poly)
        return True

    # Reserve space for moving vehicles before marking the parking strip.
    for r in drivable_roads:
        if r.get("bridge") or int(r.get("layer") or 0) > 0:
            continue
        w = float(r.get("width_m") or 0.0)
        one = int(r.get("oneway") or 0)
        if (r["kind"] in {"motorway", "trunk", "primary", "secondary", "track"} or r["kind"].endswith("_link")
                or r.get("passage") or r.get("access") in {"no", "private"} or r.get("service") == "parking_aisle"
                or w < (5.70 if one else 7.55) or (r.get("lanes") or 1) * 2.64 + 2.15 > w):
            continue
        options = [(side, r.get("parking_right" if side > 0 else "parking_left"))
                   for side in ((-1, 1) if one == -1 else (1, -1))]
        sides = [side for side, tag in options if tag in {"lane","parallel","yes"}]
        if not sides:
            sides = [side for side, tag in options if not tag and parking_allowed(r,side)]
        if not sides:
            continue
        side = sides[0]
        pts = r["coords_m"]
        if len(pts) < 2:
            continue
        ls = LineString(pts)
        total_len = ls.length
        if total_len < 16.0:
            continue
        before = len(cars)
        curb_offset = max(1.6, w * 0.5 - 1.15)
        dist = 9.0
        while dist < total_len - 9.0:
            p0 = ls.interpolate(max(0.0, dist - 1.5))
            p1 = ls.interpolate(min(total_len, dist + 1.5))
            dx, dy = p1.x - p0.x, p1.y - p0.y
            seg_l = math.hypot(dx, dy)
            if seg_l < 0.5:
                dist += 7.5
                continue
            tx, ty = dx / seg_l, dy / seg_l
            # Right-hand perpendicular vector
            rx, ry = ty, -tx
            yaw = math.atan2(ty, tx)
            pc = ls.interpolate(dist)

            if abs(seg_l - 3.) < .014:
                cx = pc.x + rx * curb_offset * side
                cy = pc.y + ry * curb_offset * side
                car_yaw = yaw if (one or side) > 0 else (yaw + math.pi)
                if _is_clear(cx, cy, car_yaw):
                    idx = len(cars)
                    cars.append({
                        "x_m": round(cx, 2),
                        "y_m": round(cy, 2),
                        "yaw_rad": round(car_yaw, 4),
                        "road_tangent_rad": round(yaw, 4),
                        "color": car_palette[(idx * 7 + int(abs(cx))) % len(car_palette)],
                        "kind": "curbside",
                    })
            dist += 8.5 + (len(cars) % 3) * 1.4
        if len(cars) > before:
            r["parking_strip_m"] = side * 2.20

    # 2. Parking lot polygons (aligned with longest polygon edge)
    for pk in parkings_clipped:
        ext = pk.get("exterior_m") or pk.get("polygon_m") or []
        if len(ext) < 3:
            continue
        poly = Polygon(ext,pk.get("holes_m",[]))
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.area < 28.0:
            continue
        # Use minimum rotated rectangle to align cars cleanly along longest axis
        mrr = poly.minimum_rotated_rectangle
        mcoords = list(mrr.exterior.coords)
        if len(mcoords) < 4:
            continue
        e0 = (mcoords[1][0] - mcoords[0][0], mcoords[1][1] - mcoords[0][1])
        e1 = (mcoords[2][0] - mcoords[1][0], mcoords[2][1] - mcoords[1][1])
        l0, l1 = math.hypot(*e0), math.hypot(*e1)
        if l0 >= l1:
            ux, uy, L, W = e0[0] / max(1e-6, l0), e0[1] / max(1e-6, l0), l0, l1
            vx, vy = e1[0] / max(1e-6, l1), e1[1] / max(1e-6, l1)
        else:
            ux, uy, L, W = e1[0] / max(1e-6, l1), e1[1] / max(1e-6, l1), l1, l0
            vx, vy = e0[0] / max(1e-6, l0), e0[1] / max(1e-6, l0)
        # Short dimension often contains a row of stalls. Larger lots need
        # a central aisle. Coords originate at the first corner of the OBB.
        ox, oy = mcoords[0][0], mcoords[0][1]
        perp = W >= 5.18 and L > 7.6
        if perp:
            rows = max(1, int((W + 4.8) // 15.2))
            offsets = [5.1 * .5 + i * W / rows for i in range(rows)]
            if W / rows >= 10.4:
                offsets += [W / rows - 2.55 + i * W / rows for i in range(rows)]
        else:
            offsets = [W * .5]
        yaw = math.atan2(uy, ux) + (math.pi*.5 if perp else 0)
        step = 2.78 if perp else 5.70
        count = min(128, int(L/step))
        for row, v in enumerate(offsets):
            for col in range(count):
                # Empty stalls are stable under changes to neighbouring roads.
                if (int(abs(ox) + abs(oy)) + col * 7 + row * 3) % 11 < 3:
                    continue
                u = L*.5 + (col - (count-1)*.5)*step
                cx = ox + ux * u + vx * v
                cy = oy + uy * u + vy * v
                if _is_clear(cx, cy, yaw, poly):
                    idx = len(cars)
                    cars.append({
                        "x_m": round(cx, 2),
                        "y_m": round(cy, 2),
                        "yaw_rad": round(yaw + (math.pi if (row+col)%3==1 else 0), 4),
                        "road_tangent_rad": round(yaw, 4),
                        "color": car_palette[(idx * 5 + int(abs(cy))) % len(car_palette)],
                        "kind": "parking_lot",
                    })

    return cars


def build_world_topology(
    bbox: TileBBox,
    proj: LocalProjector,
    osm_data: dict[str, Any],
    dgis_data: dict[str, Any],
    reforma_map: dict[str, dict[str, Any]],
    terrain: dict[str, Any],
    terrain_sampler,
    trees: list[dict[str, Any]],
    sat_image=None,
    parallax_m: tuple[float, float] = (0.0, 0.0),
) -> dict[str, Any]:
    """Builds the clean, universal world_topology.json contract from OSM + 2GIS + Reformagkh + DEM."""
    dgis_buildings = dgis_data.get("buildings") or []
    # Pre-project 2GIS building centroids
    dgis_proj: list[tuple[dict[str, Any], float, float, str]] = []
    for db in dgis_buildings:
        try:
            lat, lon = float(db["lat"]), float(db["lon"])
            if not (-85 <= lat <= 85 and -180 <= lon <= 180) or not db.get("dgis_id"):
                continue
            dx, dy = proj.latlon_to_m(lat, lon)
        except (KeyError, ValueError, TypeError):
            continue
        if not (math.isfinite(dx) and math.isfinite(dy)):
            continue
        dgis_proj.append((db, dx, dy, _norm_addr(db.get("address_name"))))

    building_parts = osm_data.get("building_parts") or []
    osm_entrances = osm_data.get("entrances") or []

    tile = box(proj.min_x, proj.min_y, proj.max_x, proj.max_y)
    matches = match_catalog(osm_data["buildings"], dgis_proj)
    infer_context(osm_data, dgis_proj)
    courtyard_paths = [LineString(r["coords_m"]) for r in osm_data["roads"]
                       if r["kind"] in {"service", "footway", "path", "living_street"}]
    service_drives = [LineString(r["coords_m"]) for r in osm_data["roads"]
                      if r["kind"] in {"service", "living_street"}]
    major_arterials = [LineString(r["coords_m"]) for r in osm_data["roads"]
                       if r["kind"] in {"primary", "secondary", "tertiary", "trunk", "primary_link", "secondary_link"}]
    major_arterials += [LineString(r["coords_m"]) for r in (osm_data.get("railways") or [])
                        if r.get("kind") in {"tram", "rail", "light_rail"} and len(r.get("coords_m") or ()) >= 2]
    courtyard_index = RoadIndex(courtyard_paths)
    service_index = RoadIndex(service_drives)
    major_index = RoadIndex(major_arterials)
    parts_index = STRtree([bp["poly_m"] for bp in building_parts])
    entrance_points = [Point(ent["x"], ent["y"]) for ent in osm_entrances]
    entrance_index = STRtree(entrance_points)
    matched_dgis_count = 0
    used_dgis_ids: set[str] = set()
    dgis_entrances_attached = 0
    buildings_out: list[dict[str, Any]] = []
    building_polys_for_union: list[Polygon] = list(osm_data.get("neighbor_buildings", ()))

    for b in osm_data["buildings"]:
        poly: Polygon = b["poly_m"]
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty or poly.area < 3.0:
            continue
        ccw = _ensure_ccw(_poly_to_ring(poly))
        cx, cy = b["centroid_m"]
        best_dgis = matches.get(b["id"])
        if best_dgis is not None:
            used_dgis_ids.add(best_dgis["dgis_id"])
            matched_dgis_count += 1

        # 2. Match Reformagkh passport
        reforma = reforma_map.get(b["id"])

        # 3. Fuse floors, year, material (2GIS + Reformagkh + OSM)
        osm_levels = b.get("osm_levels")
        dgis_levels = positive((best_dgis or {}).get("floors_ground"))
        reforma_levels = positive((reforma or {}).get("floors"))
        btype, type_source = infer_type(b, best_dgis, reforma)
        # Classify paired gate towers from the feature itself, irrespective of its city.
        tags = b["tags"]
        title = (b.get("name") or "").casefold()
        is_gate = (tags.get("historic") == "city_gate" or tags.get("barrier") == "gate"
                   or bool(re.search(r"\b(ворота|gate|gateway)\b", title)))
        landmark = None
        if poly.area < 280 and (is_gate or btype == "tower" and tags.get("historic")):
            landmark = "gate_tower"
        elif (tags.get("historic") in ("manor", "castle", "palace") or
              re.search(r"\b(флигель|особняк|усадьба|manor|mansion)\b", title)):
            landmark = "historic_mansion"
        level_source = "osm" if osm_levels else "2gis" if dgis_levels else "passport" if reforma_levels else (
            "height" if b.get("osm_height_m") else "inferred")
        levels = osm_levels or dgis_levels or reforma_levels
        if levels is None:
            if b.get("osm_height_m"):
                levels = max(1, min(180, int(round((b["osm_height_m"] - (b.get("osm_roof_height_m") or 0.)) / 3.1))))
            elif b.get("nearby_levels"):
                levels=b["nearby_levels"]
                level_source="nearby"
            elif btype in ("gazebo", "carport", "roof", "shelter", "guardhouse", "canopy", "outbuilding"):
                levels = 1
            elif btype in ("industrial", "warehouse", "hangar", "retail", "commercial"):
                levels = 1 if poly.area < 900 else 2
            elif btype in ("school", "university", "kindergarten", "hospital"):
                levels = 2 if btype == "kindergarten" else 3
            elif btype in ("garage", "garages", "shed", "kiosk", "service", "greenhouse", "hut", "cabin", "barn"):
                levels = 1
            elif btype in ("house", "detached", "bungalow", "farm", "semidetached_house"):
                levels = 2 if b.get("area_m2", 80.0) > 110.0 else 1
            elif btype == "yes" and b.get("area_m2", 100.0) < 160.0:
                levels = 1 if b.get("area_m2", 100.0) < 65.0 else 2
            else:
                levels = 5 if btype in ("apartments", "residential", "dormitory") else 2
        if not osm_levels and not dgis_levels and not reforma_levels and not b.get("osm_height_m"):
            if b.get("osm_design_ref"):
                levels = classify_archetype(btype, b["osm_design_ref"], b.get("osm_start_date"),
                                            None, b.get("osm_material")).default_levels

        dgis_year = None
        if best_dgis and best_dgis.get("year_of_construction"):
            try:
                dgis_year = int(str(best_dgis["year_of_construction"])[:4])
            except Exception:
                pass
        year = b.get("osm_start_date") or dgis_year or (reforma.get("year") if reforma else None)

        wall_material = b.get("osm_material") or (reforma or {}).get("wall_material") or (best_dgis or {}).get("material")
        series = b.get("osm_design_ref") or (reforma or {}).get("series")

        arch = classify_archetype(
            building_type=btype,
            series=series,
            year=year,
            levels=levels,
            wall_material=wall_material,
        )
        if arch.arch_class in ("religious","retail"):
            landmark = None
        if landmark == "gate_tower":
            arch = ARCHETYPES["historic_gate"]
        elif landmark == "historic_mansion":
            arch = ARCHETYPES["pre_rev_brick"]
        arch_class = arch.arch_class
        skipped = max(0, b.get("osm_min_level") or 0)
        base_m = min(800., float(b.get("osm_min_height_m") or skipped*arch.floor_height_m))
        visible_floors = max(1, levels - skipped)
        if b.get("osm_height_m") and b["osm_height_m"] > base_m + .5:
            height_m = float(b["osm_height_m"]) - base_m
            if not osm_levels and not dgis_levels and not reforma_levels:
                visible_floors = max(1, min(180-skipped, round((height_m-(b.get("osm_roof_height_m") or 0.)) / arch.floor_height_m)))
                levels = skipped + visible_floors
        else:
            height_m = max(2.6, visible_floors * arch.floor_height_m)
            if arch_class == "religious":
                height_m = worship_height(btype,poly.area,visible_floors)
        if landmark == "gate_tower" and not b.get("osm_height_m"):
            height_m = max(height_m, min(12., 1.65 * math.sqrt(poly.area)))
        parts = [building_parts[i] for i in parts_index.query(poly)]
        sections = sections_for(poly, parts, base_m, height_m, visible_floors, arch.floor_height_m)
        if arch_class != "open_structure":
            building_polys_for_union.extend(
                Polygon(sec["footprint_m"], sec["holes_m"]).buffer(0) for sec in sections if sec["base_m"] < 2.2
            )

        # 5. Entrances: 2GIS database_entrances (with exact wall vectors) + OSM entrances
        b_entrances: list[dict[str, Any]] = []
        if best_dgis and best_dgis.get("entrances"):
            for ent in best_dgis["entrances"]:
                ex, ey = proj.latlon_to_m(ent["lat"], ent["lon"])
                if poly.exterior.distance(Point(ex, ey)) > 5:
                    continue
                hint_vec = None
                if ent.get("vector_wgs"):
                    v0 = proj.latlon_to_m(ent["vector_wgs"][0][0], ent["vector_wgs"][0][1])
                    v1 = proj.latlon_to_m(ent["vector_wgs"][1][0], ent["vector_wgs"][1][1])
                    hint_vec = (v1[0] - v0[0], v1[1] - v0[1])
                qx, qy, nx, ny, eidx = _project_point_to_polygon_edge(ex, ey, ccw, hint_vec=hint_vec)
                b_entrances.append({
                    "x_m": round(qx, 2),
                    "y_m": round(qy, 2),
                    "normal_m": [round(nx, 4), round(ny, 4)],
                    "yaw_rad": round(math.atan2(ny, nx), 4),
                    "edge_idx": eidx,
                    "number": ent.get("number"),
                    "source": "2gis",
                })
                dgis_entrances_attached += 1
        # Merge rather than discard OSM doors when the catalogue has only some entrances.
        for idx in sorted(entrance_index.query(poly.exterior, predicate="dwithin", distance=1.35)):
            ent = osm_entrances[idx]
            qx, qy, nx, ny, eidx = _project_point_to_polygon_edge(ent["x"], ent["y"], ccw)
            if any(math.hypot(d["x_m"]-qx, d["y_m"]-qy) < 1.65 for d in b_entrances):
                continue
            b_entrances.append({"x_m": round(qx, 2), "y_m": round(qy, 2),
                                "normal_m": [round(nx, 4), round(ny, 4)],
                                "yaw_rad": round(math.atan2(ny, nx), 4), "edge_idx": eidx,
                                "number": ent.get("ref"), "source": "osm"})
        if not b_entrances and base_m == 0 and btype in {"apartments", "residential", "dormitory", "house",
                                                          "detached", "school", "kindergarten", "public", "retail",
                                                          "mall", "supermarket", "office", "commercial"}:
            count = positive((reforma or {}).get("entrances_count"), 30)
            if btype not in {"apartments", "residential", "dormitory"}:
                count = 1
            b_entrances = fill_entrances(
                ccw, courtyard_index, count, poly,
                service_roads=service_index, major_roads=major_index,
                residential_block=(btype in {"apartments", "residential", "dormitory"}),
            )

        # Roof shape + wing decomposition for pitched/hipped roofs (including village houses!)
        roof_shape = b.get("osm_roof_shape")
        if not roof_shape:
            roof_shape = arch.default_roof_shape
            if btype == "gazebo":
                roof_shape = "pyramidal"
            elif btype == "yes" and not landmark:
                roof_shape = "hipped" if levels <= 2 and poly.area < 250 else "flat"
            elif arch.id == "khrushchevka_5" and year and year >= 1965:
                roof_shape = "flat"
        roof_wings = decompose_roof_wings(ccw) if roof_shape in ("hipped", "gabled") else []

        # Ground elevation & foundation skirt:
        # Use the upper quartile to limit both buried doors and excessively high
        # plinths when a single terrain sample under a corner is an outlier.
        corner_zs = [float(terrain_sampler(p[0], p[1])) for p in ccw]
        z_min = min(corner_zs) if corner_zs else float(terrain_sampler(cx, cy))
        z_max = max(corner_zs) if corner_zs else z_min
        ground_elev = float(np.percentile(corner_zs, 72)) if corner_zs else z_max
        skirt_m = max(1.4, (z_max - z_min) + 1.4)

        buildings_out.append({
            "id": b["id"],
            "osm_id": b["osm_id"],
            "dgis_id": best_dgis["dgis_id"] if best_dgis else None,
            "dgis_photos": best_dgis.get("photos", []) if best_dgis else [],
            "name": b.get("name"), "aliases": b.get("aliases", []),
            "address": b.get("address") or (best_dgis.get("address_name") if best_dgis else None),
            "footprint_m": ccw,
            "holes_m": _poly_to_dict(poly)["holes_m"],
            "geometry_source": "osm",
            "centroid_m": [round(cx, 2), round(cy, 2)],
            "centroid_wgs": b["centroid_wgs"],
            "area_m2": round(poly.area, 1),
            "ground_elevation_m": round(ground_elev, 2),
            "foundation_skirt_m": round(skirt_m, 2),
            "sections": sections,
            "entrances": b_entrances,
            "passport": {
                "arch_class": arch_class,
                "archetype": arch.id,
                "balconies": arch.balconies,
                "building_type": btype, "type_source": type_source, "levels_source": level_source,
                "landmark": landmark, "architecture": b["tags"].get("building:architecture"),
                "osm_height_m": b.get("osm_height_m"), "roof_height_m": b.get("osm_roof_height_m"),
                "roof_material": b.get("osm_roof_material"), "roof_direction": b.get("osm_roof_direction"),
                "roof_orientation": b.get("osm_roof_orientation"), "religion": tags.get("religion"),
                "denomination": tags.get("denomination"), "mapped_roof": bool(b.get("osm_roof_shape")),
                "levels": levels,
                "year": year,
                "wall_material": wall_material,
                "series": series,
                "roof_shape": roof_shape,
                "roof_wings": roof_wings,
                "osm_colour": b.get("osm_colour"),
                "osm_roof_colour": b.get("osm_roof_colour"),
                "purpose_code": best_dgis.get("purpose_code") if best_dgis else None,
            },
        })

    # --- 2GIS-ONLY BUILDINGS (fills missing village / suburban houses not mapped in OSM!) ---
    osm_union_check = unary_union(building_polys_for_union) if building_polys_for_union else None
    # Pre-collect road lines for aligning point-only 2GIS village houses parallel to the street
    _dgis_road_lines = [
        LineString(rd["coords_m"])
        for rd in osm_data.get("roads", [])
        if len(rd.get("coords_m") or []) >= 2
    ]
    dgis_added_count = 0
    if dgis_proj:
        from shapely import wkt as _shapely_wkt
        from shapely.affinity import rotate as _sh_rotate
        for db, dx, dy, _ in dgis_proj:
            if db["dgis_id"] in used_dgis_ids:
                continue
            if not (proj.min_x <= dx < proj.max_x and proj.min_y <= dy < proj.max_y):
                continue
            wkt_str = db.get("selection_wkt")
            poly = None
            if wkt_str and "POLYGON" in wkt_str.upper():
                try:
                    g_wgs = _shapely_wkt.loads(wkt_str)
                    wgs_polys = [g_wgs] if g_wgs.geom_type == "Polygon" else (list(g_wgs.geoms) if g_wgs.geom_type == "MultiPolygon" else [])
                    if wgs_polys:
                        wgs_poly = max(wgs_polys, key=lambda p: p.area)
                        ext_m = [list(proj.latlon_to_m(float(lat), float(lon))) for lon, lat in wgs_poly.exterior.coords]
                        if len(ext_m) >= 4:
                            holes = [[proj.latlon_to_m(float(lat),float(lon)) for lon,lat in ring.coords]
                                     for ring in wgs_poly.interiors]
                            p_cand = Polygon(ext_m,holes)
                            if not p_cand.is_valid:
                                p_cand = p_cand.buffer(0)
                            if not p_cand.is_empty and p_cand.geom_type == "Polygon" and 18.0 <= p_cand.area <= 25000.0:
                                poly = p_cand
                except Exception:
                    pass

            # Fallback for 2GIS POINT-only village/dacha addresses: synthesize a clean house footprint aligned to nearest road!
            roof_fit = None
            inferred_geometry = poly is None
            if inferred_geometry:
                # A catalogue point can be an entrance, metro, pavilion or business, not a house.
                if str(db.get("purpose_code")) != "70" or not db.get("address_name"):
                    continue
                h_seed = int(hashlib.sha1(str(db["dgis_id"]).encode()).hexdigest()[:10], 16)
                hw = 4.2 + (h_seed % 5) * 0.45   # 8.4m .. 12.0m width
                hd = 3.6 + ((h_seed >> 4) % 4) * 0.45  # 7.2m .. 9.9m depth
                ang_deg = 0.0
                pt_m = Point(dx, dy)
                best_rd_d = 45.0
                for rl in _dgis_road_lines:
                    d_rd = rl.distance(pt_m)
                    if d_rd < best_rd_d:
                        best_rd_d = d_rd
                        proj_s = rl.project(pt_m)
                        p_a = rl.interpolate(max(0.0, proj_s - 1.5))
                        p_b = rl.interpolate(min(rl.length, proj_s + 1.5))
                        if p_a.distance(p_b) > 0.2:
                            ang_deg = math.degrees(math.atan2(p_b.y - p_a.y, p_b.x - p_a.x))
                rect = Polygon([
                    (dx - hw, dy - hd), (dx + hw, dy - hd),
                    (dx + hw, dy + hd), (dx - hw, dy + hd),
                    (dx - hw, dy - hd),
                ])
                roof_fit = fit_roof((dx, dy), sat_image, parallax_m, ang_deg)
                poly = roof_fit if roof_fit is not None else _sh_rotate(rect, ang_deg, origin=(dx, dy))
                if (any(line.distance(poly) < 2.2 for line in _dgis_road_lines)
                        or any(poly.intersects(w["poly_m"]) for w in osm_data["water"])):
                    continue

            if osm_union_check is not None:
                inter_area = poly.intersection(osm_union_check).area
                if inter_area > (.35 if inferred_geometry else .2*poly.area):
                    continue
            # Also avoid overlapping another already-added 2GIS house
            if dgis_added_count and any(poly.intersects(ep) and poly.intersection(ep).area > .35
                                       for ep in building_polys_for_union[-dgis_added_count:]):
                continue

            ccw = _ensure_ccw(_poly_to_ring(poly))
            if len(ccw) < 3:
                continue
            cx, cy = float(poly.centroid.x), float(poly.centroid.y)
            c_lat, c_lon = proj.m_to_latlon(cx, cy)

            dgis_levels = positive(db.get("floors_ground"))
            levels = max(1, dgis_levels) if dgis_levels else (1 if poly.area < 140.0 else 2)
            dgis_year = None
            if db.get("year_of_construction"):
                try:
                    dgis_year = int(str(db["year_of_construction"])[:4])
                except Exception:
                    pass
            wall_material = db.get("material")
            purpose = str(db.get("purpose_code") or "").lower()
            b_type = PURPOSES.get(purpose, "yes")
            arch = classify_archetype(
                building_type=b_type,
                series=None,
                year=dgis_year,
                levels=levels,
                wall_material=wall_material,
            )
            arch_class = arch.arch_class
            floor_h = 3.0 if levels <= 2 else 3.1
            height_m = round(levels * floor_h, 2)
            roof_shape = arch.default_roof_shape
            roof_wings = decompose_roof_wings(ccw) if roof_shape in ("hipped", "gabled") else []

            corner_zs = [float(terrain_sampler(p[0], p[1])) for p in ccw]
            z_min = min(corner_zs) if corner_zs else float(terrain_sampler(cx, cy))
            z_max = max(corner_zs) if corner_zs else z_min
            ground_elev = z_max
            skirt_m = max(1.4, (z_max - z_min) + 1.4)

            building_polys_for_union.append(poly)
            dgis_added_count += 1
            buildings_out.append({
                "id": f"dgis:{db['dgis_id']}",
                "geometry_source": "satellite_fit" if roof_fit is not None else "inferred" if inferred_geometry else "2gis",
                "holes_m": _poly_to_dict(poly)["holes_m"],
                "osm_id": f"dgis:{db['dgis_id']}",
                "dgis_id": db["dgis_id"],
                "dgis_photos": db.get("photos", []),
                "name": None,
                "address": db.get("address_name"),
                "footprint_m": ccw,
                "centroid_m": [round(cx, 2), round(cy, 2)],
                "centroid_wgs": [round(c_lat, 6), round(c_lon, 6)],
                "area_m2": round(poly.area, 1),
                "ground_elevation_m": round(ground_elev, 2),
                "foundation_skirt_m": round(skirt_m, 2),
                "sections": [{
                    "footprint_m": ccw,
                    "holes_m": _poly_to_dict(poly)["holes_m"],
                    "base_m": 0.0,
                    "height_m": height_m,
                    "levels": levels,
                }],
                "entrances": fill_entrances(ccw, courtyard_index, 1, poly) if b_type == "house" else [],
                "passport": {
                    "arch_class": arch_class,
                    "archetype": arch.id,
                    "balconies": arch.balconies,
                    "building_type": b_type, "type_source": "2gis_inferred",
                    "levels_source": "2gis" if dgis_levels else "inferred",
                    "levels": levels,
                    "year": dgis_year,
                    "wall_material": wall_material,
                    "series": None,
                    "roof_shape": roof_shape,
                    "roof_wings": roof_wings,
                    "osm_colour": None,
                    "osm_roof_colour": None,
                    "purpose_code": db.get("purpose_code"),
                },
            })

    conflict_count = partition_conflicts(buildings_out)
    buildings_union = unary_union(building_polys_for_union) if building_polys_for_union else None

    # --- ROADS: Separate ground drivable vs sidewalks vs bridges ---
    ground_drivable: list[dict[str, Any]] = []
    ground_footways: list[dict[str, Any]] = []
    bridge_roads: list[dict[str, Any]] = []
    for rd in osm_data["roads"]:
        is_br = bool(rd.get("bridge")) or int(rd.get("layer") or 0) >= 1
        if is_br:
            bridge_roads.append(rd)
        elif rd["kind"] in DRIVABLE_ROADS:
            ground_drivable.append(rd)
        elif rd["kind"] in FOOT_ROADS:
            ground_footways.append(rd)

    # 1. Unified ground asphalt (2D unary_union + morphological fillet -> smooth curved junctions, ZERO Z-fighting!)
    road_bufs = []
    for rd in ground_drivable:
        pts = rd["coords_m"]
        if len(pts) < 2:
            continue
        w = max(4.2, float(rd.get("width_m") or 6.0))
        road_bufs.append(LineString(pts).buffer(w * 0.5, cap_style=1, join_style=1, resolution=8))
    if road_bufs:
        asphalt_raw = unary_union(road_bufs)
        # Morphological closing (dilate then erode) fillets sharp T/Y road corners smoothly
        asphalt_union = asphalt_raw.buffer(1.25, join_style=1, resolution=8).buffer(-1.25, join_style=1, resolution=8)
        asphalt_union = asphalt_union.simplify(0.08, preserve_topology=True).intersection(tile)
    else:
        asphalt_union = None
    if asphalt_union is not None and buildings_union is not None:
        asphalt_union = asphalt_union.difference(buildings_union.buffer(0.20))

    asphalt_polys = _extract_polys(asphalt_union)
    unified_asphalt_out = [_poly_to_dict(p) for p in asphalt_polys]

    # 2. Closed 3D curb contours along asphalt edges (excluding outer tile border)
    curb_rings: list[list[list[float]]] = []
    for p in asphalt_polys:
        for ring_coords in [list(p.exterior.coords)] + [list(h.coords) for h in p.interiors]:
            if len(ring_coords) >= 3:
                # A clip edge is not a curb across a street.
                clipped = LineString(ring_coords).difference(tile.boundary.buffer(.06))
                for line in getattr(clipped, "geoms", [clipped]):
                    if line.length > .15:
                        curb_rings.append([[round(x, 2), round(y, 2)] for x, y in line.coords])

    # 3. Sidewalks / walkways typed by surface (asphalt_footway / paving_tiles / dirt_path) via OSM + Esri z18 CV!
    def _classify_footway_surface(rd: dict[str, Any]) -> str:
        surf = (rd.get("surface") or "").lower()
        kind = (rd.get("kind") or "").lower()
        if surf in ("dirt", "ground", "earth", "gravel", "fine_gravel", "sand", "unpaved", "compacted", "woodchips") or (kind == "path" and surf in ("", "ground")):
            return "dirt_path"
        if surf in ("paving_stones", "sett", "cobblestone", "concrete:plates", "concrete"):
            return "paving_tiles"
        if surf in ("asphalt", "paved"):
            return "asphalt_footway"
        # Sample Esri z18 along path centerline (with parallax compensation) when OSM surface is unspecified
        if sat_image is not None and len(rd["coords_m"]) >= 2:
            H_s, W_s = sat_image.rgb.shape[:2]
            ls = LineString(rd["coords_m"])
            samples = []
            for frac in np.linspace(0.15, 0.85, 7):
                pt = ls.interpolate(frac, normalized=True)
                px, py = sat_image.m_to_px(pt.x + parallax_m[0], pt.y + parallax_m[1])
                ix, iy = int(round(px)), int(round(py))
                if 1 <= ix < W_s - 1 and 1 <= iy < H_s - 1:
                    rgb = sat_image.rgb[iy, ix].astype(np.float32)
                    # Skip green canopy occlusion
                    if 2.0 * rgb[1] - rgb[0] - rgb[2] < 10.0 and float(np.mean(rgb)) > 45.0:
                        samples.append(rgb)
            if samples:
                med = np.median(np.array(samples), axis=0)
                r, g, b = float(med[0]), float(med[1]), float(med[2])
                lum = (r + g + b) / 3.0
                if (r - b) > 14.0 and lum < 175.0:
                    return "dirt_path"
                if lum < 118.0:
                    return "asphalt_footway"
                return "paving_tiles"
        return "asphalt_footway" if kind == "footway" else "paving_tiles"

    foot_bufs_by_class: dict[str, list[Polygon]] = {"asphalt_footway": [], "paving_tiles": [], "dirt_path": []}
    for rd in ground_footways:
        pts = rd["coords_m"]
        if len(pts) < 2:
            continue
        w = max(1.4, float(rd.get("width_m") or (1.5 if rd["kind"] == "path" else 2.0)))
        sc = _classify_footway_surface(rd)
        foot_bufs_by_class[sc].append(LineString(pts).buffer(w * 0.5, cap_style=1, join_style=1, resolution=8))

    # Include OSM area:highway=footway / pedestrian plazas
    for fa in (osm_data.get("footway_areas") or []):
        poly = fa.get("poly_m") or Polygon(fa["polygon_m"])
        if not poly.is_valid:
            poly = poly.buffer(0)
        if not poly.is_empty and poly.area >= 3.0:
            surf = (fa.get("surface") or "").lower()
            sc = "asphalt_footway" if surf in ("asphalt", "paved") else "paving_tiles"
            foot_bufs_by_class[sc].append(poly)

    # Auto-connect every building entrance to the nearest road/sidewalk (within 22m) so no door opens onto bare grass!
    existing_foot_union = unary_union([g for lst in foot_bufs_by_class.values() for g in lst]) if any(foot_bufs_by_class.values()) else None
    walk_targets = [g for g in (asphalt_union, existing_foot_union) if g is not None]
    walk_target_union = unary_union(walk_targets) if walk_targets else None
    if walk_target_union is not None:
        from shapely.ops import nearest_points
        for bld in buildings_out:
            for ent in bld.get("entrances") or []:
                ex, ey = float(ent["x_m"]), float(ent["y_m"])
                ep = Point(ex, ey)
                if existing_foot_union is not None and existing_foot_union.distance(ep) <= 0.8:
                    continue
                d_tgt = walk_target_union.distance(ep)
                if 0.5 <= d_tgt <= 22.0:
                    _, np_tgt = nearest_points(ep, walk_target_union)
                    nx, ny = ent.get("normal_m") or [0.0, 0.0]
                    p_start = (ex + nx * 0.25, ey + ny * 0.25)
                    p_end = (float(np_tgt.x), float(np_tgt.y))
                    path_line = LineString([p_start, p_end])
                    if buildings_union is None or path_line.intersection(buildings_union).length < 0.8:
                        foot_bufs_by_class["asphalt_footway"].append(
                            path_line.buffer(0.95, cap_style=1, join_style=1, resolution=6)
                        )
        # Also connect courtyard playgrounds to nearest footpath/road (within 18m)
        for pg in osm_data.get("playgrounds") or []:
            pts = pg.get("polygon_m") or []
            if len(pts) < 3:
                continue
            pg_poly = Polygon(pts)
            if not pg_poly.is_valid:
                pg_poly = pg_poly.buffer(0)
            if pg_poly.is_empty:
                continue
            d_pg = walk_target_union.distance(pg_poly)
            if 0.8 <= d_pg <= 18.0:
                p_a, p_b = nearest_points(pg_poly, walk_target_union)
                path_line = LineString([(float(p_a.x), float(p_a.y)), (float(p_b.x), float(p_b.y))])
                if buildings_union is None or not path_line.intersects(buildings_union):
                    foot_bufs_by_class["asphalt_footway"].append(
                        path_line.buffer(0.9, cap_style=1, join_style=1, resolution=6)
                    )

    cut_mask = None
    if asphalt_union is not None and buildings_union is not None:
        cut_mask = unary_union([asphalt_union, buildings_union.buffer(0.10)])
    elif asphalt_union is not None:
        cut_mask = asphalt_union
    elif buildings_union is not None:
        cut_mask = buildings_union.buffer(0.10)

    # Smooth footpath network with gentle 0.45m fillet so narrow paths stay intact while junctions stay curved!
    all_foot_raw = [g for lst in foot_bufs_by_class.values() for g in lst]
    if all_foot_raw:
        foot_filleted = unary_union(all_foot_raw).buffer(0.45, join_style=1, resolution=8).buffer(-0.45, join_style=1, resolution=8)
    else:
        foot_filleted = None

    sidewalk_polys_out: list[dict[str, Any]] = []
    all_sw_geoms = []
    claimed_sw = None
    for sc in ("paving_tiles", "asphalt_footway", "dirt_path"):
        bufs = foot_bufs_by_class[sc]
        if not bufs:
            continue
        u = unary_union(bufs).buffer(0.45, join_style=1, resolution=8).buffer(-0.45, join_style=1, resolution=8)
        if foot_filleted is not None:
            u = u.intersection(foot_filleted)
        if cut_mask is not None:
            u = u.difference(cut_mask)
        if claimed_sw is not None:
            u = u.difference(claimed_sw)
        u = u.simplify(0.06, preserve_topology=True).intersection(tile).buffer(0)
        if u is not None and not u.is_empty:
            if not u.is_valid:
                u = u.buffer(0)
            all_sw_geoms.append(u)
            claimed_sw = u if claimed_sw is None else unary_union([claimed_sw, u])
            for p in _extract_polys(u, min_area=0.35):
                if not p.is_valid:
                    p = p.buffer(0)
                if p.geom_type == "Polygon" and p.area >= 0.35:
                    sidewalk_polys_out.append({**_poly_to_dict(p), "surface_class": sc})
    sidewalk_union = unary_union(all_sw_geoms).buffer(0) if all_sw_geoms else None

    # 4. Parkings clipped by difference(asphalt_union | buildings_union)
    parkings_out: list[dict[str, Any]] = []
    for pk in osm_data["parkings"]:
        poly = Polygon(pk["polygon_m"], pk.get("holes_m", []))
        if not poly.is_valid:
            poly = poly.buffer(0)
        if cut_mask is not None:
            poly = poly.difference(cut_mask)
        if sidewalk_union is not None:
            poly = poly.buffer(0).difference(sidewalk_union)
        for p in _extract_polys(poly):
            if p.area >= 12.0:
                parkings_out.append({
                    "id": pk["id"],
                    "surface": pk.get("surface", "asphalt"),
                    **_poly_to_dict(p),
                })

    # 5. Railways union (for pier & car exclusion)
    rail_bufs = []
    for rw in osm_data["railways"]:
        pts = rw["coords_m"]
        if len(pts) >= 2:
            rail_bufs.append(LineString(pts).buffer(2.8 if rw["kind"] == "rail" else 1.8))
    rail_union = unary_union(rail_bufs) if rail_bufs else None

    # 6. Bridges & overpasses (roads, footbridges, and railway bridges!)
    rail_bridges = [rw for rw in osm_data["railways"] if rw.get("bridge") or int(rw.get("layer") or 0) >= 1]
    bridges_out = _build_bridges(bridge_roads + rail_bridges, osm_data.get("bridge_polys") or [])
    fit_bridges({"bridges": bridges_out, "roads_centerlines": ground_drivable,
                 "railways": osm_data["railways"]}, [], terrain_sampler, proj.bounds_m, approaches=False)

    # 6b. Clean Water (ponds + buffered streams/brooks/rivers/canals!) & Green Areas
    water_polys_clean: list[Polygon] = []
    water_out: list[dict[str, Any]] = []
    for w in osm_data.get("water") or []:
        wp = w.get("poly_m") or Polygon(w["polygon_m"], w.get("holes_m") or [])
        if not wp.is_valid:
            wp = wp.buffer(0)
        for p in _extract_polys(wp, min_area=4.0):
            water_polys_clean.append(p)
            d = _poly_to_dict(p)
            water_out.append({
                "id": w["id"],
                "name": w.get("name"),
                "kind": w.get("kind") or "pond",
                "polygon_m": d["exterior_m"],
                "exterior_m": d["exterior_m"],
                "holes_m": d["holes_m"],
            })

    # Convert linear waterways (streams, brooks, ditches, canals, rivers) into clean water polygons!
    waterway_bufs: list[Polygon] = []
    for ww in osm_data.get("waterways") or []:
        pts = ww.get("coords_m") or []
        if len(pts) < 2:
            continue
        w_m = max(1.2, float(ww.get("width_m") or 2.0))
        buf = LineString(pts).buffer(w_m * 0.5, cap_style=1, join_style=1, resolution=6)
        if not buf.is_empty:
            waterway_bufs.append(buf)
    if waterway_bufs:
        ww_union = unary_union(waterway_bufs).intersection(tile)
        if buildings_union is not None:
            ww_union = ww_union.difference(buildings_union.buffer(0.15))
        if asphalt_union is not None:
            # Streams pass under road culverts where road is not a bridge
            ww_union = ww_union.difference(asphalt_union)
        if water_polys_clean:
            ww_union = ww_union.difference(unary_union(water_polys_clean))
        ww_union = ww_union.simplify(0.08, preserve_topology=True)
        for idx_ww, p in enumerate(_extract_polys(ww_union, min_area=2.5)):
            water_polys_clean.append(p)
            d = _poly_to_dict(p)
            water_out.append({
                "id": f"stream_{idx_ww}",
                "name": None,
                "kind": "stream",
                "polygon_m": d["exterior_m"],
                "exterior_m": d["exterior_m"],
                "holes_m": d["holes_m"],
            })

    water_union = unary_union(water_polys_clean) if water_polys_clean else None

    green_cut_parts = [g for g in (water_union.buffer(0.25) if water_union is not None else None, asphalt_union, sidewalk_union, buildings_union) if g is not None]
    green_cut_mask = unary_union(green_cut_parts) if green_cut_parts else None
    forest_polys_raw: list[Polygon] = []
    lawn_polys_raw: list[Polygon] = []
    for ga in osm_data.get("green_areas") or []:
        gp = ga.get("poly_m") or Polygon(ga["polygon_m"], ga.get("holes_m") or [])
        if not gp.is_valid:
            gp = gp.buffer(0)
        if not gp.is_empty and gp.area >= 20.0:
            if ga.get("kind") in ("forest", "wood"):
                forest_polys_raw.append(gp)
            else:
                lawn_polys_raw.append(gp)
    green_areas_out: list[dict[str, Any]] = []
    forest_merged = None
    if forest_polys_raw:
        forest_merged = unary_union(forest_polys_raw)
        if green_cut_mask is not None:
            forest_merged = forest_merged.difference(green_cut_mask)
        forest_merged = forest_merged.simplify(0.15, preserve_topology=True)
        if not forest_merged.is_valid:
            forest_merged = forest_merged.buffer(0)
        for idx_f, p in enumerate(_extract_polys(forest_merged, min_area=15.0)):
            d = _poly_to_dict(p)
            green_areas_out.append({
                "id": f"forest_clean_{idx_f}",
                "kind": "forest",
                "polygon_m": d["exterior_m"],
                "exterior_m": d["exterior_m"],
                "holes_m": d["holes_m"],
            })
    if lawn_polys_raw:
        lawn_merged = unary_union(lawn_polys_raw)
        if forest_merged is not None and not forest_merged.is_empty:
            lawn_merged = lawn_merged.difference(forest_merged)
        if green_cut_mask is not None:
            lawn_merged = lawn_merged.difference(green_cut_mask)
        lawn_merged = lawn_merged.simplify(0.15, preserve_topology=True)
        if not lawn_merged.is_valid:
            lawn_merged = lawn_merged.buffer(0)
        for idx_g, p in enumerate(_extract_polys(lawn_merged, min_area=15.0)):
            d = _poly_to_dict(p)
            green_areas_out.append({
                "id": f"green_clean_{idx_g}",
                "kind": "park_lawn",
                "polygon_m": d["exterior_m"],
                "exterior_m": d["exterior_m"],
                "holes_m": d["holes_m"],
            })

    # 6c. Satellite-derived paved courtyards / concrete yards / unmapped parking aprons
    paved_yards_out: list[dict[str, Any]] = []
    paved_yard_polys: list[Polygon] = []
    if sat_image is not None:
        from vision.trees_sat import detect_paved_surfaces_from_sat
        raw_yards = detect_paved_surfaces_from_sat(
            sat_image, osm_data, parallax_dx_m=parallax_m[0], parallax_dy_m=parallax_m[1]
        )
        yard_cut = unary_union([g for g in (cut_mask, sidewalk_union, water_union, forest_merged) if g is not None]) if any(
            g is not None for g in (cut_mask, sidewalk_union, water_union, forest_merged)
        ) else None
        for idx_y, pyard in enumerate(raw_yards):
            yp = Polygon(pyard["exterior_m"], pyard.get("holes_m") or [])
            if not yp.is_valid:
                yp = yp.buffer(0)
            yp = yp.intersection(tile)
            if yard_cut is not None:
                yp = yp.difference(yard_cut)
            yp = yp.simplify(0.2, preserve_topology=True)
            for p in _extract_polys(yp, min_area=35.0):
                paved_yard_polys.append(p)
                paved_yards_out.append({
                    "id": f"sat_yard_{idx_y}",
                    "surface_class": "yard_asphalt",
                    **_poly_to_dict(p),
                })

    # 7. Strict tree cleanup: remove ANY tree on water, roads, sidewalks, parkings, rails, platforms, bridges, or clipping buildings!
    from shapely.prepared import prep as _prep_geom

    excl_parts = []
    if water_union is not None:
        excl_parts.append(water_union.buffer(1.0))
    if buildings_union is not None:
        excl_parts.append(buildings_union.buffer(1.2))
    if asphalt_union is not None:
        excl_parts.append(asphalt_union.buffer(1.5))
    if sidewalk_union is not None:
        excl_parts.append(sidewalk_union.buffer(0.75))
    if rail_union is not None:
        excl_parts.append(rail_union.buffer(1.5))
    for pk in parkings_out:
        if len(pk.get("exterior_m") or []) >= 3:
            excl_parts.append(Polygon(pk["exterior_m"]).buffer(0.8))
    for pl in osm_data.get("platforms") or []:
        if len(pl.get("polygon_m") or []) >= 3:
            excl_parts.append(Polygon(pl["polygon_m"]).buffer(0.8))
    for br in bridge_roads:
        pts = br.get("coords_m") or []
        if len(pts) >= 2:
            bw = max(4.5, float(br.get("width_m") or 7.0))
            excl_parts.append(LineString(pts).buffer(bw * 0.5 + 1.2))
    for pg in osm_data["playgrounds"]:
        excl_parts.append(Polygon(pg["polygon_m"]).buffer(.4))
    for yp in paved_yard_polys:
        excl_parts.append(yp.buffer(0.25))
    tree_excl_geom = unary_union(excl_parts) if excl_parts else None
    if tree_excl_geom is not None and tree_excl_geom.is_empty:
        tree_excl_geom = None

    clean_trees: list[dict[str, Any]] = []
    if trees:
        import shapely as _shapely
        from vision.trees_sat import _BuildingGrid

        if tree_excl_geom is not None and hasattr(_shapely, "contains_xy"):
            t_xs = np.fromiter((float(t["x_m"]) for t in trees), dtype=np.float64, count=len(trees))
            t_ys = np.fromiter((float(t["y_m"]) for t in trees), dtype=np.float64, count=len(trees))
            excluded = _shapely.contains_xy(tree_excl_geom, t_xs, t_ys)
        elif tree_excl_geom is not None:
            tree_excl = _prep_geom(tree_excl_geom)
            excluded = [tree_excl.contains(Point(float(t["x_m"]), float(t["y_m"]))) for t in trees]
        else:
            excluded = None

        bld_grid = _BuildingGrid(building_polys_for_union, pad_m=5.2) if building_polys_for_union else None
        for idx, t in enumerate(trees):
            if excluded is not None and excluded[idx]:
                continue
            # Clamp crown radius by distance to nearest building wall (1.3..3.2 m)
            r = float(t.get("crown_radius_m", 2.4))
            if bld_grid is not None:
                d_wall = bld_grid.nearby_wall_dist(float(t["x_m"]), float(t["y_m"]))
                if d_wall is not None:
                    r = min(r, d_wall - .35)
            r = 0.85 if r < 0.85 else (4.8 if r > 4.8 else r)
            clean_trees.append({
                **t,
                "crown_radius_m": round(r, 2),
            })

    # 8. Parked cars (parallel to road tangent, zero crossings/junctions/sidewalks/rails/trees)
    junctions = _find_road_intersections(ground_drivable)
    crossings = [
        (float(sf["x"]), float(sf["y"]))
        for sf in osm_data.get("street_furniture", [])
        if sf.get("kind") == "crossing"
    ]
    cars_out = _generate_parked_cars(
        drivable_roads=ground_drivable,
        parkings_clipped=parkings_out,
        junctions=junctions,
        crossings=crossings,
        buildings_union=buildings_union,
        rail_union=rail_union,
        sidewalk_union=sidewalk_union,
        trees=clean_trees,
    )

    cars_out = [car for car in cars_out if proj.min_x<=car["x_m"]<proj.max_x
                and proj.min_y<=car["y_m"]<proj.max_y and
                (water_union is None or water_union.distance(Point(car["x_m"],car["y_m"]))>1.5)]

    # 9. Universal streetlamps along drivable roads (matching v2 atmosphere)
    streetlamps: list[dict[str, Any]] = []
    lamp_xy: list[tuple[float, float]] = []
    for sf in osm_data["street_furniture"]:
        if sf["kind"] == "street_lamp":
            streetlamps.append({"x_m": sf["x"], "y_m": sf["y"], "source": "osm", "tall": False,
                                "z_m": round(float(terrain_sampler(sf["x"], sf["y"])), 2)})
            lamp_xy.append((sf["x"], sf["y"]))
    for rd in ground_drivable:
        pts = rd["coords_m"]
        if len(pts) < 2:
            continue
        ls = LineString(pts)
        w = max(4.2, float(rd.get("width_m") or 6.0))
        step = 28.0 if rd["kind"] in ("primary", "secondary", "tertiary") else 36.0
        d = 12.0
        while d < ls.length - 8.0:
            p0 = ls.interpolate(max(0.0, d - 1.0))
            p1 = ls.interpolate(min(ls.length, d + 1.0))
            dx, dy = p1.x - p0.x, p1.y - p0.y
            sl = math.hypot(dx, dy)
            if sl > 0.2:
                nx, ny = dy / sl, -dx / sl
                pc = ls.interpolate(d)
                lx = pc.x + nx * (w * 0.5 + 0.9)
                ly = pc.y + ny * (w * 0.5 + 0.9)
                pt = Point(lx, ly)
                if (
                    (buildings_union is None or not buildings_union.contains(pt))
                    and (asphalt_union is None or not asphalt_union.contains(pt))
                    and all((lx - ox) ** 2 + (ly - oy) ** 2 > 225.0 for ox, oy in lamp_xy)
                ):
                    streetlamps.append({
                        "x_m": round(lx, 2),
                        "y_m": round(ly, 2),
                        "z_m": round(float(terrain_sampler(lx, ly)), 2),
                        "tall": rd["kind"] in ("primary", "secondary", "tertiary"),
                        "source": "inferred", "yaw_rad": round(math.atan2(-ny, -nx), 4),
                    })
                    lamp_xy.append((lx, ly))
            d += step

    # A mapped light can be under an overhead structure or inside a public
    # concourse. Render outdoor posts only where the full pole fits.
    lamp_blocks = [Polygon(s["footprint_m"], s.get("holes_m",[])).buffer(.18)
                   for bld in buildings_out for s in bld["sections"] if s["base_m"] < 6.7]
    lamp_blocks.extend(osm_data.get("neighbor_buildings", []))
    lamp_index = STRtree(lamp_blocks)
    streetlamps=[lamp for lamp in streetlamps
                 if proj.min_x<=lamp["x_m"]<proj.max_x and proj.min_y<=lamp["y_m"]<proj.max_y
                 and not len(lamp_index.query(Point(lamp["x_m"],lamp["y_m"]),predicate="within"))]
    # 9b. Orient street furniture (crossings/zebras, bus/tram stops, traffic lights) to nearest road tangent
    road_ls_list = [
        (LineString(rd["coords_m"]), float(rd.get("width_m") or 6.5))
        for rd in ground_drivable
        if len(rd.get("coords_m") or []) >= 2
    ]
    road_tree = STRtree([line for line,_ in road_ls_list])
    for lamp in streetlamps:
        if lamp.get("source")=="osm" and road_ls_list:
            sx,sy=lamp["x_m"],lamp["y_m"]
            pt=Point(sx,sy)
            line,width = road_ls_list[road_tree.nearest(pt)]
            foot=line.interpolate(line.project(pt))
            lamp["yaw_rad"]=round(math.atan2(foot.y-sy,foot.x-sx),4)
            lamp["tall"]=width>=8 and foot.distance(pt)<width
    furniture_out: list[dict[str, Any]] = []
    for sf in osm_data.get("street_furniture") or []:
        sx, sy = float(sf["x"]), float(sf["y"])
        rec = dict(sf)
        if sf.get("kind") in ("crossing", "bus_stop", "tram_stop", "traffic_signals", "bench") and road_ls_list:
            pt = Point(sx, sy)
            best_d, best_yaw, best_w = 1e9, 0.0, 6.5
            for ls, rw in road_ls_list:
                d = ls.distance(pt)
                if d < best_d:
                    best_d = d
                    best_w = rw
                    proj_d = ls.project(pt)
                    p0 = ls.interpolate(max(0.0, proj_d - 1.0))
                    p1 = ls.interpolate(min(ls.length, proj_d + 1.0))
                    if math.hypot(p1.x - p0.x, p1.y - p0.y) > 0.1:
                        best_yaw = math.atan2(p1.y - p0.y, p1.x - p0.x)
            if best_d <= 22.0:
                rec["yaw_rad"] = round(best_yaw, 4)
                rec["road_width_m"] = round(best_w, 2)
        furniture_out.append(rec)

    # 9c. Snap OSM storefront POIs (shops, cafes, pharmacies, PVZs, banks) to nearest building facade!
    storefronts_out: list[dict[str, Any]] = []
    bld_geoms = [(b, Polygon(b["footprint_m"], b.get("holes_m", []))) for b in buildings_out
                 if len(b.get("footprint_m") or []) >= 3 and b["passport"]["arch_class"] not in
                 ("utility", "open_structure", "religious") and not b["passport"].get("landmark")]
    used_sign_xy: list[tuple[float, float]] = []
    for poi in osm_data.get("pois") or []:
        px, py = float(poi["x"]), float(poi["y"])
        name = (poi.get("name") or "").strip()
        cat = (poi.get("category") or "").strip().lower()
        if not name or cat in ("school", "kindergarten", "university", "hospital", "police", "place_of_worship", "toilets", "bench", "atm", "vending_machine", "parcel_locker"):
            continue
        pt = Point(px, py)
        best_b, best_d = None, 4.0
        for b, bpoly in bld_geoms:
            d = 0.0 if bpoly.contains(pt) else bpoly.distance(pt)
            if d < best_d:
                best_d = d
                best_b = b
        if best_b is None:
            continue
        qx, qy, nx, ny, _ = _project_point_to_polygon_edge(px, py, best_b["footprint_m"])
        # Avoid overlapping two signs within 4.2m on the same facade
        if any((qx - ux) ** 2 + (qy - uy) ** 2 < 17.6 for ux, uy in used_sign_xy):
            continue
        used_sign_xy.append((qx, qy))
        storefronts_out.append({
            "id": poi["id"],
            "name": name[:28],
            "category": cat,
            "is_shop": bool(poi.get("is_shop")),
            "x_m": round(qx, 2),
            "y_m": round(qy, 2),
            "normal_m": [round(nx, 4), round(ny, 4)],
            "yaw_rad": round(math.atan2(ny, nx), 4),
            "building_id": best_b["id"],
        })

    scene = {
        "schema_version": "5.0",
        "tile_id": bbox.tile_id,
        "bbox_wgs84": bbox.as_list,
        "bounds_m": proj.bounds_m,
        "layer_heights_m": LAYER_HEIGHTS_M,
        "terrain": terrain,
        "buildings": buildings_out,
        "environment": {
            "unified_asphalt": unified_asphalt_out,
            "curb_rings_m": curb_rings,
            "sidewalks": sidewalk_polys_out,
            "roads_centerlines": ground_drivable,
            # Keep unmapped addresses searchable. A parcel point alone does not
            # identify which of several nearby outbuildings is the real house.
            "address_points": [
                {"name": p["street"]+", "+p["number"],"x":p["x"],"y":p["y"]}
                for p in osm_data.get("address_points", [])
            ]+[
                {"name": db["address_name"], "x": round(x, 2), "y": round(y, 2)}
                for db, x, y, _ in dgis_proj if db.get("address_name")
                and proj.min_x <= x < proj.max_x and proj.min_y <= y < proj.max_y
            ],
            "paths": ground_footways,
            "bridges": bridges_out,
            "railways": osm_data["railways"],
            "platforms": osm_data["platforms"],
            "parkings": parkings_out,
            "paved_yards": paved_yards_out,
            "playgrounds": osm_data["playgrounds"],
            "green_areas": green_areas_out,
            "water": water_out,
            "waterways": osm_data.get("waterways") or [],
            "barriers": osm_data["barriers"],
            "street_furniture": furniture_out,
            "storefronts": storefronts_out,
            "trees": clean_trees,
            "parked_cars": cars_out,
            "streetlamps": streetlamps,
        },
        "stats": {
            "buildings_total": len(buildings_out),
            "dgis_api_status": dgis_data.get("api_status"),
            "dgis_har_buildings": dgis_data.get("har_buildings_count", 0),
            "dgis_matched": matched_dgis_count,
            "volume_conflicts_resolved": conflict_count,
            "dgis_added": dgis_added_count,
            "osm_tag_fixes": osm_data.get("meta", {}).get("osm_tag_fixes", 0),
            "dgis_entrances_attached": dgis_entrances_attached,
            "dgis_photos_downloaded": dgis_data.get("photos_downloaded", 0),
            "asphalt_polygons": len(unified_asphalt_out),
            "curb_rings": len(curb_rings),
            "sidewalk_polygons": len(sidewalk_polys_out),
            "bridges_count": len(bridges_out),
            "trees_count": len(clean_trees),
            "parked_cars_count": len(cars_out),
            "storefronts_count": len(storefronts_out),
            "waterways_count": len(osm_data.get("waterways") or []),
        },
    }
    landscape(buildings_out, scene["environment"], osm_data, tile)
    scene["stats"]["parked_cars_count"] = len(scene["environment"]["parked_cars"])
    return scene
