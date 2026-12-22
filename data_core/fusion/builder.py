from __future__ import annotations

import json
import math
import time
from collections import Counter
from typing import Any

import requests
from PIL import Image
from shapely.geometry import LineString, Point

from cv_pipeline.facade_segformer import analyze_building_crop, save_facades_contact_sheet
from cv_pipeline.roofs_sat import extract_roof_color
from cv_pipeline.trees_sat import detect_trees_satellite
from data_core.config import (
    OUTPUT_DIR,
    LocalProjector,
    TileBBox,
    read_json_cache,
    write_json_cache,
)
from data_core.fetchers.dem_terrarium import fetch_terrain_grid
from data_core.fetchers.osm import extract_osm_features
from data_core.fetchers.pano_provider import (
    fetch_panorama_image,
    find_candidate_panoramas,
    project_building_from_pano,
)
from data_core.fetchers.reformagkh import fetch_house_passport
from data_core.fetchers.sat_esri import fetch_esri_satellite
from data_core.fusion.archetypes import (
    classify_archetype,
    parse_osm_color_to_hex,
)

_TRANSLIT = str.maketrans({
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh",
    "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o",
    "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "h", "ц": "ts",
    "ч": "ch", "ш": "sh", "щ": "sch", "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
    "А": "A", "Б": "B", "В": "V", "Г": "G", "Д": "D", "Е": "E", "Ё": "E", "Ж": "Zh",
    "З": "Z", "И": "I", "Й": "Y", "К": "K", "Л": "L", "М": "M", "Н": "N", "О": "O",
    "П": "P", "Р": "R", "С": "S", "Т": "T", "У": "U", "Ф": "F", "Х": "H", "Ц": "Ts",
    "Ч": "Ch", "Ш": "Sh", "Щ": "Sch", "Ъ": "", "Ы": "Y", "Ь": "", "Э": "E", "Ю": "Yu", "Я": "Ya",
})

DRIVABLE_ROADS = {"primary", "secondary", "tertiary", "tertiary_link", "residential", "unclassified", "service", "living_street"}


def _to_ascii(s: str) -> str:
    return s.translate(_TRANSLIT).encode("ascii", "ignore").decode("ascii")


def _darken_hex(hx: str, factor: float = 0.78) -> str:
    r = int(int(hx[1:3], 16) * factor)
    g = int(int(hx[3:5], 16) * factor)
    b = int(int(hx[5:7], 16) * factor)
    return "#{:02x}{:02x}{:02x}".format(max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b)))


def _osm_palette(osm_colour: str | None) -> tuple[str, str, str | None, dict[str, str]] | None:
    cols = parse_osm_color_to_hex(osm_colour)
    if not cols:
        return None
    primary = cols[0]
    accent = cols[1] if len(cols) > 1 else None
    base = _darken_hex(accent or primary, 0.72)
    zones = {
        "base": base,
        "low": accent or primary,
        "mid": primary,
        "top": primary,
    }
    return primary, base, accent, zones


def _resolve_roof_shape(
    osm_roof_shape: str | None,
    building_type: str,
    year: int | None,
    levels: int,
    wall_material: str | None,
    arch_default: str,
) -> str:
    if osm_roof_shape:
        return osm_roof_shape
    mat = (wall_material or "").lower()
    is_brick = "кирпич" in mat or mat == "brick"
    is_res = building_type in ("apartments", "house", "residential", "dormitory", "public")
    if is_res and is_brick and ((year is not None and year <= 1970) or levels <= 5):
        return "hipped"
    return arch_default


def _check_no_nan(obj: Any, path: str = "root") -> None:
    if isinstance(obj, float):
        if math.isnan(obj) or math.isinf(obj):
            raise ValueError(f"Invalid float ({obj}) at {path}")
    elif isinstance(obj, dict):
        for k, v in obj.items():
            _check_no_nan(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            _check_no_nan(v, f"{path}[{i}]")


def build_city_tile(bbox: TileBBox, out_prefix: str = "koptevo") -> dict[str, Any]:
    """Runs the complete Data Core + CV pipeline for a TileBBox and writes output JSON & debug visuals."""
    t_total0 = time.time()
    proj = LocalProjector(bbox)
    print(f"=== Building Tile '{bbox.tile_id}' ({proj.bounds_m['width_m']}m x {proj.bounds_m['height_m']}m, {proj.utm_epsg}) ===")

    # 1. OSM micro-detail extraction
    t0 = time.time()
    osm = extract_osm_features(bbox, proj)
    road_lines = [LineString(r["coords_m"]) for r in osm["roads"] if r["kind"] in DRIVABLE_ROADS and len(r["coords_m"]) >= 2]
    major_road_lines = [LineString(r["coords_m"]) for r in osm["roads"] if r["kind"] in {"primary", "secondary", "tertiary", "residential", "unclassified"} and len(r["coords_m"]) >= 2]
    rail_lines = [LineString(r["coords_m"]) for r in osm["railways"] if len(r["coords_m"]) >= 2]
    print(
        f"[1/6] OSM: {len(osm['buildings'])} buildings, {len(osm['roads'])} roads ({len(road_lines)} drivable), "
        f"{len(osm['railways'])} railways/trams, {len(osm['platforms'])} platforms, "
        f"{len(osm['barriers'])} barriers, {len(osm['street_furniture'])} street furniture "
        f"({osm['meta']['osm_tag_fixes']} tag typos fixed) [{time.time()-t0:.2f}s]"
    )

    # 2. DEM Terrain
    t0 = time.time()
    terrain = fetch_terrain_grid(bbox, proj, grid_size=80)
    print(
        f"[2/6] DEM ({terrain.source}): {terrain.rows}x{terrain.cols} grid, "
        f"elev {terrain.min_elev:.2f}..{terrain.max_elev:.2f}m (Δ={terrain.max_elev - terrain.min_elev:.2f}m) "
        f"[{time.time()-t0:.2f}s]"
    )

    # 3. Esri Satellite + Texture export
    t0 = time.time()
    sat = fetch_esri_satellite(bbox, proj, zoom=18)
    sat_tex_name = f"{out_prefix}_sat.jpg"
    sat_tex_path = OUTPUT_DIR / sat_tex_name
    Image.fromarray(sat.rgb).save(sat_tex_path, format="JPEG", quality=88)
    print(
        f"[3/6] Esri Satellite z={sat.zoom}: {sat.rgb.shape[1]}x{sat.rgb.shape[0]}px "
        f"({sat.m_per_px:.3f} m/px) -> {sat_tex_name} [{time.time()-t0:.2f}s]"
    )

    # 4. Tree Detection (Satellite CV + OSM merge)
    t0 = time.time()
    trees = detect_trees_satellite(sat, osm)
    for tr in trees:
        tr["ground_z_m"] = round(terrain.sample_xy(tr["x_m"], tr["y_m"]), 2)
    print(
        f"[4/6] Trees: {len(trees)} total ({sum(1 for t in trees if t['source']=='osm')} OSM + "
        f"{sum(1 for t in trees if t['source']=='sat_cv')} sat_cv) [{time.time()-t0:.2f}s]"
    )

    # 5. Per-building Fusion: ЖКХ Passports + Roof CV + Yandex Panoramas (Gnomonic Pinhole) + SegFormer-B0
    t0 = time.time()
    sess = requests.Session()
    pano_img_mem: dict[str, Any] = {}

    built_buildings: list[dict[str, Any]] = []
    priority_samples: list[dict[str, Any]] = []
    other_samples: list[dict[str, Any]] = []
    source_stats = {
        "passport": Counter(),
        "roof": Counter(),
        "facade": Counter(),
        "levels": Counter(),
        "arch_classes": Counter(),
        "roof_rejected": Counter(),
        "facade_fallback_reasons": Counter(),
        "accent_detected": 0,
        "leaf_off_used": 0,
        "pano_infer_ms": [],
    }

    total_b = len(osm["buildings"])
    for idx, b in enumerate(osm["buildings"], 1):
        poly_m = b["poly_m"]

        # 5a. ЖКХ Passport
        passport = None
        if b["addr_street"] and b["addr_housenumber"]:
            passport = fetch_house_passport(b["addr_street"], b["addr_housenumber"], session=sess)

        p_year = (passport or {}).get("year") or b["osm_start_date"]
        p_series = b["osm_design_ref"] or (passport or {}).get("series")
        p_mat = (passport or {}).get("wall_material") or b["osm_material"]
        p_floors = (passport or {}).get("floors")
        p_ent = (passport or {}).get("entrances_count")
        passport_src = (
            "reformagkh"
            if (passport and (passport.get("year") or passport.get("floors") or passport.get("wall_material")))
            else ("osm" if (b["osm_design_ref"] or b["osm_start_date"]) else "none")
        )
        source_stats["passport"][passport_src] += 1

        # 5b. Levels & Archetype
        if b["osm_levels"] is not None:
            levels = max(1, b["osm_levels"])
            levels_src = "osm"
        elif p_floors is not None:
            levels = max(1, p_floors)
            levels_src = "reformagkh"
        else:
            tmp_arch = classify_archetype(b["building_type"], p_series, p_year, None, p_mat)
            levels = tmp_arch.default_levels
            levels_src = "archetype_default"
        source_stats["levels"][levels_src] += 1

        is_station_tag = b.get("osm_railway") == "station"
        arch = classify_archetype(
            "train_station" if is_station_tag else b["building_type"],
            p_series, p_year, levels, p_mat,
        )
        source_stats["arch_classes"][arch.arch_class] += 1

        # Compute elevation clearance (base_m) for elevated concourses, bridges, and overpasses
        crosses_rail = any(poly_m.intersects(rl) for rl in rail_lines)
        crosses_major_road = any(poly_m.intersects(rd) for rd in major_road_lines)
        is_elevated_type = (
            b["building_type"] == "bridge"
            or b.get("osm_bridge")
            or (b.get("osm_layer", 0) >= 1)
            or (b["building_type"] in ("train_station", "transportation") and (crosses_rail or crosses_major_road))
        )

        if b.get("osm_min_height_m") is not None and b["osm_min_height_m"] > 0:
            base_m = round(float(b["osm_min_height_m"]), 2)
        elif b.get("osm_min_level") is not None and b["osm_min_level"] > 0:
            base_m = round(float(b["osm_min_level"]) * arch.floor_height_m, 2)
        elif is_elevated_type:
            base_m = 5.5
        else:
            base_m = 0.0

        if base_m > 0:
            if b["osm_height_m"] and b["osm_height_m"] > base_m + 1.5:
                height_m = round(b["osm_height_m"] - base_m, 2)
            else:
                height_m = round(min(6.0, max(4.2, levels * 3.0)), 2)
        else:
            height_m = round(b["osm_height_m"] if b["osm_height_m"] else levels * arch.floor_height_m, 2)

        # Support pillars for elevated concourses/bridges (placed at outer vertices >= 3.5m from tracks)
        support_pillars: list[list[float]] = []
        if base_m > 0:
            coords_ext = list(poly_m.exterior.coords)[:-1]
            for vx, vy in coords_ext:
                pt = Point(vx, vy)
                if all(pt.distance(rl) >= 3.5 for rl in rail_lines):
                    if all(math.hypot(vx - px, vy - py) >= 9.0 for px, py in support_pillars):
                        support_pillars.append([round(vx, 2), round(vy, 2)])
            support_pillars = support_pillars[:6]

        # 5c. Terrain foundation
        ground_elev, skirt_m = terrain.sample_building_foundation(poly_m)

        # 5d. Roof CV + Fallback + pitched roof rule
        roof_cv = extract_roof_color(sat, poly_m, levels, b["osm_roof_colour"])
        osm_roof_hexes = parse_osm_color_to_hex(b["osm_roof_colour"])
        if roof_cv.get("ok"):
            roof_hex = roof_cv["roof_hex"]
            roof_src = "sat_cv"
            roof_conf = roof_cv["confidence"]
            roof_super = roof_cv["superstructure_flag"]
        elif osm_roof_hexes:
            roof_hex = osm_roof_hexes[0]
            roof_src = "osm"
            roof_conf = 0.60
            roof_super = False
            source_stats["roof_rejected"][roof_cv.get("reason", "unknown")] += 1
        else:
            roof_hex = arch.default_roof_hex
            roof_src = "archetype_fallback"
            roof_conf = 0.35
            roof_super = False
            source_stats["roof_rejected"][roof_cv.get("reason", "unknown")] += 1
        source_stats["roof"][roof_src] += 1

        roof_shape = _resolve_roof_shape(
            b["osm_roof_shape"], b["building_type"], p_year, levels, p_mat, arch.default_roof_shape
        )

        # 5e. Facade CV via Multi-View Yandex Panoramas (up to 6 views, eroded mask, green/dark strip, material sanity)
        candidates = find_candidate_panoramas(
            poly_m, proj, road_lines=road_lines, building_height_m=height_m, sess=sess, min_dist_m=15.0, max_dist_m=55.0
        )
        allow_green = "green" in (b["osm_colour"] or "").lower()
        best_pano_res: dict[str, Any] | None = None
        best_crop_for_grid = None
        is_priority_grid = len(priority_samples) < 9 and bool(b.get("address")) and levels >= 3
        need_contact = is_priority_grid or (len(other_samples) < 10 and (b["address"] is not None or b["area_m2"] > 200))

        for cand in candidates:
            meta = cand["meta"]
            cv_key = f"v4|{b['id']}|{meta['panorama_id']}|{cand['aim_bearing_deg']}|{cand['aim_pitch_deg']}|{int(allow_green)}"
            cached_cv = read_json_cache("facade_cv", cv_key)

            if cached_cv is not None and not need_contact:
                res = cached_cv
            else:
                iid = meta["image_id"]
                if iid not in pano_img_mem:
                    pano_img_mem[iid] = fetch_panorama_image(meta, level=3, sess=sess)
                pano_rgb = pano_img_mem[iid]
                if pano_rgb is None:
                    continue
                crop_rgb = project_building_from_pano(
                    pano_rgb,
                    meta,
                    aim_bearing_deg=cand["aim_bearing_deg"],
                    aim_pitch_deg=cand["aim_pitch_deg"],
                    hfov_deg=cand["hfov_deg"],
                )
                res_full = analyze_building_crop(
                    crop_rgb,
                    wall_material=p_mat or arch.wall_material,
                    allow_green=allow_green,
                    leaf_off=cand.get("leaf_off", False),
                )
                source_stats["pano_infer_ms"].append(res_full.get("infer_ms", 0.0))
                res = {k: v for k, v in res_full.items() if k != "main_mask"}
                res["panorama_id"] = meta["panorama_id"]
                res["dist_m"] = cand["dist_m"]
                res["bearing_deg"] = cand["aim_bearing_deg"]
                res["leaf_off"] = cand.get("leaf_off", False)
                write_json_cache("facade_cv", cv_key, res)
                if need_contact:
                    res["_crop_rgb"] = crop_rgb
                    res["_main_mask"] = res_full.get("main_mask")

            # Multi-view ranking: prefer highest view_score among valid views
            cur_sc = res.get("view_score", 0.0) if res.get("ok") else -1.0
            best_sc = best_pano_res.get("view_score", 0.0) if (best_pano_res and best_pano_res.get("ok")) else -1.0
            if best_pano_res is None or cur_sc > best_sc:
                best_pano_res = res
                if "_crop_rgb" in res:
                    best_crop_for_grid = (res["_crop_rgb"], res.get("_main_mask"))

            if res.get("ok") and res.get("view_score", 0.0) >= 0.80:
                break

        osm_pal = _osm_palette(b["osm_colour"])
        if best_pano_res and best_pano_res.get("ok"):
            wall_primary_hex = best_pano_res["wall_primary_hex"]
            base_hex = best_pano_res["base_hex"]
            accent_hex = best_pano_res.get("accent_hex")
            facade_zones = best_pano_res["facade_zones_hex"]
            facade_src = "yandex_pano"
            facade_conf = best_pano_res["confidence"]
            if best_pano_res.get("leaf_off"):
                source_stats["leaf_off_used"] += 1
            facade_meta = {
                "panorama_id": best_pano_res.get("panorama_id"),
                "dist_m": best_pano_res.get("dist_m"),
                "bearing_deg": best_pano_res.get("bearing_deg"),
                "view_score": best_pano_res.get("view_score"),
                "mask_area_ratio": best_pano_res.get("mask_area_ratio"),
                "shadow_ratio": best_pano_res.get("shadow_ratio"),
                "center_veg_ratio": best_pano_res.get("center_veg_ratio"),
                "leaf_off": best_pano_res.get("leaf_off", False),
            }
        elif osm_pal is not None:
            wall_primary_hex, base_hex, accent_hex, facade_zones = osm_pal
            facade_src = "osm"
            facade_conf = 0.60
            reason = (best_pano_res or {}).get("reason", "no_pano_in_range")
            source_stats["facade_fallback_reasons"][reason] += 1
            facade_meta = {"pano_fallback_reason": reason, "osm_colour": b["osm_colour"]}
        else:
            facade_zones = dict(arch.default_facade_zones)
            wall_primary_hex = facade_zones["mid"]
            base_hex = facade_zones["base"]
            accent_hex = None
            facade_src = "archetype_fallback"
            facade_conf = 0.35
            reason = (best_pano_res or {}).get("reason", "no_pano_in_range")
            source_stats["facade_fallback_reasons"][reason] += 1
            facade_meta = {"pano_fallback_reason": reason}

        source_stats["facade"][facade_src] += 1
        if accent_hex:
            source_stats["accent_detected"] += 1

        if best_crop_for_grid is not None:
            lbl = _to_ascii(b["address"] or b["name"] or f"{b['building_type']} {b['id'].split('/')[-1]}")
            sample_item = {
                "label": lbl,
                "crop_rgb": best_crop_for_grid[0],
                "main_mask": best_crop_for_grid[1],
                "wall_primary_hex": wall_primary_hex,
                "base_hex": base_hex,
                "accent_hex": accent_hex,
                "roof_hex": roof_hex,
                "source": facade_src,
                "confidence": facade_conf,
                "area_ratio": (best_pano_res or {}).get("mask_area_ratio", 0.0),
                "shadow_ratio": (best_pano_res or {}).get("shadow_ratio", 0.0),
                "veg_ratio": (best_pano_res or {}).get("center_veg_ratio", 0.0),
            }
            if is_priority_grid:
                priority_samples.append(sample_item)
            elif len(other_samples) < 12:
                other_samples.append(sample_item)

        # 5f. Attach nearby OSM entrances & ground-floor POIs
        b_entrances = []
        for ent in osm["entrances"]:
            if poly_m.exterior.distance(Point(ent["x"], ent["y"])) <= 6.0:
                b_entrances.append({
                    "x_m": round(ent["x"], 2),
                    "y_m": round(ent["y"], 2),
                    "ref": ent["ref"],
                    "source": ent["source"],
                })

        b_pois = []
        for poi in osm["pois"]:
            if poly_m.distance(Point(poi["x"], poi["y"])) <= 8.0:
                b_pois.append({
                    "name": poi["name"],
                    "category": poi["category"],
                    "x_m": round(poi["x"], 2),
                    "y_m": round(poi["y"], 2),
                    "source": poi["source"],
                })

        built_buildings.append({
            "id": b["id"],
            "name": b["name"],
            "address": b["address"],
            "building_type": b["building_type"],
            "footprint_m": b["footprint_m"],
            "holes_m": b["holes_m"],
            "centroid_m": b["centroid_m"],
            "area_m2": b["area_m2"],
            "ground_elevation_m": ground_elev,
            "foundation_skirt_m": 0.0 if base_m > 0 else skirt_m,
            "support_pillars_m": support_pillars,
            "sections": [
                {
                    "levels": levels,
                    "height_m": height_m,
                    "base_m": base_m,
                    "levels_source": levels_src,
                }
            ],
            "passport": {
                "source": passport_src,
                "year": p_year,
                "series": p_series,
                "archetype": arch.id,
                "arch_class": arch.arch_class,
                "wall_material": p_mat or arch.wall_material,
                "entrances_count": p_ent,
                "balconies": arch.balconies,
            },
            "appearance": {
                "roof_hex": roof_hex,
                "roof_source": roof_src,
                "roof_shape": roof_shape,
                "roof_superstructure": roof_super,
                "wall_primary_hex": wall_primary_hex,
                "base_hex": base_hex,
                "accent_hex": accent_hex,
                "facade_zones_hex": facade_zones,
                "facade_source": facade_src,
                "facade_meta": facade_meta,
                "confidence": {
                    "roof": roof_conf,
                    "facade": facade_conf,
                },
            },
            "entrances": b_entrances,
            "ground_floor_poi": b_pois,
        })

        if idx % 25 == 0 or idx == total_b:
            print(f"  ... processed {idx}/{total_b} buildings ({time.time()-t0:.1f}s)")

    # Save contact sheet with priority buildings first (Koptevskaya 34, cloud-ghost tests, etc.)
    contact_samples = (priority_samples + other_samples)[:16]
    grid_path = OUTPUT_DIR / "debug_facades_grid.png"
    save_facades_contact_sheet(contact_samples, str(grid_path), max_items=16)
    print(f"[5/6] Saved facade contact sheet -> {grid_path} ({len(contact_samples)} previews, {len(priority_samples)} priority)")

    water_clean = [{"id": w["id"], "name": w["name"], "polygon_m": w["polygon_m"]} for w in osm["water"]]
    for sf in osm["street_furniture"]:
        sf["ground_z_m"] = round(terrain.sample_xy(sf["x"], sf["y"]), 2)

    elapsed_total = round(time.time() - t_total0, 2)
    infer_list = source_stats["pano_infer_ms"]
    avg_infer = round(sum(infer_list) / len(infer_list), 1) if infer_list else 0.0

    tile = {
        "schema_version": "0.1.0",
        "tile_id": bbox.tile_id,
        "crs": proj.utm_epsg,
        "local_origin": {"lat": round(bbox.center_lat, 6), "lon": round(bbox.center_lon, 6)},
        "bbox": bbox.as_list,
        "bounds_m": proj.bounds_m,
        "terrain": terrain.to_dict(sat_texture_rel=sat_tex_name),
        "buildings": built_buildings,
        "environment": {
            "roads": osm["roads"],
            "railways": osm["railways"],
            "platforms": osm["platforms"],
            "parkings": osm["parkings"],
            "playgrounds": osm["playgrounds"],
            "green_areas": osm["green_areas"],
            "water": water_clean,
            "barriers": osm["barriers"],
            "street_furniture": osm["street_furniture"],
            "trees": trees,
        },
        "stats": {
            "build_time_s": elapsed_total,
            "buildings_total": len(built_buildings),
            "passport_sources": dict(source_stats["passport"]),
            "levels_sources": dict(source_stats["levels"]),
            "roof_sources": dict(source_stats["roof"]),
            "roof_rejected_reasons": dict(source_stats["roof_rejected"]),
            "facade_sources": dict(source_stats["facade"]),
            "facade_fallback_reasons": dict(source_stats["facade_fallback_reasons"]),
            "arch_classes": dict(source_stats["arch_classes"]),
            "accent_detected_count": source_stats["accent_detected"],
            "leaf_off_used": source_stats["leaf_off_used"],
            "pano_avg_infer_ms": avg_infer,
            "trees_total": len(trees),
            "roads_count": len(osm["roads"]),
            "railways_count": len(osm["railways"]),
            "osm_tag_fixes": osm["meta"]["osm_tag_fixes"],
        },
    }

    _check_no_nan(tile)

    out_json = OUTPUT_DIR / f"{out_prefix}_tile.json"
    out_json.write_text(json.dumps(tile, ensure_ascii=False), encoding="utf-8")
    size_kb = out_json.stat().st_size / 1024.0
    print(f"[6/6] Wrote {out_json} ({size_kb:.1f} KB) in {elapsed_total:.1f}s total — ZERO NaN/Inf verified.")
    return tile
