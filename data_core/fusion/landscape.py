"""Derive missing rural details, keeping observations separate from estimates."""
from __future__ import annotations

import math
import hashlib

import cv2
import numpy as np
from shapely import STRtree, prepare
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

PRIVATE = {"house", "detached", "bungalow", "farm", "cottage", "cabin", "semidetached_house"}
LOOSE = {"grass", "sand", "dirt", "gravel", "unpaved", "ground", "earth", "fine_gravel", "compacted", "mud"}


def fit_roof(point, sat, parallax, fallback_angle):
    """Fit a likely rectangular roof around a catalog point using *local* image edges.

    A pair of opposite roof edges is required on both axes. Discard vegetation-dominated
    interiors and uncertain fits, and never move a measured footprint.
    """
    if sat is None:
        return None
    scale = sat.m_per_px
    cx, cy = point
    px, py = sat.m_to_px(cx + parallax[0], cy + parallax[1])
    radius = round(15 / scale)
    x0, y0 = round(px)-radius, round(py)-radius
    h, w = sat.rgb.shape[:2]
    if x0 < 0 or y0 < 0 or x0+2*radius > w or y0+2*radius > h or radius < 20:
        return None
    rgb = sat.rgb[y0:y0+2*radius, x0:x0+2*radius]
    gray = cv2.GaussianBlur(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY), (3,3), .7)
    edges = cv2.Canny(gray, 35, 83)
    segments = cv2.HoughLinesP(edges, 1, np.pi/90, 12, minLineLength=round(4/scale), maxLineGap=3)
    if segments is None:
        return None
    angles = []
    x1, y1 = sat.m_to_px(cx+10., cy)
    x2, y2 = sat.m_to_px(cx, cy)
    east = math.atan2(y1-y2, x1-x2)
    angles.append(east - math.radians(fallback_angle))
    for a,b,c,d in sorted(segments.reshape(-1,4), key=lambda ln: -math.hypot(*np.subtract(ln[:2], ln[2:]))):
        if len(angles) > 5:
            break
        angle = math.atan2(d-b, c-a)
        if all(abs(math.sin((angle-prev)*2)) > .12 for prev in angles):
            angles.append(angle)

    gradient = cv2.dilate(edges, np.ones((3,3), np.uint8)) / 255.
    hue = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    greenery = ((hue[:,:,0] > 28) & (hue[:,:,0] < 86) & (hue[:,:,1] > 42))
    best = None
    for angle in angles:
        c, s = math.cos(angle), math.sin(angle)
        outline = []
        # Search independently for a left/right and front/back edge. Penalize results
        # far from the address point, but allow a garage-sized or a wide roof.
        for ux, uy in ((c,s), (-s,c)):
            widths = np.arange(2.6, 9.5, max(.3, scale))
            span = np.linspace(-2.85, 2.85, 21)
            for sign in (-1, 1):
                u, v = np.meshgrid(widths*sign, span, indexing="ij")
                x = np.rint(radius+(u*ux - v*uy)/scale).astype(int)
                y = np.rint(radius+(u*uy + v*ux)/scale).astype(int)
                scores = gradient[y,x].mean(axis=1)-.047*np.abs(widths-5)
                j = scores.argmax()
                outline.append((widths[j], scores[j]))
        score = sum(t[1] for t in outline)/4
        if score < .57 or min(t[1] for t in outline) < .24 or (best and score <= best[0]):
            continue
        a, b, d, e = (t[0] for t in outline)
        if max(abs(a-b), abs(d-e)) > 4.8:
            continue
        pts = [(u*c-v*s, u*s+v*c) for u, v in ((-a,-d), (b,-d), (b,e), (-a,e))]
        mask = np.zeros_like(gray)
        cv2.fillPoly(mask, [np.rint(radius+np.array(pts)/scale).astype(np.int32)], 1)
        if greenery[mask > 0].mean() > .33:
            continue
        ce, se = math.cos(east), math.sin(east)
        best = score, Polygon([(cx + x*ce+y*se, cy + x*se-y*ce) for x,y in pts])
    return best[1] if best else None


def landscape(buildings, env, osm, tile):
    """Infill street-side fences with drive openings where OSM has no fence survey."""
    houses = [b for b in buildings if b["passport"]["building_type"] in PRIVATE]
    rural = len(houses) >= max(4, .35 * len(buildings)) or (
        len(houses) >= 1 and any(p["kind"] in {"village", "hamlet", "allotments"} for p in osm.get("places", [])))
    env["context"] = "rural" if rural else "urban"
    env["power_lines"] = osm.get("power_lines", [])
    env["fields"] = osm.get("fields", [])
    env["places"] = osm.get("places", [])
    env["driveways"] = []
    roads = env["roads_centerlines"]
    for rd in roads:
        rd["loose"] = rd.get("surface") in LOOSE or (rural and not rd.get("surface")
                                                        and rd["kind"] in ("living_street", "service"))
    if not rural:
        return
    verges = [(LineString(r["coords_m"]), r["width_m"]) for r in roads
              if r["kind"] not in {"motorway", "trunk", "motorway_link", "trunk_link"}]
    if not verges:
        return
    index = STRtree([v[0] for v in verges])
    fences = env["barriers"]
    surveyed = STRtree([LineString(f["coords_m"]) for f in fences])
    blocks = [Polygon(b["footprint_m"], b["holes_m"]).buffer(.6) for b in buildings]
    blocks += [Polygon(s["exterior_m"], s.get("holes_m", [])).buffer(.6)
               for layer in ("unified_asphalt", "sidewalks", "water", "parkings") for s in env[layer]]
    blocked = unary_union(blocks)
    prepare(blocked)
    used = []
    for house in sorted(houses, key=lambda b: b["id"]):
        pt = Point(house["centroid_m"])
        ls, width = verges[index.nearest(pt)]
        u = ls.project(pt)
        if not 6 <= pt.distance(ls) <= 43 or ls.length < 6:
            continue
        origin = ls.interpolate(u)
        a, c = ls.interpolate(max(0, u-3)), ls.interpolate(min(ls.length,u+3))
        if a.distance(c) < .25:
            continue
        dx, dy = (c.x-a.x)/a.distance(c), (c.y-a.y)/a.distance(c)
        side = 1 if dx*(pt.y-origin.y) - dy*(pt.x-origin.x) > 0 else -1
        nx, ny = -dy*side, dx*side
        dist = width*.5 + 2.3
        seed = int(hashlib.md5(house["id"].encode()).hexdigest()[:6],16)
        gate = (seed%7 - 3)*.65
        def at(along, depth):
            return [round(origin.x + dx*along + nx*depth, 2), round(origin.y + dy*along + ny*depth, 2)]
        anchor = Point(at(gate, dist))
        if (len(surveyed.query(anchor, predicate="dwithin", distance=9))
                or any(p.distance(anchor) < 11.8 for p in used)):
            continue
        width_half = 7.2 + ((seed >> 3) % 5) * .55
        built = False
        for sign in (1, -1):
            segment = LineString([at(gate + sign*1.93, dist), at(sign*width_half, dist),
                                  at(sign*width_half, dist+4+(seed%5))])
            if not tile.covers(segment) or blocked.intersects(segment):
                continue
            fences.append({"id": house["id"] + f":f{sign}", "coords_m": list(segment.coords),
                           "kind": "fence", "height_m": 1.45 + .12*(seed%4),
                           "material": "wood" if seed%3 == 0 else "metal",
                           "source": "inferred", "variant": seed%7})
            built = True
        if built:
            used.append(anchor)
            env["driveways"].append({"coords_m": [at(gate,width*.5), at(gate,min(dist+3.8, pt.distance(ls)-3.5))],
                                     "width_m": 3.25, "source": "inferred"})
    # Urban light and parallel parking densities are inappropriate on unlit country lanes.
    env["streetlamps"] = [s for i, s in enumerate(env["streetlamps"])
                          if s.get("source") == "osm" or (i%3 == 0 and not s["tall"])]
    env["parked_cars"] = [car for i, car in enumerate(env["parked_cars"])
                          if car.get("kind") != "curbside" or i%6 == 0]
