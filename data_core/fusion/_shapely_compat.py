"""Compatibility shim exposing Shapely 2.x APIs on Shapely 1.8.x (Android/Chaquopy).

On desktop Shapely 2.x, ``patch_shapely()`` is a complete no-op so native
C-accelerated implementations remain untouched.
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Iterable
from typing import Any
import warnings

import numpy as np
import shapely
import shapely.ops
import shapely.prepared
import shapely.strtree
from shapely.geometry import CAP_STYLE, JOIN_STYLE, GeometryCollection, LineString, Point, Polygon
from shapely.geometry.base import BaseGeometry

_ORIG_STRTREE = shapely.strtree.STRtree
_ORIG_BUFFER = BaseGeometry.buffer

_CAP_STYLES = {"round": CAP_STYLE.round, "flat": CAP_STYLE.flat, "square": CAP_STYLE.square}
_JOIN_STYLES = {"round": JOIN_STYLE.round, "mitre": JOIN_STYLE.mitre, "miter": JOIN_STYLE.mitre, "bevel": JOIN_STYLE.bevel}


def _compat_buffer(self, distance, resolution=16, quad_segs=None, cap_style=1, join_style=1, mitre_limit=5.0, single_sided=False):
    if quad_segs is not None:
        resolution = quad_segs
    if isinstance(cap_style, str):
        cap_style = _CAP_STYLES[cap_style.lower()]
    if isinstance(join_style, str):
        join_style = _JOIN_STYLES[join_style.lower()]
    return _ORIG_BUFFER(
        self,
        distance,
        resolution=resolution,
        cap_style=cap_style,
        join_style=join_style,
        mitre_limit=mitre_limit,
        single_sided=single_sided,
    )


def _compat_offset_curve(self, distance, quad_segs=8, join_style="round", mitre_limit=5.0):
    if self is None or self.is_empty or not distance:
        return self
    if isinstance(join_style, str):
        join_style = _JOIN_STYLES[join_style.lower()]
    dist = float(distance)
    side = "left" if dist >= 0 else "right"
    res = self.parallel_offset(
        abs(dist),
        side,
        resolution=quad_segs,
        join_style=join_style,
        mitre_limit=mitre_limit,
    )
    return res if res is not None else LineString()

_PREDICATES = {
    None: None,
    "intersects": lambda a, b, d: a.intersects(b),
    "within": lambda a, b, d: a.within(b),
    "covers": lambda a, b, d: a.covers(b),
    "contains": lambda a, b, d: a.contains(b),
    "dwithin": lambda a, b, d: a.distance(b) <= (0.0 if d is None else d),
}

_PREP_CACHE_MAX = 64
_prep_cache: OrderedDict[int, tuple[BaseGeometry, Any]] = OrderedDict()


def _get_prepared(geom: BaseGeometry):
    gid = id(geom)
    entry = _prep_cache.get(gid)
    if entry is not None and entry[0] is geom:
        _prep_cache.move_to_end(gid)
        return entry[1]
    prep = shapely.prepared.prep(geom)
    _prep_cache[gid] = (geom, prep)
    _prep_cache.move_to_end(gid)
    while len(_prep_cache) > _PREP_CACHE_MAX:
        _prep_cache.popitem(last=False)
    return prep


class _IndexedGeomProxy:
    """Wrapper ensuring unique ``id()`` entries in Shapely 1.8 STRtree."""

    __slots__ = ("index", "geom")

    def __init__(self, index: int, geom: BaseGeometry):
        self.index = index
        self.geom = geom


class CompatSTRtree:
    """Shapely 2.x-compatible index-returning ``STRtree`` without ``libffi`` callbacks.

    On Shapely 2.x (desktop), delegates to native C ``STRtree``.
    On Shapely 1.8.x (Android/Chaquopy), uses a vectorized NumPy bounding-box index
    because Shapely 1.8's ``STRtree.query()`` / ``STRtree.nearest()`` invoke
    ``ctypes.CFUNCTYPE`` callbacks, which trigger ``SIGSEGV (SEGV_ACCERR)`` under
    Android Scudo W^X when ``libffi`` allocates trampolines in non-executable memory.
    """

    def __init__(self, geoms: Iterable[BaseGeometry]):
        self._geoms: list[BaseGeometry] = list(geoms)
        self._is_v2 = int(shapely.__version__.split(".")[0]) >= 2
        if self._is_v2:
            self._id_to_indices: dict[int, list[int]] = {}
            unique_geoms: list[BaseGeometry] = []
            for idx, g in enumerate(self._geoms):
                if g is None:
                    continue
                gid = id(g)
                bucket = self._id_to_indices.get(gid)
                if bucket is None:
                    self._id_to_indices[gid] = [idx]
                    unique_geoms.append(g)
                else:
                    bucket.append(idx)
            self._unique_geoms = unique_geoms
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                self._raw = _ORIG_STRTREE(unique_geoms) if unique_geoms else None
        else:
            valid_idx: list[int] = []
            minx: list[float] = []
            miny: list[float] = []
            maxx: list[float] = []
            maxy: list[float] = []
            for idx, g in enumerate(self._geoms):
                if g is None or g.is_empty:
                    continue
                b = g.bounds
                if len(b) == 4:
                    valid_idx.append(idx)
                    minx.append(b[0])
                    miny.append(b[1])
                    maxx.append(b[2])
                    maxy.append(b[3])
            self._valid_idx = np.asarray(valid_idx, dtype=np.int64)
            self._minx = np.asarray(minx, dtype=np.float64)
            self._miny = np.asarray(miny, dtype=np.float64)
            self._maxx = np.asarray(maxx, dtype=np.float64)
            self._maxy = np.asarray(maxy, dtype=np.float64)
            self._raw = None

    def _raw_candidates(self, geom: BaseGeometry) -> list[int]:
        if geom is None or geom.is_empty:
            return []
        if self._is_v2:
            if self._raw is None:
                return []
            hits = self._raw.query(geom)
            indices: list[int] = []
            seen: set[int] = set()
            for h in hits:
                g = self._unique_geoms[int(h)]
                for orig_idx in self._id_to_indices.get(id(g), ()):
                    if orig_idx not in seen:
                        seen.add(orig_idx)
                        indices.append(orig_idx)
            indices.sort()
            return indices
        if len(self._valid_idx) == 0:
            return []
        qx0, qy0, qx1, qy1 = geom.bounds
        mask = (
            (self._minx <= qx1)
            & (self._maxx >= qx0)
            & (self._miny <= qy1)
            & (self._maxy >= qy0)
        )
        return self._valid_idx[mask].tolist()

    def _query_one(
        self,
        geom: BaseGeometry,
        predicate: str | None = None,
        distance: float | None = None,
    ) -> np.ndarray:
        if geom is None or geom.is_empty:
            return np.empty(0, dtype=np.int64)
        if predicate not in _PREDICATES:
            raise ValueError(f"Unsupported predicate: {predicate!r}")
        pred_fn = _PREDICATES[predicate]
        if predicate == "dwithin":
            dist = 0.0 if distance is None else float(distance)
            if self._is_v2:
                candidates = self._raw_candidates(geom.buffer(dist, quad_segs=2))
            else:
                if len(self._valid_idx) == 0:
                    return np.empty(0, dtype=np.int64)
                qx0, qy0, qx1, qy1 = geom.bounds
                mask = (
                    (self._minx <= qx1 + dist)
                    & (self._maxx >= qx0 - dist)
                    & (self._miny <= qy1 + dist)
                    & (self._maxy >= qy0 - dist)
                )
                candidates = self._valid_idx[mask].tolist()
        else:
            dist = distance
            candidates = self._raw_candidates(geom)
        if pred_fn is None:
            return np.asarray(candidates, dtype=np.int64)
        matched = [idx for idx in candidates if pred_fn(geom, self._geoms[idx], dist)]
        return np.asarray(matched, dtype=np.int64)

    def query(
        self,
        geometry: BaseGeometry | Iterable[BaseGeometry] | np.ndarray,
        predicate: str | None = None,
        distance: float | None = None,
    ) -> np.ndarray:
        if isinstance(geometry, BaseGeometry):
            return self._query_one(geometry, predicate=predicate, distance=distance)

        seq = list(geometry)
        in_idx: list[int] = []
        tree_idx: list[int] = []
        for i, geom in enumerate(seq):
            if geom is None or (isinstance(geom, BaseGeometry) and geom.is_empty):
                continue
            hits = self._query_one(geom, predicate=predicate, distance=distance)
            if len(hits):
                in_idx.extend([i] * len(hits))
                tree_idx.extend(hits.tolist())
        if not in_idx:
            return np.empty((2, 0), dtype=np.int64)
        return np.asarray([in_idx, tree_idx], dtype=np.int64)

    def nearest(self, geometry: BaseGeometry) -> int:
        if self._is_v2:
            if self._raw is None or not self._unique_geoms:
                raise ValueError("STRtree is empty")
            u_idx = int(self._raw.nearest(geometry))
            g = self._unique_geoms[u_idx]
            return self._id_to_indices[id(g)][0]
        if len(self._valid_idx) == 0:
            raise ValueError("STRtree is empty")
        qx0, qy0, qx1, qy1 = geometry.bounds
        # Fast exact bbox lower-bound distance to prune distant candidates
        dx = np.maximum(np.maximum(self._minx - qx1, qx0 - self._maxx), 0.0)
        dy = np.maximum(np.maximum(self._miny - qy1, qy0 - self._maxy), 0.0)
        bbox_d2 = dx * dx + dy * dy
        order = np.argsort(bbox_d2)
        best_idx = int(self._valid_idx[order[0]])
        best_dist = float("inf")
        for pos in order:
            if float(bbox_d2[pos]) > best_dist * best_dist:
                break
            idx = int(self._valid_idx[pos])
            d = geometry.distance(self._geoms[idx])
            if d < best_dist:
                best_dist = d
                best_idx = idx
                if d == 0.0:
                    return best_idx
        return best_idx


def prepare(geom: Any) -> None:
    if isinstance(geom, BaseGeometry) and not geom.is_empty:
        _get_prepared(geom)


def set_precision(geom: BaseGeometry, grid_size: float) -> BaseGeometry:
    if geom is None or geom.is_empty or not grid_size:
        return geom
    step = float(grid_size)

    def _round(x, y, z=None):
        rx = np.round(np.asarray(x, dtype=np.float64) / step) * step
        ry = np.round(np.asarray(y, dtype=np.float64) / step) * step
        if np.ndim(x) == 0:
            rx = float(rx)
            ry = float(ry)
        if z is None:
            return (rx, ry)
        rz = np.round(np.asarray(z, dtype=np.float64) / step) * step
        if np.ndim(z) == 0:
            rz = float(rz)
        return (rx, ry, rz)

    try:
        return shapely.ops.transform(_round, geom)
    except Exception:
        return geom


def get_parts(geom: BaseGeometry) -> list[BaseGeometry]:
    if geom is None or geom.is_empty:
        return []
    parts: list[BaseGeometry] = []
    stack = [geom]
    while stack:
        item = stack.pop(0)
        if item is None or item.is_empty:
            continue
        sub = getattr(item, "geoms", None)
        if sub is not None:
            stack = list(sub) + stack
        else:
            parts.append(item)
    return parts


def union_all(geoms: Iterable[BaseGeometry]) -> BaseGeometry:
    items = [g for g in geoms if g is not None and not g.is_empty]
    if not items:
        return GeometryCollection()
    return shapely.ops.unary_union(items)


def points(coords: Any) -> np.ndarray:
    arr = np.asarray(coords, dtype=np.float64)
    if arr.ndim == 1:
        return np.asarray(Point(float(arr[0]), float(arr[1])), dtype=object)
    shape = arr.shape[:-1]
    flat = arr.reshape(-1, arr.shape[-1])
    out = np.empty(len(flat), dtype=object)
    for i, c in enumerate(flat):
        out[i] = Point(float(c[0]), float(c[1]))
    return out.reshape(shape)


def polygons(rings: Any) -> np.ndarray:
    arr = np.asarray(rings, dtype=np.float64)
    if arr.ndim == 2:
        return np.asarray(Polygon(arr), dtype=object)
    out = np.empty(len(arr), dtype=object)
    for i, ring in enumerate(arr):
        out[i] = Polygon(ring)
    return out


def covers(a: BaseGeometry, b: Any):
    if isinstance(b, BaseGeometry):
        return bool(_get_prepared(a).covers(b))
    arr = np.asarray(b, dtype=object)
    prep = _get_prepared(a)
    out = np.empty(arr.size, dtype=bool)
    for i, g in enumerate(arr.flat):
        out[i] = bool(prep.covers(g)) if g is not None else False
    return out.reshape(arr.shape)


def intersects(a: BaseGeometry, b: Any):
    if isinstance(b, BaseGeometry):
        return bool(_get_prepared(a).intersects(b))
    arr = np.asarray(b, dtype=object)
    prep = _get_prepared(a)
    out = np.empty(arr.size, dtype=bool)
    for i, g in enumerate(arr.flat):
        out[i] = bool(prep.intersects(g)) if g is not None else False
    return out.reshape(arr.shape)


def difference(a: Any, b: Any):
    if isinstance(a, BaseGeometry) and isinstance(b, BaseGeometry):
        return a.difference(b)
    if isinstance(a, BaseGeometry):
        arr = np.asarray(b, dtype=object)
        out = np.empty(arr.size, dtype=object)
        for i, g in enumerate(arr.flat):
            out[i] = a.difference(g) if g is not None else None
        return out.reshape(arr.shape)
    arr = np.asarray(a, dtype=object)
    out = np.empty(arr.size, dtype=object)
    for i, g in enumerate(arr.flat):
        out[i] = g.difference(b) if g is not None else None
    return out.reshape(arr.shape)


def intersection(a: Any, b: Any):
    if isinstance(a, BaseGeometry) and isinstance(b, BaseGeometry):
        return a.intersection(b)
    if isinstance(a, BaseGeometry):
        arr = np.asarray(b, dtype=object)
        out = np.empty(arr.size, dtype=object)
        for i, g in enumerate(arr.flat):
            out[i] = a.intersection(g) if g is not None else None
        return out.reshape(arr.shape)
    arr = np.asarray(a, dtype=object)
    out = np.empty(arr.size, dtype=object)
    for i, g in enumerate(arr.flat):
        out[i] = g.intersection(b) if g is not None else None
    return out.reshape(arr.shape)


def contains_xy(geom: BaseGeometry, x: Any, y: Any):
    if geom is None or geom.is_empty:
        if np.ndim(x) == 0:
            return False
        return np.zeros(np.shape(x), dtype=bool)
    prep = _get_prepared(geom)
    if np.ndim(x) == 0 and np.ndim(y) == 0:
        return bool(prep.contains(Point(float(x), float(y))))
    xa = np.asarray(x, dtype=np.float64)
    ya = np.asarray(y, dtype=np.float64)
    out = np.empty(xa.size, dtype=bool)
    for i, (xi, yi) in enumerate(zip(xa.flat, ya.flat)):
        out[i] = bool(prep.contains(Point(float(xi), float(yi))))
    return out.reshape(xa.shape)


def distance(a: Any, b: BaseGeometry):
    if isinstance(a, BaseGeometry):
        return float(a.distance(b))
    arr = np.asarray(a, dtype=object)
    out = np.empty(arr.size, dtype=np.float64)
    for i, g in enumerate(arr.flat):
        out[i] = float(g.distance(b)) if g is not None else float("nan")
    return out.reshape(arr.shape)


def get_coordinates(geoms: Any) -> np.ndarray:
    if isinstance(geoms, BaseGeometry):
        seq = [geoms]
    else:
        seq = list(geoms)
    rows: list[tuple[float, float]] = []
    for g in seq:
        if g is None or g.is_empty:
            continue
        for part in get_parts(g):
            ext = getattr(part, "exterior", None)
            if ext is not None:
                rows.extend((float(c[0]), float(c[1])) for c in ext.coords)
                for interior in getattr(part, "interiors", ()):
                    rows.extend((float(c[0]), float(c[1])) for c in interior.coords)
            else:
                rows.extend((float(c[0]), float(c[1])) for c in part.coords)
    if not rows:
        return np.empty((0, 2), dtype=np.float64)
    return np.asarray(rows, dtype=np.float64)


def constrained_delaunay_triangles(surface: BaseGeometry) -> GeometryCollection:
    if surface is None or surface.is_empty:
        return GeometryCollection()
    prep = _get_prepared(surface)
    tris: list[BaseGeometry] = []
    for t in shapely.ops.triangulate(surface):
        if prep.covers(t):
            tris.append(t)
        elif prep.intersects(t):
            clipped = t.intersection(surface)
            for part in get_parts(clipped):
                if getattr(part, "geom_type", None) != "Polygon" or part.is_empty:
                    continue
                coords = list(part.exterior.coords)
                if len(coords) == 4 and not part.interiors:
                    tris.append(part)
                else:
                    p_prep = shapely.prepared.prep(part)
                    for sub in shapely.ops.triangulate(part):
                        if p_prep.covers(sub) or p_prep.contains(sub.representative_point()):
                            tris.append(sub)
    return GeometryCollection(tris)


def _disable_geos_callbacks() -> None:
    """Disable Shapely 1.8 ctypes.CFUNCTYPE GEOS notice/error callbacks.

    On Android (arm64 Scudo W^X), libffi allocates CFUNCTYPE trampolines in
    non-executable heap memory ([anon:scudo:primary]). Calling them from libgeos
    raises SIGSEGV (SEGV_ACCERR: trying to execute non-executable memory).
    """
    try:
        import ctypes
        import shapely.geos as _geos
        from shapely.ctypes_declarations import EXCEPTION_HANDLER_FUNCTYPE

        null_cb = EXCEPTION_HANDLER_FUNCTYPE(0)
        _geos.error_h = null_cb
        _geos.notice_h = null_cb
        lgeos = getattr(_geos, "lgeos", None)
        handle = getattr(lgeos, "geos_handle", None)
        dll = getattr(lgeos, "_lgeos", None)
        if handle and dll is not None:
            for fn_name in ("GEOSContext_setNoticeHandler_r", "GEOSContext_setErrorHandler_r"):
                fn = getattr(dll, fn_name, None)
                if fn is not None:
                    fn.argtypes = [ctypes.c_void_p, EXCEPTION_HANDLER_FUNCTYPE]
                    fn.restype = ctypes.c_void_p
                    fn(handle, null_cb)
        # Also wrap initGEOS_r so worker threads (threading.local) never register notice_h/error_h
        if dll is not None and hasattr(dll, "initGEOS_r"):
            orig_init = dll.initGEOS_r
            def _safe_init(notice, err):
                return orig_init(null_cb, null_cb)
            dll.initGEOS_r = _safe_init
    except Exception:
        pass


def patch_shapely(force: bool = False) -> bool:
    """Patch ``shapely`` with Shapely 2.x APIs when running on Shapely 1.x.

    Returns ``True`` if patched, ``False`` if skipped (native Shapely 2.x).
    """
    major = int(shapely.__version__.split(".")[0])
    if major >= 2 and not force:
        return False

    if major < 2:
        _disable_geos_callbacks()

    shapely.STRtree = CompatSTRtree
    shapely.strtree.STRtree = CompatSTRtree
    shapely.prepare = prepare
    shapely.set_precision = set_precision
    shapely.get_parts = get_parts
    shapely.union_all = union_all
    shapely.points = points
    shapely.polygons = polygons
    shapely.covers = covers
    shapely.intersects = intersects
    shapely.difference = difference
    shapely.intersection = intersection
    shapely.contains_xy = contains_xy
    shapely.distance = distance
    shapely.get_coordinates = get_coordinates
    shapely.constrained_delaunay_triangles = constrained_delaunay_triangles
    BaseGeometry.buffer = _compat_buffer
    LineString.offset_curve = _compat_offset_curve
    shapely.offset_curve = _compat_offset_curve
    return True
