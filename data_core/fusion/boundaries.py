"""Resolve volumes crossing a tile edge without rewriting either input tile."""
from __future__ import annotations

from copy import deepcopy

import shapely as sh
from shapely.geometry import Polygon

from data_core.fusion.buildings import partition_conflicts


def _bounds(building):
    xs, ys = zip(*building['footprint_m'])
    return min(xs), min(ys), max(xs), max(ys)


def _overlap(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def compact_houses(buildings):
    """The height and ownership pass does not need textures or entrance meshes."""
    result = []
    for b in buildings:
        if not b.get('sections') or not b.get('footprint_m') or b['passport']['arch_class'] == 'open_structure':
            continue
        data = {k: b.get(k) for k in ('id', 'geometry_source', 'area_m2', 'address', 'name',
                                       'footprint_m', 'holes_m', 'sections', 'passport')}
        data['holes_m'] = data['holes_m'] or []
        result.append((_bounds(b), data))
    return result


def reconcile_edges(tile, neighbours):
    bounds = tile['bounds_m']
    cell = tuple(bounds[k] for k in ('min_x', 'min_y', 'max_x', 'max_y'))
    local = [(_bounds(b), b) for b in tile['buildings'] if b.get('footprint_m')]
    bounds_all = [cell, *(r for r, _ in local)]
    extent = (min(r[0] for r in bounds_all), min(r[1] for r in bounds_all),
              max(r[2] for r in bounds_all), max(r[3] for r in bounds_all))
    nearby = [(r, b) for *_, env in neighbours for r, b in env.get('_houses', ()) if _overlap(r, extent)]
    if not nearby:
        return
    # Compare only candidate pairs. Never change cached records shared by
    # concurrent requests, even when a section is split or an alias is added.
    candidates = [b for r, b in local if any(_overlap(r, t) for t, _ in nearby)]
    imports = [(r, deepcopy(b)) for r, b in nearby]
    if candidates and partition_conflicts(candidates + [b for _, b in imports]):
        tile['buildings'] = [b for b in tile['buildings'] if b['sections']]
        valid = {b['id'] for b in tile['buildings']}
        env = tile['environment']
        env['storefronts'] = [v for v in env.get('storefronts', [])
                              if not v.get('building_id') or v['building_id'] in valid]

    # Props were initially populated on this tile before the neighbouring
    # building existed. Filter only volumes at street level, respecting holes.
    shapes = [Polygon(part['footprint_m'], part.get('holes_m', []))
              for r, b in imports if _overlap(r, cell)
              for part in b['sections'] if part['base_m'] <= 2.5]
    if not shapes:
        return
    tree = sh.STRtree(shapes)
    env = tile['environment']
    for key in ('trees', 'parked_cars', 'streetlamps'):
        items = env.get(key)
        if not items:
            continue
        mask = tree.query(sh.points([(p['x_m'], p['y_m']) for p in items]), predicate='within')[0]
        if mask.size:
            excluded = set(mask)
            env[key] = [p for i, p in enumerate(items) if i not in excluded]
