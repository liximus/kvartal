"""Optional panorama provider wrapper.

Uses local `data_core.fetchers.pano_yandex` when present on disk, and falls back
to no-op fetchers so the repository runs cleanly without external panorama modules.
"""
from __future__ import annotations

import math
from typing import Any

import cv2
import numpy as np

LEAF_OFF_MONTHS = {10, 11, 12, 1, 2, 3, 4}


def _bearing_deg(dx_east: float, dy_north: float) -> float:
    return math.degrees(math.atan2(dx_east, dy_north)) % 360.0


def _angular_diff(a: float, b: float) -> float:
    return (a - b + 180.0) % 360.0 - 180.0


def camera_view(poly, meta, proj, height, cam_x, cam_y, dist_m, target=None):
    """Align a street camera with projected metres, accounting for meridian convergence."""
    if target is None:
        pt = poly.representative_point()
        target = pt.x, pt.y
    bearing = _bearing_deg(target[0] - cam_x, target[1] - cam_y)
    offsets = [_angular_diff(_bearing_deg(x - cam_x, y - cam_y), bearing)
               for x, y in poly.exterior.coords]
    span = min(90., max(38., max(offsets) - min(offsets) + 12.))
    if span < 90.:
        bearing = (bearing + (max(offsets) + min(offsets)) * .5) % 360.
    px, py = proj.latlon_to_m(meta["lat"] + .001, meta["lon"])
    shift = math.degrees(math.atan2(px - cam_x, py - cam_y))
    pitch = math.degrees(math.atan2(max(3., height * .35) - 2.2, max(dist_m, 15.)))
    return {
        "meta": {**meta, "origin_az": (float(meta["origin_az"]) + shift) % 360.},
        "shift": shift, "cam_x": cam_x, "cam_y": cam_y, "dist_m": round(dist_m, 1),
        "aim_bearing_deg": round(bearing, 1), "aim_pitch_deg": round(min(10., max(2., pitch)), 1),
        "hfov_deg": round(span, 1), "leaf_off": bool(meta.get("leaf_off")),
    }


def project_building_from_pano(
    pano_rgb: np.ndarray,
    meta: dict[str, Any],
    aim_bearing_deg: float,
    aim_pitch_deg: float = 6.0,
    hfov_deg: float = 65.0,
    out_w: int = 640,
    out_h: int = 480,
) -> np.ndarray:
    """Rectilinear virtual pinhole camera (gnomonic reprojection) from an equirectangular panorama."""
    H_eq, W_eq = pano_rgb.shape[:2]
    origin_az = float(meta["origin_az"])
    origin_pitch = float(meta.get("origin_pitch", 0.0))

    hfov_rad = math.radians(max(32.0, min(96.0, hfov_deg)))
    f = (out_w * 0.5) / math.tan(hfov_rad * 0.5)

    u = np.arange(out_w, dtype=np.float32) - (out_w * 0.5)
    v = (out_h * 0.5) - np.arange(out_h, dtype=np.float32)
    uu, vv = np.meshgrid(u, v)

    rx, ry, rz = uu, vv, np.full_like(uu, f)
    norm = np.sqrt(rx * rx + ry * ry + rz * rz)
    rx /= norm
    ry /= norm
    rz /= norm

    p_rad = math.radians(aim_pitch_deg)
    cp, sp = math.cos(p_rad), math.sin(p_rad)
    ry_w = ry * cp + rz * sp
    rz_w = -ry * sp + rz * cp
    rx_w = rx

    elev_deg = np.degrees(np.arcsin(np.clip(ry_w, -1.0, 1.0)))
    az_deg = (aim_bearing_deg + np.degrees(np.arctan2(rx_w, rz_w))) % 360.0

    px_per_deg = W_eq / 360.0
    map_x = (((az_deg - origin_az) % 360.0) * px_per_deg).astype(np.float32)
    top_elev_deg = 90.0 - origin_pitch
    map_y = ((top_elev_deg - elev_deg) * px_per_deg).astype(np.float32)
    map_y = np.clip(map_y, 0.0, H_eq - 1.0)

    return cv2.remap(pano_rgb, map_x, map_y, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)


try:
    from data_core.fetchers.pano_yandex import (  # type: ignore[import-not-found]
        fetch_panorama_image,
        find_candidate_panoramas,
        locate_panorama,
    )
    HAS_REMOTE_PANO = True
except ImportError:
    HAS_REMOTE_PANO = False

    def locate_panorama(lat: float, lon: float, sess: Any = None) -> dict[str, Any] | None:
        return None

    def fetch_panorama_image(meta: dict[str, Any], level: int = 3, sess: Any = None) -> np.ndarray | None:
        return None

    def find_candidate_panoramas(*args: Any, **kwargs: Any) -> list[dict[str, Any]]:
        return []
