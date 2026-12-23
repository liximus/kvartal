from __future__ import annotations

import hashlib
from typing import Any

import cv2
import numpy as np
import shapely
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from data_core.fetchers.sat_esri import SatelliteImage

_HAS_CONTAINS_XY = hasattr(shapely, "contains_xy")


def _sat_m_to_px_batch(sat: SatelliteImage, xs: np.ndarray, ys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    fn = getattr(sat, "m_to_px_batch", None)
    if fn is not None:
        return fn(xs, ys)
    if xs.size == 0:
        return np.empty(0, dtype=np.float64), np.empty(0, dtype=np.float64)
    out = np.asarray([sat.m_to_px(float(x), float(y)) for x, y in zip(xs, ys)], dtype=np.float64)
    return out[:, 0], out[:, 1]


def _coords_to_sat_pts(coords, sat: SatelliteImage, dx: float = 0.0, dy: float = 0.0, scale: float = 1.0) -> np.ndarray:
    arr = np.asarray(coords, dtype=np.float64)
    if arr.size == 0:
        return np.empty((0, 2), dtype=np.int32)
    px, py = _sat_m_to_px_batch(sat, arr[:, 0] + dx, arr[:, 1] + dy)
    if scale != 1.0:
        px = px / scale
        py = py / scale
    return np.rint(np.column_stack((px, py))).astype(np.int32)


def _poly_m_to_sat_pts(poly: Polygon, sat: SatelliteImage) -> np.ndarray:
    return _coords_to_sat_pts(poly.exterior.coords, sat)


class _BuildingGrid:
    """Fast O(1) spatial hash of building bboxes to skip distant wall-distance queries."""

    __slots__ = ("_cells", "_step", "_polys")

    def __init__(self, polys: list[Polygon], pad_m: float = 5.2, step_m: float = 16.0):
        self._polys = polys
        self._step = step_m
        cells: dict[tuple[int, int], list[tuple[float, float, float, float, Polygon]]] = {}
        for p in polys:
            minx, miny, maxx, maxy = p.bounds
            ex0, ey0, ex1, ey1 = minx - pad_m, miny - pad_m, maxx + pad_m, maxy + pad_m
            rec = (ex0, ey0, ex1, ey1, p)
            gx0, gx1 = int(ex0 // step_m), int(ex1 // step_m)
            gy0, gy1 = int(ey0 // step_m), int(ey1 // step_m)
            for gx in range(gx0, gx1 + 1):
                for gy in range(gy0, gy1 + 1):
                    cells.setdefault((gx, gy), []).append(rec)
        self._cells = cells

    def nearby_wall_dist(self, xm: float, ym: float, pt: Point | None = None) -> float | None:
        cands = self._cells.get((int(xm // self._step), int(ym // self._step)))
        if not cands:
            return None
        best = None
        for ex0, ey0, ex1, ey1, poly in cands:
            if ex0 <= xm <= ex1 and ey0 <= ym <= ey1:
                if pt is None:
                    pt = Point(xm, ym)
                d = poly.distance(pt)
                if best is None or d < best:
                    best = d
        return best


def estimate_satellite_parallax(
    sat: SatelliteImage,
    osm_data: dict[str, Any],
    max_shift_m: float = 4.5,
) -> tuple[float, float]:
    """Auto-compensates Esri z18 satellite parallax/registration offset (dx_m, dy_m)
    by cross-correlating OSM building perimeter contours against Sobel roof gradients on the satellite image.
    Returns (dx_m, dy_m) where satellite features appear shifted by (+dx_m, +dy_m) relative to OSM.
    """
    H, W = sat.rgb.shape[:2]
    m_per_px = sat.m_per_px
    max_px = max(2, int(round(max_shift_m / m_per_px)))

    gray = cv2.cvtColor(sat.rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.hypot(gx, gy)
    grad = cv2.GaussianBlur(grad, (5, 5), 1.2)

    # Render OSM building outlines onto a binary mask
    outline = np.zeros((H, W), dtype=np.float32)
    for b in osm_data["buildings"]:
        poly = b.get("poly_m")
        if poly is None or poly.area < 30.0:
            continue
        pts = _poly_m_to_sat_pts(poly, sat)
        if len(pts) >= 3:
            cv2.polylines(outline, [pts], True, 1.0, thickness=2)

    if np.sum(outline) < 50.0:
        return 0.0, 0.0

    # Downsample 2x for fast, noise-resistant phase/template correlation
    s_grad = cv2.resize(grad, (W // 2, H // 2), interpolation=cv2.INTER_AREA)
    s_out = cv2.resize(outline, (W // 2, H // 2), interpolation=cv2.INTER_AREA)
    mp = max(1, max_px // 2)

    best_score = -1.0
    best_dx_px, best_dy_px = 0, 0
    sh, sw = s_grad.shape
    core = s_out[mp:sh - mp, mp:sw - mp]
    for dy in range(-mp, mp + 1):
        for dx in range(-mp, mp + 1):
            patch = s_grad[mp + dy:sh - mp + dy, mp + dx:sw - mp + dx]
            sc = float(np.sum(core * patch))
            if sc > best_score:
                best_score = sc
                best_dx_px = dx * 2
                best_dy_px = dy * 2

    if best_score <= 0:
        return 0., 0.
    mx, my = sat.px_to_m(W/2, H/2)
    tx, ty = sat.px_to_m(W/2 + best_dx_px, H/2 + best_dy_px)
    dx_m, dy_m = round(tx - mx, 2), round(ty - my, 2)
    return dx_m, dy_m


def sample_roof_colors_with_parallax(
    sat: SatelliteImage,
    buildings: list[dict[str, Any]],
    parallax_dx_m: float,
    parallax_dy_m: float,
) -> dict[str, str]:
    """Samples realistic roof hex colors from Esri z18 with inverse parallax compensation."""
    H, W = sat.rgb.shape[:2]
    roof_colors: dict[str, str] = {}
    for b in buildings:
        bid = b["id"]
        ring = b.get("footprint_m") or []
        if len(ring) < 3:
            continue
        # Shift footprint by (+parallax) to align with where roof appears in satellite pixels
        pts = np.round(
            np.array([sat.m_to_px(p[0] + parallax_dx_m, p[1] + parallax_dy_m) for p in ring])
        ).astype(np.int32)
        # Small local bounding boxes instead of allocating a full-resolution mask per house.
        x0, y0 = np.maximum(pts.min(axis=0) - 4, 0)
        x1, y1 = np.minimum(pts.max(axis=0) + 5, (W, H))
        if x1 <= x0 or y1 <= y0:
            continue
        mask = np.zeros((y1-y0, x1-x0), dtype=np.uint8)
        offset = np.array([x0, y0], dtype=np.int32)
        cv2.fillPoly(mask, [pts - offset], 255)
        for hole in b.get("holes_m", []):
            inner = np.rint([sat.m_to_px(x+parallax_dx_m, y+parallax_dy_m) for x, y in hole]).astype(np.int32)
            if len(inner) > 2:
                cv2.fillPoly(mask, [inner-offset], 0)
        k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        mask = cv2.erode(mask, k, iterations=1)
        pix = sat.rgb[y0:y1, x0:x1][mask > 0]
        if len(pix) < 25:
            continue
        # Reject deep roof shadows, blue cast shadows, and bright specular spots
        hsv = cv2.cvtColor(pix.reshape(-1, 1, 3), cv2.COLOR_RGB2HSV).reshape(-1, 3)
        canopy = (hsv[:, 0] >= 29) & (hsv[:, 0] < 81) & (hsv[:, 1] > 45)
        blue_shadow = (pix[:, 2].astype(np.int16) - pix[:, 0].astype(np.int16) > 22) & (hsv[:, 2] < 95)
        keep = (hsv[:, 2] >= 42) & (hsv[:, 2] <= 239) & ~canopy & ~blue_shadow
        if keep.sum() < max(15, .22 * len(pix)):
            continue
        pix = pix[keep]
        v_vals = hsv[keep, 2]
        # Prefer sunlit roof slope pixels (upper 60% brightness) on pitched roofs
        v_cut = np.percentile(v_vals, 40)
        sunlit = pix[v_vals >= v_cut]
        med = np.median(sunlit if len(sunlit) >= 12 else pix, axis=0)
        roof_colors[bid] = f"#{int(med[0]):02x}{int(med[1]):02x}{int(med[2]):02x}"
    return roof_colors


def _sat_px_to_m_batch(sat: SatelliteImage, pxs: np.ndarray, pys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    fn = getattr(sat, "px_to_m_batch", None)
    if fn is not None:
        return fn(pxs, pys)
    if pxs.size == 0:
        return np.empty(0, dtype=np.float64), np.empty(0, dtype=np.float64)
    out = np.asarray([sat.px_to_m(float(x), float(y)) for x, y in zip(pxs, pys)], dtype=np.float64)
    return out[:, 0], out[:, 1]


def _fast_hash_u32(a: int, b: int, salt: int = 0) -> int:
    h = ((a * 374761393) ^ (b * 668265263) ^ salt) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    return (h ^ (h >> 16)) & 0xFFFFFFFF


def _fast_grid_jitter(gx0: int, gx1: int, gy0: int, gy1: int, step_m: float, salt: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    nx = gx1 - gx0
    ny = gy1 - gy0
    if nx <= 0 or ny <= 0:
        empty = np.empty(0, dtype=np.float64)
        return empty, empty, empty
    gx = np.arange(gx0, gx1, dtype=np.int64)[:, None]
    gy = np.arange(gy0, gy1, dtype=np.int64)[None, :]
    h = ((gx * np.int64(374761393)) ^ (gy * np.int64(668265263)) ^ np.int64(salt)) & np.int64(0xFFFFFFFF)
    h = ((h ^ (h >> 13)) * np.int64(1274126177)) & np.int64(0xFFFFFFFF)
    h = (h ^ (h >> 16)) & np.int64(0xFFFFFFFF)
    h2 = ((h * np.int64(2246822519)) ^ np.int64(3266489917)) & np.int64(0xFFFFFFFF)
    jx = (h & 0xFFFF).astype(np.float64) * (1.0 / 65535.0)
    jy = ((h >> 16) & 0xFFFF).astype(np.float64) * (1.0 / 65535.0)
    jr = (h2 & 0xFFFF).astype(np.float64) * (1.0 / 65535.0)
    xs = ((gx + 0.1 + jx * 0.8) * step_m).ravel()
    ys = ((gy + 0.1 + jy * 0.8) * step_m).ravel()
    return xs, ys, jr.ravel()


def _estimate_tree_height(xm: float, ym: float, radius_m: float, in_forest: bool = False) -> float:
    h = _fast_hash_u32(int(round(xm * 10.0)), int(round(ym * 10.0)), 0x1A2B3C4D)
    tier = (h & 0xFFFF) * (1.0 / 65535.0)
    jitter = (((h >> 16) & 0xFFFF) * (1.0 / 65535.0) - 0.5) * 2.0
    if in_forest:
        # Stratified woodland canopy: understory/young (~22%), mid-story (~48%), mature/emergent (~30%)
        if tier < 0.22:
            val = 4.5 + (tier / 0.22) * 3.5 + jitter * 0.4
        elif tier < 0.70:
            val = 9.5 + ((tier - 0.22) / 0.48) * 6.0 + (radius_m - 2.0) * 0.45 + jitter * 0.6
        else:
            val = 15.5 + ((tier - 0.70) / 0.30) * 7.5 + (radius_m - 2.2) * 0.5 + jitter * 0.7
        val = 4.5 if val < 4.5 else (23.0 if val > 23.0 else val)
        return round(val, 2)
    val = radius_m * 3.2 + 1.8 + jitter * 1.4
    val = 4.5 if val < 4.5 else (15.5 if val > 15.5 else val)
    return round(val, 2)


def _estimate_trunk_scale(xm: float, ym: float, radius_m: float, height_m: float, in_forest: bool = False) -> float:
    h_seed = (_fast_hash_u32(int(round(xm * 10.0)), int(round(ym * 10.0)), 0x5E6F7A8B) & 0xFFFFFF) * (1.0 / 16777215.0)
    base = 0.72 + (height_m - 4.5) / 18.5 * 0.55 + (radius_m - 1.5) * 0.08
    if in_forest and height_m < 8.0:
        base *= 0.85
    jitter = (h_seed - 0.5) * 0.38
    v = base + jitter
    v = 0.65 if v < 0.65 else (1.65 if v > 1.65 else v)
    return round(v, 2)


def detect_trees_v4(
    sat: SatelliteImage,
    osm_data: dict[str, Any],
    parallax_dx_m: float = 0.0,
    parallax_dy_m: float = 0.0,
    dedup_radius_m: float = 2.2,
) -> list[dict[str, Any]]:
    """Fast Esri z18 crown detector with forest canopy peak separation & woodland infill:
    - Masks OSM buildings & roads (plus narrow trail mask for forest infill)
    - Filters flat lawns via 5x5 Sobel/Laplacian local texture variance
    - Filters deep shadows via HSV V lower bound and G > B + delta
    - Applies inverse parallax shift (-dx, -dy) to crown coordinates
    - Detects continuous canopy tops via smoothed green-channel local maxima
    - Runs deterministic jittered-grid infill inside OSM forest/wood/scrub & dense veg interiors
    - Assigns stratified heights and trunk_scale multipliers.
    """
    H, W = sat.rgb.shape[:2]
    m_per_px = sat.m_per_px

    # Build vector unions for strict final geometric filtering
    bld_polys = [b["poly_m"] for b in osm_data["buildings"] if b.get("poly_m") is not None]
    bld_polys.extend(osm_data.get("neighbor_buildings", ()))
    from shapely import STRtree, prepare
    bld_grid = _BuildingGrid(bld_polys) if bld_polys else None

    road_bufs = []
    path_bufs = []
    for rd in osm_data["roads"]:
        if len(rd["coords_m"]) < 2:
            continue
        if rd["kind"] not in ("footway", "path", "cycleway", "steps"):
            road_bufs.append(LineString(rd["coords_m"]).buffer(max(4.0, rd["width_m"]) * 0.5 + 0.5))
        else:
            path_bufs.append(LineString(rd["coords_m"]).buffer(max(1.2, rd["width_m"] * 0.5) + 0.4))
    road_union = unary_union(road_bufs) if road_bufs else None
    road_bounds = None
    if road_union is not None and not road_union.is_empty:
        prepare(road_union)
        road_bounds = road_union.bounds
    else:
        road_union = None
    path_union = unary_union(path_bufs) if path_bufs else None
    path_bounds = None
    if path_union is not None and not path_union.is_empty:
        prepare(path_union)
        path_bounds = path_union.bounds
    else:
        path_union = None

    # Forest / wood / scrub / park polygons from OSM green_areas
    forest_records: list[tuple[Polygon, str | None]] = []
    scrub_polys: list[Polygon] = []
    park_polys: list[Polygon] = []
    for ga in osm_data.get("green_areas") or []:
        kind = ga.get("kind")
        if kind not in ("forest", "wood", "scrub", "park", "garden", "recreation_ground"):
            continue
        gp = ga.get("poly_m")
        if gp is None:
            ext = ga.get("polygon_m") or ga.get("exterior_m") or []
            if len(ext) < 3:
                continue
            gp = Polygon(ext, ga.get("holes_m") or [])
        if not gp.is_valid:
            gp = gp.buffer(0)
        if gp.is_empty or gp.area < 20.0:
            continue
        if kind in ("forest", "wood"):
            forest_records.append((gp, ga.get("leaf_type")))
        elif kind == "scrub":
            scrub_polys.append(gp)
        else:
            park_polys.append(gp)

    forest_boxes = []
    for p, lt in forest_records:
        prepare(p)
        b0, b1, b2, b3 = p.bounds
        forest_boxes.append((b0, b1, b2, b3, p, None if lt == "mixed" else lt))
    park_boxes = []
    for p in park_polys:
        prepare(p)
        b0, b1, b2, b3 = p.bounds
        park_boxes.append((b0, b1, b2, b3, p))
    is_urban = len(bld_polys) >= 4
    _contains_xy = shapely.contains_xy if _HAS_CONTAINS_XY else None

    def _forest_info_xy(xm: float, ym: float) -> tuple[bool, str | None]:
        for b0, b1, b2, b3, poly, lt in forest_boxes:
            if b0 <= xm <= b2 and b1 <= ym <= b3:
                if (_contains_xy(poly, xm, ym) if _contains_xy is not None else poly.covers(Point(xm, ym))):
                    return True, lt
        return False, None

    def _in_park_xy(xm: float, ym: float) -> bool:
        for b0, b1, b2, b3, poly in park_boxes:
            if b0 <= xm <= b2 and b1 <= ym <= b3:
                if (_contains_xy(poly, xm, ym) if _contains_xy is not None else poly.covers(Point(xm, ym))):
                    return True
        return False

    # Raster exclusion mask (shifted by +parallax into satellite pixel space)
    excl = np.zeros((H, W), dtype=np.uint8)
    for poly in bld_polys:
        g = poly.buffer(0.8)
        geoms = [g] if g.geom_type == "Polygon" else [p for p in getattr(g, "geoms", []) if p.geom_type == "Polygon"]
        for p in geoms:
            pts = _coords_to_sat_pts(p.exterior.coords, sat, parallax_dx_m, parallax_dy_m)
            rings = [pts] + [_coords_to_sat_pts(hole.coords, sat, parallax_dx_m, parallax_dy_m) for hole in p.interiors]
            cv2.fillPoly(excl, rings, 255)

    for w in osm_data["water"]:
        p = w.get("poly_m")
        if p is not None:
            cv2.fillPoly(excl, [_poly_m_to_sat_pts(p, sat)], 255)

    for pl in osm_data["platforms"]:
        pts = _coords_to_sat_pts(pl["polygon_m"], sat)
        if len(pts) >= 3:
            cv2.fillPoly(excl, [pts], 255)

    for rd in osm_data["roads"]:
        pts = _coords_to_sat_pts(rd["coords_m"], sat, parallax_dx_m, parallax_dy_m)
        if len(pts) >= 2:
            thick = max(3, int(round((rd["width_m"] + 0.8) / m_per_px)))
            cv2.polylines(excl, [pts], False, 255, thickness=thick)

    for rw in osm_data["railways"]:
        pts = _coords_to_sat_pts(rw["coords_m"], sat)
        if len(pts) >= 2:
            thick = max(5, int(round(4.6 / m_per_px)))
            cv2.polylines(excl, [pts], False, 255, thickness=thick)

    # Foliage mask: HSV + G > B + delta + 5x5 Sobel/Laplacian canopy texture filter (rejects flat lawns & deep shadows)
    rgb_f = sat.rgb.astype(np.float32)
    R, G, B = rgb_f[:, :, 0], rgb_f[:, :, 1], rgb_f[:, :, 2]
    exg = 2.0 * G - R - B
    hsv = cv2.cvtColor(sat.rgb, cv2.COLOR_RGB2HSV)
    H_ch, S_ch, V_ch = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]

    gray = cv2.cvtColor(sat.rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    sx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    sy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad_mag = np.hypot(sx, sy)
    lap = np.abs(cv2.Laplacian(gray, cv2.CV_32F, ksize=3))
    tex_5x5 = cv2.blur(grad_mag, (5, 5)) + 0.5 * cv2.blur(lap, (5, 5))

    veg = (
        (H_ch >= 22) & (H_ch <= 96)
        & (S_ch >= 20)
        & (V_ch >= 24) & (V_ch <= 175)  # lower V=24 rejects deep shadows
        & (G > B + 6.0)                 # G > B + delta rejects blue-grey shadows
        & (exg > 4.0)
        & (tex_5x5 > 22.0)              # 5x5 texture variance rejects flat lawns
        & (excl == 0)
    ).astype(np.uint8) * 255

    k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    veg = cv2.morphologyEx(veg, cv2.MORPH_OPEN, k3)
    veg = cv2.morphologyEx(veg, cv2.MORPH_CLOSE, k3)

    dist = cv2.distanceTransform(veg, cv2.DIST_L2, 5)
    min_r_px = max(3, int(round(1.4 / m_per_px)))
    max_r_px = int(round(4.6 / m_per_px))
    peak_win = max(5, int(round(4.0 / m_per_px)) | 1)
    dilated = cv2.dilate(dist, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (peak_win, peak_win)))
    peaks = (dist == dilated) & (dist >= min_r_px)
    num_labels, _, _, centroids = cv2.connectedComponentsWithStats(peaks.astype(np.uint8))

    # Continuous forest canopy pass: local maxima of smoothed green channel inside deep veg blobs
    deep_veg_px = max(4, int(round(3.0 / m_per_px)))
    g_smooth = cv2.GaussianBlur(G, (5, 5), 1.0)
    g_win = max(5, int(round(3.8 / m_per_px)) | 1)
    g_dilated = cv2.dilate(g_smooth, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (g_win, g_win)))
    canopy_peaks = (g_smooth == g_dilated) & (dist >= deep_veg_px) & (excl == 0)
    num_c_labels, _, _, c_centroids = cv2.connectedComponentsWithStats(canopy_peaks.astype(np.uint8))

    trees: list[dict[str, Any]] = []
    cells: dict[tuple[int, int], list[tuple[float, float]]] = {}
    proj = sat.proj
    max_cell_r = 8.0 if is_urban else max(dedup_radius_m, 2.4)

    def _is_too_close(xm: float, ym: float, dd2: float, cx: int, cy: int) -> bool:
        for x in range(cx - 1, cx + 2):
            for y in range(cy - 1, cy + 2):
                bucket = cells.get((x, y))
                if bucket:
                    for ox, oy in bucket:
                        dx = xm - ox
                        dy = ym - oy
                        if dx * dx + dy * dy < dd2:
                            return True
        return False

    def add(xm, ym, radius, source, tags=None, in_forest=False, forest_leaf=None, min_dist=None, reject_paths=False):
        xm, ym = round(xm, 2), round(ym, 2)
        if not (proj.min_x <= xm < proj.max_x and proj.min_y <= ym < proj.max_y):
            return
        cx_i, cy_i = int(xm // max_cell_r), int(ym // max_cell_r)
        if in_forest or not is_urban or source == "osm":
            dd = min_dist if min_dist is not None else (2.4 if in_forest else dedup_radius_m)
            if _is_too_close(xm, ym, dd * dd, cx_i, cy_i):
                return
            if not in_forest and forest_boxes:
                f_hit, f_leaf = _forest_info_xy(xm, ym)
                if f_hit:
                    in_forest = True
                    forest_leaf = forest_leaf or f_leaf
                    if min_dist is None and 2.4 > dd:
                        if _is_too_close(xm, ym, 2.4 * 2.4, cx_i, cy_i):
                            return
            in_park = _in_park_xy(xm, ym) if park_boxes else False
        else:
            if forest_boxes:
                f_hit, f_leaf = _forest_info_xy(xm, ym)
                if f_hit:
                    in_forest = True
                    forest_leaf = forest_leaf or f_leaf
            in_park = _in_park_xy(xm, ym) if park_boxes else False
            if not in_forest and not in_park:
                if radius < 1.7:
                    return
                dd = max(min_dist or 0.0, 8.0)
            else:
                dd = min_dist if min_dist is not None else (2.4 if in_forest else dedup_radius_m)
            if _is_too_close(xm, ym, dd * dd, cx_i, cy_i):
                return
        if road_bounds is not None and road_bounds[0] <= xm <= road_bounds[2] and road_bounds[1] <= ym <= road_bounds[3]:
            if (_contains_xy(road_union, xm, ym) if _contains_xy is not None else road_union.contains(Point(xm, ym))):
                return
        if reject_paths and path_bounds is not None and path_bounds[0] <= xm <= path_bounds[2] and path_bounds[1] <= ym <= path_bounds[3]:
            if (_contains_xy(path_union, xm, ym) if _contains_xy is not None else path_union.contains(Point(xm, ym))):
                return
        if bld_grid is not None:
            wall = bld_grid.nearby_wall_dist(xm, ym)
            if wall is not None:
                if wall < 1.25:
                    return
                radius = min(radius, wall - .35)
        max_r = 4.6 if (in_forest or source == "osm") else 3.6
        r = round(max(0.9, min(max_r, radius)), 2)
        h_m = _estimate_tree_height(xm, ym, r, in_forest=in_forest)
        rec = {
            "x_m": xm,
            "y_m": ym,
            "crown_radius_m": r,
            "height_m": h_m,
            "trunk_scale": _estimate_trunk_scale(xm, ym, r, h_m, in_forest=in_forest),
            "source": source,
        }
        if in_forest:
            rec["forest"] = True
        if in_park:
            rec["park"] = True
        if forest_leaf and forest_leaf != "mixed":
            rec["leaf_type"] = forest_leaf
        if tags:
            rec.update({k: tags[k] for k in ("species", "leaf_type", "height_m") if tags.get(k)})
            rec["height_m"] = max(1.5, min(34.0, rec["height_m"]))
            rec["trunk_scale"] = _estimate_trunk_scale(xm, ym, r, rec["height_m"], in_forest=in_forest)
        trees.append(rec)
        cells.setdefault((cx_i, cy_i), []).append((xm, ym))

    for tree in osm_data["osm_trees"]:
        add(tree["x"], tree["y"], (tree.get("diameter_m") or 5.6) / 2, "osm", tree)

    if num_labels > 1:
        pts_c = centroids[1:num_labels]
        xms, yms = _sat_px_to_m_batch(sat, pts_c[:, 0], pts_c[:, 1])
        ipxs = np.clip(np.rint(pts_c[:, 0]).astype(np.int32), 0, W - 1)
        ipys = np.clip(np.rint(pts_c[:, 1]).astype(np.int32), 0, H - 1)
        rads = np.minimum(dist[ipys, ipxs], max_r_px) * m_per_px
        for xm, ym, radius in zip((xms - parallax_dx_m).tolist(), (yms - parallax_dy_m).tolist(), rads.tolist()):
            add(xm, ym, radius, "sat_cv_v5")

    if num_c_labels > 1:
        pts_cc = c_centroids[1:num_c_labels]
        xms, yms = _sat_px_to_m_batch(sat, pts_cc[:, 0], pts_cc[:, 1])
        ipxs = np.clip(np.rint(pts_cc[:, 0]).astype(np.int32), 0, W - 1)
        ipys = np.clip(np.rint(pts_cc[:, 1]).astype(np.int32), 0, H - 1)
        raw_ds = dist[ipys, ipxs]
        txs = (xms - parallax_dx_m).tolist()
        tys = (yms - parallax_dy_m).tolist()
        for px, py, tx, ty, raw_d in zip(pts_cc[:, 0].tolist(), pts_cc[:, 1].tolist(), txs, tys, raw_ds.tolist()):
            if is_urban:
                if not _forest_info_xy(tx, ty)[0] and not _in_park_xy(tx, ty):
                    continue
            seed_val = (_fast_hash_u32(int(round(px * 10.0)), int(round(py * 10.0)), 0x2C3D4E5F) & 0xFFFF) * (1.0 / 65535.0)
            radius = min(max(1.8, raw_d * m_per_px * 0.55), 3.9) * (0.85 + seed_val * 0.35)
            add(tx, ty, radius, "sat_canopy", in_forest=True, min_dist=2.4)

    def _infill_poly(poly: Polygon, step_m: float, source: str, in_forest: bool, forest_leaf: str | None):
        minx, miny, maxx, maxy = poly.bounds
        minx = max(minx, proj.min_x)
        miny = max(miny, proj.min_y)
        maxx = min(maxx, proj.max_x)
        maxy = min(maxy, proj.max_y)
        if maxx <= minx or maxy <= miny:
            return
        prepare(poly)
        gx0 = int(np.floor(minx / step_m))
        gx1 = int(np.ceil(maxx / step_m))
        gy0 = int(np.floor(miny / step_m))
        gy1 = int(np.ceil(maxy / step_m))
        salt = 0x71C2A9B1 if in_forest else 0x49E3D17F
        xs_arr, ys_arr, jrs_arr = _fast_grid_jitter(gx0, gx1, gy0, gy1, step_m, salt)
        if xs_arr.size == 0:
            return
        if _HAS_CONTAINS_XY:
            inside = shapely.contains_xy(poly, xs_arr, ys_arr)
        else:
            inside = np.fromiter(
                (poly.contains(Point(float(x), float(y))) for x, y in zip(xs_arr, ys_arr)),
                dtype=bool,
                count=xs_arr.size,
            )
        idxs = np.flatnonzero(inside)
        if idxs.size == 0:
            return
        sub_xs = xs_arr[idxs]
        sub_ys = ys_arr[idxs]
        sub_jrs = jrs_arr[idxs]
        pxs, pys = _sat_m_to_px_batch(sat, sub_xs + parallax_dx_m, sub_ys + parallax_dy_m)
        ipxs = np.rint(pxs).astype(np.int32)
        ipys = np.rint(pys).astype(np.int32)
        in_img = (ipxs >= 0) & (ipxs < W) & (ipys >= 0) & (ipys < H)
        keep = np.ones(idxs.size, dtype=bool)
        if in_img.any():
            keep[in_img] = excl[ipys[in_img], ipxs[in_img]] == 0
        md = 2.4 if in_forest else 2.2
        for xm, ym, jr in zip(sub_xs[keep].tolist(), sub_ys[keep].tolist(), sub_jrs[keep].tolist()):
            radius = (2.0 + jr * 2.1) if in_forest else (1.4 + jr * 1.4)
            add(xm, ym, radius, source, in_forest=in_forest, forest_leaf=forest_leaf, min_dist=md, reject_paths=True)

    # OSM forest/wood infill (dense 4.2m grid) & scrub infill (5.8m grid)
    for poly, lt in forest_records:
        _infill_poly(poly, 4.2, "forest_infill", True, None if lt == "mixed" else lt)
    for poly in scrub_polys:
        _infill_poly(poly, 5.8, "scrub_infill", False, None)

    # Dense interior satellite veg infill where no OSM forest polygon exists
    dense_r_px = max(5.0, 4.5 / m_per_px)
    step_m = 4.6
    gx0 = int(np.floor(proj.min_x / step_m))
    gx1 = int(np.ceil(proj.max_x / step_m))
    gy0 = int(np.floor(proj.min_y / step_m))
    gy1 = int(np.ceil(proj.max_y / step_m))
    v_xs_arr, v_ys_arr, v_jrs_arr = _fast_grid_jitter(gx0, gx1, gy0, gy1, step_m, 0x3B9F12E5)
    if v_xs_arr.size:
        pxs, pys = _sat_m_to_px_batch(sat, v_xs_arr + parallax_dx_m, v_ys_arr + parallax_dy_m)
        ipxs = np.rint(pxs).astype(np.int32)
        ipys = np.rint(pys).astype(np.int32)
        valid = (ipxs >= 0) & (ipxs < W) & (ipys >= 0) & (ipys < H)
        cand = np.flatnonzero(valid)
        if cand.size:
            ok = (excl[ipys[cand], ipxs[cand]] == 0) & (dist[ipys[cand], ipxs[cand]] >= dense_r_px)
            hits = cand[ok]
            for xm, ym, jr in zip(v_xs_arr[hits].tolist(), v_ys_arr[hits].tolist(), v_jrs_arr[hits].tolist()):
                if is_urban:
                    if not _forest_info_xy(xm, ym)[0] and not _in_park_xy(xm, ym):
                        continue
                radius = 2.0 + jr * 2.0
                add(xm, ym, radius, "sat_infill", in_forest=True, min_dist=2.6, reject_paths=True)

    return trees


def detect_paved_surfaces_from_sat(
    sat: SatelliteImage,
    osm_data: dict[str, Any],
    parallax_dx_m: float = 0.0,
    parallax_dy_m: float = 0.0,
) -> list[dict[str, Any]]:
    """Fast (~20ms) Esri z18 paved-courtyard / concrete-yard / parking-apron extractor.
    Uses pure OpenCV + NumPy (Android-compatible) on a 2x downsampled raster to detect
    unmapped asphalt/concrete yards outside OSM buildings, roads, parks, and water.
    """
    H, W = sat.rgb.shape[:2]
    if H < 64 or W < 64:
        return []
    scale = 2
    sH, sW = H // scale, W // scale
    rgb = cv2.resize(sat.rgb, (sW, sH), interpolation=cv2.INTER_AREA)
    m_per_px = sat.m_per_px * scale

    def _to_spx(coords):
        return _coords_to_sat_pts(coords, sat, parallax_dx_m, parallax_dy_m, scale=scale)

    excl = np.zeros((sH, sW), dtype=np.uint8)
    for b in osm_data.get("buildings") or []:
        poly = b.get("poly_m")
        if poly is not None and not poly.is_empty:
            pts = _to_spx(poly.exterior.coords)
            if len(pts) >= 3:
                cv2.fillPoly(excl, [pts], 255)
    for nb in osm_data.get("neighbor_buildings") or []:
        if nb is not None and not nb.is_empty:
            pts = _to_spx(nb.exterior.coords)
            if len(pts) >= 3:
                cv2.fillPoly(excl, [pts], 255)
    for ga in osm_data.get("green_areas") or []:
        if ga.get("kind") in ("forest", "wood", "park", "garden", "recreation_ground", "scrub"):
            gp = ga.get("poly_m")
            if gp is not None and not gp.is_empty:
                pts = _to_spx(gp.exterior.coords)
                if len(pts) >= 3:
                    cv2.fillPoly(excl, [pts], 255)
    for w in osm_data.get("water") or []:
        wp = w.get("poly_m")
        if wp is not None and not wp.is_empty:
            pts = _to_spx(wp.exterior.coords)
            if len(pts) >= 3:
                cv2.fillPoly(excl, [pts], 255)
    for rd in osm_data.get("roads") or []:
        coords = rd.get("coords_m") or []
        if len(coords) >= 2:
            pts = _to_spx(coords)
            thick = max(2, int(round((float(rd.get("width_m") or 5.0) + 0.6) / m_per_px)))
            cv2.polylines(excl, [pts], False, 255, thickness=thick)

    rgb_f = rgb.astype(np.float32)
    R, G, B = rgb_f[:, :, 0], rgb_f[:, :, 1], rgb_f[:, :, 2]
    exg = 2.0 * G - R - B
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    S_ch, V_ch = hsv[:, :, 1], hsv[:, :, 2]

    # Neutral low-saturation grey/concrete/asphalt pixels (rejects greenery, deep shadows, bright clouds)
    paved = (
        (excl == 0)
        & (exg < 6.0)
        & (S_ch < 44)
        & (V_ch >= 78) & (V_ch <= 205)
        & (np.abs(R - B) < 24.0)
    ).astype(np.uint8) * 255

    k_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    k_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    paved = cv2.morphologyEx(paved, cv2.MORPH_OPEN, k_open)
    paved = cv2.morphologyEx(paved, cv2.MORPH_CLOSE, k_close)

    contours, hierarchy = cv2.findContours(paved, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if not contours or hierarchy is None:
        return []
    hier = hierarchy[0]
    min_area_px = 45.0 / (m_per_px * m_per_px)
    eps_px = max(1.2, 1.15 / m_per_px)
    out: list[dict[str, Any]] = []

    def _ring_m(cnt):
        approx = cv2.approxPolyDP(cnt, eps_px, True).reshape(-1, 2)
        if len(approx) < 3:
            return None
        pts = []
        for px, py in approx:
            xm, ym = sat.px_to_m(float(px) * scale, float(py) * scale)
            pts.append([round(xm - parallax_dx_m, 2), round(ym - parallax_dy_m, 2)])
        return pts

    for idx, cnt in enumerate(contours):
        if hier[idx][3] != -1:
            continue
        if cv2.contourArea(cnt) < min_area_px:
            continue
        ext = _ring_m(cnt)
        if not ext:
            continue
        holes = []
        child = hier[idx][2]
        while child != -1:
            if cv2.contourArea(contours[child]) >= min_area_px * 0.35:
                hr = _ring_m(contours[child])
                if hr:
                    holes.append(hr)
            child = hier[child][0]
        out.append({"exterior_m": ext, "holes_m": holes, "surface_class": "yard_asphalt"})
    return out
