from __future__ import annotations

import argparse
import json
import threading
import time
from pathlib import Path
from typing import Any

from data_core.build_scene_v4 import build_scene_v4
from data_core.config import OUTPUT_DIR, LocalProjector, TileBBox, world_origin
import os
from data_core.fusion.appearance import (
    HQ_FEATURE_VERSION,
    is_hq_stale,
    read_hq,
    refresh_stats,
    resolve_appearance,
    save_hq,
)

CHUNK_SIZE_M = 500.0
CHUNK_FEATURE_VERSION = 2
# Presnya. Keep the metric grid stable for existing tiles and bookmarks.
MOSCOW_WELCOME = (3 * CHUNK_SIZE_M, -19 * CHUNK_SIZE_M)
_ORIGIN = world_origin()
_CUSTOM = bool(os.environ.get("MAP_ORIGIN", "").strip())
LEGACY_DIR = OUTPUT_DIR / ("chunks_" + _ORIGIN.tile_id if _CUSTOM else "chunks")
CHUNKS_DIR = OUTPUT_DIR / ("chunks_v5_" + _ORIGIN.tile_id if _CUSTOM else "chunks_v5")
CHUNKS_DIR.mkdir(parents=True, exist_ok=True)

# A single UTM projection for the current region, including all neighbouring tiles.
_WORLD_PROJ = LocalProjector(_ORIGIN)
_BUILD_LOCKS: dict[tuple[int, int], threading.Lock] = {}
_GLOBAL_LOCK = threading.Lock()


class ChunkProjector(LocalProjector):
    """Projects WGS84 <-> global world metric coordinates anchored to the selected origin,
    while clipping to a specific 500x500 m chunk (cx, cy)."""

    def __init__(self, cx: int, cy: int, chunk_size_m: float = CHUNK_SIZE_M) -> None:
        self.cx = cx
        self.cy = cy
        self.chunk_size_m = chunk_size_m
        self.utm_epsg = _WORLD_PROJ.utm_epsg
        self._to_utm = _WORLD_PROJ._to_utm
        self._to_wgs = _WORLD_PROJ._to_wgs
        self._ox = _WORLD_PROJ._ox
        self._oy = _WORLD_PROJ._oy

        half = chunk_size_m * 0.5
        self.min_x = cx * chunk_size_m - half
        self.max_x = cx * chunk_size_m + half
        self.min_y = cy * chunk_size_m - half
        self.max_y = cy * chunk_size_m + half

        s_lat, w_lon = self.m_to_latlon(self.min_x, self.min_y)
        n_lat, e_lon = self.m_to_latlon(self.max_x, self.max_y)
        if _CUSTOM:
            lat, lon = zip(*(self.m_to_latlon(x,y) for x in (self.min_x, self.max_x)
                             for y in (self.min_y, self.max_y)))
            s_lat, w_lon, n_lat, e_lon = min(lat), min(lon), max(lat), max(lon)
        # Small padding (~15m) on WGS84 bbox so OSM ways crossing borders aren't dropped before clipping
        self.bbox = TileBBox(
            tile_id=(f"{_ORIGIN.tile_id}_" if _CUSTOM else "") + f"chunk_{cx}_{cy}",
            south=round(s_lat - 0.00012, 6),
            west=round(w_lon - 0.00020, 6),
            north=round(n_lat + 0.00012, 6),
            east=round(e_lon + 0.00020, 6),
        )


def chunk_file_path(cx: int, cy: int, out_dir: Path = CHUNKS_DIR) -> Path:
    return out_dir / f"chunk_{cx}_{cy}.json"


def chunk_fast_file_path(cx: int, cy: int, out_dir: Path = CHUNKS_DIR) -> Path:
    return out_dir / f"chunk_{cx}_{cy}_fast.json"


def list_ready_chunks(out_dir: Path = CHUNKS_DIR) -> list[dict[str, Any]]:
    out_dir.mkdir(parents=True, exist_ok=True)
    res: list[dict[str, Any]] = []
    seen: set[tuple[int, int]] = set()
    for p in sorted(out_dir.glob("chunk_*_*.json")):
        if p.stem.endswith("_fast"):
            continue
        parts = p.stem.split("_")
        if len(parts) == 3:
            try:
                cx, cy = int(parts[1]), int(parts[2])
                seen.add((cx, cy))
                res.append({"cx": cx, "cy": cy, "key": f"{cx}_{cy}", "stage": "hq", "size_kb": round(p.stat().st_size / 1024.0, 1)})
            except ValueError:
                pass
    for p in sorted(out_dir.glob("chunk_*_*_fast.json")):
        parts = p.stem.split("_")
        if len(parts) == 4 and parts[3] == "fast":
            try:
                cx, cy = int(parts[1]), int(parts[2])
                if (cx, cy) not in seen:
                    res.append({"cx": cx, "cy": cy, "key": f"{cx}_{cy}", "stage": "fast", "size_kb": round(p.stat().st_size / 1024.0, 1)})
            except ValueError:
                pass
    return res


def _apply_hq_to_building(b: dict[str, Any], hq: dict[str, Any]) -> None:
    resolve_appearance(b, hq)


def _save_tile(path, topo):
    refresh_stats(topo)
    tmp = path.with_suffix(f".{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(topo, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    tmp.replace(path)


def build_chunk_fast(cx: int, cy: int, out_dir: Path = CHUNKS_DIR, force: bool = False) -> Path:
    """Phase 1 (~1.5-3.5s): Builds chunk geometry + OSM/2GIS base colors + osm_id cached HQ facades
    WITHOUT waiting for uncached Yandex panoramas / SegFormer or uncached Reformagkh."""
    out_dir.mkdir(parents=True, exist_ok=True)
    hq_target = chunk_file_path(cx, cy, out_dir)
    if not force and hq_target.exists():
        return hq_target
    fast_target = chunk_fast_file_path(cx, cy, out_dir)
    if not force and fast_target.exists():
        return fast_target

    with _GLOBAL_LOCK:
        lock = _BUILD_LOCKS.setdefault((cx, cy), threading.Lock())

    with lock:
        if not force and hq_target.exists():
            return hq_target
        if not force and fast_target.exists():
            return fast_target
        t0 = time.time()
        proj = ChunkProjector(cx, cy)
        topo = build_scene_v4(
            bbox=proj.bbox,
            out_dir=out_dir,
            use_yandex_raycast=False,
            proj=proj,
            save_debug_images=False,
            out_filename=f"chunk_{cx}_{cy}_fast.json",
            fast_phase=True,
            write_output_file=False,
        )
        hits = topo["stats"]["facade_cache_hits"]
        count = len(topo["buildings"])
        stage = "hq" if hits == count else "fast"
        target = hq_target if stage == "hq" else fast_target
        topo["chunk"] = {
            "cx": cx,
            "cy": cy,
            "size_m": CHUNK_SIZE_M,
            "key": f"{cx}_{cy}",
            "stage": stage,
            "feature_version": CHUNK_FEATURE_VERSION,
        }
        _save_tile(target, topo)
        if force:
            (fast_target if stage == "hq" else hq_target).unlink(missing_ok=True)
        print(f"[chunk] {stage} ({cx},{cy}) in {time.time()-t0:.1f}s, {hits}/{count} facade cache hits")
        return target


def is_chunk_stale(topo: dict[str, Any]) -> bool:
    """True when a cached chunk predates current surface/architecture features."""
    chunk = topo.get("chunk") or {}
    env = topo.get("environment") or {}
    return int(chunk.get("feature_version") or 1) < CHUNK_FEATURE_VERSION or "paved_yards" not in env


def has_stale_hq(topo: dict[str, Any]) -> bool:
    """True when a chunk has buildings whose HQ cache predates HQ_FEATURE_VERSION."""
    chunk = topo.get("chunk") or {}
    if int(chunk.get("hq_feature_version") or 1) >= HQ_FEATURE_VERSION:
        return False
    for b in topo.get("buildings") or []:
        hq = read_hq(b)
        if is_hq_stale(hq):
            return True
    return False


def upgrade_chunk_from_cache(
    cx: int,
    cy: int,
    out_dir: Path = CHUNKS_DIR,
) -> dict[str, dict[str, Any]] | None:
    """Fast (~0.1s), zero-network in-place upgrade for an existing cached chunk.
    Adds satellite-derived `paved_yards`, cleans trees on paved yards, updates sunlit
    roof colors, refreshes series archetypes, and applies any v2 HQ cache records.
    """
    hq_target = chunk_file_path(cx, cy, out_dir)
    fast_target = chunk_fast_file_path(cx, cy, out_dir)
    target = hq_target if hq_target.exists() else (fast_target if fast_target.exists() else None)
    if target is None:
        return None

    with _GLOBAL_LOCK:
        lock = _BUILD_LOCKS.setdefault((cx, cy), threading.Lock())

    with lock:
        target = hq_target if hq_target.exists() else (fast_target if fast_target.exists() else None)
        if target is None:
            return None
        try:
            topo = json.loads(target.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not is_chunk_stale(topo):
            return None

        t0 = time.time()
        proj = ChunkProjector(cx, cy)
        env = topo.setdefault("environment", {})
        buildings = topo.get("buildings") or []
        changed_apps: dict[str, dict[str, Any]] = {}

        # 1. Refresh series archetypes for newly classified Russian building series
        from data_core.fusion.archetypes import classify_archetype
        for b in buildings:
            p = b.get("passport") or {}
            if p.get("series") and p.get("type_source") != "local" and not p.get("landmark"):
                arch = classify_archetype(
                    p.get("building_type") or "yes",
                    p.get("series"),
                    p.get("year"),
                    p.get("levels"),
                    p.get("wall_material"),
                )
                if arch.id != p.get("archetype") and p.get("arch_class") not in ("religious", "retail"):
                    p["archetype"] = arch.id
                    p["arch_class"] = arch.arch_class
                    p["balconies"] = arch.balconies

        # 2. Apply any already-upgraded v2 HQ facade records from cache/facade_hq_osm
        for b in buildings:
            hq = read_hq(b)
            if hq is not None and int(hq.get("hq_version") or 1) >= HQ_FEATURE_VERSION:
                resolve_appearance(b, hq)
                changed_apps[b["id"]] = b["appearance"]

        # 3. Extract paved_yards & sunlit roof colors from local Esri cache (zero network!)
        if "paved_yards" not in env:
            paved_yards_out: list[dict[str, Any]] = []
            try:
                from shapely.geometry import Point, Polygon, box as sh_box
                from shapely.ops import unary_union
                from shapely.prepared import prep as _prep_geom
                from data_core.fetchers.sat_esri import fetch_esri_satellite
                from vision.trees_sat import detect_paved_surfaces_from_sat, sample_roof_colors_with_parallax

                sat = fetch_esri_satellite(proj.bbox, proj, cache_only=True)
                px_m = topo.get("parallax_m") or [0.0, 0.0]
                dx_m, dy_m = float(px_m[0]), float(px_m[1])

                def _ring_poly(ring, holes=None):
                    if not ring or len(ring) < 3:
                        return None
                    gp = Polygon(ring, holes or [])
                    if not gp.is_valid:
                        gp = gp.buffer(0)
                    return None if gp.is_empty else gp

                bld_polys = [p for b in buildings for p in (_ring_poly(b.get("footprint_m"), b.get("holes_m")),) if p is not None]
                green_osm = []
                forest_polys = []
                for ga in env.get("green_areas") or []:
                    gp = _ring_poly(ga.get("exterior_m") or ga.get("polygon_m"), ga.get("holes_m"))
                    if gp is not None:
                        green_osm.append({"kind": ga.get("kind"), "poly_m": gp})
                        if ga.get("kind") in ("forest", "wood"):
                            forest_polys.append(gp)
                water_osm = []
                for w in env.get("water") or []:
                    wp = _ring_poly(w.get("exterior_m") or w.get("polygon_m"), w.get("holes_m"))
                    if wp is not None:
                        water_osm.append({"poly_m": wp})

                osm_like = {
                    "buildings": [{"poly_m": p} for p in bld_polys],
                    "neighbor_buildings": [],
                    "green_areas": green_osm,
                    "water": water_osm,
                    "roads": env.get("roads_centerlines") or [],
                }
                raw_yards = detect_paved_surfaces_from_sat(sat, osm_like, parallax_dx_m=dx_m, parallax_dy_m=dy_m)

                cut_parts = []
                if bld_polys:
                    cut_parts.append(unary_union(bld_polys).buffer(0.10))
                for layer in ("unified_asphalt", "sidewalks", "water"):
                    polys = [p for item in (env.get(layer) or []) for p in (_ring_poly(item.get("exterior_m") or item.get("polygon_m"), item.get("holes_m")),) if p is not None]
                    if polys:
                        cut_parts.append(unary_union(polys))
                if forest_polys:
                    cut_parts.append(unary_union(forest_polys))
                yard_cut = unary_union(cut_parts) if cut_parts else None
                tile_box = sh_box(proj.min_x, proj.min_y, proj.max_x, proj.max_y)

                yard_polys = []
                for idx_y, pyard in enumerate(raw_yards):
                    yp = _ring_poly(pyard["exterior_m"], pyard.get("holes_m"))
                    if yp is None:
                        continue
                    yp = yp.intersection(tile_box)
                    if yard_cut is not None:
                        yp = yp.difference(yard_cut)
                    yp = yp.simplify(0.2, preserve_topology=True)
                    parts = [yp] if yp.geom_type == "Polygon" else [g for g in getattr(yp, "geoms", []) if g.geom_type == "Polygon"]
                    for p in parts:
                        if p.area >= 35.0:
                            yard_polys.append(p)
                            paved_yards_out.append({
                                "id": f"sat_yard_{idx_y}",
                                "surface_class": "yard_asphalt",
                                "exterior_m": [[round(x, 2), round(y, 2)] for x, y in list(p.exterior.coords)[:-1]],
                                "holes_m": [[[round(x, 2), round(y, 2)] for x, y in list(h.coords)[:-1]] for h in p.interiors],
                            })

                if yard_polys and env.get("trees"):
                    yard_excl = _prep_geom(unary_union([p.buffer(0.25) for p in yard_polys]))
                    env["trees"] = [t for t in env["trees"] if not yard_excl.contains(Point(float(t["x_m"]), float(t["y_m"])))]

                # Refresh sunlit satellite roof colors (without overriding OSM roof tags)
                roof_hex_map = sample_roof_colors_with_parallax(sat, buildings, dx_m, dy_m)
                for b in buildings:
                    app = b.get("appearance") or {}
                    if app.get("roof_source") == "satellite" and b["id"] in roof_hex_map:
                        app["roof_hex"] = roof_hex_map[b["id"]]
            except (FileNotFoundError, OSError, ValueError):
                pass
            env["paved_yards"] = paved_yards_out

        chunk_meta = topo.setdefault("chunk", {"cx": cx, "cy": cy, "size_m": CHUNK_SIZE_M, "key": f"{cx}_{cy}"})
        chunk_meta["feature_version"] = CHUNK_FEATURE_VERSION
        _save_tile(target, topo)
        print(
            f"[chunk-upgrade] ({cx},{cy}) upgraded in {time.time() - t0:.2f}s "
            f"(paved_yards={len(env.get('paved_yards') or [])}, hq_applied={len(changed_apps)})"
        )
        return changed_apps


def enrich_chunk_progressive(
    cx: int,
    cy: int,
    get_player_xy,
    on_batch_ready,
    out_dir: Path = CHUNKS_DIR,
    step_buildings: int = 4,
    should_preempt=None,
    should_pause=None,
    upgrade_stale_hq: bool = False,
) -> Path | None:
    """Phase 2: Progressively enriches uncached buildings in a chunk in mini-batches of `step_buildings`,
    always picking buildings CLOSEST to the player's current (x, y) first!
    Supports preemption when the player moves to a closer chunk needing HQ."""
    from shapely.geometry import LineString
    from cv_pipeline.facade_hq import extract_hq_facades_batch
    from data_core.build_scene_v4 import _make_terrain_sampler
    from data_core.config import CACHE_DIR

    hq_target = chunk_file_path(cx, cy, out_dir)
    fast_target = chunk_fast_file_path(cx, cy, out_dir)
    if upgrade_stale_hq and hq_target.exists():
        source_file = hq_target
    else:
        if hq_target.exists():
            return hq_target
        if not fast_target.exists():
            build_chunk_fast(cx, cy, out_dir=out_dir)
            if hq_target.exists():
                return hq_target
        source_file = fast_target

    topo = json.loads(source_file.read_text(encoding="utf-8"))
    proj = ChunkProjector(cx, cy)
    terrain_sampler = _make_terrain_sampler(topo["terrain"], topo["bounds_m"])
    env = topo.get("environment") or {}
    roads = env.get("roads_centerlines") or []
    road_lines = [LineString(r["coords_m"]) for r in roads if len(r.get("coords_m") or []) >= 2]
    major_road_lines = [
        LineString(r["coords_m"])
        for r in roads
        if len(r.get("coords_m") or []) >= 2 and r.get("kind") in ("primary", "secondary", "tertiary", "residential")
    ]

    hq_cache_dir = CACHE_DIR / "facade_hq_osm"
    hq_cache_dir.mkdir(parents=True, exist_ok=True)
    tex_tmp_dir = hq_cache_dir / "tex"
    tex_tmp_dir.mkdir(parents=True, exist_ok=True)

    all_blds = topo.get("buildings") or []
    remaining: list[dict[str, Any]] = []
    done_count = 0
    initial_updates: dict[str, dict[str, Any]] = {}
    for b in all_blds:
        hq = read_hq(b, hq_cache_dir)
        if hq and not (upgrade_stale_hq and is_hq_stale(hq)):
            _apply_hq_to_building(b, hq)
            initial_updates[b["id"]] = b["appearance"]
            done_count += 1
        elif not upgrade_stale_hq or is_hq_stale(hq):
            remaining.append(b)
        else:
            done_count += 1

    total = len(all_blds)
    on_batch_ready(initial_updates, done_count, total, done=(len(remaining) == 0))

    dirty = False
    while remaining:
        # Pause briefly ONLY if an urgent fast chunk right under the player is building
        if should_pause is not None:
            while should_pause():
                time.sleep(0.2)

        # Yield immediately if player moved to a closer chunk needing HQ!
        if should_preempt is not None and should_preempt():
            if dirty:
                _save_tile(source_file, topo)
            print(f"[chunk-hq] Preempted ({cx}, {cy}) at {done_count}/{total} to serve closer chunk")
            return None

        px, py = get_player_xy()
        remaining.sort(key=lambda b: (b["centroid_m"][0] - px) ** 2 + (b["centroid_m"][1] - py) ** 2)
        batch = remaining[:step_buildings]
        remaining = remaining[step_buildings:]

        batch_res = extract_hq_facades_batch(
            buildings=batch,
            proj=proj,
            road_lines=road_lines,
            major_road_lines=major_road_lines,
            terrain_sample_fn=terrain_sampler,
            tex_dir=tex_tmp_dir,
            max_workers=8,
            batch_size=2,
            save_textures=False,
        )
        updates: dict[str, dict[str, Any]] = {}
        for b in batch:
            hq = batch_res.get(b["id"])
            if hq is not None:
                save_hq(b, hq, hq_cache_dir)
                _apply_hq_to_building(b, hq)
                updates[b["id"]] = b["appearance"]
                dirty = True
            done_count += 1

        on_batch_ready(updates, done_count, total, done=(len(remaining) == 0))

    chunk_meta = topo.setdefault("chunk", {"cx": cx, "cy": cy, "size_m": CHUNK_SIZE_M, "key": f"{cx}_{cy}"})
    chunk_meta.update(stage="hq", hq_feature_version=HQ_FEATURE_VERSION)
    chunk_meta.setdefault("feature_version", CHUNK_FEATURE_VERSION)
    _save_tile(hq_target, topo)
    if source_file != hq_target:
        try:
            fast_target.unlink(missing_ok=True)
        except Exception:
            pass
    print(f"[chunk-hq] Phase 2 complete ({cx}, {cy}): {total} buildings saved to {hq_target.name}")
    return hq_target


def build_chunk(
    cx: int,
    cy: int,
    out_dir: Path = CHUNKS_DIR,
    force: bool = False,
    use_yandex_raycast: bool = True,
) -> Path:
    """Builds a single 500x500 m chunk (cx, cy) into output/chunks/chunk_{cx}_{cy}.json."""
    out_dir.mkdir(parents=True, exist_ok=True)
    target = chunk_file_path(cx, cy, out_dir)
    if target.exists() and not force:
        return target

    with _GLOBAL_LOCK:
        lock = _BUILD_LOCKS.setdefault((cx, cy), threading.Lock())

    with lock:
        if target.exists() and not force:
            return target
        t0 = time.time()
        proj = ChunkProjector(cx, cy)
        tmp_name = f"chunk_{cx}_{cy}.json.tmp"
        topo = build_scene_v4(
            bbox=proj.bbox,
            out_dir=out_dir,
            use_yandex_raycast=use_yandex_raycast,
            proj=proj,
            save_debug_images=False,
            out_filename=tmp_name, write_output_file=False,
        )
        topo["chunk"] = {
            "cx": cx,
            "cy": cy,
            "size_m": CHUNK_SIZE_M,
            "key": f"{cx}_{cy}",
            "stage": "hq",
            "feature_version": CHUNK_FEATURE_VERSION,
            "hq_feature_version": HQ_FEATURE_VERSION,
        }
        _save_tile(target, topo)
        print(f"[chunk] Ready chunk ({cx}, {cy}) in {time.time() - t0:.1f}s -> {target.name}")
        return target


def main() -> None:
    parser = argparse.ArgumentParser(description="500x500m Minecraft-style 3D City Chunk Builder")
    parser.add_argument("--chunks", nargs="*", help="Chunk coords like 0,0 1,0 0,1")
    parser.add_argument("--radius", type=int, default=None, help="Build square grid [-R..R] x [-R..R]")
    parser.add_argument("--force", action="store_true", help="Rebuild existing chunks")
    parser.add_argument("--no-yandex", action="store_true", help="Skip Yandex panorama raycast")
    args = parser.parse_args()

    coords: list[tuple[int, int]] = []
    if args.radius is not None:
        r = max(0, args.radius)
        for cy in range(-r, r + 1):
            for cx in range(-r, r + 1):
                coords.append((cx, cy))
    if args.chunks:
        for item in args.chunks:
            cx_s, cy_s = item.split(",")
            coords.append((int(cx_s.strip()), int(cy_s.strip())))
    if not coords:
        coords = [(0, 0)]

    for cx, cy in coords:
        build_chunk(cx, cy, force=args.force, use_yandex_raycast=not args.no_yandex)


if __name__ == "__main__":
    main()
