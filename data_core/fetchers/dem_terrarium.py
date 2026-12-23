from __future__ import annotations

import concurrent.futures
import io
import math
from typing import Any

import cv2
import numpy as np
import requests
from PIL import Image
from shapely.geometry import Polygon

from data_core.config import (
    LocalProjector,
    offline,
    TileBBox,
    read_bytes_cache,
    write_bytes_cache,
)

DEM_ZOOM = 15


def _latlon_to_tile_f(lat: float, lon: float, z: int) -> tuple[float, float]:
    lat_r = math.radians(lat)
    n = 2.0 ** z
    x_f = (lon + 180.0) / 360.0 * n
    y_f = (1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n
    return x_f, y_f


def _fetch_terrarium_tile(z: int, tx: int, ty: int, sess: requests.Session | None) -> np.ndarray:
    key = f"terrarium_{z}_{tx}_{ty}"
    raw = read_bytes_cache("dem", key, "png")
    def decode(payload):
        with Image.open(io.BytesIO(payload)) as source:
            if source.size != (256, 256):
                raise ValueError(f"Invalid elevation tile {tx}/{ty}")
            return np.array(source.convert("RGB"))
    if raw is not None:
        try:
            return decode(raw)
        except (OSError, ValueError):
            raw = None
    if raw is None:
        if sess is None or offline():
            raise FileNotFoundError(key)
        url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{tx}/{ty}.png"
        r = sess.get(url, timeout=8)
        r.raise_for_status()
        raw = r.content
        tile = decode(raw)
        write_bytes_cache("dem", key, raw, "png")
        return tile


class TerrainGrid:
    """Local metric elevation grid derived from AWS Terrarium PNG with smoothing."""

    def __init__(
        self,
        heights_m: np.ndarray,
        min_x: float,
        max_x: float,
        min_y: float,
        max_y: float,
        source: str = "aws_terrarium_z15",
    ) -> None:
        # heights_m[row, col] where row=0 is north (max_y), row=H-1 is south (min_y)
        self.heights_m = heights_m.astype(np.float32)
        self.min_x = min_x
        self.max_x = max_x
        self.min_y = min_y
        self.max_y = max_y
        self.source = source
        self.rows, self.cols = self.heights_m.shape
        self.min_elev = float(np.nanmin(self.heights_m))
        self.max_elev = float(np.nanmax(self.heights_m))

    def sample_xy(self, x: float, y: float) -> float:
        u = (x - self.min_x) / max(1e-6, self.max_x - self.min_x)
        v = (self.max_y - y) / max(1e-6, self.max_y - self.min_y)
        c = np.clip(u * (self.cols - 1), 0.0, self.cols - 1.0001)
        r = np.clip(v * (self.rows - 1), 0.0, self.rows - 1.0001)
        r0, c0 = int(r), int(c)
        r1, c1 = min(r0 + 1, self.rows - 1), min(c0 + 1, self.cols - 1)
        dr, dc = r - r0, c - c0
        val = (
            self.heights_m[r0, c0] * (1 - dr) * (1 - dc)
            + self.heights_m[r0, c1] * (1 - dr) * dc
            + self.heights_m[r1, c0] * dr * (1 - dc)
            + self.heights_m[r1, c1] * dr * dc
        )
        return float(val)

    def sample_building_foundation(self, poly_m: Polygon) -> tuple[float, float]:
        """Returns (ground_elevation_m, foundation_skirt_m) for a building footprint."""
        pts = list(poly_m.exterior.coords)
        cx, cy = poly_m.representative_point().x, poly_m.representative_point().y
        pts.append((cx, cy))
        elevs = [self.sample_xy(px, py) for px, py in pts]
        e_min = min(elevs)
        e_max = max(elevs)
        # Base placement at mean/median of footprint so building sits naturally;
        # foundation skirt extends below lowest corner + 0.6m margin so it never floats.
        ground_elev = float(np.mean(elevs))
        skirt = max(0.6, (ground_elev - e_min) + 0.6)
        return round(ground_elev, 2), round(skirt, 2)

    def to_dict(self, sat_texture_rel: str | None = None) -> dict[str, Any]:
        return {
            "bounds_m": {"min_x": self.min_x, "max_x": self.max_x, "min_y": self.min_y, "max_y": self.max_y},
            "source": self.source,
            "grid_shape": [self.rows, self.cols],
            "elevation_min_m": round(self.min_elev, 2),
            "elevation_max_m": round(self.max_elev, 2),
            "base_elevation_m": round(self.min_elev, 2),
            "satellite_texture": sat_texture_rel,
            "heights_m": [[round(float(v), 2) for v in row] for row in self.heights_m],
        }


_DEM_SESSION: requests.Session | None = None


def _get_dem_session() -> requests.Session:
    global _DEM_SESSION
    if _DEM_SESSION is None:
        sess = requests.Session()
        adapter = requests.adapters.HTTPAdapter(pool_connections=12, pool_maxsize=12)
        sess.mount("https://", adapter)
        sess.mount("http://", adapter)
        _DEM_SESSION = sess
    return _DEM_SESSION


def fetch_terrain_grid(
    bbox: TileBBox,
    proj: LocalProjector,
    grid_size: int = 80,
    *, cache_only: bool = False,
) -> TerrainGrid:
    """Downloads AWS Terrarium z=15 tiles, decodes heights, smooths on a padded tile canvas,
    and bilinearly samples exact metric (x, y) grid vertices so adjacent chunks have 0.00m seams."""
    # Exact WGS84 corners of the metric projection [min_x..max_x, min_y..max_y]
    corners_ll = [
        proj.m_to_latlon(proj.min_x, proj.min_y),
        proj.m_to_latlon(proj.max_x, proj.min_y),
        proj.m_to_latlon(proj.min_x, proj.max_y),
        proj.m_to_latlon(proj.max_x, proj.max_y),
    ]
    lats = [c[0] for c in corners_ll]
    lons = [c[1] for c in corners_ll]
    north_lat, south_lat = max(lats), min(lats)
    west_lon, east_lon = min(lons), max(lons)

    x0_f, y0_f = _latlon_to_tile_f(north_lat, west_lon, DEM_ZOOM)
    x1_f, y1_f = _latlon_to_tile_f(south_lat, east_lon, DEM_ZOOM)

    # Opening uses two radii of 6 px, followed by 15 px of blur and interpolation.
    pad_tiles = 28.0 / 256.0
    tx0 = int(math.floor(min(x0_f, x1_f) - pad_tiles))
    tx1 = int(math.floor(max(x0_f, x1_f) + pad_tiles))
    ty0 = int(math.floor(min(y0_f, y1_f) - pad_tiles))
    ty1 = int(math.floor(max(y0_f, y1_f) + pad_tiles))

    W = (tx1 - tx0 + 1) * 256
    H = (ty1 - ty0 + 1) * 256
    canvas = np.zeros((H, W, 3), dtype=np.uint8)
    coords = [(tx, ty) for tx in range(tx0, tx1 + 1) for ty in range(ty0, ty1 + 1)]
    sess = None if cache_only else _get_dem_session()
    if sess is not None and len(coords) > 1:
        def _load(xy: tuple[int, int]) -> tuple[int, int, np.ndarray]:
            tx, ty = xy
            return tx, ty, _fetch_terrarium_tile(DEM_ZOOM, tx, ty, sess)

        with concurrent.futures.ThreadPoolExecutor(max_workers=min(6, len(coords))) as ex:
            for tx, ty, tile in ex.map(_load, coords):
                ox, oy = (tx - tx0) * 256, (ty - ty0) * 256
                canvas[oy : oy + 256, ox : ox + 256] = tile
    else:
        for tx, ty in coords:
            tile = _fetch_terrarium_tile(DEM_ZOOM, tx, ty, sess)
            ox, oy = (tx - tx0) * 256, (ty - ty0) * 256
            canvas[oy : oy + 256, ox : ox + 256] = tile

    c64 = canvas.astype(np.float64)
    elev = (c64[:, :, 0] * 256.0 + c64[:, :, 1] + c64[:, :, 2] / 256.0) - 32768.0
    # Terrarium sometimes includes roofs and tree crowns. Opening removes small peaks,
    # then low-pass filtering attenuates remaining noise without a per-tile normalization.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
    opened = cv2.morphologyEx(elev.astype(np.float32), cv2.MORPH_OPEN, kernel)
    elev_smooth = cv2.GaussianBlur(opened, (31, 31), 6.8)

    # Vectorized exact metric grid -> WGS84 -> continuous canvas pixel -> bilinear sample
    xs = np.linspace(proj.min_x, proj.max_x, grid_size, dtype=np.float64)
    ys = np.linspace(proj.max_y, proj.min_y, grid_size, dtype=np.float64)
    gx, gy = np.meshgrid(xs, ys)
    lons_g, lats_g = proj._to_wgs.transform(gx + proj._ox, gy + proj._oy)

    n_zoom = 2.0 ** DEM_ZOOM
    lat_r = np.radians(lats_g)
    xf = (lons_g + 180.0) / 360.0 * n_zoom
    yf = (1.0 - np.arcsinh(np.tan(lat_r)) / math.pi) / 2.0 * n_zoom

    map_x = ((xf - tx0) * 256.0).astype(np.float32)
    map_y = ((yf - ty0) * 256.0).astype(np.float32)
    resized = cv2.remap(
        elev_smooth,
        map_x,
        map_y,
        interpolation=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_REPLICATE,
    )

    return TerrainGrid(
        heights_m=resized,
        min_x=proj.min_x,
        max_x=proj.max_x,
        min_y=proj.min_y,
        max_y=proj.max_y,
        source=f"aws_terrarium_z{DEM_ZOOM}",
    )
