from __future__ import annotations

from typing import Any

import cv2
import numpy as np
from shapely.geometry import Polygon
from sklearn.cluster import KMeans

from data_core.fetchers.sat_esri import SatelliteImage


def extract_roof_color(
    sat: SatelliteImage,
    poly_m: Polygon,
    levels: int | None,
    osm_roof_colour: str | None,
) -> dict[str, Any]:
    """Extracts dominant roof HEX from Esri satellite with texture-aware foliage rejection
    (preserves smooth green metal roofs) and high-rise parallax adjustment."""
    H, W = sat.rgb.shape[:2]

    px_coords = [sat.m_to_px(x, y) for x, y in poly_m.exterior.coords]
    poly_px = Polygon(px_coords)
    if not poly_px.is_valid:
        poly_px = poly_px.buffer(0)
    if poly_px.is_empty:
        return {"ok": False, "reason": "empty_poly"}

    is_tall = levels is not None and levels >= 10
    inward_m = 3.2 if is_tall else 2.0
    inner = poly_px.buffer(-inward_m / sat.m_per_px)
    if inner.is_empty or inner.area < 25:
        inner = poly_px.buffer(-0.8 / sat.m_per_px)
    if inner.is_empty or inner.area < 10:
        inner = poly_px

    minx, miny, maxx, maxy = [int(v) for v in inner.bounds]
    minx, miny = max(0, minx), max(0, miny)
    maxx, maxy = min(W - 1, maxx), min(H - 1, maxy)
    if maxx <= minx or maxy <= miny:
        return {"ok": False, "reason": "out_of_bounds"}

    sub_h, sub_w = maxy - miny + 1, maxx - minx + 1
    mask = np.zeros((sub_h, sub_w), dtype=np.uint8)
    geoms = [inner] if inner.geom_type == "Polygon" else [g for g in getattr(inner, "geoms", []) if g.geom_type == "Polygon"]
    for g in geoms:
        pts = np.round(np.array(g.exterior.coords) - np.array([minx, miny])).astype(np.int32)
        cv2.fillPoly(mask, [pts], 255)

    patch = sat.rgb[miny : maxy + 1, minx : maxx + 1]
    pixels = patch[mask == 255]
    if len(pixels) < 12:
        return {"ok": False, "reason": "too_few_pixels"}

    # Compute local luminance texture std inside the patch to distinguish bumpy tree crowns from smooth green roofs
    patch_gray = cv2.cvtColor(patch, cv2.COLOR_RGB2GRAY).astype(np.float32)
    blur = cv2.GaussianBlur(patch_gray, (7, 7), 0)
    sq_blur = cv2.GaussianBlur(patch_gray * patch_gray, (7, 7), 0)
    local_std = np.sqrt(np.maximum(0.0, sq_blur - blur * blur))
    mean_local_std = float(local_std[mask == 255].mean())

    lum = 0.299 * pixels[:, 0] + 0.587 * pixels[:, 1] + 0.114 * pixels[:, 2]
    filtered = pixels[(lum > 35) & (lum < 248)]
    sample = filtered if len(filtered) >= max(12, int(len(pixels) * 0.25)) else pixels

    if len(sample) > 800:
        idx = np.random.default_rng(42).choice(len(sample), 800, replace=False)
        sample_km = sample[idx]
    else:
        sample_km = sample

    k = 3 if len(sample_km) >= 30 else 1
    km = KMeans(n_clusters=k, n_init=5, random_state=42).fit(sample_km.astype(np.float32))
    counts = np.bincount(km.labels_)
    order = np.argsort(-counts)
    dom_rgb = np.clip(np.round(km.cluster_centers_[order[0]]), 0, 255).astype(int)

    # Foliage occlusion check: reject ONLY if strongly green (ExG > 18) AND bumpy canopy texture (local_std > 11.0)
    r_v, g_v, b_v = int(dom_rgb[0]), int(dom_rgb[1]), int(dom_rgb[2])
    exg = 2 * g_v - r_v - b_v
    osm_is_green = osm_roof_colour is not None and "green" in osm_roof_colour.lower()
    if exg > 18 and mean_local_std > 11.0 and not osm_is_green:
        return {
            "ok": False,
            "reason": "foliage_occluded",
            "exg": exg,
            "local_std": round(mean_local_std, 1),
            "raw_hex": "#{:02x}{:02x}{:02x}".format(r_v, g_v, b_v),
        }

    has_super = bool(
        k >= 2
        and (counts[order[1]] / len(sample_km) > 0.18)
        and np.linalg.norm(km.cluster_centers_[order[0]] - km.cluster_centers_[order[1]]) > 45
    )

    confidence = 0.65 if is_tall else 0.88
    if len(pixels) < 60:
        confidence -= 0.15

    return {
        "ok": True,
        "roof_hex": "#{:02x}{:02x}{:02x}".format(r_v, g_v, b_v),
        "superstructure_flag": has_super,
        "confidence": round(max(0.3, confidence), 2),
        "pixels": int(len(pixels)),
    }
