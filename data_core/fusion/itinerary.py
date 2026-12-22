"""Ordered passenger stops from an OSM route, including outside active 3D tiles."""
import json
import re
from functools import lru_cache

from data_core.config import CACHE_DIR
from data_core.fetchers.osm import _fetch_relation_full
from data_core.fusion.street_data import _extract


def stop_members(rel):
    members = rel.get('members', [])
    for role in ('stop', 'platform'):
        ids = [m['ref'] for m in members if m['type'] == 'node'
               and m.get('role', '').startswith(role)]
        if ids:
            return ids
    return []


@lru_cache(maxsize=32)
def local_nodes(route, ids, cache_size):
    # Old offline extracts have complete member lists but only local nodes.
    # Skip unrelated files and decode only the requested node objects.
    result = {}
    marker = f'"type": "relation", "id": {route},'.encode()
    pattern = re.compile(rb'"type":\s*"node",\s*"id":\s*(' +
                         b'|'.join(str(i).encode() for i in set(ids)) + rb'),')
    decoder = json.JSONDecoder()
    for path in (CACHE_DIR / 'osm').glob('*.json'):
        try:
            raw = path.read_bytes()
            if marker not in raw and f'"type":"relation","id":{route},'.encode() not in raw:
                continue
            for hit in pattern.finditer(raw):
                key = int(hit[1])
                if key not in result:
                    start = raw.rfind(b'{', 0, hit.start())
                    node, _ = decoder.raw_decode(raw[start:start+32768].decode(errors='ignore'))
                    result[key] = node
        except (OSError, ValueError):
            continue
    return result


def itinerary(route, cx, cy):
    from data_core.chunk_manager import CHUNKS_DIR, _WORLD_PROJ
    for suffix in ('', '_fast'):
        path = CHUNKS_DIR / f'chunk_{cx}_{cy}{suffix}.json'
        if not path.exists():
            continue
        elements = _extract(*json.loads(path.read_bytes())['bbox_wgs84'])
        rel = next((e for e in elements if e['type'] == 'relation' and e['id'] == route
                    and e.get('tags', {}).get('route') in
                    ('train', 'subway', 'light_rail', 'tram', 'bus', 'trolleybus')), None)
        if rel:
            break
    else:
        # Boarding again in a corridor must work without the original city tile.
        from data_core.config import cache_path
        source = cache_path('osm_rel', f'rel_full_{route}')
        if not source.is_file():
            return []
        cached = _relation_snapshot(route, source.stat().st_mtime_ns)
        rel = next((e for e in cached if e['type']=='relation' and e['id']==route), None)
        if not rel:
            return []
    full = (_fetch_relation_full(route) or {}).get('elements', [])
    rel = next((e for e in full if e['type'] == 'relation' and e['id'] == route), rel)
    ids = tuple(stop_members(rel))
    if not ids:
        return []
    nodes = ({e['id']: e for e in full if e['type'] == 'node'} if full else
             local_nodes(route, ids, sum(1 for _ in (CACHE_DIR / 'osm').glob('*.json'))))
    stops = []
    for index, key in enumerate(ids):
        n = nodes.get(key)
        if not n:
            continue
        x, y = _WORLD_PROJ.latlon_to_m(n['lat'], n['lon'])
        if max(abs(x), abs(y)) > 249750:
            continue
        stops.append(dict(id=f'osm:node/{key}', index=index, x=round(x, 2), y=round(y, 2),
                          name=n.get('tags', {}).get('name') or f'Остановка {index+1}'))
    return stops


@lru_cache(maxsize=6)
def _relation_snapshot(route, stamp):
    from data_core.config import read_json_cache
    raw = read_json_cache('osm_rel', f'rel_full_{route}') or {}
    elements = raw.get('elements', [])
    if any(e['type'] == 'relation' and e['id'] == route and e.get('tags', {}).get('route')
           in ('train', 'subway', 'light_rail', 'tram', 'bus', 'trolleybus') for e in elements):
        return elements
    return []


def route_chunk(route, cx, cy):
    """Build a transient corridor from a saved OSM relation, never a city cache entry."""
    import numpy as np
    from data_core.chunk_manager import ChunkProjector, CHUNKS_DIR, chunk_file_path
    from data_core.config import cache_path
    from data_core.fetchers.dem_terrarium import TerrainGrid, fetch_terrain_grid
    from data_core.fetchers.osm import extract_osm_features
    from data_core.fusion.topology import build_world_topology
    from data_core.fusion.surface import neighbourhood, prepare

    path = cache_path('osm_rel', f'rel_full_{route}')
    if not path.is_file():
        return None
    elements = _relation_snapshot(route, path.stat().st_mtime_ns)
    if not elements:
        return None
    proj = ChunkProjector(cx, cy)
    osm = extract_osm_features(proj.bbox, proj, raw={'elements': elements})
    # Underground tracks are recovered later by street_data.
    if not (osm.get('railways') or osm.get('roads') or osm.get('bridges') or
            any(e.get('tags', {}).get('railway') == 'subway' for e in elements)):
        return None
    try:
        ground = fetch_terrain_grid(proj.bbox, proj, 80)
    except (OSError, ValueError, KeyError):
        ground = TerrainGrid(np.zeros((2, 2)), proj.min_x, proj.max_x,
                             proj.min_y, proj.max_y, 'flat_fallback')
    tile = build_world_topology(proj.bbox, proj, osm, {}, {}, ground.to_dict(sat_texture_rel=None),
                                ground.sample_xy, [])
    files = neighbourhood(chunk_file_path(cx, cy, CHUNKS_DIR))
    tile = prepare(tile, files, proj, elements=elements)
    env = tile['environment']
    if not any(r.get('routes') for k in ('railways', 'roads_centerlines', 'bridges') for r in env[k]):
        return None
    return tile
