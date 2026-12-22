"""Non-destructive render pass for current and previously cached district chunks."""
from __future__ import annotations

import heapq
import json
import math
import re
from functools import lru_cache

import cv2
import numpy as np
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union
from shapely.strtree import STRtree

from data_core.fetchers.dem_terrarium import TerrainGrid
from data_core.fusion.shore import shoreline
from data_core.fusion.elevation import measured, recover
from data_core.fusion.boundaries import compact_houses, reconcile_edges
from data_core.fusion.roadbed import approach_ways, grade_roads, DRIVABLE_ROADS

# Read only the fields used for the overlap. In particular don't retain the
# facades, trees or parked vehicles of eight neighbours per active chunk.
_FIELDS = {k: re.compile(r'"' + k + r'"\s*:\s*(?=[{\[])') for k in
           ('terrain', 'bounds_m', 'bbox_wgs84', 'buildings', 'water', 'bridges', 'roads_centerlines', 'paths', 'railways', 'streetlamps', 'trees', 'environment')}


@lru_cache(maxsize=48)
def _context(path, modified):
    raw = path.read_text(encoding='utf8')
    dec = json.JSONDecoder()
    def read(key, start):
        match = _FIELDS[key].search(raw, start)
        return dec.raw_decode(raw, match.end())[0] if match else []
    start = _FIELDS['environment'].search(raw)
    if not start:
        return None
    terrain = read('terrain', 0)
    h = np.asarray(terrain['heights_m'], np.float32)
    env = {k: read(k, start.end()) for k in
           ('water', 'bridges', 'roads_centerlines', 'paths', 'railways', 'streetlamps', 'trees')}
    env['_houses'] = compact_houses(read('buildings', 0))
    if any('layer' not in br and br.get('profile') for br in env['bridges']):
        from data_core.fusion.street_data import bridge_layers
        bbox = read('bbox_wgs84', 0)
        if len(bbox)==4:
            layers = bridge_layers(tuple(bbox))
            for br in env['bridges']:
                br.setdefault('layer', layers.get(br['id'],1))
    return h, env, terrain.get('source'), terrain.get('bounds_m') or read('bounds_m', 0)



def neighbourhood(path):
    match = re.fullmatch(r'chunk_(-?\d+)_(-?\d+)(?:_fast)?', path.stem)
    if not match:
        return ()
    x, y = map(int, match.groups())
    files = []
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            if not (dx or dy):
                continue
            for suffix in ('.json', '_fast.json'):
                p = path.with_name(f'chunk_{x+dx}_{y+dy}{suffix}')
                try:
                    files.append((dx, dy, p, p.stat().st_mtime_ns))
                    break
                except FileNotFoundError:
                    pass
    return tuple(files)


def _smooth(x):
    x = np.clip(x, 0., 1.)
    return x*x*(3.-2.*x)


def _surface(tile, neighbours, origin):
    b = tile['bounds_m']
    h = np.asarray(tile['terrain']['heights_m'], np.float32)
    if h.shape != (80, 80):
        h = cv2.resize(h, (80, 80), interpolation=cv2.INTER_LINEAR)
    # Include the neighbours in full. This leaves enough common terrain for
    # the road filters and the grade of a bridge continuing across a cut.
    n = pad = len(h)-1
    step = (b['max_x']-b['min_x']) / n
    # Tiles share the final sample. Average it before convolution so either
    # side integrates precisely the same neighbourhood, including corners.
    shape = (n+1+2*pad,)*2
    total, count = np.zeros(shape, np.float64), np.zeros(shape, np.uint8)
    water = np.zeros(shape, np.uint8)
    x0, y0 = b['min_x']-step*pad, b['max_y']+step*pad
    cx, cy = origin
    sources = sorted([(0, 0, h, tile['environment']), *neighbours], key=lambda s: s[:2])
    for dx, dy, grid, env in sources:
        x, y = pad+dx*n, pad-dy*n
        if grid.shape != h.shape:
            grid = cv2.resize(grid, h.shape, interpolation=cv2.INTER_LINEAR)
        left, top = max(x, 0), max(y, 0)
        dest = np.s_[top:y+n+1, left:x+n+1]
        rows, cols = count[dest].shape
        total[dest] += grid[top-y:top-y+rows, left-x:left-x+cols]
        count[dest] += 1
        if env['water']:
            # Rasterise in tile coordinates first: clipping a long diagonal
            # against a different halo changes Bresenham pixel coverage.
            mask = np.zeros_like(h, dtype=np.uint8)
            anchor = (x0+x*step, y0-y*step)
            for p in env['water']:
                rings = [p.get('polygon_m') or p['exterior_m'], *p.get('holes_m', [])]
                pts = [np.rint((np.asarray(r) - anchor)/(step, -step)).astype('int32')
                       for r in rings if len(r) >= 3]
                if pts:
                    cv2.fillPoly(mask, pts, 1)
            water[dest] |= mask[top-y:top-y+rows, left-x:left-x+cols]
    raw = total / np.maximum(count, 1)
    # At a partly loaded corner extend the closest edge, not the current
    # tile's corner. This rule must be independent of which tile is central.
    iy, ix = np.where(count == 0)
    if len(iy):
        # Use the nearest grid lines even if a line lies inside this
        # tile. Otherwise an L-shaped neighbourhood fills its missing
        # quadrant differently when seen from the other side.
        cy0 = pad+n*np.rint((iy-pad)/n).astype(int)
        cx0 = pad+n*np.rint((ix-pad)/n).astype(int)
        along_y = count[cy0, ix] > 0
        along_x = count[iy, cx0] > 0
        raw[iy,ix] = np.where(along_y & along_x, (raw[cy0, ix]+raw[iy,cx0])*.5,
                        np.where(along_y, raw[cy0,ix], np.where(along_x, raw[iy,cx0], raw[cy0,cx0])))
    # DSM roofs leave whole city blocks elevated. Opening removes narrow ridges
    # without changing a uniform grade. Use a longer filter on the water itself
    # and blend it into both banks. All kernels fit inside the shared halo.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    opened = cv2.morphologyEx(raw, cv2.MORPH_OPEN, kernel)
    cleaned = cv2.GaussianBlur(opened, (21, 21), 4.8)
    distance = cv2.distanceTransform(1-water, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)*step
    if water.any():
        def blur(a):
            return cv2.GaussianBlur(a, (33, 33), 7.)
        level = blur(raw*water)/np.maximum(blur(water.astype(float)), 1.e-7)
        near = 1.-_smooth((distance-6.)/88.)
        # Bound the correction at an isolated pond on a steep hillside.
        cleaned += near*np.clip(level-cleaned, -3., 3.)
    yy, xx = np.indices(shape)
    radius = np.hypot(x0+xx*step-cx, y0-yy*step-cy)
    # Soften the transition from a wet floodplain to the hillside. In
    # particular, avoid a sharp grade change at the edge of the height cap.
    cleaned = cv2.GaussianBlur(cleaned, (15, 15), 3.8)
    # The central Neva delta DEM tracks rooftops. Use a low relief estimate
    # just in the delta, with a continuous fade well outside the historic core.
    weight = 1.-_smooth((radius-4400.)/4500.)
    if weight.max() > 0:
        inland = _smooth((distance-27.)/82.)
        delta = 3.2 + inland*(.62 + .61*np.tanh((cleaned-24.)/16.))
        cleaned = cleaned*(1.-weight) + weight*delta
    grade_roads(cleaned, (s[-1] for s in sources), x0, y0, step, water)
    grid = TerrainGrid(np.round(cleaned[pad:-pad, pad:-pad], 2), b['min_x'], b['max_x'],
                       b['min_y'], b['max_y'], tile['terrain'].get('source', 'unknown'))
    tile['terrain'].update(grid.to_dict(tile['terrain'].get('satellite_texture')))
    tile['terrain']['delta_estimate'] = bool(weight[pad+n//2, pad+n//2] > .99)
    # Central derivatives use the halo too. One-sided mesh normals otherwise
    # draw a stripe even where the shared vertices coincide.
    gy, gx = np.gradient(cleaned, step)
    tile['terrain']['edge_slopes'] = [
        np.round(np.stack((a, c), -1), 4).tolist() for v, w in
        ((slice(pad,-pad), pad), (slice(pad,-pad), -pad-1),
         (pad, slice(pad,-pad)), (-pad-1, slice(pad,-pad)))
        for a, c in [(gx[v,w], gy[v,w])]]
    for house in tile['buildings']:
        points = house['footprint_m']
        z = [grid.sample_xy(*p) for p in points]
        z.append(grid.sample_xy(*house['centroid_m']))
        base = float(np.median(z))
        house.update(ground_elevation_m=round(base, 2), foundation_skirt_m=round(base-min(z)+.7, 2))
    # A bridge crossing a cut needs terrain samples on both sides. Retain the
    # halo for fitting only, without serialising it or clamping at the seam.
    sampled = np.round(cleaned, 2)
    def ground(x, y):
        u = max(0., min(shape[1]-1.00001, (x-x0)/step))
        v = max(0., min(shape[0]-1.00001, (y0-y)/step))
        i, j = int(u), int(v)
        du, dv = u-i, v-j
        if du+dv <= 1:
            return float(sampled[j,i]*(1-du-dv)+sampled[j,i+1]*du+sampled[j+1,i]*dv)
        return float(sampled[j+1,i+1]*(du+dv-1)+sampled[j+1,i]*(1-du)+sampled[j,i+1]*(1-dv))
    return ground


def _resolved_neighbours(tile, files, projector):
    current = tile['terrain']
    if not measured(np.asarray(current['heights_m']), current.get('source')):
        grid, source = recover(projector, tile['bounds_m'], files)
        if grid is not None:
            current.update(heights_m=grid, original_source=current.get('source'), source=source)
        else:
            current.update(heights_m=[[0., 0.], [0., 0.]], source='flat_fallback')

    neighbours = []
    for dx, dy, path, stamp in files:
        try:
            ctx = _context(path, stamp)
            if not ctx:
                continue
            h, env, source, bounds = ctx
            if not measured(h, source):
                h, _ = recover(projector, bounds, neighbourhood(path))
                if h is None:
                    continue
            neighbours.append((dx, dy, h, env))
        except (OSError, KeyError, TypeError, ValueError):
            continue  # An incomplete adjacent cache must not break this chunk.
    return neighbours


def prepare(tile, files, projector, *, elements=None):
    neighbours = _resolved_neighbours(tile, files, projector)
    origin = projector.latlon_to_m(59.938676, 30.314494)
    from data_core.fusion.building_model import apply_estimates
    from data_core.fusion.building_use import apply_uses
    from data_core.fusion.street_data import _extract, street_data, station_tags, lane_gaps
    if elements is None:
        elements = _extract(*tile['bbox_wgs84']) if 'bbox_wgs84' in tile else []
    apply_uses(tile,elements)
    apply_estimates(tile)
    reconcile_edges(tile, neighbours)
    ground = _surface(tile, neighbours, origin)
    shoreline(tile, origin)
    env = tile['environment']
    tile['terrain']['neighbours'] = [[dx,dy] for dx,dy,*_ in neighbours]
    street_data(tile,projector,elements)
    _road_edges(env, neighbours, tile['bounds_m'])
    if env['bridges'] or any(n[-1]['bridges'] for n in neighbours):
        fit_bridges(env, [n[-1] for n in neighbours], ground, tile['bounds_m'],
                    tile['terrain']['delta_estimate'])
        _unify_viaducts(env,ground,tile['bounds_m'])
        _open_approaches(env)
    station_tags(tile,ground)
    lane_gaps(env)
    _clear_streets(env)
    from data_core.fusion.architecture import architecture
    architecture(tile)
    stats = tile.setdefault('stats', {})
    stats['buildings_total'] = len(tile['buildings'])
    for name in ('trees', 'parked_cars', 'streetlamps', 'storefronts'):
        stats[name + '_count'] = len(env.get(name, []))
    return tile


def _line(br):
    return [(p['x_m'], p['y_m']) for p in br['profile']]


def fit_bridges(env, neighbours, ground, bounds, delta=False, *, approaches=True):
    """Fit the roadbed independently of the terrain underneath its span."""
    from collections import defaultdict
    ends, landings = defaultdict(list), defaultdict(list)
    lower, widths, roads = [], [], []
    protected = defaultdict(list)
    contexts = [env, *neighbours]
    seeds = set()
    working = list(env['bridges'])
    layers = {br['id']:br['layer'] for br in env['bridges'] if br.get('layer')}
    for context in contexts:
        for source in context['bridges']:
            # Fit nearby ramps as well, but never mutate cached neighbours.
            way = source if context is env else source.copy()
            if way['id'] in layers:
                way['layer'] = layers[way['id']]
            pts = _line(way)
            if len(pts) >= 2:
                if context is not env and not delta and any(
                        bounds['min_x']-230 < x < bounds['max_x']+230 and
                        bounds['min_y']-230 < y < bounds['max_y']+230 for x,y in pts):
                    working.append(way)
                ends[pts[0]].append((way, pts))
                ends[pts[-1]].append((way, pts[::-1]))
        for r in context['roads_centerlines'] + context['railways']:
            if r.get('underground') or r.get('bridge') or r.get('layer', 0) > 0 or len(r['coords_m']) < 2:
                continue
            lower.append(LineString(r['coords_m']))
            roads.append(r)
            widths.append(float(r.get('width_m') or 4.)/2)
            if r.get('kind') in DRIVABLE_ROADS:
                # A slip road can meet the deck between two bridge ways.
                # A geometric intersection without a shared node runs underneath.
                for pt in r['coords_m']:
                    landings[tuple(pt[:2])].append(max(4.2, r.get('width_m') or 6.))
    index = STRtree(lower)

    def at_edge(pt):
        # A neighbour's far cut is not an abutment either.
        return any(abs(math.remainder(pt[i]-bounds['min_'+axis],
                                      bounds['max_'+axis]-bounds['min_'+axis])) < .03
                   for i,axis in enumerate('xy'))

    # A mapped deck can cover several separate road, tram and pavement ways.
    # Retain this outline for level canal bridges, including the areas between lanes.
    decks = []
    for br in env['bridges']:
        br.pop('shared', None)
        for key in ('deck_z_m', 'railings', 'previous_m', 'next_m'):
            br.pop(key, None)
        if delta and br.get('polygon_m'):
            poly = Polygon(br['polygon_m']).buffer(0)
            if not poly.is_empty and poly.area > 4:
                decks.append((br, poly.buffer(.6)))

    # OSM layer is an ordering, not a number of storeys. When two
    # spans cross, measure from the fitted lower surface, including its
    # approach, and reserve the swept width below for the lower traffic.
    fitted = []
    def layer(br):
        return int(br.get('layer') or 1)
    for br in sorted(working, key=layer):
        pts = _line(br)
        if len(pts) < 2:
            continue
        local = LineString(pts)
        if local.length < .01:
            continue
        # Recover continuation distance at artificial cuts. Never treat a short
        # clipped fragment as the complete span, or an approach as an underpass.
        seen = {id(br)}
        def extend(end):
            chain = []
            while True:
                if end in landings and br['kind'] in DRIVABLE_ROADS:
                    return chain
                options = [(other, path) for other, path in ends[end]
                           if id(other) not in seen and other['kind'] == br['kind']]
                same = [opt for opt in options if opt[0]['id'] == br['id']]
                options = same or (options if len(options) == 1 else [])
                if not options:
                    return chain
                other, path = options[0]
                seen.add(id(other))
                chain.extend(path[1:])
                end = path[-1]
        left, right = extend(pts[0]), extend(pts[-1])
        if left:
            br['previous_m'] = left[0]
        if right:
            br['next_m'] = right[0]
        full = LineString(left[::-1]+pts+right)
        length = full.length
        offset = LineString([pts[0], *left]).length if left else 0.
        start, finish = full.coords[0], full.coords[-1]
        def connected(p):
            return (at_edge(p) and p not in landings) or start == finish
        through_a, through_b = connected(start), connected(finish)
        hits = []
        drive = br['kind'] in DRIVABLE_ROADS
        for i in index.query(full, predicate='intersects'):
            crossing = full.intersection(lower[i])
            for point in getattr(crossing, 'geoms', [crossing]):
                if point.geom_type == 'Point':
                    d = full.project(point)
                    if min(d, length-d) > (1.5 if drive else max(1.5, min(5., length*.15))):
                        hits.append((d, widths[i], ground(point.x, point.y)))
                        if drive:
                            protected[id(roads[i])].append((point.x,point.y,br['width_m']/2+1.5))
        foot = br['kind'] in {'footway','steps','path','pedestrian','cycleway','bridleway'}
        obstacles = []
        for under, line, chain in fitted:
            if layer(under) >= layer(br) or not full.intersects(line):
                continue
            crossing = full.intersection(line)
            for point in getattr(crossing, 'geoms', [crossing]):
                if point.geom_type != 'Point':
                    continue
                d, u = full.project(point), line.project(point)
                if min(d, length-d) < 1.5 or min(u,line.length-u)<.1 and not at_edge((point.x,point.y)):
                    continue
                deck_z = float(np.interp(u,chain,[p['deck_z_m'] for p in under['profile']]))
                half = float(under.get('width_m') or 5.)/2
                hits.append((d,half,deck_z))
                obstacles.append((line,half))
        mid = local.interpolate(.5, normalized=True)
        shared = next((deck for deck, shape in decks if shape.covers(mid) and
                       shape.intersection(local).length > .83*local.length), None)
        za, zb = ground(*pts[0]), ground(*pts[-1])
        if shared and max(abs(za-3.2),abs(zb-3.2)) < .07 and length < 155:
            # Paths and tram tracks intersect on the *same* canal deck.
            shared['deck_z_m'] = 3.216
            br['shared'] = shared['id']

        # Limit the support of the height function. A viaduct can run through
        # many chunks, but the two sides of any cut see the same nearby roads
        # and approaches. Distant crossings must not raise the whole viaduct.
        closed = start == finish
        grade = .12 if foot else .078
        # Between closely spaced crossings the slab spans the whole obstacle.
        # Independent humps otherwise produce dips between tracks or carriageways.
        hits.sort()
        clearance = 5.2 if foot else 5.8
        linked_crossings = [(a,b,za+clearance,zb+clearance)
                 for (a,wa,za),(b,wb,zb) in zip(hits,hits[1:])
                 if .01 < b-a < wa+wb+(205. if drive else 55.)]
        start_z, end_z = ground(*start), ground(*finish)
        # Sample in arc length across tile cuts. A chord between the clipped
        # ends could bury a span in a hill or create a kink at every cut.
        coords = np.array(full.coords)
        stations = np.r_[0., np.linalg.norm(np.diff(coords, axis=0), axis=1).cumsum()]
        def along(d):
            return (np.interp(d, stations, coords[:,0]), np.interp(d, stations, coords[:,1]))
        def deck(s):
            if br.get('shared'):
                return 3.33 if foot else 3.24
            d = offset+s
            z = ground(*along(d))
            if closed:
                return z+.06
            a = 125. if through_a else max(0., d)
            b = 125. if through_b else max(0., length-d)
            ramp = min(a, b)
            radius = min(36., ramp)
            bed = (ground(*along(d-radius))+ground(*along(d+radius))+
                   2*ground(*along(d-radius*.5))+2*ground(*along(d+radius*.5))+3*z)/9
            # Keep long approaches flush until the grade is actually needed.
            # Ease into and out of a constant slope over 1/6 of the ramp.
            flat = min(1., ramp/62.)
            target = z if hits else bed+(.62 if delta else 1.15)*flat*flat*(3.-2.*flat)
            if drive and not delta and not closed:
                # A continuous viaduct stays above the ground between obstacles.
                # Short bridges over water need only a low crown.
                lift = min(4.4, max(0., (length-80.)*.022))
                t = min(1., ramp/115.)
                target = max(target, bed + lift*t*t*(3.-2.*t))
            for pos, width, base in hits:
                away = max(0., abs(d-pos)-width-1)
                rise = base+clearance-bed
                if rise <= 0 or away >= 1.2*rise/grade:
                    continue
                k = away*grade/rise
                drop = 2.5*k*k if k<.2 else k-.1 if k<1 else 1.-2.5*(1.2-k)**2
                target = max(target, bed+rise*(1.-drop))
            for lo,hi,z0,z1 in linked_crossings:
                if lo < d < hi:
                    target = max(target,z0+(z1-z0)*(d-lo)/(hi-lo))
            # Measure available climb from the real abutments, not from the
            # terrain directly beneath each individual vertex of the deck.
            if not through_a:
                target = min(target,start_z+grade*d)
            if not through_b:
                target = min(target,end_z+grade*(length-d))
            return (.018 if drive else .065)+max(z,target)

        # Subdivide each original edge independently so bends, junctions and
        # the endpoints used by the traffic graph survive resampling.
        profile = []
        dist = 0.
        for a,b in zip(pts,pts[1:]):
            size = math.dist(a,b)
            if size < .005:
                continue
            count = math.ceil(size/3.5)
            for i in range(count):
                x,y = (round(u+(v-u)*i/count, 2) for u,v in zip(a,b))
                profile.append(dict(x_m=x, y_m=y, ground_z_m=round(ground(x,y),2),
                                    deck_z_m=round(deck(dist+size*i/count),2)))
            dist += size
        profile.append(dict(x_m=pts[-1][0], y_m=pts[-1][1], ground_z_m=round(zb,2),
                            deck_z_m=round(deck(local.length),2)))
        if drive and not delta and approaches and not br.get('shared') and hits:
            # Clearance belongs to the lower carriageway's full width, not
            # just one centre point. A short span may need an approach outside
            # the tagged way. Its height is solved with that approach below.
            dist = offset
            for i,p in enumerate(profile):
                if i:
                    q = profile[i-1]
                    dist += math.hypot(p['x_m']-q['x_m'],p['y_m']-q['y_m'])
                required = max((z+5.9 for u,w,z in hits if abs(dist-u)<=w+1.8), default=-math.inf)
                if required > p['deck_z_m']:
                    p['deck_z_m'] = round(required,3)
            for pt,d in ((pts[0],offset),(pts[-1],offset+local.length)):
                if pt in landings and any(abs(d-u)<w+142. for u,w,z in hits):
                    seeds.add(pt)
        br['clearance_m'] = round(max(p['deck_z_m']-p['ground_z_m'] for p in profile), 2)
        br['profile'] = profile
        if not br.get('shared'):
            path = LineString(_line(br))
            chain = np.r_[0.,np.linalg.norm(np.diff(path.coords,axis=0),axis=1).cumsum()]
            fitted.append((br,path,chain))
        br['piers'] = []
        if length < 36 or br.get('shared'):
            continue
        spans = math.ceil(length/32)
        for j in range(1, spans):
            d = length*j/spans-offset
            if not 0 <= d < local.length:
                continue
            pt = local.interpolate(d)
            if any(pt.distance(line)<width+1.6 for line,width in obstacles):
                continue
            if any(pt.distance(lower[k]) < widths[k]+1.6 for k in index.query(pt.buffer(36))):
                continue
            base, top = ground(pt.x,pt.y), deck(d)-.32
            if top > base+.38:
                br['piers'].append(dict(x_m=round(pt.x,2), y_m=round(pt.y,2),
                                        ground_z_m=round(base,2), top_z_m=round(top,2)))

    ramps = approach_ways(contexts, seeds, ground, protected)
    _join_ramps(working+ramps, landings, ground)
    # Subtract actual entries from the railing, including skew and branched
    # crossings. A bounding rectangle or a single direction blocks some roads.
    for br, _ in decks:
        if 'deck_z_m' not in br:
            continue
        routes = [r for r in env['bridges'] if r.get('shared') == br['id']]
        openings = []
        for route in routes:
            coords = _line(route)
            for a, b in ((coords[0], coords[1]), (coords[-1], coords[-2])):
                v = np.subtract(a, b)/max(.01, math.dist(a,b))
                openings.append(LineString([a-v, a+v*5]).buffer(route['width_m']/2+.25))
        for r in env['roads_centerlines']:
            if len(r['coords_m'])>1:
                openings.append(LineString(r['coords_m']).buffer(r['width_m']/2+.4,quad_segs=3))
        gaps = unary_union(openings)
        outline = Polygon(br['polygon_m']).buffer(0).boundary.difference(gaps)
        br['railings'] = [list(edge.coords) for edge in getattr(outline, 'geoms', [outline])
                          if edge.length > 1.8]


def _join_ramps(bridges, landings, ground):
    """Keep forks at one elevation and blend the grade into adjoining spans."""
    from collections import Counter
    nodes, multiplicity, samples = {}, Counter(), []
    edges, heights, ways = [], [], []
    widths, bed, fixed = [], [], {}
    approach_nodes, anchors = set(), set()
    # A continuous ramp may change layer where it passes a second road.
    # Join coincident ends, while keeping stacked interior samples independent.
    ends = Counter((p['x_m'],p['y_m']) for r in bridges
                   if r['kind'] in DRIVABLE_ROADS and len(r['profile'])>1
                   for p in (r['profile'][0],r['profile'][-1]))
    for br in bridges:
        if br.get('shared') or br['kind'] not in DRIVABLE_ROADS:
            continue
        if len(br['profile']) < 2:
            continue
        keys = _line(br)
        ids = []
        for point, p in zip(keys, br['profile']):
            if 'deck_z_m' not in p:
                break
            # Shared interior XY samples of stacked decks are not a junction.
            junction = br.get('approach') or point in landings or ends[point] > 1 and p in (br['profile'][0],br['profile'][-1])
            key = (point, 0 if junction else int(br.get('layer') or 1))
            idx = nodes.setdefault(key, len(nodes))
            if idx == len(heights):
                heights.append(p['deck_z_m'])
                bed.append(ground(*point)+.018)
                widths.append([])
            widths[idx].append(br['width_m'])
            if br.get('approach'):
                approach_nodes.add(idx)
            elif point in landings:
                anchors.add(idx)
            if p.pop('_fixed',False):
                fixed[idx] = bed[idx]
            heights[idx] = max(heights[idx], p['deck_z_m'])
            ids.append(idx)
            samples.append((idx, p))
        else:
            for i,j,a,b in zip(ids,ids[1:],keys,keys[1:]):
                edges.append((i,j,math.dist(a,b)))
                multiplicity.update((i,j))
            ways.append((br,ids))
    if not edges:
        return
    # Use distances, not a budget of vertices: closely spaced map points
    # at a fork must not truncate the transition in the middle of a ramp.
    graph = [[] for _ in heights]
    for i, j, ds in edges:
        graph[i].append((j,ds))
        graph[j].append((i,ds))

    def envelope(values, grade):
        queue = [(v,i) for i,v in enumerate(values) if math.isfinite(v)]
        heapq.heapify(queue)
        while queue:
            h,i = heapq.heappop(queue)
            if h > values[i]:
                continue
            for j,ds in graph[i]:
                limit = h+grade*ds
                if values[j] > limit:
                    values[j] = limit
                    heapq.heappush(queue, (limit,j))
        return values

    # Pin a direct transition to terrain, or the end of its run-up. A cut
    # inside a continuing viaduct does not impose a ground-level anchor.
    for idx in anchors-approach_nodes:
        fixed[idx] = bed[idx]
    for idx, p in samples:
        if multiplicity[idx] == 1 and p['deck_z_m']-p['ground_z_m'] < .11:
            fixed[idx] = bed[idx]
    bed = np.asarray(bed)
    upper = np.full_like(bed, np.inf)
    for i, h in fixed.items():
        upper[i] = h
    z = -envelope(-np.maximum(heights, bed), .068)
    z = np.maximum(bed, np.minimum(z, envelope(upper, .084)))
    for idx in approach_nodes:
        if z[idx] < bed[idx]+.03:
            upper[idx] = bed[idx]
    widths = np.array([sum(w)/len(w) for w in widths])
    pinned = np.zeros(len(z), bool)
    for (pt, _), i in nodes.items():
        if i in anchors and multiplicity[i] <= 2:
            widths[i] = min(landings[pt], key=lambda w: abs(w-widths[i]))
            pinned[i] = True
    # Smooth the vertical curves and carriageway taper on the complete graph,
    # weighting by inverse distance to keep linear grades exact on irregular
    # OSM samples. Forks share one node, hence one deck elevation.
    i, j, ds = np.asarray(edges).T
    src = np.r_[i,j].astype(int)
    dst = np.r_[j,i].astype(int)
    weights = 1./np.maximum(.01, np.tile(ds,2))
    scale = np.bincount(src, weights, minlength=len(z))
    def average(values):
        return np.bincount(src, values[dst]*weights, minlength=len(z))/np.maximum(scale, 1.e-9)
    for _ in range(34):
        z = np.clip(.4*z+.6*average(z), bed, upper)
        widths = np.where(pinned, widths, .4*widths+.6*average(widths))
    z = np.maximum(bed, envelope(z, .086))
    positions = [pt for pt,_ in nodes]
    # Carry the direction of the adjoining road into the first section of
    # each ramp. The two sides of the joint use exactly the same mitre.
    for br, ids in ways:
        for idx,adj,key in ((ids[0],ids[1],'previous_m'),(ids[-1],ids[-2],'next_m')):
            if multiplicity[idx]==2:
                other = next((i for i,_ in graph[idx] if i!=adj),None)
                if other is not None:
                    br[key] = positions[other]
    for idx, p in samples:
        p['deck_z_m'] = round(float(z[idx]), 3)
    for br, ids in ways:
        if br.get('approach'):
            r = br.pop('_road')
            if r is None or all(z[i]-bed[i] < .035 for i in ids):
                continue
            r['approach'] = br
        br['roadbed'] = True
        profile = br['profile']
        points = _line(br)
        for i,(p,idx) in enumerate(zip(profile,ids)):
            w = round(float(widths[idx]),2)
            if abs(w-br['width_m']) >= .005:
                p['width_m'] = w
            # At the abutment follow the same crossfall as the ground mesh.
            # Fade to a level transverse section as the slab leaves the bank.
            fade = max(0., 1.-max(0., z[idx]-bed[idx])/.95)
            if fade:
                x,y = points[i]
                a = points[i-1] if i else br.get('previous_m', points[0])
                b = points[i+1] if i+1<len(points) else br.get('next_m',points[-1])
                f = w*.5/max(.01, math.dist(a,b))
                u,v = (b[1]-a[1])*f, (a[0]-b[0])*f
                slope = (ground(x+u,y+v)-ground(x-u,y-v))/w
                p['crossfall'] = round(float(slope*fade*fade*(3.-2.*fade)), 5)
        br['forks'] = [k for k,idx in enumerate(ids) if multiplicity[idx] > 2]
        br['clearance_m'] = round(max(p['deck_z_m']-p['ground_z_m'] for p in profile),2)
        if br['piers']:
            line = LineString(_line(br))
            stations = np.r_[0.,np.linalg.norm(np.diff(line.coords,axis=0),axis=1).cumsum()]
            for pier in br['piers']:
                d = line.project(Point(pier['x_m'],pier['y_m']))
                top = np.interp(d,stations,[p['deck_z_m'] for p in profile])-.32
                pier['top_z_m'] = round(float(top),2)


def _clip_lines(points, exclusion):
    if len(points) < 2:
        return
    line = LineString(points)
    if not exclusion.intersects(line):
        yield points
        return
    rest = line.difference(exclusion)
    for part in getattr(rest, 'geoms', [rest]):
        if part.length > .12:
            yield np.round(np.asarray(part.coords), 3).tolist()


def _open_approaches(env):
    # A retaining wall follows the channel *under* the bridge. Extruding it
    # upwards all the way across the entrance also blocks player collisions.
    spans = []
    for br in env['bridges']:
        if br.get('deck_z_m') is not None:
            spans.append(Polygon(br['polygon_m']).buffer(.38))
        elif len(br['profile']) > 1:
            for a, b in zip(br['profile'], br['profile'][1:]):
                if min(p['deck_z_m']-p['ground_z_m'] for p in (a,b)) < 1.65:
                    spans.append(LineString([(p['x_m'],p['y_m']) for p in (a,b)]).buffer(
                        br['width_m']/2+.26, quad_segs=3))
    if not spans:
        return
    opening = unary_union(spans)
    env['barriers'] = [dict(bar, coords_m=pts) for bar in env['barriers']
                       for pts in _clip_lines(bar['coords_m'], opening)]
    env['curb_rings_m'] = [part for pts in env['curb_rings_m'] for part in _clip_lines(pts, opening)]


def _road_edges(env, neighbours, b):
    # A road clipped before buffering has a round cap. The other half of a
    # diagonal or nearly parallel street can extend metres across the cut.
    from shapely.geometry import box
    import shapely
    clip = box(b['min_x'], b['min_y'], b['max_x'], b['max_y'])
    extra = []
    from data_core.fusion.architecture import rings
    # Light and contact shade extend over the edge without duplicating models.
    env['border_lamps'],env['border_crowns']=[],[]
    for _, _, _, other in neighbours:
        def near(item,r):
            return (b['min_x']-r<item['x_m']<b['max_x']+r and
                    b['min_y']-r<item['y_m']<b['max_y']+r)
        env['border_lamps'].extend(p for p in other.get('streetlamps',[]) if near(p,17))
        env['border_crowns'].extend((p['x_m'],p['y_m'],p['crown_radius_m'])
                                     for p in other.get('trees',[]) if near(p,1.12*p['crown_radius_m']))
        # Continue diagonal paths past the clipping plane just like roads.
        for path in other.get('paths',[]):
            pts=path['coords_m']
            radius=max(1.4,path.get('width_m') or 2.)*.5
            if len(pts)<2 or not any(b['min_x']-radius<x<b['max_x']+radius and
                                    b['min_y']-radius<y<b['max_y']+radius for x,y in pts):
                continue
            piece=LineString(pts).buffer(radius,quad_segs=8).intersection(clip)
            surf=path.get('surface')
            material=('dirt_path' if surf in ('ground','dirt','earth','gravel','unpaved') else
                      'paving_tiles' if surf in ('paving_stones','sett','concrete:plates') else 'asphalt_footway')
            for part in shapely.get_parts(piece):
                if part.geom_type=='Polygon' and part.area>.01:
                    exterior,*holes=rings(part)
                    env['sidewalks'].append(dict(exterior_m=exterior,holes_m=holes,surface_class=material))
        for road in other['roads_centerlines']:
            pts = road['coords_m']
            radius = max(4.2, road.get('width_m') or 6.)*.5
            if len(pts) < 2 or not any(b['min_x']-radius < x < b['max_x']+radius and
                                       b['min_y']-radius < y < b['max_y']+radius for x,y in pts):
                continue
            piece = LineString(pts).buffer(radius, quad_segs=8).intersection(clip)
            if piece.area > .01:
                extra.append(piece)
    if not extra:
        return
    original = [Polygon(p['exterior_m'],p.get('holes_m',[])).buffer(0) for p in env['unified_asphalt']]
    merged = unary_union(original+extra)
    env['unified_asphalt'] = []
    for poly in shapely.get_parts(merged):
        if poly.geom_type != 'Polygon' or poly.area < .01:
            continue
        rings = [np.round(np.asarray(r.coords)[:-1], 3).tolist()
                 for r in (poly.exterior,*poly.interiors)]
        env['unified_asphalt'].append(dict(exterior_m=rings[0],holes_m=rings[1:]))
    # Neither a tile edge nor a former road cap should leave a raised kerb.
    trim = unary_union(extra).buffer(.07).union(clip.boundary.buffer(.07))
    env['curb_rings_m'] = [part for pts in env['curb_rings_m'] for part in _clip_lines(pts, trim)]


def _unify_viaducts(env, ground, bounds):
    """Match complete, parallel spans to a single mapped bridge outline."""
    for deck in env['bridges']:
        if not deck.get('polygon_m') or 'deck_z_m' in deck:
            continue
        shape = Polygon(deck['polygon_m']).buffer(0)
        if shape.geom_type!='Polygon' or shape.area<120:
            continue
        paths = []
        for br in env['bridges']:
            if len(br['profile'])<2 or br.get('shared'):
                continue
            path = LineString(_line(br))
            if path.length>22 and shape.buffer(.85).intersection(path).length>.95*path.length:
                paths.append(br)
        if len(paths)<2:
            continue
        ref = max(paths, key=lambda a:a['width_m'])
        a,b = np.array(_line(ref))[[0,-1]]
        length = np.linalg.norm(b-a)
        if length<24 or ref['width_m']<5:
            continue
        axis = (b-a)/length
        side = np.array([-axis[1],axis[0]])
        # Only join spans sharing both abutments. Leave ramps and forks independent.
        def project(p):
            return float((np.asarray(p)-a)@axis)
        paths = [r for r in paths if np.allclose(sorted(map(project,_line(r)[::len(r['profile'])-1])),
                                                  [0,length],atol=4)]
        if len(paths)<2:
            continue
        # A slab ending above ground must retain the fitted height of the
        # adjoining embankment, even for an oblique cut through parallel ways.
        if any(p['deck_z_m']-p['ground_z_m']>.06 for r in paths if r.get('kind') in DRIVABLE_ROADS
               for p in (r['profile'][0],r['profile'][-1])):
            continue
        ends = np.array([_line(r)[::len(r['profile'])-1] for r in paths])
        if not all(bounds['min_x']+.1<x<bounds['max_x']-.1 and bounds['min_y']+.1<y<bounds['max_y']-.1
                   for x,y in ends.reshape(-1,2)):
            continue
        # A common longitudinal elevation, with the terrain crossfall blended at each end.
        intervals = [sorted(map(project, pair)) for pair in ends]
        # The two carriageways need not end on the same transverse line.
        # Start lifting the common slab only once both have left the bank.
        first = max(lo for lo,hi in intervals)
        last = min(hi for lo,hi in intervals)
        samples = np.linspace(first,last,math.ceil((last-first)/3)+1)
        rows = []
        for r in paths:
            u = [project(pt) for pt in _line(r)]
            z = [p['deck_z_m'] for p in r['profile']]
            if u[0]>u[-1]:
                u,z = u[::-1],z[::-1]
            rows.append(np.interp(samples,u,z))
        profile = np.max(rows,axis=0)
        # A polygon can extend a few metres beyond either stop line. Let
        # the road profiles control the grade and blend just the crossfall.
        bank = np.asarray([ground(*(a+axis*s))+.018 for s in samples])
        profile = np.maximum(bank, np.minimum(profile, np.minimum(
            bank[0]+.081*(samples-first), bank[-1]+.081*(last-samples))))
        step = (last-first)/(len(samples)-1)
        for arr in (profile,profile[::-1]):
            for i in range(1,len(arr)):
                arr[i] = min(arr[i],arr[i-1]+step*.081)
        for _ in range(3):
            profile[1:-1] = (profile[:-2]+2*profile[1:-1]+profile[2:])*.25
        lift = np.maximum(0., profile-bank)
        def vertex(pt):
            d = project(pt)
            base = ground(*pt)+.018
            height = np.interp(d,samples,lift)
            level = np.interp(d,samples,profile)
            weight = min(1.,height/1.5)
            z = max(base, base+height+(level-base-height)*weight)
            return [round(float(c),3) for c in (*pt,z)]
        mesh, edges = [], []
        for lo,hi in zip(samples[:-1],samples[1:]):
            lo = -6 if lo==first else lo
            hi = length+6 if hi==last else hi
            strip = Polygon([a+axis*t+side*v for t,v in ((lo,-80),(hi,-80),(hi,80),(lo,80))])
            part = shape.intersection(strip)
            for piece in getattr(part,'geoms',[part]):
                if piece.geom_type=='Polygon' and piece.area>.01:
                    mesh.append([vertex(p) for p in list(piece.exterior.coords)[:-1]])
            edge = shape.boundary.intersection(strip)
            for line in getattr(edge,'geoms',[edge]):
                if line.geom_type!='LineString':
                    continue
                for u,v in zip(line.coords,list(line.coords)[1:]):
                    if abs(project(u)-project(v))>math.dist(u,v)*.76:
                        edges.append([vertex(u),vertex(v)])
        deck.update(spans=mesh, parapets=edges)
        carriageways = [r for r in paths if r['width_m']>=5]
        if len(carriageways)==2:
            offset = np.mean([(np.asarray(_line(r)[0])-a)@side for r in carriageways])
            deck['divider']=[vertex(a+axis*u+side*offset) for u in samples]
        for r in paths:
            r['shared']=deck['id']
            r['viaduct']=True
            if r['width_m']<4:
                r['piers']=[]
            for pt in r['profile']:
                pt['deck_z_m']=vertex((pt['x_m'],pt['y_m']))[2]+(.095 if r['width_m']<4 else 0.)


def _clear_streets(env):
    # Clip raised edges with a small tolerance for kerbs at the real outer rim.
    import shapely as sh
    from data_core.fusion.road_space import separate_walks, filter_parking
    roads = [Polygon(p['exterior_m'],p.get('holes_m',[])).buffer(0) for p in env['unified_asphalt']]
    if not roads:
        return
    asphalt = separate_walks(env,unary_union(roads))
    filter_parking(env)
    inside = asphalt.buffer(-.19,quad_segs=2)
    sh.prepare(inside)
    from data_core.fusion.architecture import rings
    walks = []
    for path in env['sidewalks']:
        poly = Polygon(path.get('exterior_m') or path['polygon_m'],path.get('holes_m',[])).buffer(0)
        if not inside.intersects(poly):
            walks.append(path)
            continue
        for part in sh.get_parts(poly.difference(asphalt)):
            if part.geom_type=='Polygon' and part.area>.25:
                exterior,*holes = rings(part)
                walks.append(dict(path,exterior_m=exterior,holes_m=holes))
    env['sidewalks']=walks
    env['barriers'] = [dict(bar,coords_m=pts) for bar in env['barriers']
                       for pts in _clip_lines(bar['coords_m'],inside)]
    env['curb_rings_m'] = [line for pts in env['curb_rings_m'] for line in _clip_lines(pts,inside)]
    env['streetlamps'] = [p for p in env['streetlamps'] if not sh.contains_xy(inside,p['x_m'],p['y_m'])]
    spans = [Polygon(r['polygon_m']).buffer(1.35) for r in env['bridges'] if r.get('polygon_m')]
    spans.extend(LineString(_line(r)).buffer(.5*r['width_m']+1.) for r in env['bridges']
                 if len(r.get('profile',[]))>1 and not r.get('shared'))
    clear = unary_union([inside,*spans]) if spans else inside
    sh.prepare(clear)
    env['trees'] = [p for p in env['trees'] if not sh.contains_xy(clear,p['x_m'],p['y_m'])]
    cuts = []
    for sf in env['street_furniture']:
        if sf['kind'] != 'crossing' or not sf.get('road_width_m'):
            continue
        angle = sf.get('walk_yaw', sf.get('yaw_rad', 0))
        c, s = math.cos(angle), math.sin(angle)
        d = sf['road_width_m']*.5/max(.65, math.cos(angle-sf.get('yaw_rad', 0)))
        sf['span_m'] = round(d*2, 2)
        ends = [(sf['x'] + v*s, sf['y'] - v*c) for v in (-d-1.6, d+1.6)]
        cuts.append(LineString(ends).buffer(sf.get('crossing_width_m', 3.8)*.5, cap_style='flat'))
    if cuts:
        gaps = unary_union(cuts)
        sh.prepare(gaps)
        env['curb_rings_m'] = [part for pts in env['curb_rings_m'] for part in _clip_lines(pts, gaps)]
        env['parked_cars'] = [p for p in env.get('parked_cars', []) if not sh.contains_xy(gaps, p['x_m'], p['y_m'])]
    for sf in env['street_furniture']:
        if sf['kind'] not in ('traffic_signals','crossing') or not sf.get('road_width_m'):
            continue
        angle = sf.get('walk_yaw', sf.get('yaw_rad',0))
        shoulder = sf.get('crossing_width_m', 3.8)*.5+.52
        c,s = math.cos(angle),math.sin(angle)
        sf['poles']=[]
        for sign in (-1,1):
            for extra in (.72,1.3,2,3,4,5,6):
                d = sf.get('span_m', sf['road_width_m'])/2+extra
                x,y = sf['x']+sign*(s*d-c*shoulder),sf['y']-sign*(c*d+s*shoulder)
                if not sh.contains_xy(asphalt,x,y):
                    sf['poles'].append([sign,round(x,3),round(y,3)])
                    break
