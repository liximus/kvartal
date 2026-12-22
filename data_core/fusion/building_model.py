"""Small CPU classifiers for incomplete footprints. No training library at runtime."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from data_core.fusion.archetypes import classify_archetype

WEIGHTS = Path(__file__).with_name("building_model.json")
VERSION = 1
FAMILY = {
    'apartments': 'apartments', 'house': 'house', 'detached': 'house', 'cottage': 'house',
    'industrial': 'industrial', 'warehouse': 'industrial', 'factory': 'industrial',
    'garage': 'garages', 'garages': 'garages', 'service': 'service', 'guardhouse': 'service',
    'office': 'office', 'retail': 'retail', 'commercial': 'retail',
    'school': 'public', 'college': 'public', 'kindergarten': 'public', 'university': 'public',
    'hospital': 'public', 'public': 'public',
}
GROUPS = sorted(set(FAMILY.values()))
KNOWN = {'osm', '2gis', 'passport'}


def features(tile):
    """Mask the target in its own neighbourhood. Neither RGB, generated geometry,
    inferred entrances, coordinates nor an inferred roof are training inputs."""
    houses = tile["buildings"]
    if not houses:
        return None
    basic, groups, floors, xy = [], [], [], []
    rural = int(tile["environment"].get("context") == "rural")
    for b in houses:
        p = b['passport']
        a = max(1., b['area_m2'])
        ring = np.asarray(b['footprint_m'], dtype=np.float64)
        # Recenter first to preserve precision far from the local origin.
        local = (ring-ring[0]).astype(np.float32)
        d, w = sorted(cv2.minAreaRect(local)[1])
        perim = cv2.arcLength(local, True)
        doors = sum(e.get('source') == 'osm' for e in b.get('entrances', ()))
        year = p.get("year")
        basic.append([np.log(a), np.log1p(w), np.log1p(d), min(w/max(d, 1), 12),
                      min(a/max(w*d, 1), 1), min(perim/max(2*(w+d), 1), 4),
                      np.log1p(len(ring)), bool(b.get('holes_m')), min(doors, 5),
                      bool(b.get('address')), bool(b.get('name')), bool(p.get('series')),
                      np.clip((year-1970)/40, -2, 2) if isinstance(year, (int, float)) else 0.,
                      bool(year), rural])
        groups.append(FAMILY.get(p.get('building_type')) if p.get('type_source') in KNOWN else None)
        floors.append(p.get('levels') if p.get('levels_source') in KNOWN else 0)
        xy.append(b['centroid_m'])
    kinds = np.array([[g == val for g in GROUPS] for val in groups], np.float32)
    floors = np.asarray(floors, dtype=np.float32)
    common = np.asarray(basic, np.float32)
    # The sparse buildings near a tile edge supply less evidence. Include
    # support as a feature so one neighbour does not look like a whole block.
    xy = np.asarray(xy, np.float64)
    nearby, prototypes = [], []
    bins = np.array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 17])
    observed = (floors[:, None] == bins).astype(np.float32)
    for start in range(0, len(houses), 96):
        sel = slice(start, start+96)
        diff = xy[sel, None, :]-xy[None, :, :]
        weights = np.exp(-np.sum(diff*diff, axis=2)/(2*86**2)).astype(np.float32)
        weights[np.arange(len(weights)), start+np.arange(len(weights))] = 0
        count = weights.sum(axis=1)
        votes = weights @ kinds
        votes /= np.maximum(1., votes.sum(axis=1, keepdims=True))
        delta = common[sel, 0, None]-common[None, :, 0]
        similar = weights*np.exp(-4*delta*delta)*(floors > 0)
        support = similar.sum(axis=1)
        avg = (similar @ floors)/np.maximum(.05, support)
        # Repeated housing plans have nearly identical dimensions. Compare
        # only surveyed neighbours. No class or floor prediction is fed back.
        dims = common[sel, None, :3]-common[None, :, :3]
        sim = np.sqrt(weights)*np.exp(-22*np.sum(dims*dims, axis=2))
        sim *= (.3+.7*(kinds[sel] @ kinds.T))
        by_floor = sim @ observed
        prototypes.append(np.column_stack((by_floor / np.maximum(.25, by_floor.sum(axis=1, keepdims=True)),
                                           np.log1p(by_floor.sum(axis=1)))))
        nearby.append(np.column_stack((votes, np.log1p(count), np.log1p(support), np.log1p(avg))))
    common = np.column_stack((common, np.vstack(nearby)))
    return (np.column_stack((common, np.log1p(floors))), np.column_stack((common, kinds, np.vstack(prototypes))),
            groups, floors)


@lru_cache(maxsize=1)
def _load():
    if not WEIGHTS.is_file():
        return {}
    models = json.loads(WEIGHTS.read_bytes())
    if models.get('version') != VERSION:
        return {}
    for model in models['models'].values():
        for k in ('mean', 'scale'):
            model[k] = np.asarray(model[k], np.float32)
        model['layers'] = [(np.asarray(w, np.float32), np.asarray(b, np.float32))
                           for w, b in model['layers']]
    return models['models']


def predict(model, x):
    y = (x-model['mean'])/model['scale']
    for i, (w, bias) in enumerate(model['layers']):
        if i:
            np.maximum(y, 0, out=y)
        y = y @ w + bias
    p = np.exp(y-y.max(axis=1, keepdims=True))
    p /= p.sum(axis=1, keepdims=True)
    label = np.asarray(model['classes'])[p.argmax(axis=1)]
    return label, p.max(axis=1)


def apply_estimates(tile):
    models = _load()
    if not models or not tile['buildings']:
        return
    x_type, x_floor, _, known_floors = features(tile)
    uses, use_scores = predict(models['type'], x_type)
    # Older exported weights keep working. Where the map has no measured
    # floors, do not allow an invented floor count to bias the type estimate.
    missing = (known_floors == 0) & ('type_no_levels' in models)
    if missing.any():
        uses[missing], use_scores[missing] = predict(models['type_no_levels'], x_type[missing, :-1])
    levels, floor_scores = predict(models['levels'], x_floor)
    changed = 0
    for i, b in enumerate(tile['buildings']):
        p = b['passport']
        if (len(b['sections']) != 1 or p.get('landmark') or p.get('series') or
                b['geometry_source'] != 'osm' or p.get('arch_class') == 'open_structure'):
            continue
        sec = b['sections'][0]
        if sec.get('part_id') or sec['base_m'] > .01:
            continue
        use, count = str(uses[i]), str(levels[i])
        classifier = 'type_no_levels' if missing[i] else 'type'
        infer_type = (p.get('building_type') in {'yes', 'building', 'unknown', None}
                      and p.get('type_source') in ('unknown', 'inferred', None)
                      and use_scores[i] >= models[classifier]['limits'].get(use, 2.))
        infer_level = (p.get('levels_source') == 'inferred' and not p.get('osm_height_m')
                       and p.get('building_type') in {'apartments','residential','house','detached',
                                                      'industrial','service','garages','garage','yes','building'}
                       and floor_scores[i] >= models['levels']['limits'].get(count, 2.)
                       and int(count) != p.get('levels')
                       and (int(count) != 1 or floor_scores[i] >= .92))
        if infer_level and int(count) <= 2 and (use if infer_type else p.get('building_type')) in ('apartments','residential'):
            infer_level = False
        if infer_level and int(count) >= 5 and (use if infer_type else p.get('building_type')) not in ('apartments','residential'):
            infer_level = False
        if not (infer_type or infer_level):
            continue
        if infer_type:
            p.update(building_type=use, type_source='neural', type_score=round(float(use_scores[i]), 3),
                     type_model=classifier)
        if infer_level:
            p.update(levels=int(count), levels_source='neural', levels_score=round(float(floor_scores[i]), 3))
        arch = classify_archetype(p['building_type'], None, p.get('year'), p['levels'], p.get('wall_material'))
        p.update(arch_class=arch.arch_class, archetype=arch.id, balconies=arch.balconies)
        if p['levels_source'] in ('inferred', 'neural') and not p.get('osm_height_m'):
            sec.update(levels=p['levels'], height_m=round(arch.floor_height_m*p['levels'], 2))
        changed += 1
    tile.setdefault("stats", {})["neural_estimates"] = changed
