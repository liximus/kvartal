"""Footprint ownership, address matching and vertical sections for the playable scene."""
from __future__ import annotations

import math
import re
from typing import Any

from shapely import STRtree, set_precision
from shapely.geometry import LineString, Point, Polygon
from shapely.geometry.polygon import orient
from shapely.prepared import prep as prep_geom

from data_core.fusion.archetypes import parse_osm_color_to_hex
from data_core.fusion.building_use import special_use


def positive(value, limit=180):
    try:
        n = float(value)
        return int(n) if 1 <= n <= limit else None
    except (ValueError, TypeError, OverflowError):
        return None


def normalize_house(value):
    s = str(value or "").replace("\u200b","").lower().strip().replace("ё", "е")
    s = re.sub(r"^(?:дом|д)\.?\s*", "", s)
    s = re.sub(r"корпус|корп\.?|(?<=\d)k(?=\s*\d)", "к", s)
    s = re.sub(r"строение|стр?\.?", "с", s)
    s = re.sub(r"\s+", "", s)
    return s.translate(str.maketrans("abcekмhoptxy", "авсекмнортху"))


def normalize_street(value):
    s = str(value or "").replace("\u200b","").casefold().replace("ё", "е")
    s = re.sub(r"\b(?:улица|ул|проспект|пр-т|переулок|пер|проезд|пр-д|шоссе|ш|бульвар|б-р)\b", "", s)
    return re.sub(r"[^\w]", "", s)


def match_catalog(buildings, projected):
    """High precision matches win globally, independently of OSM serialization order."""
    points = [Point(x, y) for _, x, y, _ in projected]
    if not points:
        return {}
    index = STRtree(points)
    pairs = []
    for b in buildings:
        poly = b["poly_m"]
        house = normalize_house(b.get("addr_housenumber"))
        street = normalize_street(b.get("addr_street"))
        for j in index.query(poly, predicate="dwithin", distance=9):
            db = projected[j][0]
            components = (db.get("address") or {}).get("components") or []
            addresses = [(normalize_house(c.get("number")), normalize_street(c.get("street")))
                         for c in components if isinstance(c, dict) and c.get("number")]
            # Corner buildings can have several equivalent street addresses.
            # A surveyed mismatch on either field outweighs centroid proximity.
            valid = [(num, road) for num, road in addresses
                     if not (house and num and house != num or street and road and street != road)]
            if addresses and not valid:
                continue
            distance = poly.distance(points[j])
            exact = bool(house and street and (house, street) in valid)
            partial = bool(house and any(num == house for num, _ in valid))
            if distance > (9 if exact else 1.8 if partial else .8):
                continue
            if b["area_m2"] < 100 and (positive(db.get("floors_ground")) or 0) > 4 and not exact:
                continue
            score = distance - 15*int(exact) - 6*int(distance == 0) - 3*int(partial)
            score += .006*points[j].distance(poly.centroid)
            pairs.append((score, b["id"], str(db["dgis_id"]), j))
    result, used = {}, set()
    for _, bid, dbid, j in sorted(pairs):
        if bid not in result and dbid not in used:
            result[bid] = projected[j][0]
            used.add(dbid)
    return result


# Only unambiguous uses from local catalog matches. More specific OSM uses win.
PURPOSES = {"42": "apartments", "45": "apartments", "70": "house", "40": "kindergarten",
            "72": "school", "54": "train_station", "55": "garages", "56": "parking",
            "27": "church", "59": "industrial", "66": "service"}


def infer_type(b, db, reforma):
    kind = (b.get("building_type") or "yes").lower()
    tags = b.get("tags", {})
    use = special_use(kind, tags, b.get("name"))
    if use:
        return use
    if kind == "residential":
        floors = b.get("osm_levels") or positive((db or {}).get("floors_ground")) or 0
        if tags.get("building:flats") or floors >= 4:
            return "apartments", "inferred"
        if floors in (1, 2) and b["area_m2"] <= 260:
            return "house", "inferred"
        return "residential", "osm"
    if kind not in {"yes", "building"}:
        return kind, "osm"
    if tags.get("amenity") in {"school", "kindergarten", "hospital", "college", "university", "shelter"}:
        return tags["amenity"], "osm"
    if tags.get("railway") == "station":
        return "train_station", "osm"
    if tags.get("man_made") in {"works", "water_works"}:
        return "industrial", "osm"
    if tags.get("power") in {"substation", "transformer", "generator", "plant"} or tags.get("substation"):
        return "service", "osm"
    if tags.get("building:use") in {"apartments", "industrial", "commercial", "retail", "office", "garage"}:
        return tags["building:use"], "osm"
    if any(str(tags.get(k, "")).lower() not in ("", "no", "0") for k in ("building:flats", "addr:flats")):
        return "apartments", "osm"
    purpose = PURPOSES.get(str((db or {}).get("purpose_code")))
    if purpose:
        return purpose, "2gis_inferred"
    if reforma and (reforma.get("floors") or 0) > 2:
        return "apartments", "passport"
    if tags.get("shop") not in (None, "no", "vacant", "closed"):
        return "retail", "osm"
    if tags.get("historic") or tags.get("tourism") == "museum":
        return "public", "osm"
    if tags.get("office") not in (None, "no", "vacant"):
        return "office", "osm"
    floors = b.get("osm_levels") or positive((db or {}).get("floors_ground")) or 0
    zone=b.get("landuse")
    area=b["area_m2"]
    if zone in {"school","university","kindergarten","college","hospital"} and area>255:
        return zone,"inferred"
    if zone=="garages" and floors<3:
        return ("garages" if area>=65 else "garage"),"inferred"
    if zone=="industrial" and area>130 and floors<=4:
        return "industrial","inferred"
    if zone in {"retail","commercial"} and area>=190:
        return zone,"inferred"
    if b.get("rural") and floors<=2:
        if area<44:
            return "shed","inferred"
        if area<=260 and not (zone in {"industrial","commercial","garages"} or tags.get("man_made")):
            return "house","inferred"
    if floors >= 4 and (kind == "residential" or b.get("address") or tags.get("design:ref")):
        return "apartments", "inferred"
    if floors <= 2 and b["area_m2"] < 280 and (b.get("address") or kind == "residential"):
        return "house", "inferred"
    if b["area_m2"] < 50 and floors < 2:
        return "service", "inferred"
    return kind, "unknown"


def polygon_rings(poly):
    poly = orient(poly, sign=1.)
    def coords(ring):
        return [[round(x, 2), round(y, 2)] for x, y in list(ring.coords)[:-1]]
    return {"footprint_m": coords(poly.exterior), "holes_m": [coords(h) for h in poly.interiors]}


def polygons(geom):
    if geom.is_empty:
        return
    if geom.geom_type == "Polygon":
        if geom.area >= 1.:
            yield geom
    elif hasattr(geom, "geoms"):
        for member in geom.geoms:
            yield from polygons(member)


def sections_for(poly, candidates, base, height, levels, floor_h):
    """Partition overlapping footprints at each elevation. Keep raised passages open.

    OSM building:levels and height are measured *from ground*, including skipped levels.
    A fully modelled set of parts replaces the outline, it is not stacked on a full block.
    """
    base_record = {"base_m": round(base, 2), "height_m": round(height, 2),
                   "levels": max(1, levels)}
    sections = []
    covered = []
    base_poly = set_precision(poly, .01)
    parts = []
    for bp in candidates:
        target = bp["poly_m"]
        if not poly.intersects(target):
            continue
        inter = base_poly.intersection(set_precision(target, .01))
        if inter.area < 2 or inter.area < target.area * .68:
            continue
        lo = max(0., bp.get("min_height_m") or (bp.get("min_level") or 0) * floor_h)
        hi = bp.get("height_m") or (bp["levels"]*floor_h if bp.get("levels") else base+height)
        if hi - lo < 1:
            continue
        colors = parse_osm_color_to_hex(bp.get("colour"))
        rec = {"part_id": bp["id"], "base_m": round(lo, 2), "height_m": round(hi-lo, 2),
               "levels": max(1, (bp["levels"] - (bp.get("min_level") or 0))
                             if bp.get("levels") else round((hi-lo)/floor_h)),
               "roof_shape": bp.get("roof_shape"), "wall_hex": colors[0] if colors else None,
               "material": bp.get("material"),
               "osm_height_m": bp.get("height_m"),
               "roof_height_m": bp.get("roof_height_m"),
               "roof_direction": bp.get("roof_direction"),
               "roof_orientation": bp.get("roof_orientation"),
               "roof_hex": (parse_osm_color_to_hex(bp.get("roof_colour")) or [None])[0]}
        parts.append((inter, rec, lo, hi))
    if not parts:
        return [{**base_record, **polygon_rings(poly)}]
    for shape, rec, lo, hi in sorted(parts, key=lambda a: (a[0].area, a[1]["part_id"])):
        # Parent podium and a tower: carve away only vertically intersecting volumes.
        # Distinct floating volumes may have identical XY footprints.
        pieces = [(shape, lo, hi)]
        for prev, z0, z1 in covered:
            keep = []
            for part, bottom, top in pieces:
                if top <= z0 or bottom >= z1 or not part.intersects(prev):
                    keep.append((part, bottom, top))
                    continue
                keep.append((part.difference(prev), bottom, top))
                shared = part.intersection(prev)
                if z0 - bottom > .3:
                    keep.append((shared, bottom, z0))
                if top - z1 > .3:
                    keep.append((shared, z1, top))
            pieces = [(g, a, b) for g, a, b in keep if not g.is_empty and g.area >= 1.]
        for part, bottom, top in pieces:
            for geom in polygons(part):
                piece = {**rec, **polygon_rings(geom)}
                piece.update(base_m=round(bottom, 2), height_m=round(top-bottom, 2),
                             levels=max(1, round(rec["levels"]*(top-bottom)/(hi-lo))))
                sections.append(piece)
        covered.append((shape, lo, hi))
    leftover = base_poly
    for shape, _, _ in covered:
        leftover = leftover.difference(shape)
    for geom in polygons(leftover):
        # Mapping offsets sometimes leave filament-thin slivers around the exterior.
        if geom.area > 2 and not geom.buffer(-.24).is_empty:
            sections.append({**base_record, **polygon_rings(geom)})
    return sorted(sections, key=lambda s: (-Polygon(s["footprint_m"], s["holes_m"]).area, s["base_m"])) or [
        {**base_record, **polygon_rings(poly)}
    ]


def _point_seg_dist2(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    sx, sy = bx - ax, by - ay
    l2 = sx * sx + sy * sy
    if l2 <= 0.0:
        dx, dy = px - ax, py - ay
        return dx * dx + dy * dy
    t = ((px - ax) * sx + (py - ay) * sy) / l2
    if t <= 0.0:
        dx, dy = px - ax, py - ay
    elif t >= 1.0:
        dx, dy = px - bx, py - by
    else:
        dx, dy = px - (ax + t * sx), py - (ay + t * sy)
    return dx * dx + dy * dy


class RoadIndex:
    """Pre-extracted polyline bounds and endpoints for fast, Shapely-free entrance placement."""

    __slots__ = ("items", "endpoints")

    def __init__(self, lines):
        items = []
        endpoints = []
        for ls in lines or ():
            coords = tuple((float(c[0]), float(c[1])) for c in ls.coords)
            if not coords:
                continue
            xs = [c[0] for c in coords]
            ys = [c[1] for c in coords]
            items.append((min(xs), min(ys), max(xs), max(ys), coords))
            if len(coords) >= 2:
                e0, p0 = coords[0], coords[1]
                endpoints.append((e0[0], e0[1], p0[0] - e0[0], p0[1] - e0[1]))
                e1, p1 = coords[-1], coords[-2]
                endpoints.append((e1[0], e1[1], p1[0] - e1[0], p1[1] - e1[1]))
        self.items = items
        self.endpoints = endpoints

    def min_distance(self, pts, default: float, limit: float | None = None) -> float:
        if not self.items or not pts:
            return default
        best2 = (limit * limit) if limit is not None else float("inf")
        found = False
        for minx, miny, maxx, maxy, coords in self.items:
            n = len(coords)
            for px, py in pts:
                dx = (minx - px) if px < minx else ((px - maxx) if px > maxx else 0.0)
                dy = (miny - py) if py < miny else ((py - maxy) if py > maxy else 0.0)
                if dx * dx + dy * dy >= best2:
                    continue
                if n == 1:
                    cx, cy = coords[0]
                    d2 = (px - cx) ** 2 + (py - cy) ** 2
                    if d2 < best2:
                        best2 = d2
                        found = True
                    continue
                ax, ay = coords[0]
                for idx in range(1, n):
                    bx, by = coords[idx]
                    d2 = _point_seg_dist2(px, py, ax, ay, bx, by)
                    if d2 < best2:
                        best2 = d2
                        found = True
                    ax, ay = bx, by
        return math.sqrt(best2) if found else (default if limit is None else limit)

    def endpoints_in_box(self, minx: float, miny: float, maxx: float, maxy: float):
        return [
            ep for ep in self.endpoints
            if minx <= ep[0] <= maxx and miny <= ep[1] <= maxy
        ]


def fill_entrances(ring, roads, count, poly, service_roads=None, major_roads=None, residential_block=False):
    """Estimate entrances only for unmapped residential blocks. Prefer courtyard service drives and approach paths."""
    road_idx = roads if isinstance(roads, RoadIndex) else RoadIndex(roads)
    service_idx = (
        service_roads if isinstance(service_roads, RoadIndex)
        else RoadIndex(service_roads) if service_roads else None
    )
    major_idx = (
        major_roads if isinstance(major_roads, RoadIndex)
        else RoadIndex(major_roads) if major_roads else None
    )
    prep_poly = prep_geom(poly)
    bminx, bminy, bmaxx, bmaxy = poly.bounds
    near_eps = road_idx.endpoints_in_box(bminx - 2.65, bminy - 2.65, bmaxx + 2.65, bmaxy + 2.65)
    choices = []
    for i, (start, end) in enumerate(zip(ring, ring[1:] + ring[:1])):
        x0, y0 = start
        dx, dy = end[0]-x0, end[1]-y0
        length = math.hypot(dx, dy)
        if length < 7:
            continue
        nx, ny = dy/length, -dx/length
        mx, my = x0+dx/2, y0+dy/2
        mid_xy = (mx+4*nx, my+4*ny)
        if prep_poly.contains(Point(mid_xy)):
            continue
        cand_pts = [(x0+dx*t+4*nx, y0+dy*t+4*ny) for t in (.25, .5, .75)]
        pts = [p for p in cand_pts if not prep_poly.contains(Point(p))] or [mid_xy]
        distance = road_idx.min_distance(pts, default=20.0)
        score = distance - min(70, length) * .27
        # Approach footways whose endpoints terminate directly at this wall
        approach_us: list[float] = []
        if near_eps:
            ex1, ey1 = end
            emin_x = (x0 if x0 < ex1 else ex1) - 2.65
            emax_x = (ex1 if x0 < ex1 else x0) + 2.65
            emin_y = (y0 if y0 < ey1 else ey1) - 2.65
            emax_y = (ey1 if y0 < ey1 else y0) + 2.65
            inv_len = 1.0 / length
            ux_dir, uy_dir = dx * inv_len, dy * inv_len
            u_min, u_max = 0.04 * length, 0.96 * length
            for ex, ey, vx, vy in near_eps:
                if ex < emin_x or ex > emax_x or ey < emin_y or ey > emax_y:
                    continue
                if (vx * nx + vy * ny) <= 0.0:
                    continue
                proj = (ex - x0) * ux_dir + (ey - y0) * uy_dir
                u = 0.0 if proj <= 0.0 else (length if proj >= length else proj)
                if u < u_min or u > u_max:
                    continue
                rx = ex - (x0 + ux_dir * u)
                ry = ey - (y0 + uy_dir * u)
                if rx * rx + ry * ry <= 2.6 * 2.6:
                    if all(abs(u - prev_u) >= 3.0 for prev_u in approach_us):
                        approach_us.append(u)
        if approach_us:
            score -= 10.0 * min(len(approach_us), 4)
        if residential_block:
            # Multi-family residential blocks almost always face their courtyard service drive,
            # not an adjacent arterial street or tramway.
            if service_idx is not None:
                svc_dist = service_idx.min_distance(pts, default=99.0, limit=14.0)
                if svc_dist < 14.0:
                    score -= 6.5 - svc_dist * 0.2
            if major_idx is not None:
                outer_pts = [(x0+dx*t+11*nx, y0+dy*t+11*ny) for t in (.25, .5, .75)]
                maj_dist = major_idx.min_distance(outer_pts, default=99.0, limit=16.0)
                if maj_dist < 16.0:
                    score += 6.0
        choices.append((score, i, start, dx, dy, nx, ny, length, sorted(approach_us)))
    if not choices:
        return []
    _, i, start, dx, dy, nx, ny, length, approach_us = min(choices)
    if len(approach_us) >= 2 and (not count or abs(len(approach_us) - count) <= 2):
        fracs = [u / length for u in approach_us]
    else:
        n = min(max(1, int(length/7.5)), count or max(1, round(length/21)), 14)
        fracs = [(j + .5) / n for j in range(n)]
    return [{"x_m": round(start[0]+dx*f, 2), "y_m": round(start[1]+dy*f, 2),
             "normal_m": [round(nx, 5), round(ny, 5)], "edge_idx": i,
             "yaw_rad": round(math.atan2(ny, nx), 5), "source": "inferred", "number": None}
            for f in fracs]


def infer_context(osm, catalog):
    """Fill weak use tags using local land use and nearby surveyed buildings."""
    homes = {"house", "cottage", "detached", "bungalow", "farm", "cabin", "semidetached_house"}
    points = [Point(b["centroid_m"]) for b in osm["buildings"] if b["building_type"] in homes]
    points += [Point(x,y) for row,x,y,_ in catalog if str(row.get("purpose_code")) == "70"]
    huts = STRtree(points)
    villages = STRtree([Point(p["x"], p["y"]) for p in osm.get("places", [])
                        if p["kind"] in {"hamlet","allotments","village","isolated_dwelling"}])
    known = [b for b in osm["buildings"] if b.get("osm_levels") and b["building_type"] in {"apartments","residential"}]
    blocks = STRtree([Point(b["centroid_m"]) for b in known])
    for b in osm["buildings"]:
        if b["building_type"] not in {"yes","building","residential","house","apartments"}:
            continue
        area, zone = b["area_m2"], b.get("landuse")
        pt = Point(b["centroid_m"])
        if area <= 310 and b["building_type"] in {"yes","building","residential"}:
            near = len(huts.query(pt, predicate="dwithin", distance=105))
            b["rural"] = (zone in {"allotments","farmyard"} or near>=3
                          or (near and len(villages.query(pt,predicate="dwithin",distance=380))>0))
        # Estimate a missing floor count only from two or more similar neighbouring
        # residential blocks that independently agree. Never invent a series or year.
        if (b["building_type"] in {"apartments","residential"} and area > 210
                and not (b.get("osm_levels") or b.get("osm_height_m") or b.get("osm_design_ref"))):
            same = []
            for i in blocks.query(pt,predicate="dwithin",distance=260):
                other = known[i]
                if not .76 <= other["area_m2"]/area <= 1.28:
                    continue
                if b.get("osm_material") and other.get("osm_material") and b["osm_material"] != other["osm_material"]:
                    continue
                if abs(b["poly_m"].length/other["poly_m"].length-1)>.2:
                    continue
                same.append(other["osm_levels"])
            if len(same)>=2:
                from collections import Counter
                floors,count = Counter(same).most_common(1)[0]
                if count>=2 and count>=len(same)*.65:
                    b["nearby_levels"]=floors


def partition_conflicts(buildings):
    """Remove duplicate filled volumes, preserving surveyed holes and different Z spans.

    An outline can coexist with independently mapped towers or an older outline.
    Keep the more informative geometry. Split only the overlapping sections of
    the other record. Raw footprints remain available for address lookup.
    """
    if len(buildings)<2:
        return 0
    def shape(s):
        return set_precision(Polygon(s["footprint_m"],s.get("holes_m",[])).buffer(0),.01)

    def priority(b):
        p=b["passport"]
        return (b.get("geometry_source")=="osm",p["levels_source"] in {"osm", "passport", "height", "2gis"},
                max((s["height_m"]+s["base_m"] for s in b["sections"]),default=0),
                p["building_type"] not in ("yes","building"),bool(b["address"]),
                bool(b["name"]),len(b["sections"]),b["area_m2"],b["id"])
    records=sorted([b for b in buildings if b["passport"]["arch_class"]!="open_structure"],key=priority,reverse=True)
    shapes=[shape(b) for b in records]
    tree=STRtree(shapes)
    fixed=0
    for i,b in enumerate(records):
        if not b["sections"]:
            continue
        for j in sorted(tree.query(shapes[i],predicate="intersects")):
            if j<=i or shapes[i].intersection(shapes[j]).area<=.55:
                continue
            other=records[j]
            if not other["sections"]:
                continue
            parts=other["sections"]
            changed=False
            for top in b["sections"]:
                high=top["base_m"]+top["height_m"]
                low=top["base_m"]
                solid=shape(top)
                remaining=[]
                for sec in parts:
                    lo=sec["base_m"]
                    hi=lo+sec["height_m"]
                    if high<=lo+.12 or hi<=low+.12:
                        remaining.append(sec)
                        continue
                    poly=shape(sec)
                    overlap=poly.intersection(solid)
                    if overlap.area<=.55:
                        remaining.append(sec)
                        continue
                    changed=True
                    for piece in polygons(poly.difference(solid)):
                        if not piece.buffer(-.19).is_empty:
                            remaining.append({**sec,**polygon_rings(piece)})
                    for z0,z1 in ((lo,low),(high,hi)):
                        if z1-z0<.64:
                            continue
                        for piece in polygons(overlap):
                            remaining.append({**sec,**polygon_rings(piece),
                                "levels":max(1,round(sec["levels"]*(z1-z0)/(hi-lo))),
                                "base_m":round(z0,2),"height_m":round(z1-z0,2)})
                parts=remaining
            if changed:
                fixed+=1
                other["sections"]=parts
                if not parts:
                    names=b.setdefault("aliases",[])
                    for tag in ("address","name"):
                        if other.get(tag) and other[tag]!=b.get(tag):
                            names.append(other[tag])
                    names.extend(other.get("aliases",[]))
    buildings[:]=[b for b in buildings if b["sections"]]
    return fixed
