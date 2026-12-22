from __future__ import annotations

import concurrent.futures
import math
import threading
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import requests
from PIL import Image, ImageDraw
from shapely.affinity import rotate
from shapely.geometry import LineString, Point, Polygon, box

from cv_pipeline.facade_segformer import (
    _is_green_foliage_rgb,
    _lab_center_to_rgb,
    _rgb_to_hex,
    _rgb_to_hsv_deg_sat,
    segment_crop,
    segment_crops_batch,
)
from data_core.config import LocalProjector
from data_core.fetchers.pano_provider import fetch_panorama_image, find_candidate_panoramas
from data_core.fusion.roof_wings import _ensure_ccw, decompose_roof_wings


def rectify_wall_from_pano(
    pano_rgb: np.ndarray,
    meta: dict[str, Any],
    cam_x: float,
    cam_y: float,
    cam_z: float,
    p0: tuple[float, float],
    p1: tuple[float, float],
    z0: float,
    z1: float,
    px_per_m: float = 20.0,
    max_half_angle_deg: float = 38.0,
) -> tuple[np.ndarray, dict[str, float]]:
    """Projects a 3D wall segment (p0->p1, z0..z1) directly from an equirectangular Yandex panorama
    into an orthographic rectified facade image."""
    x0, y0 = p0
    x1, y1 = p1
    ex, ey = x1 - x0, y1 - y0
    L = math.hypot(ex, ey)
    if L < .01:
        raise ValueError("Zero length facade")
    ux, uy = ex / L, ey / L
    nx, ny = uy, -ux

    t_cam = (cam_x - x0) * ux + (cam_y - y0) * uy
    perp_dist = max(4.0, (cam_x - x0) * nx + (cam_y - y0) * ny)

    half_span = perp_dist * math.tan(math.radians(max_half_angle_deg))
    u_start = max(0.0, t_cam - half_span)
    u_end = min(L, t_cam + half_span)
    if u_end - u_start < 4.5:
        u_start, u_end = 0.0, L

    span_m = u_end - u_start
    H_m = max(3.0, z1 - z0)
    W_px = int(np.clip(round(span_m * px_per_m), 96, 1024))
    H_px = int(np.clip(round(H_m * px_per_m), 96, 640))

    u_vals = np.linspace(u_start, u_end, W_px, dtype=np.float32)
    v_vals = np.linspace(z1, z0, H_px, dtype=np.float32)
    uu, vv = np.meshgrid(u_vals, v_vals)

    wx = x0 + uu * ux
    wy = y0 + uu * uy
    wz = vv

    dx = wx - cam_x
    dy = wy - cam_y
    dz = wz - cam_z
    horiz = np.sqrt(dx * dx + dy * dy) + 1e-6

    az_deg = np.degrees(np.arctan2(dx, dy)) % 360.0
    elev_deg = np.degrees(np.arctan2(dz, horiz))

    H_eq, W_eq = pano_rgb.shape[:2]
    px_per_deg = W_eq / 360.0
    origin_az = float(meta["origin_az"])
    origin_pitch = float(meta.get("origin_pitch", 0.0))

    map_x = (((az_deg - origin_az) % 360.0) * px_per_deg).astype(np.float32)
    map_y = (((90.0 - origin_pitch) - elev_deg) * px_per_deg).astype(np.float32)
    map_y = np.clip(map_y, 0.0, H_eq - 1.0)

    rect = cv2.remap(pano_rgb, map_x, map_y, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    info = {
        "wall_len_m": round(L, 2),
        "u_start_m": round(u_start, 2),
        "u_end_m": round(u_end, 2),
        "span_m": round(span_m, 2),
        "height_m": round(H_m, 2),
        "perp_dist_m": round(perp_dist, 2),
        "px_per_m": round((W_px-1) / max(1e-3, span_m), 3),
        "vertical_px_per_m": round((H_px-1) / max(1e-3, z1-z0), 3),
    }
    return rect, info


def white_balance_and_delight(
    rect_rgb: np.ndarray,
    seg: np.ndarray,
    bld_mask: np.ndarray,
) -> tuple[np.ndarray, dict[str, float]]:
    """Corrects overcast blue/grey color cast and flattens large-scale shadow gradients."""
    img = rect_rgb.astype(np.float32)
    hsv = cv2.cvtColor(rect_rgb, cv2.COLOR_RGB2HSV)

    neutral_ref = (bld_mask == 1) & (hsv[:, :, 2] > 155) & (hsv[:, :, 1] < 65)
    sky_ref = seg == 10

    gains = np.array([1.0, 1.0, 1.0], dtype=np.float32)
    if neutral_ref.sum() >= 60:
        ref_rgb = np.median(img[neutral_ref], axis=0)
        mean_val = float(ref_rgb.mean())
        raw_gains = mean_val / (ref_rgb + 1e-4)
        gains = 1.0 + 0.60 * (raw_gains - 1.0)
    elif sky_ref.sum() >= 100:
        sky_rgb = np.median(img[sky_ref], axis=0)
        if sky_rgb[2] > sky_rgb[0] + 10.0:
            ratio = float(sky_rgb[2] / max(1.0, sky_rgb[0]))
            gains = np.array([min(1.14, 1.0 + (ratio - 1.0) * 0.32), 1.02, max(0.88, 1.0 - (ratio - 1.0) * 0.25)], dtype=np.float32)

    gains = np.clip(gains, 0.86, 1.18)
    wb = np.clip(img * gains.reshape(1, 1, 3), 0, 255).astype(np.uint8)

    lab = cv2.cvtColor(wb, cv2.COLOR_RGB2LAB).astype(np.float32)
    L = lab[:, :, 0]
    if bld_mask.sum() >= 200:
        med_L = float(np.median(L[bld_mask == 1]))
        L_filled = np.where(bld_mask == 1, L, med_L)
        sigma = max(18.0, min(L.shape[0], L.shape[1]) * 0.14)
        L_low = cv2.GaussianBlur(L_filled, (0, 0), sigmaX=sigma, sigmaY=sigma)
        target_L = float(np.clip(med_L * 1.24, 165.0, 196.0))
        L_delit = L * 0.42 + (L - L_low + target_L) * 0.58
        lab[:, :, 0] = np.clip(L_delit, 12.0, 248.0)

    delit_rgb = cv2.cvtColor(lab.astype(np.uint8), cv2.COLOR_LAB2RGB)
    return delit_rgb, {"gain_r": round(float(gains[0]), 3), "gain_g": round(float(gains[1]), 3), "gain_b": round(float(gains[2]), 3)}


def _detect_window_mask(delit_rgb: np.ndarray, bld_mask: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(delit_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    hsv = cv2.cvtColor(delit_rgb, cv2.COLOR_RGB2HSV)
    if bld_mask.sum() < 100:
        return np.zeros_like(bld_mask)
    med_g = float(np.median(gray[bld_mask == 1]))
    dark_glass = (gray < med_g * 0.72) & (bld_mask == 1)
    bright_frame = (gray > min(215.0, med_g * 1.24)) & (hsv[:, :, 1] < 58) & (bld_mask == 1)
    win = (dark_glass | bright_frame).astype(np.uint8)
    return cv2.morphologyEx(win, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))


def estimate_window_spacing_m(delit_rgb: np.ndarray, bld_mask: np.ndarray, px_per_m: float) -> float | None:
    ys, xs = np.where(bld_mask == 1)
    if len(ys) < 200 or px_per_m <= 2.0:
        return None
    y0, y1 = int(ys.min()), int(ys.max())
    x0, x1 = int(xs.min()), int(xs.max())
    h_span, w_span = y1 - y0, x1 - x0
    if h_span < 32 or w_span < int(6.0 * px_per_m):
        return None

    ry0, ry1 = y0 + int(h_span * 0.20), y0 + int(h_span * 0.78)
    strip = cv2.cvtColor(delit_rgb[ry0:ry1, x0:x1], cv2.COLOR_RGB2GRAY).astype(np.float32)
    gx = np.abs(cv2.Sobel(strip, cv2.CV_32F, 1, 0, ksize=3))
    prof = gx.mean(axis=0)
    prof = prof - prof.mean()
    if float(prof.std()) < 1e-3:
        return None

    ac = np.correlate(prof, prof, mode="full")[len(prof) - 1 :]
    ac = ac / (ac[0] + 1e-6)
    min_lag = max(6, int(round(1.9 * px_per_m)))
    max_lag = min(len(ac) - 1, int(round(4.6 * px_per_m)))
    if max_lag <= min_lag + 2:
        return None

    seg_ac = ac[min_lag:max_lag]
    best_idx = int(np.argmax(seg_ac))
    if float(seg_ac[best_idx]) < 0.14:
        return None
    return round((min_lag + best_idx) / px_per_m, 2)


def detect_balconies_on_rectified_wall(
    delit_rgb: np.ndarray,
    bld_mask: np.ndarray,
    accent_hex: str | None,
    rinfo: dict[str, float],
) -> tuple[bool, list[float]]:
    """Detects whether this specific rectified wall has protruding balconies (via vertical
    columns of accent color or bright white glazed balcony enclosures) and returns their
    normalized positions along the full wall [0..1]."""
    ys, xs = np.where(bld_mask == 1)
    if len(ys) < 200:
        return False, []
    y0, y1 = int(ys.min()), int(ys.max())
    h_span = max(1, y1 - y0)
    # Inspect upper/middle floors (18%..80%) where balconies sit (skip top cornice & ground plinth)
    ry0, ry1 = y0 + int(h_span * 0.18), y0 + int(h_span * 0.80)
    sub_rgb = delit_rgb[ry0:ry1, :]
    sub_mask = bld_mask[ry0:ry1, :]
    if sub_mask.sum() < 120:
        return False, []

    H_s, W_s = sub_rgb.shape[:2]
    hsv = cv2.cvtColor(sub_rgb, cv2.COLOR_RGB2HSV)
    # 1. Chromatic balcony screens (e.g. red/ochre/terracotta balcony railings)
    r = sub_rgb[:, :, 0].astype(np.float32)
    g = sub_rgb[:, :, 1].astype(np.float32)
    b_ch = sub_rgb[:, :, 2].astype(np.float32)
    exg = 2.0 * g - r - b_ch
    not_green = exg <= 8.0
    sat_01 = hsv[:, :, 1].astype(np.float32) / 255.0
    val_01 = hsv[:, :, 2].astype(np.float32) / 255.0

    # Match accent color closely if detected, else general strong non-green chromatic screens
    if accent_hex:
        ar = int(accent_hex[1:3], 16)
        ag = int(accent_hex[3:5], 16)
        ab = int(accent_hex[5:7], 16)
        dist = np.sqrt((r - ar) ** 2 + (g - ag) ** 2 + (b_ch - ab) ** 2)
        bal_px = (sub_mask == 1) & not_green & ((dist < 58.0) | ((sat_01 > 0.34) & (val_01 > 0.25)))
    else:
        bal_px = (sub_mask == 1) & not_green & (sat_01 > 0.36) & (val_01 > 0.25)

    # Also detect horizontal slab-shadow + white-glazing vertical columns (for uncolored white/grey balconies)
    col_frac = bal_px.mean(axis=0)
    # Smooth horizontally (~2.2m kernel)
    k_w = max(5, int(round(2.2 * rinfo["px_per_m"])))
    if k_w % 2 == 0:
        k_w += 1
    smooth_col = cv2.GaussianBlur(col_frac.astype(np.float32).reshape(1, -1), (k_w, 1), 0).ravel()

    # Find distinct balcony column peaks (separated by >= 4.2m)
    min_sep_px = max(10, int(round(4.2 * rinfo["px_per_m"])))
    peaks: list[int] = []
    thresh = 0.045
    for x in range(2, W_s - 2):
        if smooth_col[x] >= thresh and smooth_col[x] >= smooth_col[x - 1] and smooth_col[x] >= smooth_col[x + 1]:
            if not peaks or (x - peaks[-1]) >= min_sep_px:
                peaks.append(x)
            elif smooth_col[x] > smooth_col[peaks[-1]]:
                peaks[-1] = x

    if not peaks:
        return False, []

    # Map pixel x inside rectified sub-span back to normalized [0..1] along the full wall length
    u_start = rinfo["u_start_m"]
    span_m = rinfo["span_m"]
    wall_len = max(1.0, rinfo["wall_len_m"])
    cols_frac = [round((u_start + (px / max(1, W_s - 1)) * span_m) / wall_len, 3) for px in peaks]
    cols_frac = [f for f in cols_frac if 0.06 <= f <= 0.94]
    return len(cols_frac) > 0, cols_frac


def make_seamless_pbr_tile(
    delit_rgb: np.ndarray,
    masonry_mask: np.ndarray,
    wall_primary_hex: str,
    tile_size: int = 256,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, bool]:
    """Extracts cleanest real masonry patch (walls only, zero windows), builds seamless 256x256
    albedo/normal/roughness maps."""
    H, W = masonry_mask.shape[:2]
    best_patch: np.ndarray | None = None
    best_score = -1.0

    integral = cv2.integral(masonry_mask.astype(np.uint8))
    gray = cv2.cvtColor(delit_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.sqrt(gx * gx + gy * gy)
    grad_int = cv2.integral(grad)

    for win_sz in (80, 64, 48, 36):
        if H < win_sz + 4 or W < win_sz + 4:
            continue
        step = max(4, win_sz // 6)
        area = float(win_sz * win_sz)
        for y in range(2, H - win_sz - 2, step):
            for x in range(2, W - win_sz - 2, step):
                cov = (
                    integral[y + win_sz, x + win_sz]
                    - integral[y, x + win_sz]
                    - integral[y + win_sz, x]
                    + integral[y, x]
                ) / area
                if cov < 0.86:
                    continue
                mean_g = (
                    grad_int[y + win_sz, x + win_sz]
                    - grad_int[y, x + win_sz]
                    - grad_int[y + win_sz, x]
                    + grad_int[y, x]
                ) / area
                tex_bonus = 1.0 - abs(min(60.0, mean_g) - 18.0) / 45.0
                sc = cov * 2.0 + (win_sz / 80.0) * 0.8 + max(0.0, tex_bonus) * 0.5
                if sc > best_score:
                    best_score = sc
                    best_patch = delit_rgb[y : y + win_sz, x : x + win_sz].copy()
        if best_patch is not None:
            break

    used_real = best_patch is not None
    if best_patch is None:
        pr = int(wall_primary_hex[1:3], 16)
        pg = int(wall_primary_hex[3:5], 16)
        pb = int(wall_primary_hex[5:7], 16)
        rng = np.random.default_rng(123)
        noise = rng.normal(0, 5.5, (tile_size, tile_size, 1)).astype(np.float32)
        base = np.full((tile_size, tile_size, 3), [pr, pg, pb], dtype=np.float32)
        albedo = np.clip(base + noise, 0, 255).astype(np.uint8)
    else:
        lab_p = cv2.cvtColor(best_patch, cv2.COLOR_RGB2LAB).astype(np.float32)
        L_p = lab_p[:, :, 0]
        L_blur = cv2.GaussianBlur(L_p, (0, 0), sigmaX=max(6.0, best_patch.shape[0] * 0.25))
        lab_p[:, :, 0] = np.clip(L_p - L_blur + float(np.median(L_p)), 15.0, 245.0)
        flat_patch = cv2.cvtColor(lab_p.astype(np.uint8), cv2.COLOR_LAB2RGB)

        rs = cv2.resize(flat_patch, (tile_size, tile_size), interpolation=cv2.INTER_CUBIC).astype(np.float32)
        shifted = np.roll(np.roll(rs, tile_size // 2, axis=0), tile_size // 2, axis=1)
        yy, xx = np.mgrid[0:tile_size, 0:tile_size].astype(np.float32)
        wx = 0.5 - 0.5 * np.cos(2.0 * math.pi * xx / tile_size)
        wy = 0.5 - 0.5 * np.cos(2.0 * math.pi * yy / tile_size)
        w = (wx * wy)[:, :, None]
        albedo = np.clip(rs * w + shifted * (1.0 - w), 0, 255).astype(np.uint8)

    gray_a = cv2.cvtColor(albedo, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    gray_a = cv2.GaussianBlur(gray_a, (3, 3), 0.7)
    dx = cv2.Sobel(gray_a, cv2.CV_32F, 1, 0, ksize=3) * 2.2
    dy = cv2.Sobel(gray_a, cv2.CV_32F, 0, 1, ksize=3) * 2.2
    dz = np.ones_like(dx)
    inv_len = 1.0 / np.sqrt(dx * dx + dy * dy + dz * dz + 1e-6)
    nx = (-dx * inv_len) * 0.5 + 0.5
    ny = (-dy * inv_len) * 0.5 + 0.5
    nz = (dz * inv_len) * 0.5 + 0.5
    normal_rgb = np.clip(np.stack([nx, ny, nz], axis=-1) * 255.0, 0, 255).astype(np.uint8)

    high_pass = gray_a - cv2.GaussianBlur(gray_a, (9, 9), 2.0)
    rough = np.clip(0.84 - high_pass * 0.9, 0.62, 0.96)
    roughness_u8 = np.clip(rough * 255.0, 0, 255).astype(np.uint8)
    return albedo, normal_rgb, roughness_u8, used_real


def _analyze_rectified_view(
    rect_rgb: np.ndarray,
    rinfo: dict[str, float],
    leaf_off: bool,
    allow_green: bool = False,
    precomputed_seg: np.ndarray | None = None,
) -> dict[str, Any] | None:
    if precomputed_seg is not None:
        seg = precomputed_seg
    else:
        seg, _ = segment_crop(rect_rgb, min_building_probability=.68)
    H, W = seg.shape[:2]
    bld = (seg == 2).astype(np.uint8)
    veg_ratio = float((seg == 8).mean())
    hsv_raw = cv2.cvtColor(rect_rgb, cv2.COLOR_RGB2HSV)
    sky_white = (hsv_raw[:, :, 2] > 224) & (hsv_raw[:, :, 1] < 36)
    sky_blue = (hsv_raw[:, :, 0] >= 92) & (hsv_raw[:, :, 0] <= 138) & (hsv_raw[:, :, 2] > 145) & (hsv_raw[:, :, 1] > 22)
    # Bright plaster and blue cladding can be classified as sky by colour
    # alone. Reject such pixels only at the skyline or beside semantic sky.
    sky = cv2.dilate((seg == 10).astype(np.uint8), np.ones((7, 7), np.uint8))
    bld[(sky_white | sky_blue) & (sky != 0)] = 0
    # Dilate foreground occluders (poles, signs, vegetation, people, vehicles) so branches
    # and parked cars never contaminate facade or ground-floor color estimates.
    occluders = np.isin(seg, (5, 6, 7, 8, 11, 12, 13, 14, 15)).astype(np.uint8)
    if occluders.any():
        occ_dil = cv2.dilate(occluders, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
        bld[occ_dil != 0] = 0
    bld[rect_rgb.max(axis=2) < 9] = 0

    eroded = cv2.erode(bld, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
    if eroded.sum() < H * W * 0.04:
        eroded = cv2.erode(bld, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    area_ratio = float(eroded.mean())
    if area_ratio < 0.06:
        return None

    delit_rgb, wb_info = white_balance_and_delight(rect_rgb, seg, eroded)
    win_mask = _detect_window_mask(delit_rgb, eroded)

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
    # Reject hard blue-tinted cast shadows on dark masonry
    is_blue_shadow = ((b_ch - r) > 18.0) & (l_100 < 48.0)
    # Keep L* >= 22 so dark red/brown brick in shadow is never discarded as window glass
    masonry_mask = ((eroded == 1) & (win_mask == 0) & (~is_green) & (~is_blue_shadow) & (l_100 >= 22.0)).astype(np.uint8)
    if masonry_mask.sum() < 120:
        masonry_mask = ((eroded == 1) & (~is_green) & (l_100 >= 18.0)).astype(np.uint8)
    if masonry_mask.sum() < 80:
        return None

    ys, _ = np.where(eroded == 1)
    y_min, y_max = int(ys.min()), int(ys.max())
    y_span = max(1, y_max - y_min)

    body_mask = np.zeros_like(masonry_mask)
    body_mask[y_min + int(y_span * 0.14) : y_min + int(y_span * 0.84), :] = masonry_mask[
        y_min + int(y_span * 0.14) : y_min + int(y_span * 0.84), :
    ]
    if body_mask.sum() < 60:
        body_mask = masonry_mask

    body_lab = lab[body_mask == 1].astype(np.float32)
    if len(body_lab) > 2500:
        body_lab = body_lab[np.random.default_rng(42).choice(len(body_lab), 2500, replace=False)]
    k_b = min(3, len(np.unique(body_lab, axis=0)))
    from sklearn.cluster import KMeans
    km = KMeans(n_clusters=k_b, n_init=5, random_state=42).fit(body_lab)
    counts = np.bincount(km.labels_, minlength=k_b).astype(np.float32)
    fracs = counts / max(1.0, float(counts.sum()))
    best_cid = int(np.argmax(counts))
    best_score = -1.0
    for cid in range(k_b):
        if fracs[cid] < 0.24:
            continue
        c_lab = km.cluster_centers_[cid]
        c_rgb = _lab_center_to_rgb(c_lab)
        if not allow_green and _is_green_foliage_rgb(c_rgb):
            continue
        c_chroma = math.hypot(float(c_lab[1]) - 128.0, float(c_lab[2]) - 128.0)
        # Prefer substantial chromatic masonry clusters over slightly larger shadowed-grey clusters
        sc = float(fracs[cid]) * (1.0 + 0.035 * min(c_chroma, 30.0))
        if sc > best_score:
            best_score = sc
            best_cid = cid
    pri_lab = km.cluster_centers_[best_cid].copy()
    chroma = math.hypot(float(pri_lab[1]) - 128.0, float(pri_lab[2]) - 128.0)
    if chroma >= 14.0:
        # Chromatic facade (red brick, terracotta, ochre, painted plaster):
        # Preserve true saturation! Only gently lift genuinely dark shadows (L* < 112).
        if pri_lab[0] < 112.0:
            pri_lab[0] = pri_lab[0] + (124.0 - pri_lab[0]) * 0.55
    else:
        # Near-neutral facade (grey silicate brick, concrete, white plaster):
        # Lift shadowed brightness and damp slight shadow tint without washing out chromatic walls.
        if pri_lab[0] < 148.0:
            lift = (156.0 - pri_lab[0]) * 0.62
            pri_lab[0] += lift
            damp = max(0.78, 1.0 - lift / 180.0)
            pri_lab[1] = 128.0 + (pri_lab[1] - 128.0) * damp
            pri_lab[2] = 128.0 + (pri_lab[2] - 128.0) * damp
    pri_rgb = _lab_center_to_rgb(pri_lab)
    if not allow_green and _is_green_foliage_rgb(pri_rgb):
        return None
    wall_primary_hex = _rgb_to_hex(pri_rgb)

    # Secondary facade color (two-tone panels / modern facades) from KMeans body clusters
    secondary_hex: str | None = None
    best_sec_frac = 0.0
    for cid in range(k_b):
        if cid == best_cid or fracs[cid] < 0.18:
            continue
        sec_lab = km.cluster_centers_[cid].copy()
        sec_rgb = _lab_center_to_rgb(sec_lab)
        if not allow_green and _is_green_foliage_rgb(sec_rgb):
            continue
        if float(np.linalg.norm(sec_lab - pri_lab)) >= 18.0 and fracs[cid] > best_sec_frac:
            best_sec_frac = float(fracs[cid])
            secondary_hex = _rgb_to_hex(sec_rgb)

    # Vertical two-tone zone detection (upper third vs middle body)
    upper_hex: str | None = None
    y_up_end = y_min + int(y_span * 0.36)
    y_mid_end = y_min + int(y_span * 0.78)
    up_mask = np.zeros_like(masonry_mask)
    mid_mask = np.zeros_like(masonry_mask)
    up_mask[y_min:y_up_end, :] = masonry_mask[y_min:y_up_end, :]
    mid_mask[y_up_end:y_mid_end, :] = masonry_mask[y_up_end:y_mid_end, :]
    if up_mask.sum() >= 60 and mid_mask.sum() >= 60:
        up_lab = np.median(lab[up_mask == 1].astype(np.float32), axis=0)
        mid_lab = np.median(lab[mid_mask == 1].astype(np.float32), axis=0)
        if float(np.linalg.norm(up_lab - mid_lab)) >= 16.0:
            up_rgb = _lab_center_to_rgb(up_lab)
            if allow_green or not _is_green_foliage_rgb(up_rgb):
                upper_hex = _rgb_to_hex(up_rgb)

    # Overall glazing ratio & blank-wall detection (for accurate blank fire-ends)
    glazing_ratio = round(float((win_mask[eroded == 1] > 0).mean()), 3)
    body_eroded = eroded[y_min + int(y_span * 0.14) : y_min + int(y_span * 0.84), :] == 1
    body_win_frac = float((win_mask[y_min + int(y_span * 0.14) : y_min + int(y_span * 0.84), :][body_eroded] > 0).mean()) if body_eroded.sum() >= 80 else glazing_ratio
    is_blank: bool | None = None
    if area_ratio >= 0.18 and body_win_frac < 0.018:
        is_blank = True
    elif body_win_frac >= 0.055:
        is_blank = False

    # Ground-floor glazing & cladding detection (bottom 20% of visible facade).
    # Require genuinely higher glazing than the upper body so dark plinth shadows never false-trigger.
    ground_glazed = False
    ground_hex: str | None = None
    y_gf_top = y_min + int(y_span * 0.80)
    gf_vis = eroded[y_gf_top : y_max + 1, :] == 1
    if gf_vis.sum() >= 180:
        gf_win_frac = float((win_mask[y_gf_top : y_max + 1, :][gf_vis] > 0).mean())
        if gf_win_frac >= 0.42 and gf_win_frac > body_win_frac * 1.45:
            ground_glazed = True
        gf_wall = masonry_mask[y_gf_top : y_max + 1, :] == 1
        if gf_wall.sum() >= 45:
            gf_lab = np.median(lab[y_gf_top : y_max + 1, :][gf_wall].astype(np.float32), axis=0)
            if float(np.linalg.norm(gf_lab - pri_lab)) >= 14.0:
                gf_rgb = _lab_center_to_rgb(gf_lab)
                if allow_green or not _is_green_foliage_rgb(gf_rgb):
                    ground_hex = _rgb_to_hex(gf_rgb)

    full_valid = (eroded == 1) & (~is_green) & (l_100 >= 22.0) & (l_100 <= 88.0)
    accent_hex: str | None = None
    if full_valid.sum() >= 150:
        f_lab = lab[full_valid].astype(np.float32)
        f_hsv = hsv[full_valid]
        chrom_mask = (f_hsv[:, 1].astype(np.float32) / 255.0) > 0.36
        if float(chrom_mask.mean()) < 0.012:
            chrom_mask = (f_hsv[:, 1].astype(np.float32) / 255.0) > 0.28
        chrom_frac = float(chrom_mask.mean())
        if chrom_frac >= 0.010 and chrom_mask.sum() >= 35:
            c_lab = f_lab[chrom_mask]
            if len(c_lab) > 1500:
                c_lab = c_lab[np.random.default_rng(7).choice(len(c_lab), 1500, replace=False)]
            k_c = min(3, len(np.unique(c_lab, axis=0)))
            km_c = KMeans(n_clusters=k_c, n_init=5, random_state=7).fit(c_lab)
            best_sc = 0.0
            for cid in range(k_c):
                frac_c = float((km_c.labels_ == cid).mean()) * chrom_frac
                if frac_c < 0.008:
                    continue
                center_lab = km_c.cluster_centers_[cid].copy()
                center_rgb = _lab_center_to_rgb(center_lab)
                if _is_green_foliage_rgb(center_rgb):
                    continue
                _, sat_c = _rgb_to_hsv_deg_sat(center_rgb)
                de = float(np.linalg.norm(center_lab - pri_lab))
                if sat_c > 0.32 and de > 18.0:
                    sc_c = (sat_c ** 2) * math.sqrt(frac_c)
                    if sc_c > best_sc:
                        best_sc = sc_c
                        if center_lab[0] < 78.0:
                            center_lab[0] = center_lab[0] + (84.0 - center_lab[0]) * 0.45
                        accent_hex = _rgb_to_hex(_lab_center_to_rgb(center_lab))

    # Sample the actual bottom plinth band (bottom 9% of facade, excluding windows & foliage)
    base_mask = np.zeros_like(eroded)
    y_plinth_top = y_min + int(y_span * 0.91)
    base_mask[y_plinth_top : y_max + 1, :] = (
        (eroded[y_plinth_top : y_max + 1, :] == 1)
        & (win_mask[y_plinth_top : y_max + 1, :] == 0)
        & (~is_green[y_plinth_top : y_max + 1, :])
        & (l_100[y_plinth_top : y_max + 1, :] >= 16.0)
    )
    if base_mask.sum() >= 40:
        base_lab = lab[base_mask == 1].astype(np.float32)
        if len(base_lab) > 1200:
            base_lab = base_lab[np.random.default_rng(11).choice(len(base_lab), 1200, replace=False)]
        km_b = KMeans(n_clusters=min(2, len(np.unique(base_lab, axis=0))), n_init=4, random_state=11).fit(base_lab)
        b_center = km_b.cluster_centers_[int(np.argmax(np.bincount(km_b.labels_)))]
        base_hex = _rgb_to_hex(_lab_center_to_rgb(b_center))
    else:
        b_lab = pri_lab.copy()
        b_lab[0] = max(65.0, b_lab[0] * 0.68)
        base_hex = _rgb_to_hex(_lab_center_to_rgb(b_lab))

    win_spacing = estimate_window_spacing_m(delit_rgb, eroded, rinfo["px_per_m"])
    has_bal, bal_cols = detect_balconies_on_rectified_wall(delit_rgb, eroded, accent_hex, rinfo)

    # Detect whether accent_hex forms horizontal decorative string-course belts across the facade
    has_horizontal_belts = False
    if accent_hex:
        ar = int(accent_hex[1:3], 16)
        ag = int(accent_hex[3:5], 16)
        ab = int(accent_hex[5:7], 16)
        adist = np.sqrt((r - ar) ** 2 + (g - ag) ** 2 + (b_ch - ab) ** 2)
        acc_px = (eroded == 1) & (~is_green) & (adist < 52.0)
        row_valid = (eroded == 1).sum(axis=1)
        row_acc = acc_px.sum(axis=1)
        valid_rows = row_valid >= 20
        if valid_rows.any():
            row_frac = np.zeros_like(row_valid, dtype=np.float32)
            row_frac[valid_rows] = row_acc[valid_rows] / row_valid[valid_rows]
            # Horizontal decorative belts appear as thin rows with broad horizontal coverage
            belt_rows = (row_frac >= 0.22).sum()
            if 2 <= belt_rows <= max(4, int(y_span * 0.25)):
                has_horizontal_belts = True

    # Measure real window aspect ratio (width / height) from rectified metric window components
    win_aspect = None
    num_lbl, _, stats, _ = cv2.connectedComponentsWithStats(win_mask, connectivity=8)
    aspects = []
    px_m = max(4.0, float(rinfo.get("px_per_m") or 12.0))
    for lbl in range(1, num_lbl):
        ww = float(stats[lbl, cv2.CC_STAT_WIDTH]) / px_m
        wh = float(stats[lbl, cv2.CC_STAT_HEIGHT]) / max(1., rinfo.get("vertical_px_per_m", px_m))
        if 0.65 <= ww <= 3.2 and 0.85 <= wh <= 3.2:
            aspects.append(ww / wh)
    if len(aspects) >= 3:
        win_aspect = round(float(np.clip(np.median(aspects), 0.62, 1.35)), 2)

    center = eroded[H//5:H*4//5, W//4:W*3//4]
    central = float(center.mean())
    if central < .04 and area_ratio < .24:
        return None
    quality = (
        min(1.0, area_ratio * 2.5) * 0.29
        + min(1.0, central * 2) * 0.24
        + (1.0 - min(1.0, veg_ratio * 1.5)) * 0.25
        + (0.18 if leaf_off else 0.0)
        + (0.04 if accent_hex else 0.0)
    )
    return {
        "quality": round(float(quality), 3),
        "wall_fraction": round(area_ratio, 3),
        "leaf_off": leaf_off,
        "wall_primary_hex": wall_primary_hex,
        "secondary_hex": secondary_hex,
        "upper_hex": upper_hex,
        "ground_hex": ground_hex,
        "ground_glazed": ground_glazed,
        "glazing_ratio": glazing_ratio,
        "is_blank": is_blank,
        "base_hex": base_hex,
        "accent_hex": accent_hex,
        "has_horizontal_belts": has_horizontal_belts,
        "win_aspect": win_aspect,
        "window_spacing_m": win_spacing,
        "has_balconies_cv": has_bal,
        "balcony_cols_frac": bal_cols,
        "rect_raw": rect_rgb,
        "rect_delit": delit_rgb,
        "eroded_mask": eroded,
        "masonry_mask": masonry_mask,
        "wb_info": wb_info,
        "rect_info": rinfo,
    }


def consensus_view(views):
    """Pick a real facade, with support from other camera positions in Lab space."""
    if not views:
        return None
    by_pose = {}
    for i, v in enumerate(views):
        key = v.get("panorama_id") or i
        if key not in by_pose or v["quality"] > by_pose[key]["quality"]:
            by_pose[key] = v
    candidates = list(by_pose.values())
    colors = np.array([list(bytes.fromhex(v["wall_primary_hex"][1:])) for v in candidates], np.uint8)
    lab = cv2.cvtColor(colors[:, None, :], cv2.COLOR_RGB2LAB)[:, 0].astype(np.float32)
    lab[:, 0] *= .23  # Shadows change lightness more than chromaticity.
    diff = np.linalg.norm(lab[:, None, :] - lab[None, :, :], axis=2)
    quality = np.array([v["quality"] for v in candidates])
    agree = diff <= 17.
    chosen = int(np.argmax(quality + .44*(agree @ quality-quality)))
    result = dict(candidates[chosen])
    support = [candidates[i] for i in np.flatnonzero(agree[chosen])]
    result["support"], result["views"] = len(support), len(candidates)
    # Quality-weighted median in Lab space across agreeing views stabilizes lighting/exposure variance
    if len(support) >= 2:
        sup_cols = np.array([list(bytes.fromhex(v["wall_primary_hex"][1:])) for v in support], np.uint8)
        sup_lab = cv2.cvtColor(sup_cols[:, None, :], cv2.COLOR_RGB2LAB)[:, 0].astype(np.float32)
        weights = np.array([max(0.05, float(v.get("quality", 0.5))) for v in support], np.float32)
        weights /= weights.sum()
        blended_lab = (sup_lab * weights[:, None]).sum(axis=0)
        result["wall_primary_hex"] = _rgb_to_hex(_lab_center_to_rgb(blended_lab))
    for field, tolerance in (("window_spacing_m", .48), ("win_aspect", .22), ("glazing_ratio", .18)):
        values = [v[field] for v in support if v.get(field) is not None]
        if len(values) >= 2:
            mid = np.median(values)
            good = [v for v in values if abs(v-mid) <= tolerance]
            if len(good) >= 2:
                result[field] = round(float(np.median(good)), 3 if field == "glazing_ratio" else 2)
    # Majority vote for ground-floor glazing and optional multi-color fields
    if len(support) >= 2:
        result["ground_glazed"] = sum(bool(v.get("ground_glazed")) for v in support) * 2 >= len(support)
        for cfield in ("secondary_hex", "upper_hex", "ground_hex"):
            if not result.get(cfield):
                vals = [v[cfield] for v in support if v.get(cfield)]
                if vals:
                    result[cfield] = vals[0]
    return result


def extract_hq_facade_for_building(
    b: dict[str, Any],
    proj: LocalProjector,
    road_lines: list[LineString],
    major_road_lines: list[LineString],
    terrain_sample_fn,
    tex_dir: Path,
    sess=None,
) -> dict[str, Any]:
    """Per-edge panorama binding: matches Yandex panoramas to individual exterior walls of the
    building, detects balconies per wall (so courtyard walls without balconies stay clean!),
    extracts unified masonry PBR tiles, and computes roof wings for pitched roofs."""
    poly = Polygon(b["footprint_m"])
    sec = b["sections"][0]
    height_m = float(sec["height_m"])
    base_m = float(sec.get("base_m", 0.0))
    ground_z = float(b.get("ground_elevation_m", 0.0))
    arch_class = b["passport"].get("arch_class", "brick_soviet")
    bal_type = b["passport"].get("balconies", "none")

    cands = find_candidate_panoramas(
        poly, proj, road_lines=road_lines, building_height_m=height_m, sess=sess, min_dist_m=12.0, max_dist_m=58.0
    )

    coords = _ensure_ccw(b["footprint_m"])
    n_edges = len(coords) - 1
    edges_meta: list[dict[str, Any]] = []

    best_overall: dict[str, Any] | None = None
    views = []

    for ei in range(n_edges):
        p0, p1 = coords[ei], coords[ei + 1]
        ex, ey = p1[0] - p0[0], p1[1] - p0[1]
        L = math.hypot(ex, ey)
        if L < 0.2:
            edges_meta.append({"edge_idx": ei, "length_m": 0.0, "has_balconies": False, "balcony_cols_frac": []})
            continue

        nx, ny = ey / L, -ex / L
        normal_az = round(math.degrees(math.atan2(nx, ny)) % 360.0, 1)
        mx, my = (p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5

        # Determine if this wall faces a major street (vs inner courtyard)
        mid_pt = Point(mx, my)
        probe_pt = Point(mx + nx * 16.0, my + ny * 16.0)
        is_street_facing = any(
            rd.distance(mid_pt) <= 32.0 and rd.distance(probe_pt) < rd.distance(mid_pt) + 6.0
            for rd in major_road_lines
        )

        # Find best panorama facing THIS specific edge (only for walls >= 6m)
        edge_cands: list[tuple[float, dict[str, Any]]] = []
        if L >= 6.0:
            for c in cands:
                vx, vy = c["cam_x"] - mx, c["cam_y"] - my
                dist = math.hypot(vx, vy)
                dot = (vx * nx + vy * ny) / (dist + 1e-6)
                if dot > 0.32 and 10.0 <= dist <= 54.0:
                    leaf_bonus = 1.45 if c["leaf_off"] else 0.72
                    sc = dot * leaf_bonus / max(0.7, dist / 22.0)
                    edge_cands.append((sc, c))
            edge_cands.sort(key=lambda x: x[0], reverse=True)

        edge_res: dict[str, Any] | None = None
        for _, cand in edge_cands[:2]:
            pano = fetch_panorama_image(cand["meta"], level=2, sess=sess)
            if pano is None:
                pano = fetch_panorama_image(cand["meta"], level=3, sess=sess)
            if pano is None:
                continue
            cam_z = float(terrain_sample_fn(cand["cam_x"], cand["cam_y"])) + 2.4
            z0 = ground_z + base_m
            z1 = z0 + height_m
            rect_rgb, rinfo = rectify_wall_from_pano(
                pano, cand["meta"], cand["cam_x"], cand["cam_y"], cam_z, p0, p1, z0, z1, px_per_m=20.0
            )
            res = _analyze_rectified_view(rect_rgb, rinfo, bool(cand["leaf_off"]))
            if res is not None:
                res["panorama_id"] = cand["meta"]["panorama_id"]
                res["dist_m"] = cand["dist_m"]
                views.append(res)
                if edge_res is None or res["quality"] > edge_res["quality"]:
                    edge_res = res

        # Decide balconies strictly per-edge!
        if bal_type == "none" or L <= 6.0 or arch_class in ("transport_hub", "industrial_service", "glass_modern"):
            has_bal = False
            bal_cols: list[float] = []
            bal_src = "none"
        elif edge_res is not None:
            # CV observed this exact wall!
            if edge_res["has_balconies_cv"]:
                has_bal = True
                bal_cols = edge_res["balcony_cols_frac"]
                bal_src = "cv_edge_detected"
            elif arch_class in ("panel_soviet", "modern_residential") and L >= 14.0:
                has_bal = True
                bal_cols = []
                bal_src = "panel_archetype"
            else:
                # Brick / stalinka wall observed with NO balconies -> keep clean!
                has_bal = False
                bal_cols = []
                bal_src = "cv_edge_clean"
        else:
            # Unobserved wall (e.g. inner courtyard):
            # Brick stalinkas/khrushchevkas only get balconies on street-facing long facades, NOT inner courtyards!
            if arch_class in ("brick_soviet", "brick_historic"):
                has_bal = bool(is_street_facing and L >= 18.0)
                bal_cols = []
                bal_src = "street_heuristic" if has_bal else "courtyard_no_balcony"
            elif arch_class in ("panel_soviet", "modern_residential") and L >= 14.0:
                has_bal = True
                bal_cols = []
                bal_src = "panel_archetype"
            else:
                has_bal = False
                bal_cols = []
                bal_src = "none"

        edges_meta.append({
            "edge_idx": ei,
            "length_m": round(L, 2),
            "normal_az_deg": normal_az,
            "is_street_facing": is_street_facing,
            "pano_matched": edge_res is not None,
            "has_balconies": has_bal,
            "balcony_source": bal_src,
            "balcony_cols_frac": bal_cols,
            **({"is_blank": edge_res["is_blank"]} if edge_res is not None and edge_res.get("is_blank") is not None else {}),
            **({"wall_hex": edge_res["wall_primary_hex"]} if edge_res is not None and edge_res.get("quality", 0) >= 0.45 else {}),
        })



    safe_id = b["id"].replace("osm:", "").replace("/", "_")
    best_overall = consensus_view(views)
    if best_overall is None:
        app = b["appearance"]
        pri = app.get("wall_primary_hex") or "#c8c2b6"
        albedo, normal_rgb, rough_u8, _ = make_seamless_pbr_tile(
            np.zeros((64, 64, 3), dtype=np.uint8), np.zeros((64, 64), dtype=np.uint8), pri, tile_size=256
        )
        tex_paths = _save_pbr_webp(tex_dir, safe_id, albedo, normal_rgb, rough_u8)
        return {
            "ok": False,
            "source": "fallback",
            "wall_primary_hex": pri,
            "base_hex": app.get("base_hex") or "#6b6864",
            "accent_hex": app.get("accent_hex"),
            "window_spacing_m": None,
            "used_real_patch": False,
            "textures": tex_paths,
            "edges_meta": edges_meta,
        }

    albedo, normal_rgb, rough_u8, used_real = make_seamless_pbr_tile(
        best_overall["rect_delit"], best_overall["masonry_mask"], best_overall["wall_primary_hex"], tile_size=256
    )
    tex_paths = _save_pbr_webp(tex_dir, safe_id, albedo, normal_rgb, rough_u8)
    best_overall["used_real_patch"] = used_real
    best_overall["textures"] = tex_paths
    best_overall["albedo_tile"] = albedo
    best_overall["normal_tile"] = normal_rgb
    best_overall["source"] = "hq_rectified_pano"
    best_overall["hq_version"] = 2
    best_overall["edges_meta"] = edges_meta
    return best_overall


def extract_hq_facades_batch(
    buildings: list[dict[str, Any]],
    proj: LocalProjector,
    road_lines: list[LineString],
    major_road_lines: list[LineString],
    terrain_sample_fn,
    tex_dir: Path,
    max_workers: int = 14,
    batch_size: int = 8,
    save_textures: bool = False,
) -> dict[str, dict[str, Any]]:
    """High-throughput 3-phase HQ facade extractor:
    Phase A: Parallel Yandex panorama discovery + tile download + wall rectification (ThreadPoolExecutor, 12-16 threads).
    Phase B: Batched ONNX / GPU SegFormer-B0 inference over all rectified crops (batch_size=8..16).
    Phase C: Fast CPU masonry color, plinth, accent, and per-edge balcony extraction."""
    if not buildings:
        return {}

    t0 = time.time()
    pano_img_cache: dict[str, np.ndarray | None] = {}
    pano_lock = threading.Lock()
    tls = threading.local()

    def _get_thread_sess() -> requests.Session:
        s = getattr(tls, "sess", None)
        if s is None:
            s = requests.Session()
            adapter = requests.adapters.HTTPAdapter(pool_connections=16, pool_maxsize=16)
            s.mount("https://", adapter)
            s.mount("http://", adapter)
            tls.sess = s
        return s

    def _get_pano_cached(meta: dict[str, Any]) -> np.ndarray | None:
        iid = meta["image_id"]
        with pano_lock:
            if iid in pano_img_cache:
                return pano_img_cache[iid]
        s = _get_thread_sess()
        img = fetch_panorama_image(meta, level=2, sess=s)
        if img is None:
            img = fetch_panorama_image(meta, level=3, sess=s)
        with pano_lock:
            pano_img_cache[iid] = img
        return img

    def _prepare_building(b: dict[str, Any]) -> dict[str, Any]:
        sess = _get_thread_sess()
        poly = Polygon(b["footprint_m"])
        sec = b["sections"][0]
        height_m = float(sec["height_m"])
        base_m = float(sec.get("base_m", 0.0))
        ground_z = float(b.get("ground_elevation_m", 0.0))

        cands = find_candidate_panoramas(
            poly, proj, road_lines=road_lines, building_height_m=height_m, sess=sess, min_dist_m=12.0, max_dist_m=58.0
        )
        coords = _ensure_ccw(b["footprint_m"])
        n_edges = len(coords) - 1
        edge_jobs: list[dict[str, Any]] = []

        for ei in range(n_edges):
            p0, p1 = coords[ei], coords[ei + 1]
            ex, ey = p1[0] - p0[0], p1[1] - p0[1]
            L = math.hypot(ex, ey)
            if L < 0.2:
                edge_jobs.append({"edge_idx": ei, "length_m": 0.0, "skip": True, "views": []})
                continue

            nx, ny = ey / L, -ex / L
            normal_az = round(math.degrees(math.atan2(nx, ny)) % 360.0, 1)
            mx, my = (p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5
            mid_pt = Point(mx, my)
            probe_pt = Point(mx + nx * 16.0, my + ny * 16.0)
            is_street_facing = any(
                rd.distance(mid_pt) <= 32.0 and rd.distance(probe_pt) < rd.distance(mid_pt) + 6.0
                for rd in major_road_lines
            )

            edge_cands: list[tuple[float, dict[str, Any]]] = []
            if L >= 6.0:
                for c in cands:
                    vx, vy = c["cam_x"] - mx, c["cam_y"] - my
                    dist = math.hypot(vx, vy)
                    dot = (vx * nx + vy * ny) / (dist + 1e-6)
                    if dot > 0.32 and 10.0 <= dist <= 54.0:
                        leaf_bonus = 1.45 if c["leaf_off"] else 0.72
                        sc = dot * leaf_bonus / max(0.7, dist / 22.0)
                        edge_cands.append((sc, c))
                edge_cands.sort(key=lambda x: x[0], reverse=True)

            views = []
            for _, cand in edge_cands[:2]:
                pano = _get_pano_cached(cand["meta"])
                if pano is None:
                    continue
                cam_z = float(terrain_sample_fn(cand["cam_x"], cand["cam_y"])) + 2.4
                z0 = ground_z + base_m
                z1 = z0 + height_m
                rect_rgb, rinfo = rectify_wall_from_pano(
                    pano, cand["meta"], cand["cam_x"], cand["cam_y"], cam_z, p0, p1, z0, z1, px_per_m=20.0
                )
                views.append({
                    "rect_rgb": rect_rgb,
                    "rinfo": rinfo,
                    "leaf_off": bool(cand["leaf_off"]),
                    "panorama_id": cand["meta"]["panorama_id"],
                    "dist_m": cand["dist_m"],
                })

            edge_jobs.append({
                "edge_idx": ei,
                "length_m": L,
                "normal_az": normal_az,
                "is_street_facing": is_street_facing,
                "skip": False,
                "views": views,
            })

        return {"building": b, "edge_jobs": edge_jobs}

    # --- Phase A: Parallel panorama download & wall rectification ---
    prepared: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(buildings)))) as ex:
        prepared = list(ex.map(_prepare_building, buildings))
    t_io = time.time() - t0

    # Collect all rectified crops for a single batched SegFormer sweep
    all_crops: list[np.ndarray] = []
    crop_refs: list[dict[str, Any]] = []
    for item in prepared:
        for ej in item["edge_jobs"]:
            for vw in ej["views"]:
                all_crops.append(vw["rect_rgb"])
                crop_refs.append(vw)

    # --- Phase B: Batched ONNX / GPU SegFormer-B0 inference ---
    t_seg0 = time.time()
    if all_crops:
        segs, _ = segment_crops_batch(all_crops, batch_size=batch_size, min_building_probability=.68)
        for vw, seg in zip(crop_refs, segs):
            vw["seg"] = seg
    t_seg = time.time() - t_seg0

    # --- Phase C: Post-process masonry colors & per-edge balconies ---
    t_post0 = time.time()
    out_map: dict[str, dict[str, Any]] = {}
    for item in prepared:
        b = item["building"]
        arch_class = b["passport"].get("arch_class", "brick_soviet")
        bal_type = b["passport"].get("balconies", "none")
        edges_meta: list[dict[str, Any]] = []
        best_overall: dict[str, Any] | None = None
        views = []

        for ej in item["edge_jobs"]:
            if ej["skip"]:
                edges_meta.append({"edge_idx": ej["edge_idx"], "length_m": 0.0, "has_balconies": False, "balcony_cols_frac": []})
                continue

            L = ej["length_m"]
            is_street_facing = ej["is_street_facing"]
            edge_res: dict[str, Any] | None = None
            for vw in ej["views"]:
                res = _analyze_rectified_view(
                    vw["rect_rgb"], vw["rinfo"], vw["leaf_off"], precomputed_seg=vw.get("seg")
                )
                if res is not None:
                    res["panorama_id"] = vw["panorama_id"]
                    res["dist_m"] = vw["dist_m"]
                    views.append(res)
                    if edge_res is None or res["quality"] > edge_res["quality"]:
                        edge_res = res

            if bal_type == "none" or L <= 6.0 or arch_class in ("transport_hub", "industrial_service", "glass_modern"):
                has_bal, bal_cols, bal_src = False, [], "none"
            elif edge_res is not None:
                if edge_res["has_balconies_cv"]:
                    has_bal, bal_cols, bal_src = True, edge_res["balcony_cols_frac"], "cv_edge_detected"
                elif arch_class in ("panel_soviet", "modern_residential") and L >= 14.0:
                    has_bal, bal_cols, bal_src = True, [], "panel_archetype"
                else:
                    has_bal, bal_cols, bal_src = False, [], "cv_edge_clean"
            else:
                if arch_class in ("brick_soviet", "brick_historic"):
                    has_bal = bool(is_street_facing and L >= 18.0)
                    bal_cols, bal_src = [], ("street_heuristic" if has_bal else "courtyard_no_balcony")
                elif arch_class in ("panel_soviet", "modern_residential") and L >= 14.0:
                    has_bal, bal_cols, bal_src = True, [], "panel_archetype"
                else:
                    has_bal, bal_cols, bal_src = False, [], "none"

            edges_meta.append({
                "edge_idx": ej["edge_idx"],
                "length_m": round(L, 2),
                "normal_az_deg": ej["normal_az"],
                "is_street_facing": is_street_facing,
                "pano_matched": edge_res is not None,
                "has_balconies": has_bal,
                "balcony_source": bal_src,
                "balcony_cols_frac": bal_cols,
                **({"is_blank": edge_res["is_blank"]} if edge_res is not None and edge_res.get("is_blank") is not None else {}),
                **({"wall_hex": edge_res["wall_primary_hex"]} if edge_res is not None and edge_res.get("quality", 0) >= 0.45 else {}),
            })


        best_overall = consensus_view(views)
        if best_overall is None:
            app = b["appearance"]
            out_map[b["id"]] = {
                "source": "fallback",
                "wall_primary_hex": app.get("wall_primary_hex") or "#c8c2b6",
                "base_hex": app.get("base_hex") or "#6b6864",
                "accent_hex": app.get("accent_hex"),
                "has_horizontal_belts": False,
                "win_aspect": None,
                "window_spacing_m": None,
                "edges_meta": edges_meta,
            }
        else:
            if save_textures:
                safe_id = b["id"].replace("osm:", "").replace("/", "_")
                albedo, normal_rgb, rough_u8, _ = make_seamless_pbr_tile(
                    best_overall["rect_delit"], best_overall["masonry_mask"], best_overall["wall_primary_hex"], tile_size=256
                )
                _save_pbr_webp(tex_dir, safe_id, albedo, normal_rgb, rough_u8)
            out_map[b["id"]] = {
                "source": "hq_rectified_pano",
                "hq_version": 2,
                "support": best_overall["support"], "views": best_overall["views"],
                "quality": best_overall["quality"], "wall_fraction": best_overall["wall_fraction"],
                "wall_primary_hex": best_overall.get("wall_primary_hex"),
                "secondary_hex": best_overall.get("secondary_hex"),
                "upper_hex": best_overall.get("upper_hex"),
                "ground_hex": best_overall.get("ground_hex"),
                "ground_glazed": bool(best_overall.get("ground_glazed", False)),
                "glazing_ratio": best_overall.get("glazing_ratio"),
                "base_hex": best_overall.get("base_hex"),
                "accent_hex": best_overall.get("accent_hex"),
                "has_horizontal_belts": bool(best_overall.get("has_horizontal_belts", False)),
                "win_aspect": best_overall.get("win_aspect"),
                "window_spacing_m": best_overall.get("window_spacing_m"),
                "edges_meta": edges_meta,
            }

    t_post = time.time() - t_post0
    print(
        f"[hq-batch] {len(buildings)} buildings ({len(all_crops)} crops, {len(pano_img_cache)} unique panos): "
        f"I/O={t_io:.1f}s | SegFormer={t_seg:.1f}s | Post={t_post:.1f}s"
    )
    return out_map


def _save_pbr_webp(
    tex_dir: Path,
    safe_id: str,
    albedo_rgb: np.ndarray,
    normal_rgb: np.ndarray,
    rough_u8: np.ndarray,
) -> dict[str, str]:
    tex_dir.mkdir(parents=True, exist_ok=True)
    a_name = f"{safe_id}_albedo.webp"
    n_name = f"{safe_id}_normal.webp"
    r_name = f"{safe_id}_roughness.webp"
    Image.fromarray(albedo_rgb).save(tex_dir / a_name, format="WEBP", quality=82, method=4)
    Image.fromarray(normal_rgb).save(tex_dir / n_name, format="WEBP", quality=80, method=4)
    Image.fromarray(rough_u8).save(tex_dir / r_name, format="WEBP", quality=78, method=4)
    return {
        "albedo": f"textures/{a_name}",
        "normal": f"textures/{n_name}",
        "roughness": f"textures/{r_name}",
    }


def save_debug_rectified_sheet(items: list[dict[str, Any]], out_path: Path) -> None:
    valid = [it for it in items if it.get("rect_delit") is not None]
    if not valid:
        return
    valid.sort(key=lambda x: -x.get("quality", 0.0))
    valid = valid[:10]

    row_h = 176
    W_tot = 1140
    H_tot = 46 + len(valid) * row_h
    canvas = Image.new("RGB", (W_tot, H_tot), (16, 19, 25))
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (14, 14),
        "HQ Vertical Slice v2: Per-Edge 3D Rectification + White-Balance/De-lighting + Seamless Masonry PBR + Per-Edge Balcony Detection",
        fill=(235, 242, 255),
    )

    for idx, it in enumerate(valid):
        oy = 46 + idx * row_h
        draw.rectangle([6, oy + 2, W_tot - 6, oy + row_h - 4], fill=(22, 26, 34), outline=(52, 60, 76))

        raw_rs = cv2.resize(it["rect_raw"], (290, 134), interpolation=cv2.INTER_AREA)
        canvas.paste(Image.fromarray(raw_rs), (14, oy + 28))
        draw.text((14, oy + 8), f"#{idx+1} {it['label'][:36]} | raw rectified", fill=(235, 240, 252))

        delit = it["rect_delit"].copy()
        cnts, _ = cv2.findContours(it["eroded_mask"].astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(delit, cnts, -1, (0, 235, 255), 2)
        delit_rs = cv2.resize(delit, (290, 134), interpolation=cv2.INTER_AREA)
        canvas.paste(Image.fromarray(delit_rs), (314, oy + 28))
        wb = it.get("wb_info", {})
        draw.text(
            (314, oy + 8),
            f"de-lit WB=({wb.get('gain_r',1):.2f},{wb.get('gain_g',1):.2f},{wb.get('gain_b',1):.2f}) leaf_off={it['leaf_off']}",
            fill=(155, 230, 195),
        )

        alb_rs = cv2.resize(it["albedo_tile"], (134, 134), interpolation=cv2.INTER_AREA)
        nrm_rs = cv2.resize(it["normal_tile"], (134, 134), interpolation=cv2.INTER_AREA)
        canvas.paste(Image.fromarray(alb_rs), (616, oy + 28))
        canvas.paste(Image.fromarray(nrm_rs), (758, oy + 28))
        draw.text((616, oy + 8), f"Masonry Albedo (real={it['used_real_patch']})", fill=(255, 222, 140))
        draw.text((758, oy + 8), "Masonry Normal", fill=(165, 195, 255))

        sx = 906
        bal_edges = sum(1 for e in it.get("edges_meta", []) if e.get("has_balconies"))
        draw.text((sx, oy + 8), f"q={it['quality']:.2f} | step={it.get('window_spacing_m') or '?'}m | bal_walls={bal_edges}", fill=(215, 225, 240))
        swatches = [("PRI", it["wall_primary_hex"]), ("BASE", it["base_hex"]), ("ACC", it.get("accent_hex"))]
        sy = oy + 32
        for name, hx in swatches:
            if hx:
                rgb = tuple(int(hx[i : i + 2], 16) for i in (1, 3, 5))
                draw.rectangle([sx, sy, sx + 42, sy + 32], fill=rgb, outline=(220, 220, 220))
                draw.text((sx + 50, sy + 2), name, fill=(185, 195, 210))
                draw.text((sx + 50, sy + 16), hx, fill=(255, 225, 130))
            else:
                draw.rectangle([sx, sy, sx + 42, sy + 32], fill=(32, 36, 44), outline=(80, 86, 98))
                draw.text((sx + 50, sy + 2), name, fill=(115, 122, 135))
                draw.text((sx + 50, sy + 16), "none", fill=(100, 106, 118))
            sy += 42

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path)
