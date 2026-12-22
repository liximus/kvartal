from __future__ import annotations

import hashlib
from typing import Any

import cv2
import numpy as np
from shapely.geometry import Polygon

from data_core.fetchers.sat_esri import SatelliteImage


def _poly_m_to_sat_pts(poly: Polygon, sat: SatelliteImage) -> np.ndarray:
    return np.round(np.array([sat.m_to_px(x, y) for x, y in poly.exterior.coords])).astype(np.int32)


def detect_trees_satellite(
    sat: SatelliteImage,
    osm_data: dict[str, Any],
    dedup_radius_m: float = 2.5,
) -> list[dict[str, Any]]:
    """Detects tree crowns from Esri satellite, strictly masking buildings/roads/railways/water,
    and merges with OSM natural=tree nodes."""
    H, W = sat.rgb.shape[:2]
    m_per_px = sat.m_per_px

    # Exclusion mask: buildings (+1.2m), water, platforms, roads (buffered by width/2 + 0.8m), railways (+2.5m)
    excl = np.zeros((H, W), dtype=np.uint8)

    for b in osm_data["buildings"]:
        g = b["poly_m"].buffer(1.2)
        geoms = [g] if g.geom_type == "Polygon" else [p for p in getattr(g, "geoms", []) if p.geom_type == "Polygon"]
        for p in geoms:
            cv2.fillPoly(excl, [_poly_m_to_sat_pts(p, sat)], 255)

    for w in osm_data["water"]:
        p = w.get("poly_m")
        if p is not None:
            cv2.fillPoly(excl, [_poly_m_to_sat_pts(p, sat)], 255)

    for pl in osm_data["platforms"]:
        pts = np.round(np.array([sat.m_to_px(x, y) for x, y in pl["polygon_m"]])).astype(np.int32)
        if len(pts) >= 3:
            cv2.fillPoly(excl, [pts], 255)

    for rd in osm_data["roads"]:
        pts = np.round(np.array([sat.m_to_px(x, y) for x, y in rd["coords_m"]])).astype(np.int32)
        if len(pts) >= 2:
            thick = max(3, int(round((rd["width_m"] + 1.2) / m_per_px)))
            cv2.polylines(excl, [pts], False, 255, thickness=thick)

    for rw in osm_data["railways"]:
        pts = np.round(np.array([sat.m_to_px(x, y) for x, y in rw["coords_m"]])).astype(np.int32)
        if len(pts) >= 2:
            thick = max(5, int(round(5.0 / m_per_px)))
            cv2.polylines(excl, [pts], False, 255, thickness=thick)

    # Vegetation index (ExG) + HSV foliage + local canopy texture
    rgb_f = sat.rgb.astype(np.float32)
    exg = 2.0 * rgb_f[:, :, 1] - rgb_f[:, :, 0] - rgb_f[:, :, 2]
    hsv = cv2.cvtColor(sat.rgb, cv2.COLOR_RGB2HSV)
    H_ch, S_ch, V_ch = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]

    gray = cv2.cvtColor(sat.rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    blur = cv2.GaussianBlur(gray, (9, 9), 0)
    sq_blur = cv2.GaussianBlur(gray * gray, (9, 9), 0)
    local_std = np.sqrt(np.maximum(0.0, sq_blur - blur * blur))

    veg = (
        (H_ch >= 22) & (H_ch <= 95)
        & (S_ch >= 22)
        & (V_ch >= 18) & (V_ch <= 165)
        & (exg > 6.0)
        & (local_std > 7.5)
        & (excl == 0)
    ).astype(np.uint8) * 255

    k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    k5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    veg = cv2.morphologyEx(veg, cv2.MORPH_OPEN, k3)
    veg = cv2.morphologyEx(veg, cv2.MORPH_CLOSE, k5)

    dist = cv2.distanceTransform(veg, cv2.DIST_L2, 5)
    min_r_px = max(6, int(round(2.1 / m_per_px)))
    max_r_px = int(round(8.0 / m_per_px))
    peak_win = int(round(5.5 / m_per_px)) | 1
    dilated = cv2.dilate(dist, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (peak_win, peak_win)))
    peaks = (dist == dilated) & (dist >= min_r_px)
    num_labels, _, _, centroids = cv2.connectedComponentsWithStats(peaks.astype(np.uint8))

    # Start with OSM natural=tree nodes (highest priority)
    trees: list[dict[str, Any]] = []
    for t in osm_data["osm_trees"]:
        r_m = 3.2
        h_m = _estimate_tree_height(t["x"], t["y"], r_m)
        trees.append({
            "x_m": round(t["x"], 2),
            "y_m": round(t["y"], 2),
            "crown_radius_m": r_m,
            "height_m": h_m,
            "source": "osm",
        })

    # Convert satellite peaks to metric coords & deduplicate against OSM trees
    proj = sat.proj
    for i in range(1, num_labels):
        px, py = float(centroids[i][0]), float(centroids[i][1])
        r_px = min(float(dist[int(round(py)), int(round(px))]), max_r_px)
        r_m = round(r_px * m_per_px, 2)
        # Map pixel back to local metric coords linearly within bbox
        u = px / max(1, W - 1)
        v = py / max(1, H - 1)
        xm = proj.min_x + u * (proj.max_x - proj.min_x)
        ym = proj.max_y - v * (proj.max_y - proj.min_y)

        # Deduplicate against existing OSM trees
        if any((xm - ot["x_m"]) ** 2 + (ym - ot["y_m"]) ** 2 < dedup_radius_m ** 2 for ot in trees if ot["source"] == "osm"):
            continue

        trees.append({
            "x_m": round(xm, 2),
            "y_m": round(ym, 2),
            "crown_radius_m": r_m,
            "height_m": _estimate_tree_height(xm, ym, r_m),
            "source": "sat_cv",
        })

    return trees


def _estimate_tree_height(x: float, y: float, crown_r_m: float) -> float:
    """Deterministic realistic urban tree height (m) from crown radius."""
    h_hash = int(hashlib.md5(f"{x:.1f},{y:.1f}".encode()).hexdigest()[:6], 16) / 0xFFFFFF
    jitter = 0.85 + h_hash * 0.35
    return round(min(20.0, max(4.5, crown_r_m * 2.4 * jitter)), 2)
