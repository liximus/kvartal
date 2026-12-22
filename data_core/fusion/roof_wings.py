from __future__ import annotations

import math

import numpy as np
from shapely.affinity import rotate
from shapely.geometry import Polygon, box


def _ensure_ccw(coords: list[list[float]]) -> list[tuple[float, float]]:
    poly = Polygon(coords)
    ext = list(poly.exterior.coords)
    if not poly.exterior.is_ccw:
        ext = ext[::-1]
    return [(float(p[0]), float(p[1])) for p in ext]


def decompose_roof_wings(footprint_m: list[list[float]], max_wings: int = 4) -> list[dict[str, float]]:
    """Decomposes an orthogonal building polygon (rectangular, L-shaped, T-shaped, U-shaped)
    into clean overlapping rectangular roof wings so pitched hipped/gabled roofs can be built
    with zero self-intersections and clean 90-degree valleys."""
    poly = Polygon(footprint_m)
    if not poly.is_valid:
        poly = poly.buffer(0)
    if poly.is_empty or poly.area < 25.0:
        return []

    coords = _ensure_ccw(footprint_m)
    # Find dominant orientation from longest exterior edge
    best_len = 0.0
    dom_angle = 0.0
    for i in range(len(coords) - 1):
        dx = coords[i + 1][0] - coords[i][0]
        dy = coords[i + 1][1] - coords[i][1]
        L = math.hypot(dx, dy)
        if L > best_len:
            best_len = L
            dom_angle = math.atan2(dy, dx)

    cx0, cy0 = poly.centroid.x, poly.centroid.y
    rot_poly = rotate(poly, -math.degrees(dom_angle), origin=(cx0, cy0))
    minx, miny, maxx, maxy = rot_poly.bounds
    bw, bh = maxx - minx, maxy - miny

    # Simple rectangular building -> 1 wing
    if poly.area / max(1.0, bw * bh) >= 0.82:
        rx, ry = (minx + maxx) * 0.5, (miny + maxy) * 0.5
        wx = cx0 + (rx - cx0) * math.cos(dom_angle) - (ry - cy0) * math.sin(dom_angle)
        wy = cy0 + (rx - cx0) * math.sin(dom_angle) + (ry - cy0) * math.cos(dom_angle)
        span_min = min(bw, bh)
        return [{
            "cx": round(wx, 2),
            "cy": round(wy, 2),
            "len_u": round(bw, 2),
            "len_v": round(bh, 2),
            "angle_rad": round(dom_angle, 4),
            "ridge_h_m": round(min(3.4, max(1.8, span_min * 0.21)), 2),
        }]

    # L/T/U-shaped decomposition: sample horizontal & vertical strips and merge into maximal rectangles
    def extract_strips(p_rot: Polygon, horizontal: bool) -> list[tuple[float, float, float, float]]:
        bminx, bminy, bmaxx, bmaxy = p_rot.bounds
        rects: list[tuple[float, float, float, float]] = []
        n_steps = 28
        if horizontal:
            ys = np.linspace(bminy, bmaxy, n_steps + 1)
            active: list[tuple[float, float, float, float]] = []
            for k in range(n_steps):
                y0, y1 = float(ys[k]), float(ys[k + 1])
                strip = p_rot.intersection(box(bminx - 1, y0, bmaxx + 1, y1))
                if strip.is_empty:
                    continue
                geoms = [strip] if strip.geom_type == "Polygon" else (list(strip.geoms) if strip.geom_type == "MultiPolygon" else [])
                for g in geoms:
                    if g.area < 4.0:
                        continue
                    gx0, _, gx1, _ = g.bounds
                    if gx1 - gx0 < 4.5:
                        continue
                    # Merge with previous if x-span matches within 2.5m
                    merged = False
                    for ai, (ax0, ay0, ax1, ay1) in enumerate(active):
                        if abs(ax0 - gx0) < 1.5 and abs(ax1 - gx1) < 1.5 and abs(ay1 - y0) < 1.5:
                            active[ai] = (min(ax0, gx0), ay0, max(ax1, gx1), y1)
                            merged = True
                            break
                    if not merged:
                        active.append((gx0, y0, gx1, y1))
            rects = [r for r in active if (r[2] - r[0]) >= 5.5 and (r[3] - r[1]) >= 5.5]
        else:
            xs = np.linspace(bminx, bmaxx, n_steps + 1)
            active = []
            for k in range(n_steps):
                x0, x1 = float(xs[k]), float(xs[k + 1])
                strip = p_rot.intersection(box(x0, bminy - 1, x1, bmaxy + 1))
                if strip.is_empty:
                    continue
                geoms = [strip] if strip.geom_type == "Polygon" else (list(strip.geoms) if strip.geom_type == "MultiPolygon" else [])
                for g in geoms:
                    if g.area < 4.0:
                        continue
                    _, gy0, _, gy1 = g.bounds
                    if gy1 - gy0 < 4.5:
                        continue
                    merged = False
                    for ai, (ax0, ay0, ax1, ay1) in enumerate(active):
                        if abs(ay0 - gy0) < 1.5 and abs(ay1 - gy1) < 1.5 and abs(ax1 - x0) < 1.5:
                            active[ai] = (ax0, min(ay0, gy0), x1, max(ay1, gy1))
                            merged = True
                            break
                    if not merged:
                        active.append((x0, gy0, x1, gy1))
            rects = [r for r in active if (r[2] - r[0]) >= 5.5 and (r[3] - r[1]) >= 5.5]
        return rects

    r_h = extract_strips(rot_poly, True)
    r_v = extract_strips(rot_poly, False)

    # Pick whichever decomposition produces fewer wings with high coverage
    def score_decomp(rs):
        if not rs or len(rs) > max_wings:
            return -1.0
        union_poly = Polygon()
        for x0, y0, x1, y1 in rs:
            union_poly = union_poly.union(box(x0, y0, x1, y1))
        cov = rot_poly.intersection(union_poly).area / max(1.0, rot_poly.area)
        excess = union_poly.difference(rot_poly).area / max(1.0, rot_poly.area)
        return cov - excess * 0.6 - len(rs) * 0.04

    chosen = r_h if score_decomp(r_h) >= score_decomp(r_v) else r_v
    if not chosen or score_decomp(chosen) < 0.72:
        return []

    # Extend abutting wings slightly into each other so hipped roofs form clean 90-deg valleys
    extended = [list(r) for r in chosen]
    for i in range(len(extended)):
        for j in range(len(extended)):
            if i == j:
                continue
            ax0, ay0, ax1, ay1 = extended[i]
            bx0, by0, bx1, by1 = extended[j]
            # If wing i abuts wing j vertically (ay1 ≈ by0 or ay0 ≈ by1) with horizontal overlap
            if min(ax1, bx1) - max(ax0, bx0) > 4.0:
                if abs(ay1 - by0) < 2.0:
                    extended[i][3] = min(by1, by0 + (by1 - by0) * 0.55)
                elif abs(ay0 - by1) < 2.0:
                    extended[i][1] = max(by0, by1 - (by1 - by0) * 0.55)
            # If wing i abuts wing j horizontally
            if min(ay1, by1) - max(ay0, by0) > 4.0:
                if abs(ax1 - bx0) < 2.0:
                    extended[i][2] = min(bx1, bx0 + (bx1 - bx0) * 0.55)
                elif abs(ax0 - bx1) < 2.0:
                    extended[i][0] = max(bx0, bx1 - (bx1 - bx0) * 0.55)

    # Consistent ridge height across all wings of the same building
    min_widths = [min(r[2] - r[0], r[3] - r[1]) for r in extended]
    common_ridge_h = round(min(3.4, max(2.0, float(np.median(min_widths)) * 0.21)), 2)

    wings_out: list[dict[str, float]] = []
    ca, sa = math.cos(dom_angle), math.sin(dom_angle)
    for x0, y0, x1, y1 in extended:
        rx, ry = (x0 + x1) * 0.5, (y0 + y1) * 0.5
        wx = cx0 + (rx - cx0) * ca - (ry - cy0) * sa
        wy = cy0 + (rx - cx0) * sa + (ry - cy0) * ca
        wings_out.append({
            "cx": round(wx, 2),
            "cy": round(wy, 2),
            "len_u": round(x1 - x0, 2),
            "len_v": round(y1 - y0, 2),
            "angle_rad": round(dom_angle, 4),
            "ridge_h_m": common_ridge_h,
        })
    return wings_out
