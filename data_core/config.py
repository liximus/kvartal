from __future__ import annotations

import hashlib
import json
import math
import os
import sys
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pyproj import Transformer


def _default_root_dir() -> Path:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent.parent


def _user_data_dir() -> Path:
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    return base / "Kvartal"


_FROZEN = bool(getattr(sys, "frozen", False))
ROOT_DIR = Path(os.environ.get("MAP_ROOT_DIR") or _default_root_dir()).expanduser().resolve()
_DATA_BASE = _user_data_dir() if _FROZEN else ROOT_DIR
CACHE_DIR = Path(os.environ.get("MAP_CACHE_DIR") or (_DATA_BASE / "cache")).expanduser().resolve()
OUTPUT_DIR = Path(os.environ.get("MAP_OUTPUT_DIR") or (_DATA_BASE / "output")).expanduser().resolve()
SCHEMAS_DIR = ROOT_DIR / "schemas"

def offline() -> bool:
    """Raw layer builders may also run against a read-only local survey."""
    return os.environ.get("MAP_OFFLINE", "").lower() in {"1", "true", "yes"}


for _d in (CACHE_DIR, OUTPUT_DIR):
    _d.mkdir(parents=True, exist_ok=True)


@dataclass(frozen=True)
class TileBBox:
    """Geographic bounding box (WGS84) with local metric projection (UTM Zone 37N for Moscow)."""

    tile_id: str
    south: float
    west: float
    north: float
    east: float

    @property
    def center_lat(self) -> float:
        return (self.south + self.north) / 2.0

    @property
    def center_lon(self) -> float:
        return (self.west + self.east) / 2.0

    @property
    def as_list(self) -> list[float]:
        return [self.west, self.south, self.east, self.north]


# Expanded Koptevo + Mikhalkovo Park & Golovinsky Ponds (~1.19km x 1.25km):
# Covers Koptevo MCC, Mikhalkovo tram loop, residential quarters, AND the full Mikhalkovo Manor Park & ponds!
KOPTEVO_BBOX = TileBBox(
    tile_id="msk_koptevo_park",
    south=55.83620,
    west=37.50820,
    north=55.84760,
    east=37.52700,
)


def origin_id(lat: float, lon: float) -> str:
    return hashlib.sha1(f"{lat:.6f},{lon:.6f}".encode()).hexdigest()[:12]


def world_origin() -> TileBBox:
    custom = os.environ.get("MAP_ORIGIN", "").strip()
    if not custom:
        # Keep the existing metric grid and all saved coordinates unchanged.
        return KOPTEVO_BBOX
    lat, lon = (round(float(v), 6) for v in custom.split(","))
    if not (-79 < lat < 83 and -179.9 < lon < 179.9):
        raise ValueError("MAP_ORIGIN expects latitude,longitude inside the UTM zone range")
    key = origin_id(lat, lon)
    return TileBBox(key, lat-.001, lon-.001, lat+.001, lon+.001)


class LocalProjector:
    """Projects WGS84 (lat, lon) <-> local metric coordinates (x_east_m, y_north_m) centered on bbox."""

    def __init__(self, bbox: TileBBox) -> None:
        self.bbox = bbox
        # Auto-pick UTM zone from center longitude
        utm_zone = int(math.floor((bbox.center_lon + 180.0) / 6.0) + 1)
        epsg = 32600 + utm_zone if bbox.center_lat >= 0 else 32700 + utm_zone
        self.utm_epsg = f"EPSG:{epsg}"
        self._to_utm = Transformer.from_crs("EPSG:4326", self.utm_epsg, always_xy=True)
        self._to_wgs = Transformer.from_crs(self.utm_epsg, "EPSG:4326", always_xy=True)
        self._ox, self._oy = self._to_utm.transform(bbox.center_lon, bbox.center_lat)

        # UTM grid north is rotated relative to true north. Include all four corners.
        corners = [self.latlon_to_m(lat, lon) for lat in (bbox.south, bbox.north)
                   for lon in (bbox.west, bbox.east)]
        xs, ys = zip(*corners)
        self.min_x, self.max_x = min(xs), max(xs)
        self.min_y, self.max_y = min(ys), max(ys)

    def latlon_to_m(self, lat: float, lon: float) -> tuple[float, float]:
        ux, uy = self._to_utm.transform(lon, lat)
        return round(ux - self._ox, 3), round(uy - self._oy, 3)

    def m_to_latlon(self, x: float, y: float) -> tuple[float, float]:
        lon, lat = self._to_wgs.transform(x + self._ox, y + self._oy)
        return float(lat), float(lon)

    @property
    def bounds_m(self) -> dict[str, float]:
        return {
            "min_x": round(self.min_x, 2),
            "max_x": round(self.max_x, 2),
            "min_y": round(self.min_y, 2),
            "max_y": round(self.max_y, 2),
            "width_m": round(self.max_x - self.min_x, 2),
            "height_m": round(self.max_y - self.min_y, 2),
        }


def cache_path(namespace: str, key: str, ext: str = "json") -> Path:
    d = CACHE_DIR / namespace
    d.mkdir(parents=True, exist_ok=True)
    safe = hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]
    return d / f"{safe}.{ext}"


def read_json_cache(namespace: str, key: str) -> Any | None:
    p = cache_path(namespace, key, "json")
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def write_json_cache(namespace: str, key: str, data: Any) -> Path:
    p = cache_path(namespace, key, "json")
    tmp = p.with_suffix(f".json.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)
    return p


def read_bytes_cache(namespace: str, key: str, ext: str = "bin") -> bytes | None:
    p = cache_path(namespace, key, ext)
    if p.exists():
        return p.read_bytes()
    return None


def write_bytes_cache(namespace: str, key: str, data: bytes, ext: str = "bin") -> Path:
    p = cache_path(namespace, key, ext)
    tmp = p.with_suffix(f".{ext}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, p)
    return p
