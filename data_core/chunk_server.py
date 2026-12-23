from __future__ import annotations

import argparse
import collections
import gzip
import json
import math
import os
import re
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from data_core.chunk_manager import (
    CHUNK_SIZE_M, MOSCOW_WELCOME,
    CHUNKS_DIR,
    _WORLD_PROJ,
    build_chunk,
    build_chunk_fast,
    chunk_fast_file_path,
    chunk_file_path,
    enrich_chunk_progressive,
    has_stale_hq,
    is_chunk_stale,
    list_ready_chunks,
    upgrade_chunk_from_cache,
)
from data_core.fusion.surface import neighbourhood, prepare
from data_core.config import ROOT_DIR, offline, read_json_cache, write_json_cache
from data_core.places import search_local, cached_regions, coordinate, _LIMIT
_GEOCODE_LOCK = threading.Lock()
_LAST_GEOCODE = 0.
_FAIL_UNTIL = {}
_HQ_ENABLED = True

_STATE_LOCK = threading.Lock()
_FAST_COND = threading.Condition(_STATE_LOCK)
_HQ_COND = threading.Condition(_STATE_LOCK)

_FAST_BUILDING: set[tuple[int, int]] = set()
_FAST_URGENT_BUILDING: set[tuple[int, int]] = set()
_FAST_PENDING: dict[tuple[int, int], int] = {}

_HQ_BUILDING: set[tuple[int, int]] = set()
_HQ_PENDING: set[tuple[int, int]] = set()
_HQ_UPGRADE_KEYS: set[tuple[int, int]] = set()

_UPGRADE_COND = threading.Condition(_STATE_LOCK)
_UPGRADE_PENDING: set[tuple[int, int]] = set()
_UPGRADE_RUNNING: set[tuple[int, int]] = set()

_FAILED: dict[tuple[int, int], str] = {}
_PROGRESS: dict[tuple[int, int], dict[str, Any]] = {}

# Player position + velocity (m, m/s) in world metric coords
_PLAYER_XY: tuple[float, float] = (0.0, 0.0)
_PLAYER_VEL: tuple[float, float] = (0.0, 0.0)

_WORKERS_STARTED = False
_CACHE_ONLY = False
_FAST_WORKERS = 3

# In-memory LRU cache of (mtime_ns, raw_bytes, gz_bytes) for instant chunk serving
_BYTES_CACHE_LOCK = threading.Lock()
_BYTES_CACHE: collections.OrderedDict[str, tuple[tuple, bytes, bytes]] = collections.OrderedDict()
_BYTES_CACHE_MAX = 48

_CHUNK_RE = re.compile(r"^/api/chunk/(-?\d+)/(-?\d+)$")
_UPDATES_RE = re.compile(r"^/api/chunk/(-?\d+)/(-?\d+)/updates$")


def _get_player_xy() -> tuple[float, float]:
    with _STATE_LOCK:
        return _PLAYER_XY


def _update_player_state(qs: dict[str, list[str]]) -> None:
    global _PLAYER_XY, _PLAYER_VEL
    px_s = (qs.get("px") or [None])[0]
    py_s = (qs.get("py") or [None])[0]
    vx_s = (qs.get("vx") or [None])[0]
    vy_s = (qs.get("vy") or [None])[0]
    if px_s is not None and py_s is not None:
        try:
            px, py = float(px_s), float(py_s)
            vx = float(vx_s) if vx_s is not None else None
            vy = float(vy_s) if vy_s is not None else None
            if any(val is not None and not math.isfinite(val) for val in (px, py, vx, vy)):
                return
            with _STATE_LOCK:
                _PLAYER_XY = (px, py)
                if vx is not None and vy is not None:
                    _PLAYER_VEL = (vx, vy)
        except ValueError:
            pass


def _chunk_center_m(cx: int, cy: int) -> tuple[float, float]:
    return cx * CHUNK_SIZE_M, cy * CHUNK_SIZE_M


def _fast_chunk_score_locked(cx: int, cy: int, req_prio: int) -> tuple[int, float]:
    """Dynamic priority score (smaller = higher priority) using live player pos + velocity lookahead."""
    px, py = _PLAYER_XY
    vx, vy = _PLAYER_VEL
    pcx = int(round(px / CHUNK_SIZE_M))
    pcy = int(round(py / CHUNK_SIZE_M))
    cheb = max(abs(cx - pcx), abs(cy - pcy))

    if (cx == pcx and cy == pcy) or req_prio == 0:
        tier = 0
    elif cheb <= 1:
        tier = 1
    else:
        tier = 2

    # Look ~3.5 seconds ahead along flight/movement vector (clamped to 450m)
    speed = math.hypot(vx, vy)
    lead_s = 3.5 if speed > 1.5 else 0.0
    lead_x = max(-450.0, min(450.0, vx * lead_s))
    lead_y = max(-450.0, min(450.0, vy * lead_s))
    tx, ty = px + lead_x, py + lead_y

    ccx, ccy = _chunk_center_m(cx, cy)
    dist2_pred = (ccx - tx) ** 2 + (ccy - ty) ** 2
    dist2_now = (ccx - px) ** 2 + (ccy - py) ** 2
    # Blend current distance and predicted distance so immediate neighbors ahead win
    score_d2 = dist2_now * 0.45 + dist2_pred * 0.55
    return (tier, score_d2)


def _hq_chunk_score_locked(cx: int, cy: int) -> tuple[int, float]:
    """Dynamic HQ priority: player's current chunk ALWAYS first, then closest chunks around player."""
    px, py = _PLAYER_XY
    pcx = int(round(px / CHUNK_SIZE_M))
    pcy = int(round(py / CHUNK_SIZE_M))
    ccx, ccy = _chunk_center_m(cx, cy)
    dist2 = (ccx - px) ** 2 + (ccy - py) ** 2
    tier = 0 if (cx == pcx and cy == pcy) else (1 if max(abs(cx - pcx), abs(cy - pcy)) <= 1 else 2)
    return (tier, dist2)


def _ensure_workers() -> None:
    global _WORKERS_STARTED
    if _WORKERS_STARTED:
        return
    _WORKERS_STARTED = True
    for i in range(_FAST_WORKERS):
        threading.Thread(target=_fast_worker_loop, daemon=True, name=f"chunk-fast-worker-{i}").start()
    threading.Thread(target=_hq_worker_loop, daemon=True, name="chunk-hq-worker").start()
    threading.Thread(target=_upgrade_worker_loop, daemon=True, name="chunk-upgrade-worker").start()


def _fast_worker_loop() -> None:
    while True:
        with _FAST_COND:
            while True:
                # Prune stale pending chunks > 4 chunks away from player so old distant requests never clog queue
                if _FAST_PENDING:
                    pcx = int(round(_PLAYER_XY[0] / CHUNK_SIZE_M))
                    pcy = int(round(_PLAYER_XY[1] / CHUNK_SIZE_M))
                    stale = [
                        k for k, p in _FAST_PENDING.items()
                        if p > 0 and max(abs(k[0] - pcx), abs(k[1] - pcy)) > 4
                    ]
                    for k in stale:
                        _FAST_PENDING.pop(k, None)

                if _FAST_PENDING:
                    best_key = min(
                        _FAST_PENDING.keys(),
                        key=lambda k: _fast_chunk_score_locked(k[0], k[1], _FAST_PENDING[k]),
                    )
                    req_prio = _FAST_PENDING[best_key]
                    cx, cy = best_key
                    tier, _ = _fast_chunk_score_locked(cx, cy, req_prio)
                    # While the player's own urgent chunk (tier 0) is building, allow at most one
                    # neighbor worker to prefetch in parallel (e.g. during network I/O) without
                    # saturating the GIL.
                    if _FAST_URGENT_BUILDING and tier > 0 and len(_FAST_BUILDING) >= 2:
                        _FAST_COND.wait(timeout=0.25)
                        continue
                    _FAST_PENDING.pop(best_key)
                    if (
                        best_key in _FAST_BUILDING
                        or chunk_file_path(cx, cy, CHUNKS_DIR).exists()
                        or chunk_fast_file_path(cx, cy, CHUNKS_DIR).exists()
                    ):
                        continue
                    is_urgent = (tier == 0)
                    _FAST_BUILDING.add(best_key)
                    if is_urgent:
                        _FAST_URGENT_BUILDING.add(best_key)
                    _FAILED.pop(best_key, None)
                    break
                _FAST_COND.wait(timeout=0.5)

        try:
            res_path = build_chunk_fast(cx, cy, out_dir=CHUNKS_DIR)
            # Pre-warm prepared+gzipped bytes before picking up the next chunk so
            # the waiting browser gets an instant 200 OK without fighting the GIL.
            try:
                _read_cached_chunk_bytes(res_path, want_gzip=True)
            except Exception:
                pass
            # Only enqueue HQ if build_chunk_fast didn't already promote 100%-cached chunk to HQ
            if res_path.name.endswith("_fast.json"):
                _enqueue_hq(cx, cy)
        except Exception as exc:
            with _STATE_LOCK:
                _FAILED[(cx, cy)] = str(exc)
                _FAIL_UNTIL[(cx, cy)] = time.monotonic() + 8.
            print(f"[chunk-server] Fast build failed ({cx}, {cy}): {exc}")
        finally:
            with _FAST_COND:
                _FAST_BUILDING.discard((cx, cy))
                _FAST_URGENT_BUILDING.discard((cx, cy))
                _FAST_COND.notify_all()


def _hq_worker_loop() -> None:
    while True:
        with _HQ_COND:
            while not _HQ_PENDING:
                _HQ_COND.wait(timeout=0.5)
            # Pick the pending HQ chunk closest to player RIGHT NOW
            best_key = min(_HQ_PENDING, key=lambda k: _hq_chunk_score_locked(k[0], k[1]))
            _HQ_PENDING.discard(best_key)
            is_stale_upgrade = best_key in _HQ_UPGRADE_KEYS
            _HQ_UPGRADE_KEYS.discard(best_key)
            cx, cy = best_key
            if best_key in _HQ_BUILDING or (not is_stale_upgrade and chunk_file_path(cx, cy, CHUNKS_DIR).exists()):
                continue
            _HQ_BUILDING.add(best_key)
            _PROGRESS.setdefault(
                best_key,
                {"done": False, "done_count": 0, "total": 0, "buildings": {}, "finished_ts": 0.0},
            )

        def _on_batch(updates: dict[str, Any], done_count: int, total: int, done: bool) -> None:
            with _STATE_LOCK:
                st = _PROGRESS.setdefault(
                    (cx, cy),
                    {"done": False, "done_count": 0, "total": total, "buildings": {}, "finished_ts": 0.0},
                )
                if updates:
                    st["buildings"].update(updates)
                st["done_count"] = done_count
                st["total"] = total
                st["done"] = done
                if done:
                    st["finished_ts"] = time.time()

        def _should_pause() -> bool:
            # Pause HQ briefly ONLY if player's current chunk (urgent) is still building Phase 1!
            with _STATE_LOCK:
                return bool(_FAST_URGENT_BUILDING)

        def _should_preempt() -> bool:
            with _STATE_LOCK:
                if not _HQ_PENDING:
                    return False
                my_tier, my_d2 = _hq_chunk_score_locked(cx, cy)
                best_other = min(_HQ_PENDING, key=lambda k: _hq_chunk_score_locked(k[0], k[1]))
                o_tier, o_d2 = _hq_chunk_score_locked(best_other[0], best_other[1])
                # Preempt if another pending HQ chunk is in a strictly closer tier (e.g. player moved into it)
                # or significantly closer in distance (>180m closer)
                if o_tier < my_tier:
                    return True
                if o_tier == my_tier and o_d2 + (180.0 ** 2) < my_d2:
                    return True
                return False

        preempted = False
        try:
            res = enrich_chunk_progressive(
                cx=cx,
                cy=cy,
                get_player_xy=_get_player_xy,
                on_batch_ready=_on_batch,
                out_dir=CHUNKS_DIR,
                step_buildings=4,
                should_preempt=_should_preempt,
                should_pause=_should_pause,
                upgrade_stale_hq=is_stale_upgrade,
            )
            if res is None:
                preempted = True
            else:
                with _STATE_LOCK:
                    st = _PROGRESS.setdefault(
                        (cx, cy),
                        {"done": True, "done_count": 0, "total": 0, "buildings": {}, "finished_ts": time.time()},
                    )
                    st["done"] = True
                    st["finished_ts"] = time.time()
        except Exception as exc:
            print(f"[chunk-server] HQ enrich failed ({cx}, {cy}): {exc}")
        finally:
            with _HQ_COND:
                _HQ_BUILDING.discard((cx, cy))
                if preempted and (is_stale_upgrade or not chunk_file_path(cx, cy, CHUNKS_DIR).exists()):
                    _HQ_PENDING.add((cx, cy))
                    if is_stale_upgrade:
                        _HQ_UPGRADE_KEYS.add((cx, cy))
                # Prune old completed _PROGRESS entries (>90s) to keep RAM bounded
                now = time.time()
                old_keys = [
                    k for k, st in _PROGRESS.items()
                    if st.get("done") and st.get("finished_ts", 0.0) > 0 and (now - st["finished_ts"]) > 90.0
                ]
                for k in old_keys:
                    _PROGRESS.pop(k, None)
                _HQ_COND.notify_all()


def _enqueue_fast(cx: int, cy: int, priority: int = 1) -> None:
    if _CACHE_ONLY or max(abs(cx), abs(cy)) > _LIMIT:
        return
    with _FAST_COND:
        if _FAIL_UNTIL.get((cx, cy), 0) > time.monotonic():
            return
        _FAIL_UNTIL.pop((cx, cy), None)
        _ensure_workers()
        key = (cx, cy)
        if key in _FAST_BUILDING:
            if priority == 0:
                _FAST_URGENT_BUILDING.add(key)
            return
        prev = _FAST_PENDING.get(key)
        if prev is None or priority < prev:
            _FAST_PENDING[key] = priority
            _FAILED.pop(key, None)
            _FAST_COND.notify()


def _upgrade_worker_loop() -> None:
    """Low-priority background worker that upgrades stale cached chunks from local cache."""
    while True:
        with _UPGRADE_COND:
            while not _UPGRADE_PENDING:
                _UPGRADE_COND.wait(timeout=0.5)
            # Yield while urgent fast chunks are building under the player
            if _FAST_URGENT_BUILDING:
                _UPGRADE_COND.wait(timeout=0.25)
                continue
            best_key = min(_UPGRADE_PENDING, key=lambda k: _hq_chunk_score_locked(k[0], k[1]))
            _UPGRADE_PENDING.discard(best_key)
            if best_key in _UPGRADE_RUNNING or best_key in _FAST_BUILDING or best_key in _HQ_BUILDING:
                continue
            _UPGRADE_RUNNING.add(best_key)
            cx, cy = best_key
        try:
            updates = upgrade_chunk_from_cache(cx, cy, out_dir=CHUNKS_DIR)
            if updates:
                with _STATE_LOCK:
                    st = _PROGRESS.setdefault(
                        (cx, cy),
                        {"done": True, "done_count": len(updates), "total": len(updates), "buildings": {}, "finished_ts": time.time()},
                    )
                    st["buildings"].update(updates)
                    st["finished_ts"] = time.time()
        except Exception as exc:
            print(f"[chunk-server] Background upgrade failed ({cx}, {cy}): {exc}")
        finally:
            with _UPGRADE_COND:
                _UPGRADE_RUNNING.discard((cx, cy))
                _UPGRADE_COND.notify_all()


def _enqueue_upgrade(cx: int, cy: int) -> None:
    if _CACHE_ONLY or os.environ.get("MAP_NO_AUTO_UPGRADE") == "1" or max(abs(cx), abs(cy)) > _LIMIT:
        return
    with _UPGRADE_COND:
        _ensure_workers()
        key = (cx, cy)
        if key in _UPGRADE_RUNNING or key in _UPGRADE_PENDING:
            return
        _UPGRADE_PENDING.add(key)
        _UPGRADE_COND.notify()


def _enqueue_hq_upgrade(cx: int, cy: int) -> None:
    if _CACHE_ONLY or not _HQ_ENABLED or os.environ.get("MAP_NO_AUTO_UPGRADE") == "1" or max(abs(cx), abs(cy)) > _LIMIT:
        return
    if not chunk_file_path(cx, cy, CHUNKS_DIR).is_file():
        return
    with _HQ_COND:
        _ensure_workers()
        key = (cx, cy)
        if key in _HQ_BUILDING or key in _HQ_PENDING:
            return
        _HQ_UPGRADE_KEYS.add(key)
        _HQ_PENDING.add(key)
        _HQ_COND.notify()


def _enqueue_hq(cx: int, cy: int) -> None:
    if _CACHE_ONLY or not _HQ_ENABLED or max(abs(cx), abs(cy)) > _LIMIT:
        return
    if not chunk_fast_file_path(cx, cy, CHUNKS_DIR).is_file():
        return
    with _HQ_COND:
        _ensure_workers()
        key = (cx, cy)
        if key in _HQ_BUILDING or chunk_file_path(cx, cy, CHUNKS_DIR).exists():
            return
        if key not in _HQ_PENDING:
            _HQ_PENDING.add(key)
            _HQ_COND.notify()


# A reload can request the same expensive tile before the abandoned request
# finishes. Bound the lock table and let the next reader reuse its result.
_PREPARE_LOCKS = [threading.Lock() for _ in range(128)]


def _read_cached_chunk_bytes(file_path: Path, want_gzip: bool) -> tuple[bytes, bool]:
    with _PREPARE_LOCKS[hash(file_path) % len(_PREPARE_LOCKS)]:
        return _prepared_bytes(file_path, want_gzip)


def _prepared_bytes(file_path: Path, want_gzip: bool) -> tuple[bytes, bool]:
    """Reads chunk bytes with in-memory LRU + pre-computed gzip for fast streaming."""
    st = file_path.stat()
    nearby = neighbourhood(file_path)
    mtime_ns = (st.st_mtime_ns, nearby)
    cache_key = str(file_path)

    with _BYTES_CACHE_LOCK:
        hit = _BYTES_CACHE.get(cache_key)
        if hit is not None and hit[0] == mtime_ns:
            _BYTES_CACHE.move_to_end(cache_key)
            return (hit[2], True) if want_gzip else (hit[1], False)

    tile = prepare(json.loads(file_path.read_bytes()), nearby, _WORLD_PROJ)
    if not _CACHE_ONLY:
        chunk_meta = tile.get("chunk") or {}
        if isinstance(chunk_meta.get("cx"), int) and isinstance(chunk_meta.get("cy"), int):
            if is_chunk_stale(tile):
                _enqueue_upgrade(chunk_meta["cx"], chunk_meta["cy"])
            elif _HQ_ENABLED and has_stale_hq(tile):
                _enqueue_hq_upgrade(chunk_meta["cx"], chunk_meta["cy"])
    raw = json.dumps(tile, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    gz = gzip.compress(raw, compresslevel=1)

    with _BYTES_CACHE_LOCK:
        _BYTES_CACHE[cache_key] = (mtime_ns, raw, gz)
        _BYTES_CACHE.move_to_end(cache_key)
        while len(_BYTES_CACHE) > _BYTES_CACHE_MAX:
            _BYTES_CACHE.popitem(last=False)

    return (gz, True) if want_gzip else (raw, False)


class MapServer(ThreadingHTTPServer):
    # A JS module graph and multiple workers reconnect together on F5.
    request_queue_size = 128


class ChunkHTTPHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json; charset=utf-8",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def end_headers(self) -> None:
        clean_path = self.path.split("?", 1)[0]
        if clean_path.endswith((".html", ".js", ".css", ".webmanifest", ".svg")):
            if "/vendor/" in clean_path:
                self.send_header("Cache-Control", "public, max-age=86400")
            else:
                self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()

    def _accepts_gzip(self) -> bool:
        ae = self.headers.get("Accept-Encoding") or ""
        return "gzip" in ae.lower()

    def _send_json(self, code: int, payload: dict, allow_gzip: bool = True) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        use_gz = allow_gzip and len(raw) > 1024 and self._accepts_gzip()
        body = gzip.compress(raw, compresslevel=4) if use_gz else raw
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if allow_gzip:
            self.send_header("Vary", "Accept-Encoding")
        if use_gz:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            # A passenger can finish a jump before all adjacent tiles arrive.
            self.close_connection = True

    def _send_chunk_file(self, file_path: Path, stage: str) -> None:
        want_gz = self._accepts_gzip()
        data, is_gz = _read_cached_chunk_bytes(file_path, want_gz)
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Vary", "Accept-Encoding")
        if is_gz:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Chunk-Stage", stage)
        self.send_header("Cache-Control", "no-cache" if stage == "hq" else "no-store")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        if path.startswith("/city/") and not os.getenv("MAP_CITY_CHILD"):
            from data_core.cities import forward
            _, _, token, sub = (self.path.split("/", 3)+[""])[:4]
            if not sub.startswith("api/") or "sync=" in sub:
                self.send_error(400)
                return
            return forward(self, token, "/" + sub)
        _update_player_state(qs)

        if path == '/api/voice/status':
            from data_core.announcer import voice_status
            self._send_json(200, voice_status(), allow_gzip=False)
            return

        if path == '/api/announcement':
            from data_core.announcer import announcement
            try:
                clip = announcement(qs.get('name', [''])[0], qs.get('road') == ['1'],
                                    qs.get('arrival') == ['1'], qs.get('following', [''])[0])
            except Exception:
                clip = None
            self.send_response(200 if clip else 204)
            self.send_header('Content-Type', 'audio/wav')
            self.send_header('Content-Length', str(len(clip or b'')))
            self.end_headers()
            if clip:
                try:
                    self.wfile.write(clip)
                except (BrokenPipeError, ConnectionResetError):
                    self.close_connection = True
            return
        route = re.fullmatch(r"/api/route/(\d{1,12})/(-?\d{1,4})/(-?\d{1,4})", path)
        if route:
            from data_core.fusion.itinerary import itinerary
            self._send_json(200, {"stops": itinerary(*map(int, route.groups()))})
            return

        if path == "/api/basemap":
            from data_core.maptiles import basemap
            try:
                x,y,s,w,h = (float(qs[k][0]) for k in ("x","y","s","w","h"))
                if not (max(abs(x),abs(y)) <= 251000 and .001 <= s <= 6 and 0<w<=10000 and 0<h<=10000):
                    raise ValueError()
                self._send_json(200, basemap(x,y,s,w,h))
            except (KeyError, ValueError, OverflowError):
                self._send_json(400, [])
            return

        if path == "/api/player":
            self._send_json(200, {"ok": True}, allow_gzip=False)
            return

        if path == "/api/regions":
            from data_core.maptiles import labels
            self._send_json(200, {"regions": cached_regions(), "labels": labels()})
            return

        if path == "/api/map":
            from data_core.maptiles import summaries
            keys = (qs.get("keys") or [""])[0].split(",")
            self._send_json(200, {"tiles": summaries(keys)})
            return

        if path == "/api/position":
            try:
                x, y = float(qs["x"][0]), float(qs["y"][0])
                if not math.isfinite(x+y) or max(abs(x), abs(y)) > (_LIMIT+1)*CHUNK_SIZE_M:
                    raise ValueError()
                lat, lon = _WORLD_PROJ.m_to_latlon(x,y)
                self._send_json(200, {"lat":round(lat, 6), "lon":round(lon, 6)})
            except (ValueError, KeyError, TypeError):
                self._send_json(400, {"error":"invalid_point"})
            return

        if path == "/api/geocode":
            q = ((qs.get("q") or [""])[0] or "").strip()
            if not q:
                self._send_json(200, {"results": []})
                return
            global _LAST_GEOCODE
            q = q[:170]
            results = search_local(q, _get_player_xy())
            if not _CACHE_ONLY and qs.get("local") != ["1"] and not any(p["kind"]=="Координаты" or p.get("exact_city") for p in results[:1]):
                try:
                    import requests
                    key = "places_ru_" + q.casefold()
                    data = read_json_cache("geocode", key)
                    if data is None:
                        with _GEOCODE_LOCK:
                            time.sleep(max(0., 1.1 + _LAST_GEOCODE - time.monotonic()))
                            _LAST_GEOCODE = time.monotonic()
                            r = requests.get("https://nominatim.openstreetmap.org/search",
                                             params={"q": q, "format": "json", "limit": 7,
                                                     "accept-language": "ru"},
                                             headers={"User-Agent": "3d-map-local-viewer/2.0"}, timeout=8)
                            r.raise_for_status()
                            data = r.json()
                            if isinstance(data, list):
                                write_json_cache("geocode", key, data)
                    remote = []
                    for item in data:
                        name = ", ".join(item.get("display_name", q).split(", ")[:4])
                        result = coordinate(name, float(item["lat"]), float(item["lon"]), "OpenStreetMap")
                        if result:
                            if not any(abs(result["lat"]-p["lat"])+abs(result["lon"]-p["lon"])<.0004 for p in results):
                                remote.append(result)
                    # Explicit global search must not bury cities below local substring matches.
                    at = 1 if results and results[0]["name"].casefold()==q.casefold() else 0
                    results[at:at] = remote
                except (OSError, ValueError, KeyError) as exc:
                    self._send_json(200, {"results": results, "error": "geocoder_unavailable"})
                    return
            self._send_json(200, {"results": results})
            return

        if path == "/api/chunks":
            with _STATE_LOCK:
                building = [f"{cx}_{cy}" for cx, cy in sorted(_FAST_BUILDING | _HQ_BUILDING)]
                fast_building = [f"{cx}_{cy}" for cx, cy in sorted(_FAST_BUILDING)]
            self._send_json(200, {
                "chunk_size_m": CHUNK_SIZE_M, "district_version": 19,
                "welcome": MOSCOW_WELCOME if CHUNKS_DIR.name == "chunks_v5" else [0, 0],
                "cache_only": _CACHE_ONLY, "hq_enabled": _HQ_ENABLED and not _CACHE_ONLY,
                "origin": [_WORLD_PROJ.bbox.center_lat, _WORLD_PROJ.bbox.center_lon],
                "chunks": list_ready_chunks(CHUNKS_DIR),
                "building": building,
                "fast_building": fast_building,
                "fast_workers": _FAST_WORKERS,
            })
            return

        # Unified batch HQ updates endpoint: /api/chunks/updates?keys=0_0,1_0&px=...&py=...&vx=...&vy=...
        if path == "/api/chunks/updates":
            raw_keys = ((qs.get("keys") or [""])[0] or "").strip()
            out_chunks: dict[str, Any] = {}
            if raw_keys:
                for k_str in raw_keys.split(",")[:36]:
                    k_str = k_str.strip()
                    parts = k_str.split("_")
                    if len(parts) != 2:
                        continue
                    try:
                        cx, cy = int(parts[0]), int(parts[1])
                    except ValueError:
                        continue
                    if max(abs(cx), abs(cy)) > _LIMIT:
                        continue
                    is_hq_ready = chunk_file_path(cx, cy, CHUNKS_DIR).exists()
                    with _STATE_LOCK:
                        st = _PROGRESS.get((cx, cy))
                        if st:
                            entry = {
                                "done": bool(st["done"] or is_hq_ready),
                                "done_count": st["done_count"],
                                "total": st["total"],
                                "buildings": dict(st["buildings"]),
                            }
                        else:
                            entry = {"done": is_hq_ready, "done_count": 0, "total": 0, "buildings": {}}
                    if not entry["done"]:
                        _enqueue_hq(cx, cy)
                    out_chunks[k_str] = entry
            self._send_json(200, {"chunks": out_chunks})
            return

        mu = _UPDATES_RE.match(path)
        if mu:
            cx, cy = int(mu.group(1)), int(mu.group(2))
            if abs(cx) > _LIMIT or abs(cy) > _LIMIT:
                self._send_json(400, {"error": "chunk_out_of_range"})
                return
            is_hq_ready = chunk_file_path(cx, cy, CHUNKS_DIR).exists()
            with _STATE_LOCK:
                st = _PROGRESS.get((cx, cy))
                if st:
                    payload = {
                        "done": bool(st["done"] or is_hq_ready),
                        "done_count": st["done_count"],
                        "total": st["total"],
                        "buildings": dict(st["buildings"]),
                    }
                else:
                    payload = {"done": is_hq_ready, "done_count": 0, "total": 0, "buildings": {}}
            if not payload["done"]:
                _enqueue_hq(cx, cy)
            self._send_json(200, payload)
            return

        m = _CHUNK_RE.match(path)
        if m:
            cx, cy = int(m.group(1)), int(m.group(2))
            if abs(cx) > _LIMIT or abs(cy) > _LIMIT:
                self._send_json(400, {"error": "chunk_out_of_range"})
                return

            try:
                prio = int((qs.get("priority") or ["1"])[0])
            except ValueError:
                prio = 1

            hq_file = chunk_file_path(cx, cy, CHUNKS_DIR)
            fast_file = chunk_fast_file_path(cx, cy, CHUNKS_DIR)

            if hq_file.exists():
                self._send_chunk_file(hq_file, "hq")
                return

            if fast_file.exists():
                _enqueue_hq(cx, cy)
                self._send_chunk_file(fast_file, "fast")
                return

            # A saved route can cover stations well outside the city survey.
            # Serve it separately so it never replaces a normal map chunk.
            route = (qs.get("route") or [""])[0]
            if re.fullmatch(r"\d{1,12}", route) and (_CACHE_ONLY or (cx, cy) in _FAILED):
                from data_core.fusion.itinerary import route_chunk
                corridor = route_chunk(int(route), cx, cy)
                if corridor is not None:
                    corridor["chunk"] = {"stage": "route", "route": int(route)}
                    self._send_json(200, corridor)
                    return

            if _CACHE_ONLY:
                self.send_response(204)
                self.end_headers()
                return

            if qs.get("sync") == ["1"]:
                try:
                    build_chunk(cx, cy, out_dir=CHUNKS_DIR, force=False, use_yandex_raycast=True)
                    self._send_chunk_file(hq_file, "hq")
                except Exception as exc:
                    self._send_json(500, {"status": "error", "error": str(exc)})
                return

            _enqueue_fast(cx, cy, priority=prio)
            # Long-poll briefly so the browser receives 200 OK within <1ms of completion
            # instead of waiting on 202 polling intervals.
            wait_s = 6.0 if prio == 0 else 3.0
            deadline = time.monotonic() + wait_s
            with _FAST_COND:
                while True:
                    if (cx, cy) in _FAILED or hq_file.exists() or fast_file.exists():
                        break
                    rem = deadline - time.monotonic()
                    if rem <= 0:
                        break
                    _FAST_COND.wait(timeout=min(rem, 0.5))
                err = _FAILED.get((cx, cy))

            if hq_file.exists():
                self._send_chunk_file(hq_file, "hq")
                return
            if fast_file.exists():
                _enqueue_hq(cx, cy)
                self._send_chunk_file(fast_file, "fast")
                return
            if err:
                self._send_json(500, {"status": "error", "cx": cx, "cy": cy, "error": err})
            else:
                self._send_json(202, {"status": "building_fast", "cx": cx, "cy": cy, "key": f"{cx}_{cy}"}, allow_gzip=False)
            return

        if path == "/":
            self.send_response(302)
            self.send_header("Location", "/debug_renderer/hq_slice.html" + ("?" + parsed.query if parsed.query else ""))
            self.end_headers()
            return
        if not self._public_file():
            self.send_error(404)
            return
        super().do_GET()

    def _public_file(self):
        target = Path(self.translate_path(self.path)).resolve()
        return (target.is_file() and (target.is_relative_to(ROOT_DIR / "debug_renderer")
                or (target.is_relative_to(ROOT_DIR / "output") and target.suffix in
                    {".json", ".png", ".webp", ".jpg"})))

    def do_HEAD(self):
        if not self._public_file():
            self.send_error(404)
            return
        super().do_HEAD()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/api/voice/download":
            if _CACHE_ONLY:
                self._send_json(503, {"ok": False, "error": "offline"}, allow_gzip=False)
                return
            from data_core.announcer import start_voice_download
            self._send_json(202, start_voice_download(), allow_gzip=False)
            return

        if path == "/api/voice/remove":
            from data_core.announcer import remove_voice
            self._send_json(200, remove_voice(), allow_gzip=False)
            return

        if path == "/api/city" and not os.getenv("MAP_CITY_CHILD"):
            from data_core.cities import activate
            try:
                if self.headers.get("X-Map") != "city":
                    raise ValueError()
                token = activate(float(qs["lat"][0]),float(qs["lon"][0]),_CACHE_ONLY,_HQ_ENABLED,_FAST_WORKERS)
                self._send_json(200, {"prefix": "/city/"+token if token else ""})
            except (KeyError, ValueError, OSError):
                self._send_json(400, {"error":"invalid_city"})
            return
        city = re.fullmatch(r"/city/([^/]+)/api/building/inspect", path)
        if path == "/api/building/inspect" or (city and not os.getenv("MAP_CITY_CHILD")):
            try:
                content_len = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                content_len = 0
            if content_len <= 0 or content_len > 2_000_000:
                self._send_json(400, {"ok": False, "error": "invalid_content_length"}, allow_gzip=False)
                return
            try:
                raw_body = self.rfile.read(content_len)
                if city:
                    from data_core.cities import forward
                    return forward(self,city[1],"/api/building/inspect?"+parsed.query,raw_body)
                req_data = json.loads(raw_body.decode("utf-8"))
                building = req_data.get("building") if isinstance(req_data, dict) and "building" in req_data else req_data
                if not isinstance(building, dict):
                    self._send_json(400, {"ok": False, "error": "expected_building_object"}, allow_gzip=False)
                    return
                force = (qs.get("force") or ["0"])[0] == "1"
                from data_core.building_inspector import inspect_building
                payload = inspect_building(building, force=force)
                self._send_json(200, payload, allow_gzip=True)
            except ImportError:
                self._send_json(503, {"ok": False, "error": "ml_unavailable"}, allow_gzip=False)
            except Exception as exc:
                print(f"[chunk-server] /api/building/inspect failed: {exc}")
                self._send_json(500, {"ok": False, "error": str(exc)}, allow_gzip=False)
            return

        self._send_json(404, {"ok": False, "error": "not_found"}, allow_gzip=False)

    def log_message(self, format: str, *args) -> None:
        if (
            args
            and isinstance(args[0], str)
            and (
                (args[0].startswith("GET /api/chunk/") and "/updates" not in args[0])
                or args[0].startswith("POST /api/building/inspect")
            )
        ):
            print(f"[chunk-server] {args[0]} -> {args[1] if len(args) > 1 else ''}")


def main(argv: list[str] | None = None, on_ready=None, on_server=None) -> None:
    parser = argparse.ArgumentParser(description="3D-Map 2-Phase Progressive 500x500m Chunk Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8767)
    parser.add_argument("--cache-only", action="store_true", help="Serve only already-built chunks without downloading new data")
    parser.add_argument("--no-hq", action="store_true", help="Build geometry without background panorama downloads")
    parser.add_argument("--workers", type=int, default=3, help="Number of concurrent fast-phase chunk builders")
    args = parser.parse_args(argv)

    global _CACHE_ONLY, _FAST_WORKERS, _HQ_ENABLED
    _CACHE_ONLY = bool(args.cache_only or offline())
    _HQ_ENABLED = not args.no_hq
    if _CACHE_ONLY:
        os.environ["MAP_OFFLINE"] = "1"
    _FAST_WORKERS = max(1, min(6, int(args.workers)))

    os.chdir(ROOT_DIR)
    if not os.getenv("MAP_CITY_CHILD"):
        threading.Thread(target=cached_regions, name="local-search", daemon=True).start()
    server = MapServer((args.host, args.port), ChunkHTTPHandler)
    print(f"[chunk-server] Serving {ROOT_DIR} on http://{args.host}:{args.port} (fast_workers={_FAST_WORKERS})")
    print(f"[chunk-server] Viewer: http://{args.host}:{args.port}/debug_renderer/hq_slice.html")
    try:
        if on_server is not None:
            on_server(server)
        if on_ready is not None:
            on_ready(server.server_port)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
