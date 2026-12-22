from __future__ import annotations

import base64
import collections
import datetime
import io
import math
import threading
import time
from typing import Any

import cv2
import numpy as np
import requests
from PIL import Image
from shapely.geometry import Point, Polygon
from sklearn.cluster import KMeans

from cv_pipeline.facade_hq import (
    _detect_window_mask,
    _ensure_ccw,
    estimate_window_spacing_m,
    rectify_wall_from_pano,
    white_balance_and_delight,
)
from cv_pipeline.facade_segformer import (
    MODEL_ID as SEGFORMER_MODEL_ID,
    _MODEL_CACHE,
    _is_green_foliage_rgb,
    _lab_center_to_rgb,
    _rgb_to_hex,
    segment_crop,
)
from data_core.chunk_manager import CHUNK_SIZE_M, _WORLD_PROJ
from data_core.config import read_json_cache
from data_core.fetchers.pano_provider import (
    fetch_panorama_image,
    find_candidate_panoramas,
    project_building_from_pano,
)

# In-memory LRU cache of full inspection payloads keyed by building ID
_INSPECT_CACHE_LOCK = threading.Lock()
_INSPECT_CACHE: collections.OrderedDict[str, dict[str, Any]] = collections.OrderedDict()
_INSPECT_CACHE_MAX = 32

# Cityscapes 19-class palette & Russian labels for SegFormer visualization
_CITYSCAPES_CLASSES: dict[int, tuple[str, str, tuple[int, int, int]]] = {
    0: ("road", "Дорога", (168, 85, 247)),
    1: ("sidewalk", "Тротуар", (236, 72, 153)),
    2: ("building", "Здание", (56, 189, 248)),
    3: ("wall", "Стена / ограда", (234, 179, 8)),
    4: ("fence", "Забор", (245, 158, 11)),
    5: ("pole", "Столб / опора", (148, 163, 184)),
    6: ("traffic_light", "Светофор", (250, 204, 21)),
    7: ("traffic_sign", "Знак", (253, 224, 71)),
    8: ("vegetation", "Деревья / зелень", (34, 197, 94)),
    9: ("terrain", "Газон / грунт", (132, 204, 22)),
    10: ("sky", "Небо", (147, 197, 253)),
    11: ("person", "Пешеход", (244, 63, 94)),
    12: ("rider", "Велосипедист", (251, 113, 133)),
    13: ("car", "Автомобиль", (249, 115, 22)),
    14: ("truck", "Грузовик", (234, 88, 12)),
    15: ("bus", "Автобус", (249, 115, 22)),
    16: ("train", "Поезд / трамвай", (99, 102, 241)),
    17: ("motorcycle", "Мотоцикл", (251, 146, 60)),
    18: ("bicycle", "Велосипед", (253, 186, 116)),
}

_MONTHS_RU = [
    "", "Янв", "Фев", "Мар", "Апр", "Май", "Июн",
    "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек",
]


def _encode_jpeg_b64(rgb: np.ndarray, quality: int = 84, max_w: int = 640) -> str:
    h, w = rgb.shape[:2]
    if w > max_w:
        scale = max_w / float(w)
        rgb = cv2.resize(rgb, (max_w, max(1, int(round(h * scale)))), interpolation=cv2.INTER_AREA)
    buf = io.BytesIO()
    Image.fromarray(rgb.astype(np.uint8)).save(buf, format="JPEG", quality=quality, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _format_pano_date(ts: int | float | None) -> str | None:
    if not ts:
        return None
    try:
        dt = datetime.datetime.fromtimestamp(int(ts), tz=datetime.timezone.utc)
        return f"{_MONTHS_RU[dt.month]} {dt.year}"
    except Exception:
        return None


def _build_seg_overlay(rgb: np.ndarray, seg: np.ndarray, alpha: float = 0.44) -> np.ndarray:
    h, w = rgb.shape[:2]
    color_mask = np.zeros((h, w, 3), dtype=np.uint8)
    for cid, (_, _, col) in _CITYSCAPES_CLASSES.items():
        m = seg == cid
        if np.any(m):
            color_mask[m] = col
    blended = cv2.addWeighted(rgb.astype(np.uint8), 1.0 - alpha, color_mask, alpha, 0.0)
    # Draw crisp cyan contour around the detected building class (cid == 2)
    bld_u8 = (seg == 2).astype(np.uint8) * 255
    contours, _ = cv2.findContours(bld_u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if contours:
        cv2.drawContours(blended, contours, -1, (56, 220, 255), 2)
    return blended


def _build_class_breakdown(seg: np.ndarray) -> list[dict[str, Any]]:
    total = float(seg.size) or 1.0
    vals, counts = np.unique(seg, return_counts=True)
    items: list[dict[str, Any]] = []
    for cid_np, cnt in zip(vals, counts):
        cid = int(cid_np)
        pct = round(float(cnt) * 100.0 / total, 1)
        if pct < 0.4:
            continue
        key, label_ru, col = _CITYSCAPES_CLASSES.get(cid, (f"cls_{cid}", f"Класс {cid}", (156, 163, 175)))
        items.append({
            "id": cid,
            "key": key,
            "label_ru": label_ru,
            "color": f"#{col[0]:02x}{col[1]:02x}{col[2]:02x}",
            "pct": pct,
        })
    items.sort(key=lambda x: x["pct"], reverse=True)
    return items[:8]


def _extract_color_clusters(
    delit_rgb: np.ndarray,
    eroded_bld: np.ndarray,
    win_mask: np.ndarray,
) -> list[dict[str, Any]]:
    lab = cv2.cvtColor(delit_rgb, cv2.COLOR_RGB2LAB)
    hsv = cv2.cvtColor(delit_rgb, cv2.COLOR_RGB2HSV)
    r = delit_rgb[:, :, 0].astype(np.float32)
    g = delit_rgb[:, :, 1].astype(np.float32)
    b_ch = delit_rgb[:, :, 2].astype(np.float32)
    exg = 2.0 * g - r - b_ch
    h_deg = hsv[:, :, 0].astype(np.float32) * 2.0
    s_01 = hsv[:, :, 1].astype(np.float32) / 255.0
    l_100 = lab[:, :, 0].astype(np.float32) * (100.0 / 255.0)

    is_green = (exg > 8.0) | ((h_deg >= 38.0) & (h_deg <= 165.0) & (s_01 > 0.18))
    masonry = ((eroded_bld == 1) & (win_mask == 0) & (~is_green) & (l_100 >= 22.0)).astype(np.uint8)
    if masonry.sum() < 80:
        masonry = ((eroded_bld == 1) & (~is_green) & (l_100 >= 18.0)).astype(np.uint8)
    if masonry.sum() < 30:
        return []

    pts = lab[masonry == 1].astype(np.float32)
    if len(pts) > 2500:
        pts = pts[np.random.default_rng(42).choice(len(pts), 2500, replace=False)]
    k = min(4, len(np.unique(pts, axis=0)))
    if k < 1:
        return []
    km = KMeans(n_clusters=k, n_init=5, random_state=42).fit(pts)
    counts = np.bincount(km.labels_, minlength=k).astype(np.float32)
    fracs = counts / max(1.0, float(counts.sum()))

    best_cid = int(np.argmax(counts))
    best_score = -1.0
    clusters: list[dict[str, Any]] = []
    for cid in range(k):
        c_lab = km.cluster_centers_[cid]
        c_rgb = _lab_center_to_rgb(c_lab)
        chroma = math.hypot(float(c_lab[1]) - 128.0, float(c_lab[2]) - 128.0)
        l_star = float(c_lab[0]) * (100.0 / 255.0)
        is_fol = _is_green_foliage_rgb(c_rgb)
        if fracs[cid] >= 0.24 and not is_fol:
            sc = float(fracs[cid]) * (1.0 + 0.035 * min(chroma, 30.0))
            if sc > best_score:
                best_score = sc
                best_cid = cid
        clusters.append({
            "cid": cid,
            "hex": _rgb_to_hex(c_rgb),
            "pct": round(float(fracs[cid]) * 100.0, 1),
            "l_star": round(l_star, 1),
            "chroma": round(chroma, 1),
            "is_foliage": bool(is_fol),
            "selected": False,
        })
    for cl in clusters:
        cl["selected"] = cl["cid"] == best_cid
    clusters.sort(key=lambda x: x["pct"], reverse=True)
    return clusters


def _osm_url(osm_id: str | None, lat: float, lon: float) -> str:
    if osm_id:
        clean = osm_id.replace("osm:", "").strip("/")
        if clean.startswith("way/") or clean.startswith("relation/") or clean.startswith("node/"):
            return f"https://www.openstreetmap.org/{clean}"
    return f"https://www.openstreetmap.org/#map=18/{lat:.6f}/{lon:.6f}"


def _read_facade_cache_for_building(b: dict[str, Any]) -> dict[str, Any] | None:
    from data_core.fusion.appearance import read_hq
    return read_hq(b) if b.get("id") else None


def inspect_building(b: dict[str, Any], force: bool = False) -> dict[str, Any]:
    """Builds a comprehensive dossier for a building: real Yandex panoramas/photos,
    live SegFormer neural network analysis + overlays, color clusters, per-edge CV stats,
    and WGS84 map footprint + camera frustums."""
    bid = str(b.get("id") or b.get("osm_id") or "unknown")
    if not force:
        with _INSPECT_CACHE_LOCK:
            cached = _INSPECT_CACHE.get(bid)
            if cached is not None:
                _INSPECT_CACHE.move_to_end(bid)
                return cached

    t_start = time.time()
    footprint_m = b.get("footprint_m") or []
    if not footprint_m and b.get("sections"):
        footprint_m = b["sections"][0].get("footprint_m") or []

    poly_m = Polygon(footprint_m) if len(footprint_m) >= 3 else None
    if poly_m is not None and not poly_m.is_valid:
        poly_m = poly_m.buffer(0)

    centroid_m = b.get("centroid_m")
    if not centroid_m and poly_m is not None:
        centroid_m = [float(poly_m.centroid.x), float(poly_m.centroid.y)]
    centroid_m = centroid_m or [0.0, 0.0]

    centroid_wgs = b.get("centroid_wgs")
    if not centroid_wgs:
        lat0, lon0 = _WORLD_PROJ.m_to_latlon(float(centroid_m[0]), float(centroid_m[1]))
        centroid_wgs = [round(lat0, 6), round(lon0, 6)]
    lat, lon = float(centroid_wgs[0]), float(centroid_wgs[1])

    footprint_wgs: list[list[float]] = []
    for pt in footprint_m:
        plat, plon = _WORLD_PROJ.m_to_latlon(float(pt[0]), float(pt[1]))
        footprint_wgs.append([round(plat, 6), round(plon, 6)])

    sec0 = max(b.get("sections") or [{}], key=lambda s: (s.get("height_m") or 0.) + (s.get("base_m") or 0.))
    height_m = float(sec0.get("height_m") or 12.0)
    base_m = float(sec0.get("base_m") or 0.0)
    ground_z = float(b.get("ground_elevation_m") or 0.0)

    cached_hq = _read_facade_cache_for_building(b) or {}
    appearance = dict(b.get("appearance") or {})
    passport = dict(b.get("passport") or {})

    # 1. Find candidate Yandex panoramas around the building
    panoramas_out: list[dict[str, Any]] = []
    best_pano_rgb: np.ndarray | None = None
    best_rect_rgb: np.ndarray | None = None
    best_rect_info: dict[str, Any] | None = None
    best_pano_meta: dict[str, Any] | None = None

    sess = requests.Session()
    coords_ccw = _ensure_ccw(footprint_m) if len(footprint_m) >= 3 else []
    n_edges = max(0, len(coords_ccw) - 1)

    if poly_m is not None and not poly_m.is_empty and poly_m.geom_type == "Polygon":
        from cv_pipeline.panorama_survey import local_candidates
        cands = local_candidates(poly_m, height_m) or find_candidate_panoramas(
            poly_m,
            _WORLD_PROJ,
            road_lines=None,
            building_height_m=height_m,
            sess=sess,
            min_dist_m=10.0,
            max_dist_m=64.0,
        )

        # Pick up to 4 panoramas with well-spread viewing angles around the building
        selected_cands: list[dict[str, Any]] = []
        for c in cands:
            if len(selected_cands) >= 4:
                break
            bearing = float(c["aim_bearing_deg"])
            if any(abs((bearing - float(sc["aim_bearing_deg"]) + 180.0) % 360.0 - 180.0) < 28.0 for sc in selected_cands):
                continue
            selected_cands.append(c)
        if not selected_cands and cands:
            selected_cands = cands[:2]

        for idx, cand in enumerate(selected_cands):
            meta = cand["meta"]
            pano_img = fetch_panorama_image(meta, level=cand.get("level", 2), sess=sess)
            if pano_img is None:
                pano_img = fetch_panorama_image(meta, level=3, sess=sess)
            if pano_img is None:
                continue

            pinhole = project_building_from_pano(
                pano_img,
                meta,
                aim_bearing_deg=float(cand["aim_bearing_deg"]),
                aim_pitch_deg=float(cand["aim_pitch_deg"]),
                hfov_deg=float(cand["hfov_deg"]),
                out_w=560,
                out_h=380,
            )

            # Find best facing wall edge for this panorama to extract a rectified orthographic crop
            rect_b64: str | None = None
            matched_edge_idx: int | None = None
            best_edge_score = -1.0
            best_edge_pts: tuple[tuple[float, float], tuple[float, float]] | None = None
            cam_x, cam_y = float(cand["cam_x"]), float(cand["cam_y"])

            for ei in range(n_edges):
                p0, p1 = coords_ccw[ei], coords_ccw[ei + 1]
                ex, ey = p1[0] - p0[0], p1[1] - p0[1]
                L = math.hypot(ex, ey)
                if L < 5.0:
                    continue
                nx, ny = ey / L, -ex / L
                mx, my = (p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5
                vx, vy = cam_x - mx, cam_y - my
                dist = math.hypot(vx, vy)
                dot = (vx * nx + vy * ny) / (dist + 1e-6)
                if dot > 0.30 and 8.0 <= dist <= 60.0:
                    sc = dot * min(L, 35.0) / max(10.0, dist)
                    if sc > best_edge_score:
                        best_edge_score = sc
                        matched_edge_idx = ei
                        best_edge_pts = (p0, p1)

            rect_rgb_cur: np.ndarray | None = None
            rect_info_cur: dict[str, Any] | None = None
            if best_edge_pts is not None:
                try:
                    p0, p1 = best_edge_pts
                    cam_z = ground_z + 2.4
                    z0 = ground_z + base_m
                    z1 = z0 + height_m
                    rect_rgb_cur, rect_info_cur = rectify_wall_from_pano(
                        pano_img, meta, cam_x, cam_y, cam_z, p0, p1, z0, z1, px_per_m=18.0
                    )
                    if rect_rgb_cur is not None and rect_rgb_cur.size > 0:
                        rect_b64 = _encode_jpeg_b64(rect_rgb_cur, quality=84, max_w=520)
                except Exception:
                    rect_rgb_cur = None

            cam_lat = float(meta["lat"])
            cam_lon = float(meta["lon"])
            aim_b = (float(cand["aim_bearing_deg"]) - cand.get("shift", 0.)) % 360.
            aim_p = float(cand["aim_pitch_deg"])
            yandex_pano_url = (
                f"https://yandex.ru/maps/?ll={lon:.6f},{lat:.6f}&z=18&l=stv,sta"
                f"&panorama[point]={cam_lon:.6f},{cam_lat:.6f}"
                f"&panorama[direction]={aim_b:.1f},{aim_p:.1f}"
            )

            panoramas_out.append({
                "index": idx,
                "panorama_id": meta.get("panorama_id"),
                "date_label": _format_pano_date(meta.get("timestamp")),
                "leaf_off": bool(cand.get("leaf_off")),
                "dist_m": float(cand.get("dist_m") or 0.0),
                "aim_bearing_deg": aim_b,
                "aim_pitch_deg": aim_p,
                "hfov_deg": float(cand.get("hfov_deg") or 65.0),
                "cam_lat": round(cam_lat, 6),
                "cam_lon": round(cam_lon, 6),
                "matched_edge_idx": matched_edge_idx,
                "photo_b64": _encode_jpeg_b64(pinhole, quality=85, max_w=560),
                "rectified_b64": rect_b64,
                "yandex_pano_url": yandex_pano_url,
            })

            if best_pano_rgb is None:
                best_pano_rgb = pinhole
                best_pano_meta = panoramas_out[-1]
            if rect_rgb_cur is not None and rect_rgb_cur.shape[1] >= 90 and rect_rgb_cur.shape[0] >= 60:
                if best_rect_rgb is None or (rect_rgb_cur.shape[0] * rect_rgb_cur.shape[1]) > (best_rect_rgb.shape[0] * best_rect_rgb.shape[1]):
                    best_rect_rgb = rect_rgb_cur
                    best_rect_info = rect_info_cur

    # 2. Live SegFormer-B0 Neural Network Analysis & Visual Overlays
    nn_analysis: dict[str, Any] = {
        "available": False,
        "model_id": SEGFORMER_MODEL_ID,
        "backend": _MODEL_CACHE.get("backend") or "onnxruntime / PyTorch",
        "source": appearance.get("source") or cached_hq.get("source") or "fallback_passport",
        "infer_ms": None,
        "seg_overlay_b64": None,
        "rectified_seg_b64": None,
        "delit_b64": None,
        "class_breakdown": [],
        "color_clusters": [],
        "building_area_pct": None,
        "vegetation_pct": None,
        "window_ratio_pct": None,
        "window_spacing_m": appearance.get("window_spacing_m") or cached_hq.get("window_spacing_m"),
        "win_aspect": appearance.get("win_aspect") or cached_hq.get("win_aspect"),
        "has_horizontal_belts": bool(appearance.get("has_horizontal_belts") or cached_hq.get("has_horizontal_belts")),
        "wb_info": None,
        "edges_meta": appearance.get("edges_meta") or cached_hq.get("edges_meta") or [],
        "pano_matched_edges": 0,
        "total_edges": 0,
    }

    edges_meta = nn_analysis["edges_meta"]
    nn_analysis["total_edges"] = len(edges_meta)
    nn_analysis["pano_matched_edges"] = sum(1 for em in edges_meta if em.get("pano_matched"))

    if best_pano_rgb is not None:
        try:
            seg_pin, infer_ms = segment_crop(best_pano_rgb)
            nn_analysis["available"] = True
            nn_analysis["infer_ms"] = round(float(infer_ms), 1)
            nn_analysis["backend"] = _MODEL_CACHE.get("backend") or (
                f"PyTorch ({_MODEL_CACHE.get('device', 'cpu')})" if "torch_model" in _MODEL_CACHE else "ONNX Runtime"
            )
            nn_analysis["class_breakdown"] = _build_class_breakdown(seg_pin)
            nn_analysis["building_area_pct"] = round(float((seg_pin == 2).mean()) * 100.0, 1)
            nn_analysis["vegetation_pct"] = round(float((seg_pin == 8).mean()) * 100.0, 1)
            overlay_pin = _build_seg_overlay(best_pano_rgb, seg_pin, alpha=0.45)
            nn_analysis["seg_overlay_b64"] = _encode_jpeg_b64(overlay_pin, quality=84, max_w=560)

            # Run detailed facade color/window/delight analysis on rectified wall (fallback to pinhole if rect has too little building)
            target_rgb = best_pano_rgb
            seg_tgt = seg_pin
            if best_rect_rgb is not None:
                seg_rect, infer_ms2 = segment_crop(best_rect_rgb)
                nn_analysis["infer_ms"] = round(float(infer_ms + infer_ms2), 1)
                overlay_rect = _build_seg_overlay(best_rect_rgb, seg_rect, alpha=0.42)
                nn_analysis["rectified_seg_b64"] = _encode_jpeg_b64(overlay_rect, quality=84, max_w=520)
                if float((seg_rect == 2).mean()) >= 0.12 and int((seg_rect == 2).sum()) >= 400:
                    target_rgb = best_rect_rgb
                    seg_tgt = seg_rect

            bld_mask = (seg_tgt == 2).astype(np.uint8)
            eroded = cv2.erode(bld_mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
            if eroded.sum() < max(120, int(bld_mask.size * 0.03)):
                eroded = bld_mask

            if eroded.sum() >= 60:
                delit_rgb, wb_info = white_balance_and_delight(target_rgb, seg_tgt, eroded)
                win_mask = _detect_window_mask(delit_rgb, eroded)
                win_pct = round(float((win_mask & eroded).sum()) * 100.0 / max(1.0, float(eroded.sum())), 1)
                nn_analysis["window_ratio_pct"] = win_pct
                nn_analysis["wb_info"] = {k: round(float(v), 3) if isinstance(v, (int, float)) else v for k, v in (wb_info or {}).items()}
                nn_analysis["color_clusters"] = _extract_color_clusters(delit_rgb, eroded, win_mask)

                if best_rect_info and best_rect_info.get("px_per_m") and not nn_analysis["window_spacing_m"]:
                    ws = estimate_window_spacing_m(delit_rgb, eroded, float(best_rect_info["px_per_m"]))
                    if ws:
                        nn_analysis["window_spacing_m"] = round(float(ws), 2)

                # Highlight detected windows in warm amber on the delighted wall preview
                delit_vis = delit_rgb.copy()
                w_sel = (win_mask == 1) & (eroded == 1)
                delit_vis[w_sel] = (delit_vis[w_sel].astype(np.float32) * 0.45 + np.array([250, 204, 21]) * 0.55).astype(np.uint8)
                nn_analysis["delit_b64"] = _encode_jpeg_b64(delit_vis, quality=84, max_w=520)
        except Exception as exc:
            nn_analysis["error"] = str(exc)

    # 3. Map & external links
    cx_chunk = math.floor(float(centroid_m[0]) / CHUNK_SIZE_M + .5)
    cy_chunk = math.floor(float(centroid_m[1]) / CHUNK_SIZE_M + .5)
    map_info = {
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "x_m": round(float(centroid_m[0]), 1),
        "y_m": round(float(centroid_m[1]), 1),
        "cx": cx_chunk,
        "cy": cy_chunk,
        "footprint_wgs": footprint_wgs,
        "yandex_maps_url": f"https://yandex.ru/maps/?ll={lon:.6f},{lat:.6f}&z=18&pt={lon:.6f},{lat:.6f},pm2blm",
        "yandex_pano_url": (best_pano_meta["yandex_pano_url"] if best_pano_meta else f"https://yandex.ru/maps/?ll={lon:.6f},{lat:.6f}&z=18&l=stv,sta"),
        "osm_url": _osm_url(b.get("osm_id") or b.get("id"), lat, lon),
        "dgis_url": f"https://2gis.ru/geo/{lon:.6f},{lat:.6f}?m={lon:.6f}%2C{lat:.6f}%2F18",
    }

    result = {
        "ok": True,
        "id": bid,
        "osm_id": b.get("osm_id") or bid,
        "dgis_id": b.get("dgis_id"),
        "address": b.get("address"),
        "name": b.get("name"),
        "area_m2": b.get("area_m2"),
        "ground_elevation_m": b.get("ground_elevation_m"),
        "foundation_skirt_m": b.get("foundation_skirt_m"),
        "entrances_count": len(b.get("entrances") or []),
        "sections_count": len(b.get("sections") or []),
        "levels": sec0.get("levels") or passport.get("levels"),
        "height_m": round(height_m, 1),
        "passport": passport,
        "appearance": {
            "source": appearance.get("source") or cached_hq.get("source"),
            "wall_primary_hex": appearance.get("wall_primary_hex") or appearance.get("pri_hex"),
            "base_hex": appearance.get("base_hex"),
            "accent_hex": appearance.get("accent_hex") or appearance.get("acc_hex"),
            "roof_hex": appearance.get("roof_hex"),
            "roof_shape": appearance.get("roof_shape") or passport.get("roof_shape"),
            "roof_wings_count": len(appearance.get("roof_wings") or passport.get("roof_wings") or []),
            "pri_l_star": appearance.get("pri_l_star"),
            "has_balconies": appearance.get("has_balconies"),
        },
        "panoramas": panoramas_out,
        "nn_analysis": nn_analysis,
        "map_info": map_info,
        "elapsed_ms": round((time.time() - t_start) * 1000.0, 1),
    }

    with _INSPECT_CACHE_LOCK:
        _INSPECT_CACHE[bid] = result
        _INSPECT_CACHE.move_to_end(bid)
        while len(_INSPECT_CACHE) > _INSPECT_CACHE_MAX:
            _INSPECT_CACHE.popitem(last=False)

    return result
