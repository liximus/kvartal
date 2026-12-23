from __future__ import annotations

import collections
import concurrent.futures
import functools
import json
import math
import re
import threading
import time
from typing import Any

import numpy as np
import requests
from shapely import STRtree
from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.ops import polygonize, unary_union

from data_core.config import (
    CACHE_DIR,
    LocalProjector,
    offline,
    TileBBox,
    read_json_cache,
    write_json_cache,
)
from data_core.fusion.archetypes import sanitize_osm_building_tags

ROAD_DEFAULT_WIDTH: dict[str, float] = {
    "motorway": 16.0,
    "motorway_link": 8.0,
    "trunk": 14.0,
    "trunk_link": 7.5,
    "primary": 12.0,
    "primary_link": 7.0,
    "secondary": 10.5,
    "secondary_link": 6.5,
    "tertiary": 8.0,
    "tertiary_link": 6.0,
    "residential": 6.5,
    "unclassified": 5.8,
    "road": 5.5,
    "service": 4.2,
    "living_street": 4.5,
    "footway": 2.2,
    "path": 1.6,
    "bridleway": 2.0,
    "corridor": 2.0,
    "pedestrian": 4.0,
    "cycleway": 2.0,
    "steps": 2.4,
    "track": 3.2,
}

WATERWAY_DEFAULT_WIDTH: dict[str, float] = {
    "river": 9.0,
    "canal": 5.0,
    "stream": 2.2,
    "brook": 1.5,
    "drain": 1.6,
    "ditch": 1.3,
}


@functools.lru_cache(maxsize=1)
def _extract_bounds(folder):
    # Old snapshots used a tight bbox. Discover them by their public bounds header so
    # a different padding / projector version doesn't force a full re-download.
    out = []
    for path in sorted(folder.glob("*.json")):
        try:
            with path.open(encoding="utf-8") as f:
                m = re.search(r'"bounds"\s*:\s*(\{[^}]+\})', f.read(2048))
            if m:
                b = json.loads(m.group(1))
                out.append((b["minlon"], b["minlat"], b["maxlon"], b["maxlat"], path))
        except (OSError, KeyError, ValueError):
            continue
    return out


@functools.lru_cache(maxsize=8)
def _local_elements(path, mtime):
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("elements", [])
    except (OSError, ValueError):
        return []


def _expand_local(raw, bbox):
    """Stitch nearby ways/nodes into the narrow v0.6 extracts before clipping."""
    w, s, e, n = bbox.west-.0019, bbox.south-.0011, bbox.east+.0019, bbox.north+.0011
    merged = {(a["type"], a["id"]): a for a in raw["elements"]}
    for x0, y0, x1, y1, path in _extract_bounds(CACHE_DIR / "osm"):
        if x1 < w or x0 > e or y1 < s or y0 > n:
            continue
        if abs(x0-bbox.west)+abs(y0-bbox.south)+abs(x1-bbox.east)+abs(y1-bbox.north) < 1e-5:
            continue
        els = _local_elements(path, path.stat().st_mtime_ns)
        nodes = {a["id"]: a for a in els if a["type"] == "node"}
        vicinity = {i for i, a in nodes.items() if w <= a["lon"] <= e and s <= a["lat"] <= n}
        local_ways = set()
        for a in els:
            if a["type"] == "way" and not vicinity.isdisjoint(a.get("nodes", [])):
                local_ways.add(a["id"])
                merged.setdefault(("way", a["id"]), a)
        for a in els:
            if a["type"] == "relation" and a.get("tags", {}).get("type") == "multipolygon":
                members = {m["ref"] for m in a.get("members", []) if m["type"] == "way"}
                if not members.isdisjoint(local_ways):
                    merged.setdefault(("relation", a["id"]), a)
                    local_ways.update(members)
        for a in els:
            if a["type"] == "way" and a["id"] in local_ways:
                merged.setdefault(("way", a["id"]), a)
                vicinity.update(a.get("nodes", []))
        for nid in sorted(vicinity):
            if nid in nodes:
                merged.setdefault(("node", nid), nodes[nid])
    return {**raw, "elements": list(merged.values())}


_OSM_SESSION: requests.Session | None = None
_OSM_MEM_LOCK = threading.Lock()
_OSM_MEM_CACHE: collections.OrderedDict[str, dict[str, Any]] = collections.OrderedDict()
_OSM_MEM_MAX = 16
_CHUNK_OSM_MEM_CACHE: collections.OrderedDict[tuple[float, float, float, float], list[dict[str, Any]]] = collections.OrderedDict()
_CHUNK_OSM_MEM_MAX = 32
_OSM_FETCH_LOCKS_GUARD = threading.Lock()
_OSM_FETCH_LOCKS: dict[str, threading.Lock] = {}
_DENSE_MACRO_KEYS: set[str] = set()


def _get_osm_fetch_lock(key: str) -> threading.Lock:
    with _OSM_FETCH_LOCKS_GUARD:
        lock = _OSM_FETCH_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _OSM_FETCH_LOCKS[key] = lock
        return lock


def _mem_get(key: str) -> dict[str, Any] | None:
    with _OSM_MEM_LOCK:
        val = _OSM_MEM_CACHE.get(key)
        if val is not None:
            _OSM_MEM_CACHE.move_to_end(key)
        return val


def _mem_put(key: str, data: dict[str, Any]) -> None:
    with _OSM_MEM_LOCK:
        _OSM_MEM_CACHE[key] = data
        _OSM_MEM_CACHE.move_to_end(key)
        while len(_OSM_MEM_CACHE) > _OSM_MEM_MAX:
            _OSM_MEM_CACHE.popitem(last=False)


def _chunk_bbox_key(w: float, s: float, e: float, n: float) -> tuple[float, float, float, float]:
    return (round(w, 5), round(s, 5), round(e, 5), round(n, 5))


def _chunk_mem_put(w: float, s: float, e: float, n: float, elements: list[dict[str, Any]]) -> None:
    k = _chunk_bbox_key(w, s, e, n)
    with _OSM_MEM_LOCK:
        _CHUNK_OSM_MEM_CACHE[k] = elements
        _CHUNK_OSM_MEM_CACHE.move_to_end(k)
        while len(_CHUNK_OSM_MEM_CACHE) > _CHUNK_OSM_MEM_MAX:
            _CHUNK_OSM_MEM_CACHE.popitem(last=False)


def get_cached_osm_elements(w: float, s: float, e: float, n: float) -> list[dict[str, Any]] | None:
    """Fast RAM lookup of OSM elements covering a chunk bbox (supports 2x2 macro-tiles)."""
    k = _chunk_bbox_key(w, s, e, n)
    with _OSM_MEM_LOCK:
        hit = _CHUNK_OSM_MEM_CACHE.get(k)
        if hit is not None:
            _CHUNK_OSM_MEM_CACHE.move_to_end(k)
            return hit
        for data in reversed(_OSM_MEM_CACHE.values()):
            mb = data.get("_macro_bounds")
            if mb and mb[0] <= w and mb[1] <= s and mb[2] >= e and mb[3] >= n:
                sliced = _slice_osm_elements(data, w - 0.0035, s - 0.0020, e + 0.0035, n + 0.0020)
                _CHUNK_OSM_MEM_CACHE[k] = sliced
                _CHUNK_OSM_MEM_CACHE.move_to_end(k)
                while len(_CHUNK_OSM_MEM_CACHE) > _CHUNK_OSM_MEM_MAX:
                    _CHUNK_OSM_MEM_CACHE.popitem(last=False)
                return sliced
    return None


def find_disk_macro_elements(w: float, s: float, e: float, n: float) -> list[dict[str, Any]] | None:
    """Fallback disk lookup when a chunk was built from a 2x2 macro-tile before a server restart."""
    qw, qs, qe, qn = w - 0.0035, s - 0.0020, e + 0.0035, n + 0.0020
    for x0, y0, x1, y1, path in _extract_bounds(CACHE_DIR / "osm"):
        if x0 <= w + 1e-4 and y0 <= s + 1e-4 and x1 >= e - 1e-4 and y1 >= n - 1e-4:
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(raw, dict) and isinstance(raw.get("elements"), list):
                raw["_macro_bounds"] = (x0, y0, x1, y1)
                _mem_put(path.stem, raw)
                sliced = _slice_osm_elements(raw, qw, qs, qe, qn)
                _chunk_mem_put(w, s, e, n, sliced)
                return sliced
    return None


def _slice_osm_elements(
    raw: dict[str, Any],
    q_west: float,
    q_south: float,
    q_east: float,
    q_north: float,
) -> list[dict[str, Any]]:
    """Extracts the subset of OSM elements overlapping [q_west..q_east] x [q_south..q_north],
    preserving full ways and multipolygon relation members just like OSM API v0.6 /map."""
    els = raw.get("elements") or []
    nodes: dict[int, dict[str, Any]] = {}
    in_box_nids: set[int] = set()
    ways: dict[int, dict[str, Any]] = {}
    rels: list[dict[str, Any]] = []

    for e in els:
        et = e.get("type")
        if et == "node":
            nid = e["id"]
            nodes[nid] = e
            lat = e.get("lat")
            lon = e.get("lon")
            if lat is not None and lon is not None and q_south <= lat <= q_north and q_west <= lon <= q_east:
                in_box_nids.add(nid)
        elif et == "way":
            ways[e["id"]] = e
        elif et == "relation":
            rels.append(e)

    kept_nids = set(in_box_nids)
    kept_wids: set[int] = set()
    for wid, w in ways.items():
        wnodes = w.get("nodes")
        if wnodes and not in_box_nids.isdisjoint(wnodes):
            kept_wids.add(wid)
            kept_nids.update(wnodes)

    kept_rels: list[dict[str, Any]] = []
    extra_wids: set[int] = set()
    for r in rels:
        members = r.get("members") or []
        hit = False
        for m in members:
            mt = m.get("type")
            ref = m.get("ref")
            if (mt == "way" and ref in kept_wids) or (mt == "node" and ref in kept_nids):
                hit = True
                break
        if hit:
            kept_rels.append(r)
            if (r.get("tags") or {}).get("type") == "multipolygon":
                for m in members:
                    if m.get("type") == "way":
                        ref = m.get("ref")
                        if ref in ways and ref not in kept_wids:
                            extra_wids.add(ref)

    if extra_wids:
        kept_wids.update(extra_wids)
        for wid in extra_wids:
            kept_nids.update(ways[wid].get("nodes") or ())

    out: list[dict[str, Any]] = [nodes[nid] for nid in kept_nids if nid in nodes]
    out.extend(ways[wid] for wid in kept_wids)
    out.extend(kept_rels)
    return out


def _macro_bbox_for_proj(proj: LocalProjector | None) -> tuple[float, float, float, float, str] | None:
    """Computes the 2x2 chunk macro-tile padded WGS84 bbox when proj is a ChunkProjector."""
    if proj is None or not (hasattr(proj, "cx") and hasattr(proj, "cy") and hasattr(proj, "chunk_size_m")):
        return None
    mx = proj.cx // 2
    my = proj.cy // 2
    s = float(proj.chunk_size_m)
    half = s * 0.5
    min_x = (2 * mx) * s - half
    max_x = (2 * mx + 1) * s + half
    min_y = (2 * my) * s - half
    max_y = (2 * my + 1) * s + half
    lats, lons = zip(*(proj.m_to_latlon(x, y) for x in (min_x, max_x) for y in (min_y, max_y)))
    pad_lat = 0.00215
    pad_lon = 0.00375
    mw = round(min(lons) - pad_lon, 5)
    ms = round(min(lats) - pad_lat, 5)
    me = round(max(lons) + pad_lon, 5)
    mn = round(max(lats) + pad_lat, 5)
    key = f"osm_v06m2_{mw:.5f}_{ms:.5f}_{me:.5f}_{mn:.5f}"
    return mw, ms, me, mn, key


def _download_osm_bbox(
    q_west: float,
    q_south: float,
    q_east: float,
    q_north: float,
    tile_id: str,
    *,
    allow_400_fallback: bool = False,
) -> dict[str, Any] | None:
    url = (
        "https://api.openstreetmap.org/api/0.6/map.json"
        f"?bbox={q_west:.6f},{q_south:.6f},{q_east:.6f},{q_north:.6f}"
    )
    t0 = time.time()
    sess = _get_osm_session()
    r = None
    for attempt in range(2):
        try:
            r = sess.get(url, timeout=(8, 20))
            if allow_400_fallback and r.status_code == 400:
                return None
            if r.status_code in (429, 502, 503, 504) and attempt == 0:
                time.sleep(1.5)
                continue
            r.raise_for_status()
            break
        except requests.RequestException:
            if attempt == 0:
                time.sleep(1.5)
                continue
            raise
    assert r is not None
    data = r.json()
    if not isinstance(data, dict) or not isinstance(data.get("elements"), list):
        raise ValueError(f"Invalid OSM map response for {tile_id}")
    data["_meta"] = {"source": "osm_api_v06", "fetch_s": round(time.time() - t0, 2), "bytes": len(r.content)}
    return data


def _get_osm_session() -> requests.Session:
    global _OSM_SESSION
    if _OSM_SESSION is None:
        sess = requests.Session()
        adapter = requests.adapters.HTTPAdapter(pool_connections=8, pool_maxsize=8)
        sess.mount("https://", adapter)
        sess.mount("http://", adapter)
        sess.headers.update({"User-Agent": "3d-map-core/0.1 (research)"})
        _OSM_SESSION = sess
    return _OSM_SESSION


def fetch_osm_raw(bbox: TileBBox, proj: LocalProjector | None = None) -> dict[str, Any]:
    """Fetches OSM elements for bbox via official OSM API v0.6 with disk + RAM cache.
    Uses 2x2 chunk macro-tiles when possible to cut OSM API requests by ~4x during travel,
    automatically falling back to single-chunk queries in ultra-dense downtown areas (>50k nodes)."""
    pad_lat = 0.0020
    pad_lon = 0.0035
    q_west = bbox.west - pad_lon
    q_south = bbox.south - pad_lat
    q_east = bbox.east + pad_lon
    q_north = bbox.north + pad_lat

    cache_key = f"osm_v06p_{q_west:.5f}_{q_south:.5f}_{q_east:.5f}_{q_north:.5f}"
    mem_hit = _mem_get(cache_key)
    if mem_hit is not None:
        _chunk_mem_put(bbox.west, bbox.south, bbox.east, bbox.north, mem_hit["elements"])
        return mem_hit

    cached = read_json_cache("osm", cache_key)
    if isinstance(cached, dict) and isinstance(cached.get("elements"), list):
        _mem_put(cache_key, cached)
        _chunk_mem_put(bbox.west, bbox.south, bbox.east, bbox.north, cached["elements"])
        return cached

    old_key = f"osm_v06_{bbox.west:.5f}_{bbox.south:.5f}_{bbox.east:.5f}_{bbox.north:.5f}"
    legacy = read_json_cache("osm", old_key)
    if isinstance(legacy, dict) and isinstance(legacy.get("elements"), list):
        expanded = _expand_local(legacy, bbox)
        _chunk_mem_put(bbox.west, bbox.south, bbox.east, bbox.north, expanded["elements"])
        return expanded

    # Try 2x2 chunk macro-tile (covers 4 chunks in 1 OSM HTTP request!)
    macro = _macro_bbox_for_proj(proj)
    if macro is not None:
        mw, ms, me, mn, macro_key = macro
        if macro_key not in _DENSE_MACRO_KEYS:
            with _get_osm_fetch_lock(macro_key):
                macro_data = _mem_get(macro_key)
                if macro_data is None:
                    macro_cached = read_json_cache("osm", macro_key)
                    if isinstance(macro_cached, dict) and isinstance(macro_cached.get("elements"), list):
                        macro_cached["_macro_bounds"] = (mw, ms, me, mn)
                        _mem_put(macro_key, macro_cached)
                        macro_data = macro_cached
                if macro_data is None and not offline() and macro_key not in _DENSE_MACRO_KEYS:
                    downloaded = _download_osm_bbox(mw, ms, me, mn, bbox.tile_id, allow_400_fallback=True)
                    if downloaded is None:
                        _DENSE_MACRO_KEYS.add(macro_key)
                    else:
                        write_json_cache("osm", macro_key, downloaded)
                        downloaded["_macro_bounds"] = (mw, ms, me, mn)
                        _mem_put(macro_key, downloaded)
                        macro_data = downloaded
                if macro_data is not None:
                    sliced_els = _slice_osm_elements(macro_data, q_west, q_south, q_east, q_north)
                    _chunk_mem_put(bbox.west, bbox.south, bbox.east, bbox.north, sliced_els)
                    return {"elements": sliced_els, "_meta": macro_data.get("_meta", {})}

    if offline():
        raise FileNotFoundError(f"No cached OSM extract for {bbox.tile_id}")

    with _get_osm_fetch_lock(cache_key):
        cached = read_json_cache("osm", cache_key)
        if isinstance(cached, dict) and isinstance(cached.get("elements"), list):
            _mem_put(cache_key, cached)
            _chunk_mem_put(bbox.west, bbox.south, bbox.east, bbox.north, cached["elements"])
            return cached
        data = _download_osm_bbox(q_west, q_south, q_east, q_north, bbox.tile_id, allow_400_fallback=False)
        assert data is not None
        write_json_cache("osm", cache_key, data)
        _mem_put(cache_key, data)
        _chunk_mem_put(bbox.west, bbox.south, bbox.east, bbox.north, data["elements"])
        return data


def _parse_float(val: Any) -> float | None:
    """Parse a single finite length. Never glue digits from an unsupported unit together."""
    if val is None:
        return None
    s = str(val).strip().lower().replace(",", ".").replace("−", "-")
    m = re.fullmatch(r"(?:~|около)?\s*(-?\d+(?:\.\d+)?)\s*(m|м|metres?|meters?|метр(?:а|ов)?|см|cm|mm|мм|ft|feet|'|′)?\s*(?:(\d{1,2})[″\"])?", s)
    if not m:
        return None
    num, unit, inches = m.groups()
    scale = {"cm": .01, "см": .01, "mm": .001, "мм": .001, "ft": .3048,
             "feet": .3048, "'": .3048, "′": .3048}.get(unit, 1.)
    if inches and (scale != .3048 or int(inches) >= 12):
        return None
    result = float(num) * scale + int(inches or 0) * .0254
    return result if math.isfinite(result) else None


def _parse_int(val: Any) -> int | None:
    f = _parse_float(val)
    return int(round(f)) if f is not None else None


def road_dimensions(tags: dict) -> tuple[int | None, float]:
    """Resolve the same usable width for a road, its ramp and its bridge."""
    hw = tags["highway"]
    def count(key):
        value = _parse_float(tags.get(key))
        return int(value) if value and value.is_integer() and 1 <= value <= 16 else None
    lanes = count('lanes')
    if not lanes:
        f, b = count('lanes:forward'), count('lanes:backward')
        if f and b:
            total = f+b+(count('lanes:both_ways') or 0)
            lanes = total if total <= 16 else None
        elif tags.get('oneway') in ('yes','1','true','-1'):
            lanes = b if tags.get('oneway') == '-1' else f
    # Width of the vehicle lanes excluding the pavement takes precedence
    # over a measurement of the entire structure including both footpaths.
    measured = _parse_float(tags.get('width:carriageway'))
    lane_widths = [_parse_float(item) for item in str(tags.get('width:lanes') or '').split('|')]
    if (1 <= len(lane_widths) <= 16 and (not lanes or len(lane_widths) == lanes)
            and all(w and 1.8 <= w <= 5.5 for w in lane_widths)):
        lanes = len(lane_widths)
        if not measured or not .35 <= measured <= 65:
            measured = sum(lane_widths)
    for w in (measured, _parse_float(tags.get('width')), _parse_float(tags.get('est_width'))):
        if w is not None and .35 <= w <= 65:
            return lanes, round(w, 2)
    if lanes and hw in ('motorway','trunk','primary','secondary','tertiary','residential',
                        'unclassified','road','motorway_link','trunk_link','primary_link',
                        'secondary_link','tertiary_link'):
        width = lanes*(3.6 if hw in ('motorway','trunk') else 3.3)
        return lanes, round(max(4.2, width), 2)
    return lanes, ROAD_DEFAULT_WIDTH.get(hw, 4.)


def _levels(val: Any) -> int | None:
    # Multi-valued floors refer to different wings. Parts can override this envelope.
    values = [_parse_float(item) for item in re.split(r"[;/]|(?<=\d)\s*[-–]\s*(?=\d)", str(val))]
    valid = [max(1, math.floor(v + .5)) for v in values if v is not None and 0 < v <= 180]
    return max(valid, default=None)


def _height(val: Any) -> float | None:
    value = _parse_float(val)
    return value if value is not None and 0 < value <= 850 else None


def _year(val: Any) -> int | None:
    m = re.search(r"(?<!\d)([12]\d{3})(?!\d)", str(val or ""))
    return int(m[1]) if m and int(m[1]) < 2100 else None


def _surface(tags: dict) -> bool:
    return (tags.get("location") not in {"underground", "indoor", "underwater"}
            and tags.get("tunnel") in {None, "no", "building_passage", "avalanche_protector"}
            and tags.get("indoor") not in {"yes", "corridor", "room"}
            and ((_parse_int(tags.get("layer")) or 0) >= 0 or tags.get("covered") == "yes"
                 or ("highway" in tags and tags.get("tunnel") in {None, "no", "building_passage"})))


def _line_parts(ids, nodes_m):
    """Split at missing nodes instead of drawing a straight line across an unmapped gap."""
    segment = []
    for nid in ids:
        if nid in nodes_m:
            segment.append(nodes_m[nid])
        else:
            if len(segment) > 1:
                yield segment
            segment = []
    if len(segment) > 1:
        yield segment


_REL_FAIL_LOCK = threading.Lock()
_REL_FAIL_UNTIL: dict[int, float] = {}


def _fetch_relation_full(rel_id: int) -> dict[str, Any] | None:
    """Fetches a full OSM relation (with all member ways & nodes) for multipolygons
    that extend beyond a 500m chunk bbox (e.g. large ponds, rivers, parks, big buildings)."""
    cache_key = f"rel_full_{rel_id}"
    cached = read_json_cache("osm_rel", cache_key)
    if cached is not None:
        return cached if cached.get("elements") else None

    if offline():
        return None
    now = time.monotonic()
    with _REL_FAIL_LOCK:
        if _REL_FAIL_UNTIL.get(rel_id, 0.0) > now:
            return None
    url = f"https://api.openstreetmap.org/api/0.6/relation/{rel_id}/full.json"
    try:
        r = requests.get(url, headers={"User-Agent": "3d-map-core/0.1 (research)"}, timeout=6)
        if r.status_code != 200:
            with _REL_FAIL_LOCK:
                _REL_FAIL_UNTIL[rel_id] = time.monotonic() + 120.0
            return None
        data = r.json()
        write_json_cache("osm_rel", cache_key, data)
        return data
    except Exception:
        with _REL_FAIL_LOCK:
            _REL_FAIL_UNTIL[rel_id] = time.monotonic() + 120.0
        return None


def _prefetch_missing_relations(
    els: list[dict[str, Any]],
    nodes_m: dict[int, tuple[float, float]],
    ways_map: dict[int, dict[str, Any]],
) -> None:
    if offline():
        return
    now = time.monotonic()
    missing_ids: list[int] = []
    seen: set[int] = set()
    for elem in els:
        if elem.get("type") != "relation" or (elem.get("tags") or {}).get("type") != "multipolygon":
            continue
        rid = elem.get("id")
        if not rid:
            continue
        rid_int = int(rid)
        if rid_int in seen:
            continue
        way_members = [m for m in elem.get("members", []) if m["type"] == "way"]
        missing_any = any(
            m["ref"] not in ways_map or any(n not in nodes_m for n in ways_map[m["ref"]].get("nodes", []))
            for m in way_members
        )
        if not missing_any:
            continue
        seen.add(rid_int)
        with _REL_FAIL_LOCK:
            if _REL_FAIL_UNTIL.get(rid_int, 0.0) > now:
                continue
        if read_json_cache("osm_rel", f"rel_full_{rid_int}") is not None:
            continue
        missing_ids.append(rid_int)
    if not missing_ids:
        return
    if len(missing_ids) == 1:
        _fetch_relation_full(missing_ids[0])
        return
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(6, len(missing_ids))) as ex:
        list(ex.map(_fetch_relation_full, missing_ids))


def _build_polygon_from_element(
    elem: dict[str, Any],
    nodes_m: dict[int, tuple[float, float]],
    ways_map: dict[int, dict[str, Any]],
    proj: LocalProjector | None = None,
) -> Polygon | MultiPolygon | None:
    if elem["type"] == "way":
        ids = elem.get("nodes") or []
        if not all(nid in nodes_m for nid in ids):
            return None
        pts = [nodes_m[nid] for nid in ids]
        if len(pts) >= 4 and pts[0] == pts[-1]:
            p = Polygon(pts)
            if not p.is_valid:
                p = p.buffer(0)
            return p if not p.is_empty else None
        # Handle slightly unclosed village building ways (gap < 1.0m)
        if len(pts) >= 3 and ((pts[0][0] - pts[-1][0]) ** 2 + (pts[0][1] - pts[-1][1]) ** 2) <= 1.0:
            p = Polygon(pts + [pts[0]])
            if not p.is_valid:
                p = p.buffer(0)
            return p if not p.is_empty else None
        return None

    if elem["type"] == "relation" and elem.get("tags", {}).get("type") == "multipolygon":
        way_members = [m for m in elem.get("members", []) if m["type"] == "way"]
        local_nodes_m = nodes_m
        local_ways_map = ways_map

        # If any outer/inner way is missing (because the lake/river/park extends beyond the 500m chunk bbox),
        # fetch & cache the full relation geometry once so polygonize() succeeds cleanly!
        missing_any = any(m["ref"] not in ways_map or
                          any(n not in nodes_m for n in ways_map[m["ref"]].get("nodes", []))
                          for m in way_members)
        if missing_any and proj is not None and elem.get("id"):
            full_rel = _fetch_relation_full(int(elem["id"]))
            if full_rel and full_rel.get("elements"):
                local_nodes_m = dict(nodes_m)
                local_ways_map = dict(ways_map)
                for fe in full_rel["elements"]:
                    if fe["type"] == "node" and fe["id"] not in local_nodes_m:
                        local_nodes_m[fe["id"]] = proj.latlon_to_m(fe["lat"], fe["lon"])
                    elif fe["type"] == "way" and fe["id"] not in local_ways_map:
                        local_ways_map[fe["id"]] = fe

        outer_lines, inner_lines = [], []
        for m in way_members:
            w = local_ways_map.get(m["ref"])
            if not w or any(n not in local_nodes_m for n in w.get("nodes", [])):
                continue
            pts = [local_nodes_m[nid] for nid in w.get("nodes", []) if nid in local_nodes_m]
            if len(pts) < 2:
                continue
            role = m.get("role", "outer")
            if role == "inner":
                inner_lines.append(pts)
            elif role in ("", "outer", None):
                outer_lines.append(pts)
        outers = list(polygonize(outer_lines))
        if not outers:
            return None
        # An outer ring inside a courtyard is a separate island. Assign each
        # inner ring to its smallest enclosing shell before union, otherwise
        # subtracting all holes from a union erases that island.
        shells = [Polygon(g.exterior) for g in outers]
        cuts = [[] for _ in shells]
        for inner in polygonize(inner_lines):
            hole = Polygon(inner.exterior)
            owners = [i for i, shell in enumerate(shells) if shell.covers(hole)]
            if owners:
                cuts[min(owners, key=lambda i: shells[i].area)].append(hole)
        geom = unary_union([shell.difference(unary_union(holes)) if holes else shell
                            for shell, holes in zip(shells, cuts)])
        if not geom.is_valid:
            geom = geom.buffer(0)
        return geom if not geom.is_empty else None
    return None


def _poly_to_coords(poly: Polygon) -> tuple[list[list[float]], list[list[list[float]]]]:
    ext = [[round(x, 2), round(y, 2)] for x, y in poly.exterior.coords]
    holes = [[[round(x, 2), round(y, 2)] for x, y in r.coords] for r in poly.interiors]
    return ext, holes


def _clip_line(line: LineString, clip_box: Polygon) -> list[list[list[float]]]:
    inter = line.intersection(clip_box)
    if inter.is_empty:
        return []
    geoms = [inter] if inter.geom_type == "LineString" else [g for g in getattr(inter, "geoms", []) if g.geom_type == "LineString"]
    out = []
    for g in geoms:
        if g.length >= 0.5:
            out.append([[round(x, 2), round(y, 2)] for x, y in g.coords])
    return out


def extract_osm_features(bbox: TileBBox, proj: LocalProjector, *, raw=None) -> dict[str, Any]:
    """Extracts buildings and rich urban micro-details in local metric coordinates."""
    if raw is None:
        raw = fetch_osm_raw(bbox, proj=proj)
    els = [e for e in raw.get("elements", []) if isinstance(e, dict)
           and e.get("type") in ("node", "way", "relation") and "id" in e]

    nodes_wgs: dict[int, tuple[float, float]] = {}
    nodes_m: dict[int, tuple[float, float]] = {}
    ways_map: dict[int, dict[str, Any]] = {}

    raw_nodes: list[tuple[int, float, float]] = []
    for e in els:
        if e["type"] == "node":
            try:
                lat, lon = float(e["lat"]), float(e["lon"])
                if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                    continue
                raw_nodes.append((e["id"], lat, lon))
            except (TypeError, ValueError, KeyError):
                continue
        elif e["type"] == "way":
            ways_map[e["id"]] = e

    if raw_nodes:
        if hasattr(proj, "_to_utm") and hasattr(proj, "_ox") and hasattr(proj, "_oy"):
            lats_arr = np.fromiter((n[1] for n in raw_nodes), dtype=np.float64, count=len(raw_nodes))
            lons_arr = np.fromiter((n[2] for n in raw_nodes), dtype=np.float64, count=len(raw_nodes))
            ux_arr, uy_arr = proj._to_utm.transform(lons_arr, lats_arr)
            xs_arr = np.round(ux_arr - proj._ox, 3)
            ys_arr = np.round(uy_arr - proj._oy, 3)
            finite_mask = np.isfinite(xs_arr) & np.isfinite(ys_arr)
            for idx, (nid, lat, lon) in enumerate(raw_nodes):
                if finite_mask[idx]:
                    nodes_wgs[nid] = (lat, lon)
                    nodes_m[nid] = (float(xs_arr[idx]), float(ys_arr[idx]))
        else:
            for nid, lat, lon in raw_nodes:
                pos = proj.latlon_to_m(lat, lon)
                if all(map(math.isfinite, pos)):
                    nodes_wgs[nid], nodes_m[nid] = (lat, lon), pos

    _prefetch_missing_relations(els, nodes_m, ways_map)

    clip_box = Polygon([
        (proj.min_x, proj.min_y),
        (proj.max_x, proj.min_y),
        (proj.max_x, proj.max_y),
        (proj.min_x, proj.max_y),
    ])

    buildings: list[dict[str, Any]] = []
    building_parts: list[dict[str, Any]] = []
    bridge_polys: list[dict[str, Any]] = []
    roads: list[dict[str, Any]] = []
    railways: list[dict[str, Any]] = []
    platforms: list[dict[str, Any]] = []
    parkings: list[dict[str, Any]] = []
    playgrounds: list[dict[str, Any]] = []
    green_areas: list[dict[str, Any]] = []
    water: list[dict[str, Any]] = []
    waterways: list[dict[str, Any]] = []
    footway_areas: list[dict[str, Any]] = []
    barriers: list[dict[str, Any]] = []
    street_furniture: list[dict[str, Any]] = []
    osm_trees: list[dict[str, Any]] = []
    entrances: list[dict[str, Any]] = []
    pois: list[dict[str, Any]] = []
    tag_fixes_count = 0
    places, fields, power_lines = [], [], []

    # Include obstacles and facade attachments crossing the tile border, even when the
    # actual building is owned by a different tile. Terrain decoration respects these too.
    neighbor_buildings = []
    building_members, relation_shapes, inherited = set(), {}, {}
    # Do not suppress a valid, individually closed way just because a damaged
    # relation references it. A relation with multiple islands can be incomplete.
    for rel in els:
        tags = rel.get("tags") or {}
        if rel["type"] != "relation" or tags.get("type") != "multipolygon" or tags.get("building") in (None, "no"):
            continue
        assembled = _build_polygon_from_element(rel, nodes_m, ways_map, proj=proj)
        relation_shapes[rel["id"]] = assembled
        if assembled is None:
            continue
        # Carry unambiguous outer-way metadata into the relation. Never
        # transfer an address or height between different components.
        outer_tags = [ways_map.get(m.get("ref"), {}).get("tags", {}) for m in rel.get("members", [])
                      if m.get("type") == "way" and m.get("role") in ("outer", "", None)]
        if assembled.geom_type == "Polygon":
            attrs = {}
            for key in ("name", "name:ru", "building", "addr:street", "addr:housenumber",
                        "building:levels", "building:material", "height", "roof:shape",
                        "building:colour", "roof:colour", "start_date", "design:ref"):
                vals = {t[key] for t in outer_tags if t.get(key) not in (None, "", "no", "yes")}
                if len(vals) == 1 and (not tags.get(key) or key == "building" and tags[key] == "yes"):
                    attrs[key] = vals.pop()
            inherited[rel["id"]] = attrs
        for member in rel.get("members", []):
            if member.get("type") != "way" or member.get("role") not in ("outer", "", None):
                continue
            way = ways_map.get(member["ref"])
            if way and way.get("tags", {}).get("building"):
                part = _build_polygon_from_element(way, nodes_m, ways_map)
                if part is not None and assembled.intersection(part).area >= part.area*.35:
                    building_members.add(member["ref"])
    zones, address_points = [], []
    def add_building(poly,cx,cy,eid,component_id,clean_tags,fixes):
        ext, holes = _poly_to_coords(poly)
        clat, clon = proj.m_to_latlon(cx, cy)
        street = clean_tags.get("addr:street") or clean_tags.get("addr:place")
        hn = clean_tags.get("addr:housenumber")
        addr = f"{street}, {hn}" if (street and hn) else None
        buildings.append({
            "id": component_id,
            "osm_id": eid,
            "name": clean_tags.get("name:ru") or clean_tags.get("name"),
            "address": addr,
            "addr_street": street,
            "addr_housenumber": hn,
            "building_type": clean_tags.get("building", "yes"),
            "tags": clean_tags,
            "tag_fixes": fixes,
            "poly_m": poly,
            "footprint_m": ext,
            "holes_m": holes,
            "centroid_m": [round(cx, 2), round(cy, 2)],
            "centroid_wgs": [round(clat, 6), round(clon, 6)],
            "area_m2": round(poly.area, 1),
            "osm_levels": _levels(clean_tags.get("building:levels")),
            "osm_min_level": _parse_int(clean_tags.get("building:min_level")),
            "osm_height_m": _height(clean_tags.get("height")),
            "osm_min_height_m": _height(clean_tags.get("min_height")),
            "osm_bridge": clean_tags.get("bridge") not in (None, "no"),
            "osm_layer": _parse_int(clean_tags.get("layer")) or 0,
            "osm_railway": clean_tags.get("railway"),
            "osm_design_ref": clean_tags.get("design:ref"),
            "osm_start_date": _year(clean_tags.get("start_date") or clean_tags.get("building:year") or clean_tags.get("year_of_construction")),
            "osm_material": clean_tags.get("building:material"),
            "osm_colour": clean_tags.get("building:colour"),
            "osm_roof_shape": clean_tags.get("roof:shape"),
            "osm_roof_height_m": _height(clean_tags.get("roof:height")),
            "osm_roof_direction": clean_tags.get("roof:direction"),
            "osm_roof_orientation": clean_tags.get("roof:orientation"),
            "osm_roof_material": clean_tags.get("roof:material"),
            "osm_roof_colour": clean_tags.get("roof:colour"),
        })

    context = clip_box.buffer(150, join_style=2)
    for e in els:
        tags = e.get("tags") or {}
        if not tags:
            continue
        eid = f"osm:{e['type']}/{e['id']}"

        # --- NODES ---
        if e["type"] == "node":
            if e["id"] not in nodes_m:
                continue
            xm, ym = nodes_m[e["id"]]
            own = proj.min_x <= xm < proj.max_x and proj.min_y <= ym < proj.max_y
            street = tags.get("addr:street") or tags.get("addr:place")
            if street and tags.get("addr:housenumber") and context.contains(Point(xm,ym)):
                address_points.append({"street": street, "number": tags["addr:housenumber"],
                                       "x": xm, "y": ym, "own": own, "source": "osm"})
            if not own and not ("entrance" in tags or "shop" in tags or tags.get("amenity") in
                                {"cafe", "restaurant", "bank", "pharmacy", "fast_food"}):
                continue
            lat, lon = nodes_wgs[e["id"]]

            if tags.get("place") and tags.get("name") and own:
                places.append({"kind": tags["place"], "name": tags.get("name:ru") or tags["name"],
                               "x": xm, "y": ym, "id": eid})
            if own and tags.get("power") in ("tower", "pole"):
                street_furniture.append({"kind": "power_" + tags["power"], "id": eid,
                                         "x": xm, "y": ym, "height_m": _height(tags.get("height"))})
            if tags.get("natural") == "tree":
                osm_trees.append({
                    "id": eid, "x": xm, "y": ym, "lat": lat, "lon": lon, "source": "osm",
                    "leaf_type": tags.get("leaf_type"),
                    "height_m": _height(tags.get("height")), "diameter_m": _height(tags.get("diameter_crown")),
                    "species": tags.get("species") or tags.get("genus") or tags.get("taxon"),
                })

            if tags.get("entrance") not in (None, "no", "exit", "emergency"):
                entrances.append({
                    "id": eid, "x": xm, "y": ym, "lat": lat, "lon": lon,
                    "ref": tags.get("ref"), "kind": tags.get("entrance"), "source": "osm",
                })

            if own and tags.get("amenity") == "bicycle_parking":
                street_furniture.append({"id": eid, "kind": "bike_rack", "x": xm, "y": ym})
            elif own and tags.get("man_made") in ("water_tower", "mast", "chimney"):
                street_furniture.append({"id": eid, "kind": tags["man_made"], "x": xm, "y": ym,
                                         "height_m": _height(tags.get("height"))})
            elif tags.get("amenity") == "bench":
                street_furniture.append({"id": eid, "kind": "bench", "x": xm, "y": ym})
            elif tags.get("amenity") == "waste_basket":
                street_furniture.append({"id": eid, "kind": "waste_basket", "x": xm, "y": ym})
            elif tags.get("highway") == "street_lamp":
                street_furniture.append({"id": eid, "kind": "street_lamp", "x": xm, "y": ym})
            elif tags.get("highway") == "traffic_signals":
                street_furniture.append({"id": eid, "kind": "traffic_signals", "x": xm, "y": ym})
            elif tags.get("highway") == "crossing":
                street_furniture.append({
                    "id": eid, "kind": "crossing",
                    "crossing_type": tags.get("crossing") or "marked",
                    "x": xm, "y": ym,
                })
            elif tags.get("railway") == "tram_stop" or tags.get("highway") == "bus_stop":
                street_furniture.append({
                    "id": eid,
                    "kind": "tram_stop" if tags.get("railway") == "tram_stop" else "bus_stop",
                    "name": tags.get("name"),
                    "shelter": tags.get("shelter") != "no",
                    "x": xm, "y": ym,
                })

            if "shop" in tags or ("amenity" in tags and tags["amenity"] not in ("parking", "bench", "waste_basket", "recycling", "parking_entrance", "parking_space")):
                cat = tags.get("shop") or tags.get("amenity")
                poi_name = tags.get("name:ru") or tags.get("name") or tags.get("brand")
                pois.append({
                    "id": eid,
                    "name": poi_name,
                    "brand": tags.get("brand"),
                    "category": cat,
                    "is_shop": "shop" in tags,
                    "x": xm, "y": ym, "lat": lat, "lon": lon,
                    "source": "osm",
                })
            continue

        zone = tags.get("landuse") or tags.get("amenity")
        if zone in {"allotments", "residential", "farmyard", "industrial", "retail", "commercial",
                    "garages", "school", "kindergarten", "university", "hospital", "college"}:
            shape = _build_polygon_from_element(e, nodes_m, ways_map)
            if shape is not None and shape.area > 75 and context.intersects(shape):
                zones.append((zone,shape))

        # --- BUILDINGS (ways & multipolygons): NEVER slice a building in half on tile/chunk borders!
        # Use half-open ownership [min_x, max_x) x [min_y, max_y) so border houses are NEVER dropped or duplicated! ---
        if (tags.get("building") not in (None, "no", "none", "demolished", "razed")
                and tags.get("location") not in {"underground", "underwater", "indoor"}
                and tags.get("building") not in {"underground", "underground_parking"}
                and not (tags.get("building:levels") == "0" and tags.get("building:levels:underground"))
                and tags.get("building:part") in (None, "no")):
            if e["type"] == "way" and e["id"] in building_members:
                continue
            if e["type"] == "relation":
                tags = {**tags, **inherited.get(e["id"], {})}
            clean_tags, fixes = sanitize_osm_building_tags(tags)
            tag_fixes_count += len(fixes)
            geom = (relation_shapes.get(e["id"]) if e["type"]=="relation" else
                    _build_polygon_from_element(e, nodes_m, ways_map, proj=proj))
            if geom is None:
                continue
            polys = [geom] if geom.geom_type == "Polygon" else [g for g in getattr(geom, "geoms", []) if g.geom_type == "Polygon"]
            for idx, poly in enumerate(polys):
                if poly.area < 3.0:
                    continue
                rp = poly.representative_point()
                cx, cy = rp.x, rp.y
                if not (proj.min_x <= cx < proj.max_x and proj.min_y <= cy < proj.max_y):
                    if poly.distance(clip_box) < 20:
                        neighbor_buildings.append(poly)
                    continue
                add_building(poly,cx,cy,eid,eid if len(polys)==1 else f"{eid}#{idx}",clean_tags,fixes)
            continue

        # --- BUILDING PARTS (tiered / multi-height sections) ---
        if (tags.get("building:part") not in {None, "no", "underground"}
                and tags.get("location") != "underground" and tags.get("building:levels") != "0"):
            tags, _ = sanitize_osm_building_tags(tags)
            geom = _build_polygon_from_element(e, nodes_m, ways_map, proj=proj)
            if geom is not None and context.intersects(geom):
                polys = [geom] if geom.geom_type == "Polygon" else [g for g in getattr(geom, "geoms", []) if g.geom_type == "Polygon"]
                for poly in polys:
                    if poly.area < 4.0:
                        continue
                    ext, _ = _poly_to_coords(poly)
                    building_parts.append({
                        "id": eid, "tags": tags,
                        "poly_m": poly,
                        "footprint_m": ext,
                        "levels": _levels(tags.get("building:levels")),
                        "material": tags.get("building:material"),
                        "min_level": max(0, min(180, _parse_int(tags.get("building:min_level")) or 0)),
                        "height_m": _height(tags.get("height")),
                        "min_height_m": _height(tags.get("min_height")) or 0.0,
                        "roof_shape": tags.get("roof:shape"),
                        "roof_colour": tags.get("roof:colour"),
                        "roof_height_m": _height(tags.get("roof:height")),
                        "roof_direction": tags.get("roof:direction"),
                        "roof_orientation": tags.get("roof:orientation"),
                        "colour": tags.get("building:colour"),
                    })
            continue

        # --- MAN-MADE BRIDGE POLYGONS ---
        if tags.get("man_made") == "bridge":
            geom = _build_polygon_from_element(e, nodes_m, ways_map, proj=proj)
            if geom is not None:
                clipped = geom.intersection(clip_box)
                polys = [clipped] if clipped.geom_type == "Polygon" else [g for g in getattr(clipped, "geoms", []) if g.geom_type == "Polygon"]
                for poly in polys:
                    if poly.area >= 12.0:
                        ext, _ = _poly_to_coords(poly)
                        bridge_polys.append({
                            "id": eid,
                            "name": tags.get("name"),
                            "layer": _parse_int(tags.get("layer")) or 1,
                            "polygon_m": ext,
                            "poly_m": poly,
                        })

        # --- ROADS / FOOTWAYS / STEPS ---
        if ("highway" in tags and e["type"] == "way" and _surface(tags) and tags.get("area") != "yes"
                and tags["highway"] in ROAD_DEFAULT_WIDTH):
            hw = tags["highway"]
            lanes, w_m = road_dimensions(tags)
            for pts in _line_parts(e.get("nodes", []), nodes_m):
                is_bridge = tags.get("bridge") not in (None, "no")
                layer = _parse_int(tags.get("layer")) or 0
                for seg in _clip_line(LineString(pts), clip_box):
                    roads.append({
                        "id": eid,
                        "kind": hw,
                        "name": tags.get("name"),
                        "width_m": round(w_m, 2),
                        "lanes": lanes,
                        "parking_left": tags.get("parking:left") or tags.get("parking:lane:left")
                                or tags.get("parking:both") or tags.get("parking:lane:both"),
                        "parking_right": tags.get("parking:right") or tags.get("parking:lane:right")
                                or tags.get("parking:both") or tags.get("parking:lane:both"),
                        "surface": tags.get("surface") or ("ground" if hw in ("path", "track") else None),
                        "oneway": -1 if tags.get("oneway") == "-1" else int(tags.get("oneway") in ("yes", "true", "1")
                                  or tags.get("oneway") is None and (tags.get("junction") == "roundabout" or hw in ("motorway", "motorway_link"))),
                        "service": tags.get("service"), "access": tags.get("access"),
                        "passage": tags.get("tunnel") == "building_passage",
                        "bridge": is_bridge,
                        "layer": layer,
                        "coords_m": seg,
                    })

        # --- RAILWAYS & TRAMS ---
        if (tags.get("railway") in ("rail", "tram", "light_rail", "subway", "disused")
                and e["type"] == "way" and _surface(tags)):
            for pts in _line_parts(e.get("nodes", []), nodes_m):
                is_bridge = tags.get("bridge") not in (None, "no")
                layer = _parse_int(tags.get("layer")) or 0
                for seg in _clip_line(LineString(pts), clip_box):
                    railways.append({
                        "id": eid,
                        "kind": tags["railway"],
                        "name": tags.get("name"),
                        "bridge": is_bridge,
                        "layer": layer,
                        "coords_m": seg,
                    })

        # --- PLATFORMS ---
        if tags.get("public_transport") == "platform" or tags.get("railway") == "platform":
            geom = _build_polygon_from_element(e, nodes_m, ways_map, proj=proj)
            if geom is not None:
                clipped = geom.intersection(clip_box)
                polys = [clipped] if clipped.geom_type == "Polygon" else [g for g in getattr(clipped, "geoms", []) if g.geom_type == "Polygon"]
                for p in polys:
                    if p.area >= 4.0:
                        ext, _ = _poly_to_coords(p)
                        platforms.append({"id": eid, "ref": tags.get("ref"), "name": tags.get("name"), "polygon_m": ext})
            elif e["type"] == "way":
                for pts in _line_parts(e.get("nodes", []), nodes_m):
                    buf = LineString(pts).buffer(2.2, cap_style=2).intersection(clip_box)
                    if buf.geom_type == "Polygon" and buf.area >= 4.0:
                        ext, _ = _poly_to_coords(buf)
                        platforms.append({"id": eid, "ref": tags.get("ref"), "name": tags.get("name"), "polygon_m": ext})

        # --- PARKINGS ---
        if tags.get("amenity") == "parking" and tags.get("parking") not in ("underground", "multi-storey") and _surface(tags):
            geom = _build_polygon_from_element(e, nodes_m, ways_map, proj=proj)
            if geom is not None:
                clipped = geom.intersection(clip_box)
                polys = [clipped] if clipped.geom_type == "Polygon" else [g for g in getattr(clipped, "geoms", []) if g.geom_type == "Polygon"]
                for p in polys:
                    if p.area >= 12.0:
                        ext, holes = _poly_to_coords(p)
                        parkings.append({"id": eid, "holes_m": holes, "surface": tags.get("surface", "asphalt"), "polygon_m": ext})

        # --- PLAYGROUNDS & PITCHES ---
        if tags.get("leisure") in ("playground", "pitch"):
            geom = _build_polygon_from_element(e, nodes_m, ways_map, proj=proj)
            if geom is not None:
                clipped = geom.intersection(clip_box)
                polys = [clipped] if clipped.geom_type == "Polygon" else [g for g in getattr(clipped, "geoms", []) if g.geom_type == "Polygon"]
                for p in polys:
                    if p.area >= 8.0:
                        ext, _ = _poly_to_coords(p)
                        playgrounds.append({
                            "id": eid, "kind": tags["leisure"],
                            "sport": tags.get("sport"), "surface": tags.get("surface"),
                            "polygon_m": ext,
                        })

        # --- FOOTWAY / PEDESTRIAN AREA POLYGONS ---
        if tags.get("area:highway") in ("footway", "pedestrian", "path", "steps") or (
            tags.get("highway") in ("footway", "pedestrian") and tags.get("area") == "yes"
        ):
            geom = _build_polygon_from_element(e, nodes_m, ways_map, proj=proj)
            if geom is not None:
                clipped = geom.intersection(clip_box)
                polys = [clipped] if clipped.geom_type == "Polygon" else [g for g in getattr(clipped, "geoms", []) if g.geom_type == "Polygon"]
                for p in polys:
                    if p.area >= 3.0:
                        ext, holes = _poly_to_coords(p)
                        footway_areas.append({
                            "id": eid,
                            "surface": tags.get("surface") or "paving_stones",
                            "polygon_m": ext,
                            "holes_m": holes,
                            "poly_m": p,
                        })

        if tags.get("place") and tags.get("name") and tags.get("place") not in ("city", "state", "region"):
            if e["type"] == "way" and len(e.get("nodes", [])) >= 4:
                place = _build_polygon_from_element(e, nodes_m, ways_map)
                if place is not None and place.intersects(clip_box):
                    pt = place.intersection(clip_box).representative_point()
                    places.append({"id": eid, "name": tags.get("name:ru") or tags["name"],
                                   "kind": tags["place"], "x": round(pt.x,2), "y": round(pt.y,2)})
        if tags.get("landuse") in ("farmland", "farmyard", "orchard", "vineyard", "meadow", "plant_nursery"):
            field = _build_polygon_from_element(e, nodes_m, ways_map, proj=proj)
            if field is not None:
                clipped = field.intersection(clip_box)
                for piece in getattr(clipped, "geoms", [clipped]):
                    if piece.geom_type == "Polygon" and piece.area > 30:
                        ring, inner = _poly_to_coords(piece)
                        fields.append({"id": eid, "kind": tags["landuse"], "exterior_m": ring, "holes_m": inner})
        if tags.get("power") in ("line", "minor_line") and e["type"] == "way":
            for points in _line_parts(e["nodes"], nodes_m):
                for seg in _clip_line(LineString(points), clip_box):
                    power_lines.append({"id": eid, "kind": tags["power"], "coords_m": seg})

        # --- GREEN AREAS ---
        if tags.get("landuse") in ("grass", "meadow", "forest", "recreation_ground") or tags.get("leisure") in ("park", "garden") or tags.get("natural") in ("wood", "scrub", "grassland"):
            geom = _build_polygon_from_element(e, nodes_m, ways_map, proj=proj)
            if geom is not None:
                clipped = geom.intersection(clip_box)
                polys = [clipped] if clipped.geom_type == "Polygon" else [g for g in getattr(clipped, "geoms", []) if g.geom_type == "Polygon"]
                for p in polys:
                    if p.area >= 20.0:
                        ext, holes = _poly_to_coords(p)
                        kind = tags.get("landuse") or tags.get("leisure") or tags.get("natural")
                        leaf_type = tags.get("leaf_type") or {
                            "coniferous": "needleleaved",
                            "deciduous": "broadleaved",
                            "mixed": "mixed",
                        }.get(tags.get("wood") or "")
                        rec = {"id": eid, "kind": kind, "polygon_m": ext, "holes_m": holes, "poly_m": p}
                        if leaf_type:
                            rec["leaf_type"] = leaf_type
                        green_areas.append(rec)

        # --- WATER (ponds, lakes, riverbanks) ---
        if tags.get("natural") == "water" or "water" in tags or tags.get("waterway") == "riverbank":
            geom = _build_polygon_from_element(e, nodes_m, ways_map, proj=proj)
            if geom is not None:
                clipped = geom.intersection(clip_box)
                polys = [clipped] if clipped.geom_type == "Polygon" else [g for g in getattr(clipped, "geoms", []) if g.geom_type == "Polygon"]
                for p in polys:
                    if p.area >= 4.0:
                        ext, holes = _poly_to_coords(p)
                        water.append({"id": eid, "name": tags.get("name"), "kind": tags.get("water") or "pond", "polygon_m": ext, "holes_m": holes, "poly_m": p})

        # --- WATERWAYS (streams, brooks, rivers, canals, ditches) ---
        if "waterway" in tags and tags["waterway"] in WATERWAY_DEFAULT_WIDTH and e["type"] == "way":
            # Skip underground culverts/tunnels so streams don't cut across roads!
            if tags.get("tunnel") in ("yes", "culvert", "building_passage") or (_parse_int(tags.get("layer")) or 0) < 0:
                pass
            else:
                for pts in _line_parts(e.get("nodes", []), nodes_m):
                    ww_kind = tags["waterway"]
                    w_m = _parse_float(tags.get("width")) or WATERWAY_DEFAULT_WIDTH[ww_kind]
                    w_m = max(1.1, min(28.0, w_m))
                    for seg in _clip_line(LineString(pts), clip_box):
                        waterways.append({
                            "id": eid,
                            "kind": ww_kind,
                            "name": tags.get("name"),
                            "width_m": round(w_m, 2),
                            "coords_m": seg,
                        })

        # --- BARRIERS ---
        if "barrier" in tags and tags["barrier"] in ("fence", "wall", "hedge", "retaining_wall", "guard_rail", "handrail") and e["type"] == "way":
            for pts in _line_parts(e.get("nodes", []), nodes_m):
                h_m = _parse_float(tags.get("height"))
                if h_m is None:
                    h_m = {"wall": 2.2, "fence": 1.8, "hedge": 1.2, "retaining_wall": 1.5, "guard_rail": 0.9, "handrail": 1.0}.get(tags["barrier"], 1.5)
                for seg in _clip_line(LineString(pts), clip_box):
                    barriers.append({"id": eid, "kind": tags["barrier"], "height_m": round(max(.3, min(12., h_m)), 2),
                                     "material": tags.get("material") or tags.get("fence_type"), "source": "osm",
                                     "coords_m": seg})

    # Some sources supply a tagged, freestanding building part without
    # its parent outline. Keep the actual structure, not an empty plot.
    outlines = [b["poly_m"] for b in buildings] + neighbor_buildings
    parents = STRtree(outlines)
    seen_parts = set()
    for part in building_parts:
        tags, poly = part["tags"], part["poly_m"]
        if tags.get("building") in (None, "no") and not (tags.get("addr:housenumber") or tags.get("name")):
            continue
        if any(outlines[i].intersection(poly).area >= .68 * poly.area for i in parents.query(poly)):
            continue
        pt = poly.representative_point()
        if not (proj.min_x <= pt.x < proj.max_x and proj.min_y <= pt.y < proj.max_y):
            continue
        component = part["id"]
        if component in seen_parts:
            component += f"#{round(pt.x)}_{round(pt.y)}"
        seen_parts.add(component)
        add_building(poly,pt.x,pt.y,part["id"],component,tags,[])

    addresses = STRtree([Point(p["x"],p["y"]) for p in address_points])
    land = STRtree([poly for _,poly in zones])
    for b in buildings:
        shape = b["poly_m"]
        matches = land.query(shape.representative_point(),predicate="within")
        if len(matches):
            b["landuse"] = zones[min(matches,key=lambda i: zones[i][1].area)][0]
        if not address_points:
            continue
        candidates = {(address_points[j]["street"], address_points[j]["number"])
                      for j in addresses.query(shape,predicate="covers")}
        if not b.get("address") and len(candidates)==1:
            street, house = next(iter(candidates))
            b.update(address=f"{street}, {house}",addr_street=street,addr_housenumber=house)
        b["aliases"] = [s for s in sorted({f"{street}, {house}" for street, house in candidates})
                        if s != b.get("address")]

    return {
        "buildings": buildings, "address_points": [p for p in address_points if p["own"]],
        "places": places, "fields": fields, "power_lines": power_lines,
        "neighbor_buildings": neighbor_buildings,
        "building_parts": building_parts,
        "bridge_polys": bridge_polys,
        "roads": roads,
        "railways": railways,
        "platforms": platforms,
        "parkings": parkings,
        "playgrounds": playgrounds,
        "green_areas": green_areas,
        "water": water,
        "waterways": waterways,
        "footway_areas": footway_areas,
        "barriers": barriers,
        "street_furniture": street_furniture,
        "osm_trees": osm_trees,
        "entrances": entrances,
        "pois": pois,
        "meta": {
            "osm_tag_fixes": tag_fixes_count,
            "raw_elements": len(els),
        },
    }
