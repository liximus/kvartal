from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import math
import time
from pathlib import Path
from typing import Any

import numpy as np
import requests
from shapely.geometry import LineString, Polygon

from data_core.config import (
    CACHE_DIR,
    KOPTEVO_BBOX,
    OUTPUT_DIR,
    LocalProjector,
    TileBBox,
)
from data_core.fetchers.dem_terrarium import fetch_terrain_grid
from data_core.fetchers.osm import extract_osm_features
from data_core.fetchers.reformagkh import fetch_house_passport
from data_core.fetchers.sat_esri import fetch_esri_satellite
from data_core.fusion.topology import build_world_topology
from data_core.fusion.appearance import cache_file, initial_appearance, read_hq, refresh_stats, resolve_appearance, save_hq
from data_core.fusion.fallback_palette import _fallback_palette_from_passport
from vision.trees_sat import (
    detect_trees_v4,
    estimate_satellite_parallax,
    sample_roof_colors_with_parallax,
)


def _make_terrain_sampler(terrain: dict[str, Any], bounds_m: dict[str, Any]):
    heights = np.array(terrain["heights_m"], dtype=np.float32)
    rows, cols = heights.shape
    b = terrain.get("bounds_m") or bounds_m
    min_x, max_x = float(b["min_x"]), float(b["max_x"])
    min_y, max_y = float(b["min_y"]), float(b["max_y"])

    def sample(x: float, y: float) -> float:
        u = np.clip((x - min_x) / max(1e-6, max_x - min_x), 0.0, 1.0) * (cols - 1)
        v = np.clip((max_y - y) / max(1e-6, max_y - min_y), 0.0, 1.0) * (rows - 1)
        c0 = int(math.floor(u))
        r0 = int(math.floor(v))
        c1 = min(cols - 1, c0 + 1)
        r1 = min(rows - 1, r0 + 1)
        du = u - c0
        dv = v - r0
        return float(
            (1 - du) * (1 - dv) * heights[r0, c0]
            + du * (1 - dv) * heights[r0, c1]
            + (1 - du) * dv * heights[r1, c0]
            + du * dv * heights[r1, c1]
        )

    return sample


def build_scene_v4(
    bbox: TileBBox,
    out_dir: Path,
    use_yandex_raycast: bool = True,
    proj: LocalProjector | None = None,
    save_debug_images: bool = True,
    out_filename: str = "scene_ir.json",
    fast_phase: bool = False,
    write_output_file: bool = True,
) -> dict[str, Any]:
    t0 = time.time()
    out_dir.mkdir(parents=True, exist_ok=True)
    if proj is None:
        proj = LocalProjector(bbox)
    print(f"[v4] Building tile '{bbox.tile_id}' ({proj.bounds_m['width_m']}m x {proj.bounds_m['height_m']}m){' [FAST]' if fast_phase else ''}...")

    # 1. Fetch independent raw layers IN PARALLEL (OSM, DEM, Esri z18)!
    print("[v4] 1/5 Fetching OSM, DEM, Esri z18 in parallel...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
        fut_osm = ex.submit(extract_osm_features, bbox, proj)
        fut_dem = ex.submit(fetch_terrain_grid, bbox, proj, 80)
        fut_sat = ex.submit(fetch_esri_satellite, bbox, proj)

        osm_data = fut_osm.result()
        # Missing imagery must not prevent streets and buildings from loading.
        missing_layers = []
        def optional(future, layer, fallback):
            try:
                return future.result()
            except (OSError, ValueError, KeyError, requests.RequestException) as exc:
                missing_layers.append(layer)
                print(f"[scene] {layer} unavailable ({type(exc).__name__})")
                return fallback

        from data_core.fetchers.dem_terrarium import TerrainGrid
        dgis_data = {"buildings": [], "api_status": "disabled", "photos_downloaded": 0}
        terrain_grid = optional(fut_dem, "dem", TerrainGrid(np.zeros((2,2)), proj.min_x, proj.max_x,
                                                             proj.min_y, proj.max_y, "flat_fallback"))
        sat = optional(fut_sat, "satellite", None)

    reforma_map: dict[str, dict[str, Any]] = {}
    # This particular passport provider stores Moscow addresses. Avoid attaching
    # a city passport to a namesake street in another locality.
    from data_core.fetchers.reformagkh import in_service_region
    reforma_jobs = [b for b in osm_data["buildings"] if b.get("addr_street") and b.get("addr_housenumber")
                    and in_service_region(b)]
    if reforma_jobs:
        if fast_phase:
            # In fast phase, ONLY read already-cached Reformagkh passports (zero network stalls!)
            from data_core.config import read_json_cache
            for b_item in reforma_jobs:
                ck = f"msk|{b_item['addr_street'].strip().lower()}|{b_item['addr_housenumber'].strip().lower()}"
                cached_p = read_json_cache("reformagkh", ck)
                if cached_p and cached_p.get("found"):
                    reforma_map[b_item["id"]] = cached_p
        else:
            def _fetch_ref(b_item: dict[str, Any]):
                p = fetch_house_passport(b_item["addr_street"], b_item["addr_housenumber"])
                return b_item["id"], p

            with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
                for bid, p in ex.map(_fetch_ref, reforma_jobs):
                    if p:
                        reforma_map[bid] = p
    terrain = terrain_grid.to_dict(sat_texture_rel=None)
    terrain_sampler = terrain_grid.sample_xy

    print(
        f"[v4]   OSM buildings={len(osm_data['buildings'])}, 2GIS status={dgis_data['api_status']} "
        f"buildings={len(dgis_data['buildings'])} photos={dgis_data['photos_downloaded']}"
    )

    # 2. Vision: Parallax estimation + Trees CV
    print("[v4] 2/5 Estimating satellite parallax & detecting trees...")
    if sat is not None:
        dx_m, dy_m = estimate_satellite_parallax(sat, osm_data)
        trees = detect_trees_v4(sat, osm_data, parallax_dx_m=dx_m, parallax_dy_m=dy_m)
    else:
        dx_m, dy_m = 0., 0.
        trees = [{"x_m": t["x"], "y_m": t["y"], "height_m": t.get("height_m") or 8.,
                  "crown_radius_m": (t.get("diameter_m") or 5) / 2, "source": "osm",
                  "leaf_type": t.get("leaf_type")} for t in osm_data["osm_trees"]]
    print(f"[v4]   Parallax=({dx_m:+.2f}m, {dy_m:+.2f}m), detected trees={len(trees)}")

    # 3. Topology Fusion -> world_topology.json
    print("[v4] 3/5 Building clean world_topology.json (unary_union roads, curbs, bridges, cars)...")
    topo = build_world_topology(
        bbox=bbox,
        proj=proj,
        osm_data=osm_data,
        dgis_data=dgis_data,
        reforma_map=reforma_map,
        terrain=terrain,
        terrain_sampler=terrain_sampler,
        trees=trees,
        sat_image=sat,
        parallax_m=(dx_m, dy_m),
    )
    topo["parallax_m"] = [dx_m, dy_m]
    topo["stats"]["missing_layers"] = missing_layers
    if save_debug_images:
        topo_path = out_dir / "world_topology.json"
        topo_path.write_text(json.dumps(topo, ensure_ascii=False), encoding="utf-8")

    # 4. Vision: Facade DNA (2GIS photos + v2 HQ rectified wall colors & exact per-edge balconies!)
    print(f"[v4] 4/5 Analyzing facade DNA + v2 HQ per-edge balconies for {len(topo['buildings'])} buildings...")
    roof_hex_map = sample_roof_colors_with_parallax(sat, topo["buildings"], dx_m, dy_m) if sat is not None else {}
    all_polys = {b["id"]: Polygon(b["footprint_m"], b.get("holes_m", [])) for b in topo["buildings"] if len(b["footprint_m"]) >= 3}

    road_lines = [
        LineString(r["coords_m"])
        for r in osm_data["roads"]
        if len(r["coords_m"]) >= 2 and r["kind"] not in ("footway", "path", "cycleway", "steps")
    ]
    major_road_lines = [
        LineString(r["coords_m"])
        for r in osm_data["roads"]
        if len(r["coords_m"]) >= 2 and r["kind"] in ("primary", "secondary", "tertiary", "residential")
    ]
    hq_cache_dir = CACHE_DIR / "facade_hq_osm"
    legacy_hq_dir = CACHE_DIR / "facade_hq_v6"
    tex_tmp_dir = hq_cache_dir / "tex"

    sess = requests.Session()
    dna_records: list[dict[str, Any]] = []
    src_counts = {"hq_rectified_pano": 0, "2GIS": 0, "fallback_passport": 0}
    dgis_photos_checked = 0
    dgis_photos_passed = 0

    # Pass 4a: Fast 2GIS/passport DNA + Smart osm_id cache lookup
    hq_by_id: dict[str, dict[str, Any]] = {}
    uncached_buildings: list[dict[str, Any]] = []
    cache_hits = 0

    for b in topo["buildings"]:
        p = b["passport"]
        if fast_phase:
            # Zero-ML instant base appearance from OSM/archetype palette (Phase 2 enriches via SegFormer in background!)
            fb = _fallback_palette_from_passport(p, b["id"])
            dna = {
                "source": "fallback_passport",
                "pri_hex": fb.get("pri_hex") or "#c4b8a6",
                "base_hex": fb.get("base_hex") or "#76726c",
                "acc_hex": fb.get("acc_hex"),
                "pri_l_star": fb.get("pri_l_star", 65.0),
                "bay_width_m": 3.2,
                "dgis_photos_checked": 0,
                "dgis_photos_passed": 0,
            }
        else:
            from vision.facade_dna import analyze_building_facade_dna
            dna = analyze_building_facade_dna(
                building=b,
                all_building_polys=all_polys,
                proj=proj,
                sess=sess,
                use_yandex_raycast=False,
            )
            dna_records.append(dna)
            dgis_photos_checked += dna.get("dgis_photos_checked", 0)
            dgis_photos_passed += dna.get("dgis_photos_passed", 0)
        initial_appearance(b, dna, roof_hex_map.get(b["id"]))
        if use_yandex_raycast or fast_phase:
            hq = read_hq(b)
            if hq is None and legacy_hq_dir.exists() and "#" not in b["id"] and not cache_file(b).exists():
                legacy_key = hashlib.sha1(f"{b['id']}_{dna['pri_hex']}".encode()).hexdigest()[:16]
                from data_core.fusion.appearance import read_record
                hq = read_record(legacy_hq_dir / f"{legacy_key}.json")
            if hq is not None:
                hq_by_id[b["id"]] = hq
                cache_hits += 1
            else:
                uncached_buildings.append(b)

    # Pass 4b: Parallel pano download (14 threads) + Batched ONNX/GPU SegFormer for ONLY uncached osm_ids!
    if use_yandex_raycast and uncached_buildings:
        print(
            f"[v4]   Smart osm_id cache: {cache_hits} hits, {len(uncached_buildings)} new buildings -> "
            f"parallel download + batched ONNX SegFormer..."
        )
        hq_cache_dir.mkdir(parents=True, exist_ok=True)
        from cv_pipeline.facade_hq import extract_hq_facades_batch
        batch_res = extract_hq_facades_batch(
            buildings=uncached_buildings,
            proj=proj,
            road_lines=road_lines,
            major_road_lines=major_road_lines,
            terrain_sample_fn=terrain_sampler,
            tex_dir=tex_tmp_dir,
            max_workers=14,
            batch_size=8,
            save_textures=False,
        )
        for b in uncached_buildings:
            hq = batch_res.get(b["id"])
            if hq is not None:
                hq_by_id[b["id"]] = hq
                save_hq(b, hq)
    elif use_yandex_raycast:
        print(f"[v4]   Smart osm_id cache: 100% hit ({cache_hits}/{len(topo['buildings'])}, 0 recomputations!)")

    for b in topo["buildings"]:
        if b["id"] in hq_by_id:
            resolve_appearance(b, hq_by_id[b["id"]])
        b.pop("dgis_photos", None)
    from data_core.fusion.appearance import estimate_related_colors
    estimate_related_colors(topo["buildings"])
    refresh_stats(topo)
    topo["stats"]["facade_cache_hits"] = cache_hits
    src_counts = topo["stats"]["facade_sources"]

    if save_debug_images:
        from vision.facade_dna import render_debug_facade_dna_grid
        debug_grid_path = out_dir / "debug_facade_dna.png"
        render_debug_facade_dna_grid(dna_records, debug_grid_path, grid_size=4)

    # 5. Export final scene JSON (ZERO satellite.jpg!)
    topo["stats"]["facade_sources"] = src_counts
    topo["stats"]["dgis_photos_checked"] = dgis_photos_checked
    topo["stats"]["dgis_photos_passed"] = dgis_photos_passed
    topo["stats"]["build_seconds"] = round(time.time() - t0, 1)

    if write_output_file:
        scene_path = out_dir / out_filename
        scene_path.write_text(json.dumps(topo, ensure_ascii=False), encoding="utf-8")
        size_kb = scene_path.stat().st_size / 1024.0
        print(
            f"[v4] 5/5 Done in {topo['stats']['build_seconds']}s! "
            f"{out_filename}={size_kb:.1f} KB, sources={src_counts}, "
            f"2GIS matched={topo['stats']['dgis_matched']}/{len(topo['buildings'])}, "
            f"2GIS photos passed={dgis_photos_passed}/{dgis_photos_checked}"
        )
    else:
        print(
            f"[v4] 5/5 Done in {topo['stats']['build_seconds']}s! "
            f"(in-memory), sources={src_counts}"
        )
    return topo


def main() -> None:
    parser = argparse.ArgumentParser(description="Universal Data Core v4 3D City Pipeline")
    parser.add_argument("--bbox", type=str, default=None, help="south,west,north,east in WGS84")
    parser.add_argument("--tile-id", type=str, default=None)
    parser.add_argument("--out-dir", type=str, default=str(OUTPUT_DIR / "scene_v4"))
    parser.add_argument("--no-yandex", action="store_true", help="Skip panorama raycast")
    args = parser.parse_args()

    if args.bbox:
        s, w, n, e = [float(v.strip()) for v in args.bbox.split(",")]
        bbox = TileBBox(tile_id=args.tile_id or f"tile_{s:.4f}_{w:.4f}", south=s, west=w, north=n, east=e)
    else:
        bbox = KOPTEVO_BBOX

    build_scene_v4(
        bbox=bbox,
        out_dir=Path(args.out_dir),
        use_yandex_raycast=not args.no_yandex,
    )


if __name__ == "__main__":
    main()
