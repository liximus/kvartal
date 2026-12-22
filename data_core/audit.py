"""Validate generated districts and detect conflicts across 500 m tile boundaries.

Usage: python -m data_core.audit. Does not read images or call a map service.
"""
from __future__ import annotations

import json
import math
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from shapely import STRtree, points
from shapely.geometry import Polygon

from data_core.chunk_manager import (CHUNKS_DIR, chunk_fast_file_path, chunk_file_path,
                                    list_ready_chunks)


def paths(root: Path = CHUNKS_DIR):
    for rec in list_ready_chunks(root):
        get_path = chunk_file_path if rec["stage"] == "hq" else chunk_fast_file_path
        yield get_path(rec["cx"], rec["cy"], root)


def polygon(item):
    return Polygon(item["footprint_m"], item.get("holes_m", []))


def inspect(root: Path = CHUNKS_DIR, *, report=None, prepared=False):
    counts, problems = Counter(), Counter()
    sources, context = Counter(), Counter()
    examples = defaultdict(list)
    ids, terrains, records, shapes, props = {}, {}, [], [], {}

    def issue(kind, *details):
        problems[kind] += 1
        if len(examples[kind]) < 4:
            examples[kind].append(list(details))

    for f in paths(root):
        d = json.loads(f.read_bytes())
        if prepared:
            from data_core.chunk_manager import _WORLD_PROJ
            from data_core.fusion.surface import neighbourhood, prepare
            d = prepare(d, neighbourhood(f), _WORLD_PROJ)
        key = d["chunk"]["cx"], d["chunk"]["cy"]
        counts["tiles"] += 1
        env = d["environment"]
        context[env["context"]] += 1
        heights = np.array(d["terrain"]["heights_m"])
        terrains[key] = heights
        if not np.all(np.isfinite(heights)):
            issue("nonfinite_terrain", key)
        for k in ("trees", "parked_cars", "streetlamps"):
            counts[k] += len(env[k])
        props[key] = {k:np.array([(q["x_m"], q["y_m"]) for q in env[k]], dtype=float)
                      for k in ("trees","parked_cars","streetlamps")}
        for b in d["buildings"]:
            counts["buildings"] += 1
            if b["id"] in ids:
                issue("duplicate_id", b["id"], key, ids[b["id"]])
            ids[b["id"]] = key
            sources[b["appearance"]["source"]] += 1
            p = b["passport"]
            if not (1 <= (p.get("levels") or 0) <= 180):
                issue("floors", key, b["id"], p.get("levels"))
            if not polygon(b).is_valid:
                issue("invalid_outline", key, b["id"])
            if not b["sections"]:
                issue("empty_building", key, b["id"])
            for part in b["sections"]:
                counts["sections"] += 1
                bottom, height = part["base_m"], part["height_m"]
                if not math.isfinite(height + bottom) or height <= 0 or bottom < 0:
                    issue("invalid_height", key, b["id"])
                poly = polygon(part)
                if poly.is_empty or not poly.is_valid:
                    issue("invalid_section", key, b["id"])
                    continue
                if p["arch_class"] != "open_structure":
                    shapes.append(poly)
                    records.append((key, b["id"], bottom, bottom + height))
    max_delta = 0.
    for (x,y), h in terrains.items():
        for other, a, b in [((x+1,y),(slice(None),-1),(slice(None),0)),
                            ((x,y+1),(0,slice(None)),(-1,slice(None)))]:
            if other not in terrains:
                continue
            counts["borders"] += 1
            lhs, rhs = h[a], terrains[other][b]
            if len(lhs) != len(rhs):
                # The emergency flat DEM has just two samples. Compare the
                # actual heights at the union of both sets of edge vertices.
                u, v = np.linspace(0, 1, len(lhs)), np.linspace(0, 1, len(rhs))
                knots = np.union1d(u, v)
                lhs, rhs = np.interp(knots, u, lhs), np.interp(knots, v, rhs)
            delta = float(np.abs(lhs - rhs).max())
            max_delta = max(max_delta, delta)
            if delta > .15:
                issue("terrain_seam", (x,y), other, delta)
    tree = STRtree(shapes)
    if shapes:
        for i,j in tree.query(shapes, predicate="intersects").T:
            if i>=j:
                continue
            key, name, z0, z1 = records[i]
            key2, name2, z2, z3 = records[j]
            if min(z1,z3) - max(z0,z2) <= .125:
                continue
            overlap = shapes[i].intersection(shapes[j]).area
            if overlap <= .60:
                continue
            issue("overlapping_sections" if key==key2 else "across_border",key,name,key2,name2,round(overlap,2))
            if report:
                report("volume", key, key2, name, name2)
        for key, items in props.items():
            for kind, coords in items.items():
                if not len(coords):
                    continue
                for index,j in tree.query(points(coords),predicate="within").T:
                    owner, name, bottom, _ = records[j]
                    if bottom>2.5:
                        continue
                    issue(kind+"_in_building", key, owner, name, coords[index].tolist())
                    if report:
                        report("prop", key, owner, kind, int(index))
    return {"counts":dict(counts), "context":dict(context), "wall_colors":dict(sources),
            "max_border_delta_m":round(max_delta,3), "issues": dict(problems), "examples":dict(examples)}


def reconcile(root: Path = CHUNKS_DIR):
    """Second pass for multiple tiles. Operate only on generated data with known conflicts.

    A road or tree may be in a different tile than the address point that generated
    a building. The individual parsers cannot see the adjacent satellite fit yet.
    """
    from data_core.chunk_manager import _save_tile
    from data_core.fusion.buildings import partition_conflicts
    groups, blocked = set(), defaultdict(lambda: defaultdict(set))

    def gather(kind, key, other, a, b):
        if kind == "volume":
            groups.update([key, other])
        else:
            blocked[key][a].add(b)

    first = inspect(root, report=gather)
    if not groups and not blocked:
        return first
    scenes, files = {}, {}
    for key in groups | set(blocked):
        f = chunk_file_path(*key, root)
        if not f.exists():
            f = chunk_fast_file_path(*key, root)
        files[key] = f
        scenes[key] = json.loads(f.read_bytes())
    all_buildings = [b for key in sorted(groups) for b in scenes[key]["buildings"]]
    if groups:
        partition_conflicts(all_buildings)
    for key, scene in scenes.items():
        env, stats = scene["environment"], scene["stats"]
        for kind, indices in blocked[key].items():
            env[kind] = [v for i,v in enumerate(env[kind]) if i not in indices]
            stats[kind+"_count"] = len(env[kind])
        scene["buildings"] = [b for b in scene["buildings"] if b["sections"]]
        valid = {b["id"] for b in scene["buildings"]}
        env["storefronts"] = [s for s in env["storefronts"] if not s.get("building_id") or s["building_id"] in valid]
        stats["buildings_total"] = len(valid)
        stats["storefronts_count"] = len(env["storefronts"])
        _save_tile(files[key], scene)
    return inspect(root)


def main():
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepared", action="store_true", help="Inspect the geometry as served to players")
    args = parser.parse_args()
    result = inspect(prepared=args.prepared)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if result["issues"] or not result["counts"].get("tiles"):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
