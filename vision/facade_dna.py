from __future__ import annotations

import datetime
import hashlib
import json
import math
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import requests
from PIL import Image, ImageDraw
from shapely.geometry import LineString, Polygon

from data_core.config import CACHE_DIR, LocalProjector
from data_core.fusion.fallback_palette import _fallback_palette_from_passport
from data_core.fetchers.pano_provider import (
    LEAF_OFF_MONTHS,
    fetch_panorama_image,
    locate_panorama,
    project_building_from_pano,
)

MODEL_ID = "nvidia/segformer-b0-finetuned-cityscapes-768-768"

# Explicit Cityscapes class IDs
CLS_ROAD = 0
CLS_SIDEWALK = 1
CLS_BUILDING = 2
CLS_WALL = 3
CLS_VEGETATION = 8
CLS_TERRAIN = 9
CLS_SKY = 10

_SEG_CACHE: dict[str, Any] = {}


def get_segformer() -> tuple[SegformerImageProcessorPil, SegformerForSemanticSegmentation]:
    if "model" not in _SEG_CACHE:
        from transformers import SegformerForSemanticSegmentation, SegformerImageProcessorPil
        proc = SegformerImageProcessorPil.from_pretrained(MODEL_ID)
        model = SegformerForSemanticSegmentation.from_pretrained(MODEL_ID)
        model.eval()
        # Verify expected Cityscapes id2label mapping
        id2label = getattr(model.config, "id2label", {})
        assert str(id2label.get(CLS_BUILDING, "")).lower() == "building", f"Unexpected class 2: {id2label.get(2)}"
        assert str(id2label.get(CLS_SKY, "")).lower() == "sky", f"Unexpected class 10: {id2label.get(10)}"
        assert str(id2label.get(CLS_VEGETATION, "")).lower() == "vegetation", f"Unexpected class 8: {id2label.get(8)}"
        _SEG_CACHE["proc"] = proc
        _SEG_CACHE["model"] = model
    return _SEG_CACHE["proc"], _SEG_CACHE["model"]


def load_rgb_pil(path: str | Path) -> Image.Image:
    """Strictly loads an image as RGB via PIL — NEVER raw BGR from cv2.imread."""
    return Image.open(path).convert("RGB")


def segment_pil_rgb(pil_img: Image.Image) -> np.ndarray:
    """Runs SegFormer-B0 on a verified RGB PIL.Image and returns HxW uint8 Cityscapes class map."""
    if pil_img.mode != "RGB":
        pil_img = pil_img.convert("RGB")
    from cv_pipeline.facade_segformer import segment_crop
    return segment_crop(np.asarray(pil_img))[0]


def erode_building_mask(seg: np.ndarray, border_px: int = 4) -> np.ndarray:
    """Erodes building mask by `border_px` along borders with sky & vegetation
    so blue sky halo and green foliage never bleed into wall color."""
    bld = (seg == CLS_BUILDING).astype(np.uint8)
    hazard = ((seg == CLS_SKY) | (seg == CLS_VEGETATION)).astype(np.uint8)
    k_haz = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (border_px * 2 + 1, border_px * 2 + 1))
    hazard_dil = cv2.dilate(hazard, k_haz)
    clean = np.where((bld == 1) & (hazard_dil == 0), 1, 0).astype(np.uint8)
    # Gentle 2px general erosion to strip thin edge artifacts
    k_small = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    clean = cv2.erode(clean, k_small, iterations=1)
    return clean


def _rgb_to_hex(rgb: np.ndarray | tuple[float, float, float]) -> str:
    r = int(np.clip(round(float(rgb[0])), 0, 255))
    g = int(np.clip(round(float(rgb[1])), 0, 255))
    b = int(np.clip(round(float(rgb[2])), 0, 255))
    return f"#{r:02x}{g:02x}{b:02x}"


def _lab_to_rgb(lab_cv: np.ndarray) -> np.ndarray:
    patch = np.clip(np.round(lab_cv), 0, 255).astype(np.uint8).reshape(1, 1, 3)
    return cv2.cvtColor(patch, cv2.COLOR_LAB2RGB)[0, 0]


def _rgb_to_lab_l100(rgb: np.ndarray) -> float:
    patch = np.clip(np.round(rgb), 0, 255).astype(np.uint8).reshape(1, 1, 3)
    lab = cv2.cvtColor(patch, cv2.COLOR_RGB2LAB)[0, 0]
    return float(lab[0]) * (100.0 / 255.0)


def _is_green_foliage_rgb(rgb: np.ndarray) -> bool:
    r, g, b = float(rgb[0]), float(rgb[1]), float(rgb[2])
    exg = 2.0 * g - r - b
    patch = np.clip(np.round(rgb), 0, 255).astype(np.uint8).reshape(1, 1, 3)
    hsv = cv2.cvtColor(patch, cv2.COLOR_RGB2HSV)[0, 0]
    h_deg, s = float(hsv[0]) * 2.0, float(hsv[1]) / 255.0
    return (exg > 8.0) or (35.0 <= h_deg <= 165.0 and s > 0.18)


def _is_window_reflection_cluster(rgb: np.ndarray) -> bool:
    """Identifies dark shadows, green foliage bleed, or blue sky-reflecting glass clusters."""
    r, g, b = float(rgb[0]), float(rgb[1]), float(rgb[2])
    l100 = _rgb_to_lab_l100(rgb)
    if l100 < 34.0:
        return True
    # Blue sky reflection in glass or shadowed white wall in winter leaf_off
    if b > r + 16.0 and b > g + 8.0:
        return True
    # Swamp-green / foliage bleed
    if _is_green_foliage_rgb(rgb):
        return True
    return False


def _soft_shadow_lift_lab(lab_cv: np.ndarray, min_l_100: float = 64.0) -> np.ndarray:
    """Softly lifts shadowed facades to realistic daylight brightness (matching v2 warm brick/panel look)
    while preserving full chroma (a*, b*) without whitewashing."""
    out = lab_cv.copy().astype(np.float32)
    l_100 = out[0] * (100.0 / 255.0)
    if l_100 < min_l_100:
        l_target = l_100 + (min_l_100 - l_100) * 0.72
        out[0] = min(228.0, l_target * 2.55)
    return out


def _darken_hex(hx: str, factor: float = 0.78) -> str:
    hx = hx.lstrip("#")
    r, g, b = int(hx[0:2], 16), int(hx[2:4], 16), int(hx[4:6], 16)
    return f"#{int(r*factor):02x}{int(g*factor):02x}{int(b*factor):02x}"


def _parse_month(iso_str: str | None) -> int | None:
    if not iso_str:
        return None
    try:
        return datetime.datetime.fromisoformat(iso_str.replace("Z", "+00:00")).month
    except Exception:
        return None


def extract_palette_honest(
    rgb: np.ndarray,
    clean_mask: np.ndarray,
) -> dict[str, Any] | None:
    """Honest CIELAB K-means (k=3) palette extraction WITHOUT aggressive white-balance whitewashing.
    - Excludes dark window openings (L* < 25) and blown-out glare (L* > 92).
    - Upper/middle zone (20%..85% of mask height from bottom) -> PRI (largest non-window cluster) + ACC (second contrasting).
    - Lower strip (3%..18% of mask height from bottom) -> median BASE (plinth).
    """
    ys, xs = np.where(clean_mask > 0)
    if len(ys) < 120:
        return None

    y_top, y_bot = int(ys.min()), int(ys.max())
    h_span = max(1, y_bot - y_top)

    # Convert untouched RGB to OpenCV CIELAB (L in 0..255 -> L* = L * 100 / 255)
    lab_img = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    hsv_img = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    L_star = lab_img[:, :, 0].astype(np.float32) * (100.0 / 255.0)
    rf, gf, bf = rgb[:, :, 0].astype(np.float32), rgb[:, :, 1].astype(np.float32), rgb[:, :, 2].astype(np.float32)
    exg = 2.0 * gf - rf - bf
    h_deg = hsv_img[:, :, 0].astype(np.float32) * 2.0
    s_norm = hsv_img[:, :, 1].astype(np.float32) / 255.0

    # Strip dark windows/shadows (L* < 38), glare (L* > 92), foliage green, and blue sky reflections
    not_foliage = (exg <= 8.0) & ~((h_deg >= 38.0) & (h_deg <= 165.0) & (s_norm > 0.18))
    not_blue_sky = ~((bf > rf + 18.0) & (bf > gf + 10.0))
    valid_l = (clean_mask > 0) & (L_star >= 38.0) & (L_star <= 92.0) & not_foliage & not_blue_sky

    # Height from bottom: 0.0 at y_bot, 1.0 at y_top
    H = rgb.shape[0]
    row_frac_from_bot = (y_bot - np.arange(H, dtype=np.float32)) / float(h_span)
    upper_rows = (row_frac_from_bot >= 0.20) & (row_frac_from_bot <= 0.85)
    lower_rows = (row_frac_from_bot >= 0.03) & (row_frac_from_bot <= 0.18)

    upper_mask = valid_l & upper_rows[:, None]
    upper_lab = lab_img[upper_mask].astype(np.float32)
    if len(upper_lab) < 80:
        upper_lab = lab_img[valid_l].astype(np.float32)
    if len(upper_lab) < 40:
        return None

    # Deterministic subsample for fast K-means
    if len(upper_lab) > 4000:
        step = max(1, len(upper_lab) // 4000)
        sample_lab = upper_lab[::step]
    else:
        sample_lab = upper_lab

    k = 3 if len(sample_lab) >= 120 else 2
    from sklearn.cluster import KMeans
    km = KMeans(n_clusters=k, n_init=4, random_state=42)
    labels = km.fit_predict(sample_lab)
    counts = np.bincount(labels, minlength=k)

    clusters: list[tuple[int, np.ndarray, np.ndarray]] = []
    for ci in range(k):
        c_lab = km.cluster_centers_[ci]
        c_rgb = _lab_to_rgb(c_lab)
        clusters.append((int(counts[ci]), c_lab, c_rgb))
    clusters.sort(key=lambda t: -t[0])

    # Largest non-window/non-foliage/non-blue cluster -> PRI
    non_win = [c for c in clusters if not _is_window_reflection_cluster(c[2])]
    if not non_win:
        return None
    pri_item = non_win[0]
    pri_lab = _soft_shadow_lift_lab(pri_item[1], min_l_100=64.0)
    pri_rgb = _lab_to_rgb(pri_lab)
    pri_hex = _rgb_to_hex(pri_rgb)

    # Second most significant contrasting cluster -> ACC
    acc_hex = None
    best_acc_score = -1.0
    for cnt, c_lab, c_rgb in clusters:
        if np.allclose(c_lab, pri_lab):
            continue
        if _is_window_reflection_cluster(c_rgb):
            continue
        delta_e = float(np.linalg.norm(c_lab - pri_lab))
        if delta_e >= 10.0:
            sc = cnt * min(delta_e, 40.0)
            if sc > best_acc_score:
                best_acc_score = sc
                acc_hex = _rgb_to_hex(c_rgb)
    if acc_hex is None:
        acc_hex = _darken_hex(pri_hex, 0.86)

    # Lower strip (3%..18% from bottom) -> median BASE (plinth)
    lower_mask = valid_l & lower_rows[:, None]
    lower_lab = lab_img[lower_mask].astype(np.float32)
    if len(lower_lab) >= 30:
        base_lab = np.median(lower_lab, axis=0)
        base_rgb = _lab_to_rgb(base_lab)
        base_hex = _rgb_to_hex(base_rgb)
    else:
        base_hex = _darken_hex(pri_hex, 0.72)

    return {
        "pri_hex": pri_hex,
        "base_hex": base_hex,
        "acc_hex": acc_hex,
        "pri_l_star": round(float(pri_lab[0]) * (100.0 / 255.0), 1),
    }


def _detect_balconies_and_bay_width(
    rgb: np.ndarray,
    clean_mask: np.ndarray,
    edge_len_m: float,
    levels: int,
    building_type: str = "yes",
    arch_class: str = "brick_soviet",
) -> tuple[bool, float]:
    """Strictly detects per-wall balconies & window bay width on a raycast-verified wall crop.
    Never puts balconies on non-residential buildings, short gable ends (<12m), or <3 floor buildings."""
    ys, xs = np.where(clean_mask > 0)
    if len(ys) < 150 or levels < 2:
        return False, 3.1
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    roi = rgb[y0:y1 + 1, x0:x1 + 1]
    if roi.shape[0] < 32 or roi.shape[1] < 32:
        return False, 3.1

    gray = cv2.cvtColor(roi, cv2.COLOR_RGB2GRAY).astype(np.float32)
    sobel_y = np.abs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
    sobel_x = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))

    # Strict balcony criterion: residential only, long facade (>=12m), >=3 floors,
    # strong dark overhang shadows under balcony slabs AND clear horizontal edge dominance
    non_res = building_type in (
        "school", "kindergarten", "hospital", "university", "office", "commercial",
        "retail", "industrial", "warehouse", "garage", "garages", "service",
        "train_station", "transportation", "public", "civic", "church", "shed",
    ) or arch_class in ("industrial", "transport_hub", "glass_modern", "public_civic", "retail_commercial")

    has_balconies = False
    if not non_res and levels >= 3 and edge_len_m >= 12.0:
        horiz_ratio = float(np.mean(sobel_y) / max(1.0, np.mean(sobel_x)))
        # Dark deep shadow fraction inside upper facade (balcony recesses/undersides)
        roi_lab = cv2.cvtColor(roi, cv2.COLOR_RGB2LAB)[:, :, 0].astype(np.float32) * (100.0 / 255.0)
        deep_shadow_frac = float(np.mean(roi_lab < 32.0))
        has_balconies = (horiz_ratio > 1.38) and (deep_shadow_frac > 0.14)

    # Estimate bay width from vertical gradient periodicity
    col_prof = np.mean(sobel_x, axis=0)
    col_prof = col_prof - np.mean(col_prof)
    if len(col_prof) >= 24 and np.std(col_prof) > 1e-3:
        ac = np.correlate(col_prof, col_prof, mode="full")[len(col_prof) - 1:]
        ac /= max(1e-6, ac[0])
        min_lag = max(4, int(round(len(col_prof) * (2.2 / max(6.0, edge_len_m)))))
        max_lag = min(len(ac) - 1, int(round(len(col_prof) * (4.6 / max(6.0, edge_len_m)))))
        if max_lag > min_lag + 2:
            best_lag = min_lag + int(np.argmax(ac[min_lag:max_lag]))
            if ac[best_lag] > 0.15:
                bay_m = edge_len_m * (best_lag / float(len(col_prof)))
                return has_balconies, round(float(np.clip(bay_m, 2.4, 4.4)), 2)

    return has_balconies, 3.1


def analyze_building_facade_dna(
    building: dict[str, Any],
    all_building_polys: dict[str, Polygon],
    proj: LocalProjector,
    sess: requests.Session | None = None,
    use_yandex_raycast: bool = True,
) -> dict[str, Any]:
    """Full v4 facade DNA analysis for one building:
    1) Primary: 2GIS photos -> PIL RGB -> SegFormer -> filter (>=30% building, >=3% sky, <=40% veg) -> score -> honest CIELAB K-means.
    2) Secondary/Structural: Yandex leaf_off + 2D Raycast (dist 12..50m, angle <50 deg, clear LOS) -> per-wall balconies & bay_width_m + fallback color.
    3) Final fallback: realistic passport palette (2GIS/Reformagkh/OSM).
    """
    bid = building["id"]
    passport = building["passport"]
    levels = int(passport.get("levels") or 3)
    ccw = building["footprint_m"]
    dgis_photos = building.get("dgis_photos") or []

    cache_dir = CACHE_DIR / "facade_dna_v5"
    cache_dir.mkdir(parents=True, exist_ok=True)
    signature = json.dumps([bid, passport, dgis_photos, use_yandex_raycast], sort_keys=True, default=str)
    cache_key = hashlib.sha1(signature.encode()).hexdigest()[:16]
    cache_file = cache_dir / f"{cache_key}.json"
    if cache_file.exists():
        try:
            return json.loads(cache_file.read_text(encoding="utf-8"))
        except Exception:
            pass

    # --- STEP A: Evaluate 2GIS photos ---
    best_2gis: dict[str, Any] | None = None
    dgis_photos_checked = 0
    dgis_photos_passed = 0

    for ph in dgis_photos:
        # Strictly reject shop signs / branch interior photos (only real_object_type == "building")
        if isinstance(ph, (str, Path)):
            ph = {"local_path": str(ph)}
        if ph.get("real_object_type") and ph.get("real_object_type") != "building":
            continue
        p_path = Path(ph.get("local_path") or "")
        if not p_path.exists():
            continue
        dgis_photos_checked += 1
        try:
            pil_img = load_rgb_pil(p_path)
        except Exception:
            continue
        rgb = np.array(pil_img, dtype=np.uint8)
        seg = segment_pil_rgb(pil_img)
        total_px = float(seg.size)
        bld_mask_raw = (seg == CLS_BUILDING).astype(np.uint8)
        bld_px = int(np.sum(bld_mask_raw))
        bld_ratio = float(bld_px) / total_px
        sky_ratio = float(np.sum(seg == CLS_SKY)) / total_px
        veg_ratio = float(np.sum(seg == CLS_VEGETATION)) / total_px
        # Sky must appear in the upper 35% of the frame (rejects close-up storefronts/porches)
        h_top = max(1, int(seg.shape[0] * 0.35))
        sky_top_ratio = float(np.mean(seg[:h_top, :] == CLS_SKY))

        # Strict interior/junk filter
        if bld_ratio < 0.30 or sky_ratio < 0.03 or sky_top_ratio < 0.05 or veg_ratio > 0.40:
            continue

        # Reject photos taken through iron fences/gates where building mask is fragmented
        num_cc, _, stats, _ = cv2.connectedComponentsWithStats(bld_mask_raw)
        if num_cc > 1:
            largest_cc = int(np.max(stats[1:, cv2.CC_STAT_AREA]))
            if largest_cc / max(1, bld_px) < 0.72:
                continue

        clean_mask = erode_building_mask(seg, border_px=4)
        pal = extract_palette_honest(rgb, clean_mask)
        if pal is None:
            continue

        dgis_photos_passed += 1
        month = _parse_month(ph.get("creation_time"))
        score = (
            bld_ratio
            - 0.8 * veg_ratio
            + (0.12 if ph.get("copyright_code") == "2gis" else 0.0)
            + (0.08 if month in LEAF_OFF_MONTHS else 0.0)
        )
        if best_2gis is None or score > best_2gis["score"]:
            best_2gis = {
                "score": round(score, 4),
                "source": "2GIS",
                "image_path": str(p_path),
                "building_ratio": round(bld_ratio, 3),
                "veg_ratio": round(veg_ratio, 3),
                "sky_ratio": round(sky_ratio, 3),
                "palette": pal,
            }

    # --- STEP B: Yandex leaf_off + 2D Raycast for per-wall rectified balconies (v2 exact cols!) & fallback color ---
    edge_balconies: dict[str, bool] = {}
    edges_meta: list[dict[str, Any]] = []
    bay_widths: list[float] = []
    best_yandex: dict[str, Any] | None = None

    if use_yandex_raycast and len(ccw) >= 3:
        s = sess or requests.Session()
        # Sample up to 6 longest walls for accurate per-edge balconies
        edges = []
        n_v = len(ccw)
        for i in range(n_v):
            x0, y0 = ccw[i]
            x1, y1 = ccw[(i + 1) % n_v]
            L = math.hypot(x1 - x0, y1 - y0)
            if L < 5.0:
                continue
            mx, my = (x0 + x1) * 0.5, (y0 + y1) * 0.5
            # CCW outward normal
            nx, ny = (y1 - y0) / L, -(x1 - x0) / L
            edges.append((L, i, x0, y0, x1, y1, mx, my, nx, ny))
        edges.sort(key=lambda t: -t[0])

        for L, eidx, x0, y0, x1, y1, mx, my, nx, ny in edges[:6]:
            # Query panorama ~18m in front of wall
            qx, qy = mx + nx * 18.0, my + ny * 18.0
            qlat, qlon = proj.m_to_latlon(qx, qy)
            pano = locate_panorama(qlat, qlon, sess=s)
            if not pano:
                continue
            px, py = proj.latlon_to_m(pano["lat"], pano["lon"])
            vx, vy = px - mx, py - my
            dist_m = math.hypot(vx, vy)
            # Condition 1: distance 12..50 m
            if dist_m < 12.0 or dist_m > 50.0:
                continue
            # Condition 2: angle between outward wall normal and vector to camera < 50 deg
            cos_ang = (vx * nx + vy * ny) / max(1e-6, dist_m)
            if cos_ang < math.cos(math.radians(50.0)):
                continue
            # Condition 3: 2D Raycast from camera to wall center does NOT intersect other buildings
            ray = LineString([(px, py), (mx + nx * 0.6, my + ny * 0.6)])
            occluded = False
            for other_id, other_poly in all_building_polys.items():
                if other_id == bid:
                    continue
                if ray.intersects(other_poly):
                    occluded = True
                    break
            if occluded:
                continue

            # Passed all 3 raycast conditions! Fetch equirect & rectify wall (v2 exact balcony columns!)
            eq_rgb = fetch_panorama_image(pano, level=3, sess=s)
            if eq_rgb is None:
                continue
            target_h = max(4.0, levels * 3.0)
            from cv_pipeline.facade_hq import (
                detect_balconies_on_rectified_wall,
                rectify_wall_from_pano,
                white_balance_and_delight,
            )
            rect_rgb, rinfo = rectify_wall_from_pano(
                eq_rgb, pano,
                cam_x=px, cam_y=py, cam_z=2.3,
                p0=(x0, y0), p1=(x1, y1),
                z0=0.0, z1=target_h,
                px_per_m=18.0,
            )
            if rect_rgb is None or rect_rgb.size == 0 or rect_rgb.shape[0] < 32 or rect_rgb.shape[1] < 32:
                continue
            pil_rect = Image.fromarray(rect_rgb, mode="RGB")
            seg = segment_pil_rgb(pil_rect)
            total_px = float(seg.size)
            bld_ratio = float(np.sum(seg == CLS_BUILDING)) / total_px
            veg_ratio = float(np.sum(seg == CLS_VEGETATION)) / total_px
            sky_ratio = float(np.sum(seg == CLS_SKY)) / total_px

            if bld_ratio < 0.30 or veg_ratio > 0.40:
                continue

            clean_mask = erode_building_mask(seg, border_px=4)
            # Exact v2 per-edge balcony column detection on rectified wall!
            delit_rgb, _ = white_balance_and_delight(rect_rgb, seg, clean_mask)
            non_res = passport.get("building_type", "yes") in (
                "school", "kindergarten", "hospital", "university", "office", "commercial",
                "retail", "industrial", "warehouse", "garage", "garages", "service",
                "train_station", "transportation", "public", "civic", "church", "shed",
            ) or passport.get("arch_class") in ("industrial", "transport_hub", "glass_modern", "public_civic", "retail_commercial")

            has_balc = False
            bal_cols: list[float] = []
            if not non_res and levels >= 3 and L >= 9.0:
                acc_hint = best_2gis["palette"]["acc_hex"] if best_2gis else None
                has_balc, bal_cols = detect_balconies_on_rectified_wall(
                    delit_rgb, clean_mask, accent_hex=acc_hint, rinfo=rinfo
                )
            edge_balconies[str(eidx)] = bool(has_balc)
            edges_meta.append({
                "edge_idx": eidx,
                "length_m": round(L, 1),
                "has_balconies": bool(has_balc),
                "balcony_cols_frac": [round(float(c), 3) for c in bal_cols],
            })
            _, bay_m = _detect_balconies_and_bay_width(
                rect_rgb, clean_mask, L, levels,
                building_type=passport.get("building_type", "yes"),
                arch_class=passport.get("arch_class", "brick_soviet"),
            )
            bay_widths.append(bay_m)

            if best_2gis is None:
                pal = extract_palette_honest(rect_rgb, clean_mask)
                if pal is not None:
                    sc = bld_ratio - 0.8 * veg_ratio + (0.10 if pano.get("leaf_off") else 0.0)
                    if best_yandex is None or sc > best_yandex["score"]:
                        crop_path = cache_dir / f"ycrop_{cache_key}_{eidx}.jpg"
                        pil_rect.save(crop_path, quality=90)
                        best_yandex = {
                            "score": round(sc, 4),
                            "source": "Yandex leaf_off" if pano.get("leaf_off") else "Yandex",
                            "image_path": str(crop_path),
                            "building_ratio": round(bld_ratio, 3),
                            "veg_ratio": round(veg_ratio, 3),
                            "sky_ratio": round(sky_ratio, 3),
                            "palette": pal,
                        }

    # --- STEP C: Select winning DNA ---
    winner = best_2gis or best_yandex
    if winner is not None:
        pal = winner["palette"]
        source = winner["source"]
        debug_info = {
            "image_path": winner["image_path"],
            "source": source,
            "building_ratio": winner["building_ratio"],
            "veg_ratio": winner["veg_ratio"],
            "sky_ratio": winner["sky_ratio"],
            "score": winner["score"],
        }
    else:
        pal = _fallback_palette_from_passport(passport, bid)
        source = "fallback_passport"
        debug_info = None

    bay_width_m = round(float(np.median(bay_widths)), 2) if bay_widths else 3.1
    result = {
        "building_id": bid,
        "source": source,
        "pri_hex": pal["pri_hex"],
        "base_hex": pal["base_hex"],
        "acc_hex": pal["acc_hex"],
        "pri_l_star": pal["pri_l_star"],
        "bay_width_m": bay_width_m,
        "edge_balconies": edge_balconies,
        "edges_meta": edges_meta,
        "dgis_photos_checked": dgis_photos_checked,
        "dgis_photos_passed": dgis_photos_passed,
        "debug": debug_info,
    }
    cache_file.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    return result


def render_debug_facade_dna_grid(
    dna_records: list[dict[str, Any]],
    out_path: Path,
    grid_size: int = 4,
) -> Path:
    """Renders a 4x4 debug grid (debug_facade_dna.png) of selected facades with:
    - clean wall contour overlay
    - source label (2GIS / Yandex leaf_off)
    - % wall / % veg / % sky
    - PRI / BASE / ACC swatches.
    """
    candidates = [r for r in dna_records if r.get("debug") and Path(r["debug"]["image_path"]).exists()]
    # Prefer 2GIS first, then Yandex leaf_off, sorted by score, deduplicating image_path
    candidates.sort(key=lambda r: (0 if r["source"] == "2GIS" else 1, -r["debug"]["score"]))
    selected = []
    seen_paths: set[str] = set()
    for r in candidates:
        p = r["debug"]["image_path"]
        if p in seen_paths:
            continue
        seen_paths.add(p)
        selected.append(r)
        if len(selected) >= grid_size * grid_size:
            break

    tile_w, tile_h = 340, 260
    canvas = Image.new("RGB", (tile_w * grid_size, tile_h * grid_size), (18, 22, 30))
    draw = ImageDraw.Draw(canvas)

    for idx, rec in enumerate(selected):
        row, col = divmod(idx, grid_size)
        ox, oy = col * tile_w, row * tile_h
        dbg = rec["debug"]
        pil_img = load_rgb_pil(dbg["image_path"])
        # Re-run fast contour on resized image for crisp visual verification
        img_res = pil_img.resize((tile_w - 8, 175), Image.Resampling.BILINEAR)
        seg = segment_pil_rgb(img_res)
        clean = erode_building_mask(seg, border_px=3)
        arr = np.array(img_res, dtype=np.uint8)
        contours, _ = cv2.findContours(clean, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(arr, contours, -1, (64, 255, 160), 2)
        canvas.paste(Image.fromarray(arr), (ox + 4, oy + 4))

        # Text & swatches strip
        info_y = oy + 184
        label = f"{rec['source']} | W:{int(dbg['building_ratio']*100)}% V:{int(dbg['veg_ratio']*100)}% S:{int(dbg['sky_ratio']*100)}%"
        draw.text((ox + 8, info_y), label, fill=(235, 242, 255))
        draw.text((ox + 8, info_y + 16), f"ID:{rec['building_id'][-10:]} L*={rec['pri_l_star']}", fill=(165, 185, 210))

        # Swatches PRI / BASE / ACC
        sw_y = info_y + 36
        for si, (sname, shex) in enumerate([("PRI", rec["pri_hex"]), ("BASE", rec["base_hex"]), ("ACC", rec["acc_hex"])]):
            sx = ox + 8 + si * 108
            draw.rectangle([sx, sw_y, sx + 28, sw_y + 22], fill=shex, outline=(230, 230, 230))
            draw.text((sx + 33, sw_y + 4), f"{sname}\n{shex}", fill=(220, 228, 240))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path)
    return out_path
