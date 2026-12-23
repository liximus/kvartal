from __future__ import annotations

import concurrent.futures
import io
import math
import os
from dataclasses import dataclass

import numpy as np
import requests
from PIL import Image

from data_core.config import (
    LocalProjector,
    offline,
    TileBBox,
    read_bytes_cache,
    write_bytes_cache,
)

SAT_ZOOM = min(19, max(15, int(os.environ.get("MAP_IMAGERY_ZOOM", "17"))))


def _latlon_to_tile_f(lat: float, lon: float, z: int) -> tuple[float, float]:
    lat_r = math.radians(lat)
    n = 2.0 ** z
    x_f = (lon + 180.0) / 360.0 * n
    y_f = (1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n
    return x_f, y_f


@dataclass
class SatelliteImage:
    rgb: np.ndarray  # H x W x 3 uint8
    zoom: int
    m_per_px: float
    tx0: int
    ty0: int
    px0: int
    py0: int
    proj: LocalProjector

    def latlon_to_px(self, lat: float, lon: float) -> tuple[float, float]:
        xf, yf = _latlon_to_tile_f(lat, lon, self.zoom)
        return (xf - self.tx0) * 256.0 - self.px0, (yf - self.ty0) * 256.0 - self.py0

    def px_to_m(self, px: float, py: float) -> tuple[float, float]:
        # Invert the actual slippy-map crop, including its rounding and UTM grid rotation.
        n = 2 ** self.zoom
        lon = ((px + self.px0) / 256 + self.tx0) * 360 / n - 180
        yn = ((py + self.py0) / 256 + self.ty0) / n
        lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2*yn))))
        return self.proj.latlon_to_m(lat, lon)

    def px_to_m_batch(self, pxs: np.ndarray, pys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        px_a = np.asarray(pxs, dtype=np.float64)
        py_a = np.asarray(pys, dtype=np.float64)
        if px_a.size == 0:
            return np.empty(0, dtype=np.float64), np.empty(0, dtype=np.float64)
        if hasattr(self.proj, "_to_utm") and hasattr(self.proj, "_ox") and hasattr(self.proj, "_oy"):
            n = float(2 ** self.zoom)
            lons = ((px_a + self.px0) / 256.0 + self.tx0) * 360.0 / n - 180.0
            yn = ((py_a + self.py0) / 256.0 + self.ty0) / n
            lats = np.degrees(np.arctan(np.sinh(math.pi * (1.0 - 2.0 * yn))))
            ux, uy = self.proj._to_utm.transform(lons, lats)
            return ux - self.proj._ox, uy - self.proj._oy
        out = [self.px_to_m(float(x), float(y)) for x, y in zip(px_a, py_a)]
        arr = np.asarray(out, dtype=np.float64)
        return arr[:, 0], arr[:, 1]

    def m_to_px(self, x: float, y: float) -> tuple[float, float]:
        lat, lon = self.proj.m_to_latlon(x, y)
        return self.latlon_to_px(lat, lon)

    def m_to_px_batch(self, xs: np.ndarray, ys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        xs_a = np.asarray(xs, dtype=np.float64)
        ys_a = np.asarray(ys, dtype=np.float64)
        if xs_a.size == 0:
            return np.empty(0, dtype=np.float64), np.empty(0, dtype=np.float64)
        if hasattr(self.proj, "_to_wgs") and hasattr(self.proj, "_ox") and hasattr(self.proj, "_oy"):
            lons, lats = self.proj._to_wgs.transform(xs_a + self.proj._ox, ys_a + self.proj._oy)
            n = float(2 ** self.zoom)
            lat_r = np.radians(lats)
            xf = (lons + 180.0) / 360.0 * n
            yf = (1.0 - np.arcsinh(np.tan(lat_r)) / math.pi) / 2.0 * n
            return (xf - self.tx0) * 256.0 - self.px0, (yf - self.ty0) * 256.0 - self.py0
        out = [self.m_to_px(float(x), float(y)) for x, y in zip(xs_a, ys_a)]
        arr = np.asarray(out, dtype=np.float64)
        return arr[:, 0], arr[:, 1]


_ESRI_SESSION: requests.Session | None = None


def _get_esri_session() -> requests.Session:
    global _ESRI_SESSION
    if _ESRI_SESSION is None:
        sess = requests.Session()
        adapter = requests.adapters.HTTPAdapter(pool_connections=16, pool_maxsize=16)
        sess.mount("https://", adapter)
        sess.mount("http://", adapter)
        sess.headers.update({"User-Agent": "3d-map-core/0.1"})
        _ESRI_SESSION = sess
    return _ESRI_SESSION


def fetch_esri_satellite(
    bbox: TileBBox,
    proj: LocalProjector,
    zoom: int | None = None,
    cache_only: bool = False,
) -> SatelliteImage:
    """Download only the imagery needed for a tile. Bound memory at high latitudes."""
    if zoom is None:
        zoom = min(19, max(15, int(os.environ.get("MAP_IMAGERY_ZOOM", str(SAT_ZOOM)))))
    if abs(bbox.center_lat)>65:
        zoom=min(zoom,17 if abs(bbox.center_lat)<76 else 16)
    x0_f, y1_f = _latlon_to_tile_f(bbox.north, bbox.west, zoom)
    x1_f, y0_f = _latlon_to_tile_f(bbox.south, bbox.east, zoom)
    tx0, tx1 = int(x0_f), int(x1_f)
    ty0, ty1 = int(y1_f), int(y0_f)

    coords = [(tx, ty) for tx in range(tx0, tx1 + 1) for ty in range(ty0, ty1 + 1)]
    sess = _get_esri_session()

    def get_tile(xy: tuple[int, int]) -> tuple[int, int, np.ndarray]:
        tx, ty = xy
        key = f"esri_z{zoom}_{tx}_{ty}"
        raw = read_bytes_cache("sat_esri", key, "jpg")
        def decode(payload):
            with Image.open(io.BytesIO(payload)) as source:
                if source.size != (256, 256):
                    raise ValueError(f"Bad imagery tile dimensions at {tx}/{ty}")
                return np.array(source.convert("RGB"))
        if raw is not None:
            try:
                return tx, ty, decode(raw)
            except (OSError, ValueError):
                raw = None
        if raw is None:
            if cache_only or offline():
                raise FileNotFoundError(key)
            url = f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{zoom}/{ty}/{tx}"
            r = sess.get(url, timeout=6)
            r.raise_for_status()
            raw = r.content
            im = decode(raw)
            write_bytes_cache("sat_esri", key, raw, "jpg")
            return tx, ty, im

    W_full = (tx1 - tx0 + 1) * 256
    H_full = (ty1 - ty0 + 1) * 256
    canvas = np.zeros((H_full, W_full, 3), dtype=np.uint8)

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for tx, ty, im in ex.map(get_tile, coords):
            ox, oy = (tx - tx0) * 256, (ty - ty0) * 256
            canvas[oy : oy + 256, ox : ox + 256] = im

    px0 = int(round((x0_f - tx0) * 256))
    px1 = int(round((x1_f - tx0) * 256))
    py0 = int(round((y1_f - ty0) * 256))
    py1 = int(round((y0_f - ty0) * 256))
    crop = canvas[py0:py1, px0:px1].copy()
    m_per_px = 2 * math.pi * 6378137.0 * math.cos(math.radians(bbox.center_lat)) / (256 * 2**zoom)

    return SatelliteImage(
        rgb=crop,
        zoom=zoom,
        m_per_px=m_per_px,
        tx0=tx0,
        ty0=ty0,
        px0=px0,
        py0=py0,
        proj=proj,
    )
